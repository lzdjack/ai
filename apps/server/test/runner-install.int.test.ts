// Linux 执行器安装脚本自动装隔离运行环境（docs/06 §16.14、07 AC8b）：
// 1. 语法检查（sh -n）与脚本内容校验（固定 Kata 4.4.0、gVisor 20261130.0 官方校验和）
// 2. 真实 Linux 容器里跑 apps/server/src/runner-install/install.sh（完全离线，不改生产脚本）：
//    - 有 /dev/kvm：装 Kata、保留已有 daemon.json 配置并备份为 daemon.json.before-cloudcraft、重启 Docker、打 microVM 结论；
//      bot.env 不写死 CC_COMPUTER_DOCKER_RUNTIME（保持默认 auto）
//    - 无 /dev/kvm：装 gVisor（runsc）、合并 daemon.json 并备份、重启 Docker、打 gVisor 结论
//    - 已登记 Kata / gVisor 时幂等跳过下载和重启 Docker
//    - 校验和不匹配（真实 sha256sum / sha512sum）：硬退出（非 0），不动 daemon.json
//    - daemon.json 非法 JSON 不覆盖；下载失败不静默退回 runc，给出清晰提醒并照常装好修单执行器
//    - --role release 不装隔离运行环境；非 root --docker 未登记运行时给出 sudo 提醒
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureSandboxImage } from '@cloudcraft/docker-sandbox';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, '../../..');
const INSTALL_SH = path.join(REPO, 'apps/server/src/runner-install/install.sh');
const SANDBOX_DIR = path.join(REPO, 'infra/sandbox');

const hasDocker = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();

interface CaseOptions {
  /** 创建 /dev/kvm 字符设备（模拟支持硬件虚拟化的 Linux / Windows WSL） */
  kvm?: boolean;
  /** 初始 docker info 报的 runtimes JSON */
  initialRuntimes?: string;
  /** 初始 /etc/docker/daemon.json 内容 */
  initialDaemonJson?: string;
  /** 传给 install.sh 的角色 */
  role?: 'bot' | 'release';
  /** 是否以 --docker 非 root 运行 */
  nonRootDocker?: boolean;
  /** 服务端离线镜像：null 不提供（404）；'valid' 放真 zstd 包并让校验通过；'tampered' 放被篡改字节（用真 sha*sum 拒绝） */
  mirror?: 'none' | 'valid' | 'tampered';
}

interface CaseResult {
  code: number;
  output: string;
  daemonJson: string | null;
  backupJson: string | null;
  dockerRestarted: boolean;
  botEnv: string | null;
  shimExists: boolean;
  runscExists: boolean;
  /** 装好以后跑一次 cloudcraft-runner logs allow 说的话 */
  cli: string | null;
}

