// 服务端的启动入口能加载：几个文件互相引用绕成圈时，按别的顺序加载的测试都能过，真启动时才报
// 「Cannot access … before initialization」。给一个不对的端口，读完配置就停，不连库、不占端口。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('启动入口能加载，停在配置不对上', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-start-'));
  try {
    const out = await new Promise<string>((done) =>
      execFile(
        process.execPath,
        ['--import', 'tsx', 'src/main.ts'],
        {
          cwd: fileURLToPath(new URL('..', import.meta.url)),
          env: { ...process.env, CC_DATA_DIR: dataDir, CC_APP_PORT: 'abc' },
          timeout: 60_000,
        },
        (_e, _stdout, stderr) => done(stderr),
      ),
    );
    expect(out).toContain('ConfigError');
    expect(out).toContain('CC_APP_PORT');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}, 90_000);