/** 在真实 Linux 沙箱容器里完全离线跑一遍 install.sh */
async function runInstallCase(image: string, opt: CaseOptions): Promise<CaseResult> {
  const role = opt.role ?? 'bot';
  const mirror = opt.mirror ?? 'none';
  const initRt = opt.initialRuntimes ?? '{"runc":{"path":"runc"}}';
  const script = `
set -eu
mkdir -p /tmp/pkg /tmp/srv/runner/bundle /tmp/fakebin /etc/docker
printf '#!/bin/sh\\necho "runner-run $(id -un) $CC_RUNNER_DIR $*"\\n' > /tmp/pkg/run
chmod +x /tmp/pkg/run
ARCH="$(uname -m)"
case "$ARCH" in x86_64|amd64) PARCH=x64; KARCH=amd64; GARCH=x86_64 ;; *) PARCH=arm64; KARCH=arm64; GARCH=aarch64 ;; esac
tar -czf "/tmp/srv/runner/bundle/linux-$PARCH.tar.gz" -C /tmp/pkg .
tar -czf "/tmp/srv/runner/bundle/image-linux-$PARCH.tar.gz" -C /tmp/pkg .

${opt.kvm ? 'mknod /dev/kvm c 10 232' : ''}
${opt.initialDaemonJson !== undefined ? `node -e 'require("fs").writeFileSync("/etc/docker/daemon.json", Buffer.from(process.argv[1], "base64"))' ${Buffer.from(opt.initialDaemonJson).toString('base64')}` : ''}

# 真 zstd 解压（Node 24 内置 node:zlib zstd）
cat > /tmp/fakebin/zstd << 'ZEOF'
#!/usr/bin/env node
const zlib = require('node:zlib');
const fs = require('node:fs');
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('-'));
const src = file ? fs.createReadStream(file) : process.stdin;
src.pipe(zlib.createZstdDecompress()).pipe(process.stdout);
ZEOF
chmod +x /tmp/fakebin/zstd

# 离线 curl：只允许访问本容器 127.0.0.1:18999，外网地址立刻失败，确保单测完全离线
cat > /tmp/fakebin/curl << 'CEOF'
#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
let out = null, writeFmt = null, url = null, fail = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-o') out = args[++i];
  else if (a === '-w') writeFmt = args[++i];
  else if (a === '--cacert' || a === '-x') i++;
  else if (a.startsWith('-')) { if (a.includes('f')) fail = true; }
  else url = a;
}
if (!url || !url.startsWith('http://127.0.0.1:18999/')) process.exit(22);
fetch(url).then(async (res) => {
  const buf = Buffer.from(await res.arrayBuffer());
  if (out) fs.writeFileSync(out, buf);
  else process.stdout.write(buf);
  if (writeFmt) process.stdout.write(writeFmt.replace('%{http_code}', String(res.status)));
  if (fail && !res.ok) process.exit(22);
}).catch(() => process.exit(7));
CEOF
chmod +x /tmp/fakebin/curl

# 模拟 docker 与 systemctl：docker info 在重启后从真实 /etc/docker/daemon.json 读已登记的 runtimes
cat > /tmp/fakebin/docker << 'DEOF'
#!/bin/sh
if [ "$1" = "info" ]; then
  if [ -f /tmp/docker-restarted ] && [ -s /etc/docker/daemon.json ]; then
    node -e '
      const fs = require("fs");
      const base = JSON.parse(process.argv[1]);
      const d = JSON.parse(fs.readFileSync("/etc/docker/daemon.json", "utf8"));
      console.log(JSON.stringify({ ...base, ...(d.runtimes || {}) }));
    ' '${initRt}' 2>/dev/null && exit 0
  fi
  printf '%s\\n' '${initRt}'
  exit 0
fi
if [ "$1" = "load" ]; then
  echo "Loaded image: cloudcraft-runner:test"
  exit 0
fi
exit 0
DEOF
cat > /tmp/fakebin/systemctl << 'SEOF'
#!/bin/sh
if [ "$1" = "is-active" ] && [ "$2" = "docker" ]; then exit 0; fi
if [ "$1" = "restart" ] && [ "$2" = "docker" ]; then touch /tmp/docker-restarted; exit 0; fi
exit 0
SEOF
chmod +x /tmp/fakebin/docker /tmp/fakebin/systemctl

# 准备镜像文件（正常包或篡改包）
if [ "${mirror}" = "valid" ]; then
  mkdir -p /tmp/kata-root/opt/kata/runtime-rs/bin
  printf '#!/bin/sh\\necho kata-shim\\n' > /tmp/kata-root/opt/kata/runtime-rs/bin/containerd-shim-kata-v2
  chmod +x /tmp/kata-root/opt/kata/runtime-rs/bin/containerd-shim-kata-v2
  tar -cf /tmp/kata.tar -C /tmp/kata-root .
  node -e 'const fs=require("fs"),z=require("zlib"); fs.writeFileSync(process.argv[1], z.zstdCompressSync(fs.readFileSync("/tmp/kata.tar")));' "/tmp/srv/runner/bundle/kata-static-4.4.0-$KARCH.tar.zst"

  mkdir -p /tmp/gv-root/gvisor-bin
  printf '#!/bin/sh\\necho runsc-test\\n' > /tmp/gv-root/runsc
  printf '#!/bin/sh\\necho shim-test\\n' > /tmp/gv-root/containerd-shim-runsc-v1
  printf '#!/bin/sh\\necho sentry\\n' > /tmp/gv-root/gvisor-bin/gvisor_sentry
  chmod +x /tmp/gv-root/runsc /tmp/gv-root/containerd-shim-runsc-v1 /tmp/gv-root/gvisor-bin/gvisor_sentry
  tar -cf /tmp/gv.tar -C /tmp/gv-root .
  node -e 'const fs=require("fs"),z=require("zlib"); fs.writeFileSync(process.argv[1], z.zstdCompressSync(fs.readFileSync("/tmp/gv.tar")));' "/tmp/srv/runner/bundle/gvisor-20261130.0-$GARCH.tar.zstd"

  # 离线快乐路径：仅对这两个小测试包返回脚本里固定的官方哈希，免得单测下载 1GB
  KATA_WANT="$(grep -E "^KATA_SHA256_$(printf '%s' "$KARCH" | tr 'a-z' 'A-Z')=" /install.sh | cut -d'"' -f2)"
  GV_WANT="$(grep -E "^GVISOR_SHA512_$(printf '%s' "$GARCH" | tr 'a-z' 'A-Z')_ZSTD=" /install.sh | cut -d'"' -f2)"
  printf '#!/bin/sh\\necho "%s  $1"\\n' "$KATA_WANT" > /tmp/fakebin/sha256sum
  printf '#!/bin/sh\\necho "%s  $1"\\n' "$GV_WANT" > /tmp/fakebin/sha512sum
  chmod +x /tmp/fakebin/sha256sum /tmp/fakebin/sha512sum
elif [ "${mirror}" = "tampered" ]; then
  printf 'tampered-kata-bytes' > "/tmp/srv/runner/bundle/kata-static-4.4.0-$KARCH.tar.zst"
  printf 'tampered-gvisor-bytes' > "/tmp/srv/runner/bundle/gvisor-20261130.0-$GARCH.tar.zstd"
fi

node -e '
  const http = require("http"), fs = require("fs"), path = require("path");
  http.createServer((req, res) => {
    const p = path.join("/tmp/srv", req.url);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) fs.createReadStream(p).pipe(res);
    else { res.statusCode = 404; res.end(); }
  }).listen(18999, "127.0.0.1");
' &
sleep 0.4

CODE=0
if [ "${opt.nonRootDocker ? '1' : '0'}" = "1" ]; then
  # 模拟非 root 用户带 --docker（建一个假套接字文件供 -S 判断）
  node -e 'require("net").createServer().listen("/var/run/docker.sock")' &
  sleep 0.2
  chmod 777 /var/run/docker.sock
  su -s /bin/sh node -c 'PATH="/tmp/fakebin:$PATH" sh /install.sh fake-token --server http://127.0.0.1:18999 --role ${role} --docker' > /tmp/out.log 2>&1 || CODE=$?
else
  PATH="/tmp/fakebin:$PATH" sh /install.sh fake-token --server http://127.0.0.1:18999 --role ${role} > /tmp/out.log 2>&1 || CODE=$?
fi

# 在这台电脑上让 AI 读日志的命令（SE10a）：以执行器的用户、带着它的环境跑
[ ! -x /usr/local/bin/cloudcraft-runner ] || /usr/local/bin/cloudcraft-runner logs allow "/data/my logs" > /tmp/cli.log 2>&1 || true

node -e '
  const fs = require("fs");
  const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  console.log("RESULT_JSON=" + JSON.stringify({
    code: Number(process.argv[1]),
    output: read("/tmp/out.log") || "",
    daemonJson: read("/etc/docker/daemon.json"),
    backupJson: read("/etc/docker/daemon.json.before-cloudcraft"),
    dockerRestarted: fs.existsSync("/tmp/docker-restarted"),
    botEnv: read("/etc/cloudcraft-runner/${role}.env"),
    shimExists: fs.existsSync("/opt/kata/runtime-rs/bin/containerd-shim-kata-v2"),
    runscExists: fs.existsSync("/usr/local/bin/runsc"),
    cli: read("/tmp/cli.log"),
  }));
' "$CODE"
`;

  const { stdout } = await run(
    'docker',
    ['run', '--rm', '--user=0:0', '-v', `${INSTALL_SH}:/install.sh:ro`, image, 'sh', '-c', script],
    { maxBuffer: 4 * 1024 * 1024, timeout: 60_000 },
  );
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT_JSON='));
  if (!line) throw new Error(`missing RESULT_JSON in output:\n${stdout}`);
  return JSON.parse(line.slice('RESULT_JSON='.length)) as CaseResult;
}

describe('执行器安装脚本自动装隔离运行环境（AC8b）', () => {
  it('install.sh 通过 POSIX sh 语法检查，固定 Kata 4.4.0 与 gVisor 20261130.0 校验和', () => {
    execFileSync('sh', ['-n', INSTALL_SH]);
    const body = fs.readFileSync(INSTALL_SH, 'utf8');
    expect(body).toContain('KATA_VERSION="4.4.0"');
    expect(body).toContain('KATA_SHA256_AMD64=');
    expect(body).toContain('KATA_SHA256_ARM64=');
    expect(body).toContain('GVISOR_VERSION="20261130.0"');
    expect(body).toContain('GVISOR_SHA512_X86_64_ZSTD=');
    expect(body).toContain('GVISOR_SHA512_AARCH64_ZSTD=');
  });

  describe.skipIf(!hasDocker)('Linux 容器实跑 install.sh', () => {
    let image = '';

    it('有 /dev/kvm 时安装 Kata、合并备份 daemon.json、重启 Docker 并打印 microVM 隔离；env 不写死运行时（默认 auto）', async () => {
      image = (await ensureSandboxImage(SANDBOX_DIR)).tag;
      const r = await runInstallCase(image, {
        kvm: true,
        mirror: 'valid',
        initialDaemonJson: '{"registry-mirrors":["https://mirror.example.test"]}\n',
      });
      expect(r.code, r.output).toBe(0);
      expect(r.shimExists).toBe(true);
      expect(r.dockerRestarted).toBe(true);
      expect(r.output).toContain('这台机器的电脑用 microVM 隔离（Kata 4.4.0）');
      expect(JSON.parse(r.daemonJson!)).toEqual({
        'registry-mirrors': ['https://mirror.example.test'],
        runtimes: {
          kata: { runtimeType: '/opt/kata/runtime-rs/bin/containerd-shim-kata-v2' },
        },
      });
      expect(r.backupJson).toBe('{"registry-mirrors":["https://mirror.example.test"]}\n');
      expect(r.botEnv).not.toContain('CC_COMPUTER_DOCKER_RUNTIME');
      expect(r.cli).toBe(
        'runner-run cloudcraft-runner /var/lib/cloudcraft-runner/bot logs allow /data/my logs\n',
      );
    }, 120_000);

    it('无 /dev/kvm 时安装 gVisor、合并备份 daemon.json、重启 Docker 并打印 gVisor 隔离', async () => {
      const r = await runInstallCase(image, {
        kvm: false,
        mirror: 'valid',
        initialDaemonJson: '{"log-driver":"json-file"}\n',
      });
      expect(r.code, r.output).toBe(0);
      expect(r.runscExists).toBe(true);
      expect(r.dockerRestarted).toBe(true);
      expect(r.output).toContain('这台机器的电脑用 gVisor 隔离（gVisor 20261130.0）');
      expect(JSON.parse(r.daemonJson!)).toEqual({
        'log-driver': 'json-file',
        runtimes: {
          runsc: { path: '/usr/local/bin/runsc' },
        },
      });
      expect(r.backupJson).toBe('{"log-driver":"json-file"}\n');
    }, 60_000);

    it('已登记 Kata 或 gVisor 时跳过下载与重启 Docker，直接打印当前隔离方式', async () => {
      const kata = await runInstallCase(image, {
        kvm: true,
        initialRuntimes:
          '{"kata":{"runtimeType":"/opt/kata/runtime-rs/bin/containerd-shim-kata-v2"},"runc":{"path":"runc"}}',
      });
      expect(kata.code, kata.output).toBe(0);
      expect(kata.dockerRestarted).toBe(false);
      expect(kata.output).toContain('这台机器的电脑用 microVM 隔离（已登记 Kata）');

      const gv = await runInstallCase(image, {
        kvm: false,
        initialRuntimes: '{"runsc":{"path":"/usr/local/bin/runsc"},"runc":{"path":"runc"}}',
      });
      expect(gv.code, gv.output).toBe(0);
      expect(gv.dockerRestarted).toBe(false);
      expect(gv.output).toContain('这台机器的电脑用 gVisor 隔离（已登记 gVisor）');
    }, 60_000);

    it('Kata 或 gVisor 安装包被篡改时，真实哈希校验拒绝并中止安装，不改 daemon.json', async () => {
      const badKata = await runInstallCase(image, {
        kvm: true,
        mirror: 'tampered',
        initialDaemonJson: '{"keep":true}\n',
      });
      expect(badKata.code).not.toBe(0);
      expect(badKata.output).toContain('SHA-256 校验未通过');
      expect(badKata.daemonJson).toBe('{"keep":true}\n');
      expect(badKata.dockerRestarted).toBe(false);

      const badGv = await runInstallCase(image, {
        kvm: false,
        mirror: 'tampered',
        initialDaemonJson: '{"keep":true}\n',
      });
      expect(badGv.code).not.toBe(0);
      expect(badGv.output).toContain('SHA-512 校验未通过');
      expect(badGv.daemonJson).toBe('{"keep":true}\n');
      expect(badGv.dockerRestarted).toBe(false);
    }, 60_000);

    it('daemon.json 非法 JSON 不覆盖；下载不可达不静默退回 runc，给出清晰提醒并完成修单执行器安装', async () => {
      const badJson = await runInstallCase(image, {
        kvm: false,
        mirror: 'valid',
        initialDaemonJson: '{broken json',
      });
      expect(badJson.code, badJson.output).toBe(0);
      expect(badJson.daemonJson).toBe('{broken json');
      expect(badJson.dockerRestarted).toBe(false);
      expect(badJson.output).toContain('写入 /etc/docker/daemon.json 失败');

      const offline = await runInstallCase(image, {
        kvm: false,
        mirror: 'none',
      });
      expect(offline.code, offline.output).toBe(0);
      expect(offline.output).toContain('下载 gVisor 安装包失败');
      expect(offline.output).toContain('修单照常可用，AI 同事电脑暂不可用');
      expect(offline.botEnv).not.toContain('CC_COMPUTER_DOCKER_RUNTIME');
    }, 60_000);

    it('--role release 不碰隔离运行环境；非 root --docker 未登记运行时提示用 sudo 重跑', async () => {
      const rel = await runInstallCase(image, {
        kvm: true,
        role: 'release',
        mirror: 'tampered',
      });
      expect(rel.code, rel.output).toBe(0);
      expect(rel.dockerRestarted).toBe(false);
      expect(rel.output).not.toContain('Kata');
      expect(rel.output).not.toContain('gVisor');

      const nonRoot = await runInstallCase(image, {
        kvm: false,
        nonRootDocker: true,
      });
      expect(nonRoot.code, nonRoot.output).toBe(0);
      expect(nonRoot.dockerRestarted).toBe(false);
      expect(nonRoot.output).toContain('未以 sudo 运行');
    }, 60_000);
  });
});
