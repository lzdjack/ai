#!/usr/bin/env bash
# AC0 第 2、3 项：紧凑档吞吐 + gVisor 构建开销（测量用，docs/06 §16.17 第 3 条）。
#   bash tools/ac0-proto/run-compact.sh <输出目录> <gVisor 解开的目录（含 runsc）> [场景...]
# 本机近似：没有 4 核 8G 的 Linux 机器，用 OrbStack 里一个 --cpus=4 --memory=7.5g 的特权 dind 容器
# 当「紧凑档模拟机」（OrbStack 虚拟机一共 7.8G，给不满 8G），里面的 dockerd 同时注册 runc 和 runsc
# （gVisor，systrap 平台）。控制面（编排器 + PostgreSQL）、任务工作区、验证环境都跑在这台模拟机里，
# 内存按模拟机 cgroup 采样。只删自己起的容器和卷（名字都以 ac0- 开头）。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$1"; GVISOR="$2"; shift 2
SCENARIOS=("$@")
IMAGE="${AC0_IMAGE:-cloudcraft/sandbox:0828a8b88817}"
PG_IMAGE="${AC0_PG_IMAGE:-cloudcraft/postgres:16.16-bigm}"
PNPM_DIR="${AC0_PNPM_DIR:-$(cd "$REPO/../../.." 2>/dev/null && pwd)/node_modules/.pnpm}"
[ -d "$PNPM_DIR" ] || PNPM_DIR="$REPO/node_modules/.pnpm"
BOX=ac0-box
mkdir -p "$OUT"
B() { docker exec "$BOX" "$@"; }

# ---- 1. 基线仓库：fixtures 复制成 git 仓，按题号顺序打上全部植入补丁（同 tools/fixtures/lib.ts） ----
SEED="$OUT/seed"; rm -rf "$SEED"; mkdir -p "$SEED"
for repo in demo-lib demo-web; do
  rsync -a --exclude node_modules --exclude dist "$REPO/fixtures/$repo/" "$SEED/$repo/"
  git -C "$SEED/$repo" init -q -b main
  git -C "$SEED/$repo" -c user.email=seed@ac0 -c user.name=seed add -A
  git -C "$SEED/$repo" -c user.email=seed@ac0 -c user.name=seed commit -qm "初始化 $repo"
  for y in "$REPO"/fixtures/bugs/B*.yaml; do
    id=$(basename "$y" .yaml)
    if [ -f "$REPO/fixtures/bugs/$id.$repo.inject.patch" ]; then p="$REPO/fixtures/bugs/$id.$repo.inject.patch"
    elif grep -qE "^repo:\s*$repo\s*$" "$y"; then p="$REPO/fixtures/bugs/$id.inject.patch"
    else continue; fi
    git -C "$SEED/$repo" apply "$p"
    git -C "$SEED/$repo" -c user.email=seed@ac0 -c user.name=seed add -A
    git -C "$SEED/$repo" -c user.email=seed@ac0 -c user.name=seed commit -qm "inject $id"
  done
done

# ---- 2. 起模拟机 ----
if [ "${AC0_KEEP_BOX:-}" != 1 ] || ! docker inspect "$BOX" >/dev/null 2>&1; then
  docker rm -f "$BOX" >/dev/null 2>&1 || true
  docker volume rm ac0-box-data ac0-box-docker >/dev/null 2>&1 || true
  printf '{"runtimes":{"runsc":{"path":"/opt/gvisor/runsc","runtimeArgs":["--platform=systrap"]}}}' > "$OUT/daemon.json"
  docker run -d --name "$BOX" --privileged --cpus=4 --memory=7.5g --memory-swap=7.5g \
    -v ac0-box-data:/data -v ac0-box-docker:/var/lib/docker \
    -v "$GVISOR:/opt/gvisor:ro" -v "$OUT/daemon.json:/etc/docker/daemon.json:ro" \
    -v "$HERE:/ac0:ro" -v "$PNPM_DIR:/pnpm:ro" docker:27.5.1-dind >/dev/null
  for i in $(seq 1 60); do B docker info >/dev/null 2>&1 && break; sleep 1; done
  docker save "$IMAGE" | docker exec -i "$BOX" docker load -q
  docker save "$PG_IMAGE" | docker exec -i "$BOX" docker load -q
  B docker network create --internal ac0 >/dev/null
  B docker run -d --name ac0-pg --network ac0 --memory=512m -e POSTGRES_HOST_AUTH_METHOD=trust "$PG_IMAGE" >/dev/null
fi
B sh -c 'rm -rf /data/git /data/bugs /data/handoff && mkdir -p /data/git /data/bugs /data/handoff /data/cache /data/results'
docker cp -q "$SEED/demo-lib" "$BOX:/data/git/demo-lib"
docker cp -q "$SEED/demo-web" "$BOX:/data/git/demo-web"
docker cp -q "$REPO/fixtures/bugs/." "$BOX:/data/bugs/"
B chown -R 1000:1000 /data

# ---- 3. 依赖缓存（联网准备一次，之后每台环境离线装；06 §16.12 第 5 步的写时复制缓存，这里共用一份） ----
if ! B test -f /data/cache/.ready; then
  t=$(date +%s)
  B docker run --rm -v /data/git:/git:ro -v /data/cache:/deps "$IMAGE" sh -c \
    'cd /tmp && git clone -q /git/demo-lib && git clone -q /git/demo-web && for r in demo-lib demo-web; do (cd $r && pnpm install --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=silent --store-dir /deps/store --cache-dir /deps/cache) || exit 1; done; touch /deps/.ready'
  echo "依赖缓存准备：$(( $(date +%s) - t ))s"
fi

# ---- 4. 场景 ----
mem_start() { B sh -c "echo 0 > /sys/fs/cgroup/memory.peak 2>/dev/null; (while :; do echo \$(cut -d' ' -f1 /proc/uptime) \$(cat /sys/fs/cgroup/memory.current) \$(awk '\$1==\"anon\"||\$1==\"file\"{printf \"%s \", \$2}' /sys/fs/cgroup/memory.stat); sleep 0.5; done) > /data/results/mem-$1.log & echo \$! > /data/results/mem-$1.pid"; }
mem_stop() { B sh -c "kill \$(cat /data/results/mem-$1.pid); cat /sys/fs/cgroup/memory.peak > /data/results/mem-$1.peak 2>/dev/null || true"; }

orch() { # 标签 并发 运行时 题号 [思考毫秒]
  B docker rm -f ac0-orch >/dev/null 2>&1 || true
  mem_start "$1"
  B docker run --rm --name ac0-orch --network ac0 --user root \
    -v /ac0:/ac0:ro -v /pnpm:/pnpm:ro -v /data:/data \
    -v /var/run/docker.sock:/var/run/docker.sock -v /usr/local/bin/docker:/usr/local/bin/docker:ro \
    "$IMAGE" node /ac0/orchestrator.mjs "$@" > "$OUT/$1.json"
  mem_stop "$1"
  docker cp -q "$BOX:/data/results/mem-$1.log" "$OUT/"
  docker cp -q "$BOX:/data/results/mem-$1.peak" "$OUT/" 2>/dev/null || true
  echo "✓ $1"
}

# gVisor 冷 / 热构建：同一台新环境里先装依赖、构建、测试（冷），再原样重来一遍（热）
build_bench() { # 运行时 次数
  for i in $(seq 1 "$2"); do
    B docker run --rm --runtime="$1" --network ac0 --memory=3g -v /data/git:/git:ro -v /data/cache:/deps \
      -e NODE_OPTIONS=--max-old-space-size=2560 "$IMAGE" sh -c '
      set -e; ms() { echo $(( $(date +%s%N) / 1000000 )); }
      t=$(ms); cd /work && git clone -q /git/demo-lib && git clone -q /git/demo-web; c=$(( $(ms) - t ))
      P="pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=silent --store-dir /deps/store --cache-dir /deps/cache"
      t=$(ms); (cd demo-lib && $P) && (cd demo-web && $P); i=$(( $(ms) - t ))
      cd demo-web
      t=$(ms); pnpm run build >/dev/null; b1=$(( $(ms) - t ))
      t=$(ms); pnpm exec vitest run >/dev/null; t1=$(( $(ms) - t ))
      t=$(ms); pnpm run build >/dev/null; b2=$(( $(ms) - t ))
      t=$(ms); pnpm exec vitest run >/dev/null; t2=$(( $(ms) - t ))
      rm -rf node_modules ../demo-lib/node_modules
      t=$(ms); (cd ../demo-lib && $P) && $P; i2=$(( $(ms) - t ))
      echo "{\"clone\":$c,\"install_cold\":$i,\"build_cold\":$b1,\"test_cold\":$t1,\"build_hot\":$b2,\"test_hot\":$t2,\"install_again\":$i2}"'
  done
}

for s in "${SCENARIOS[@]}"; do
  case "$s" in
    build-runc) build_bench runc "${AC0_REPS:-3}" | tee "$OUT/build-runc.jsonl" ;;
    build-runsc) build_bench runsc "${AC0_REPS:-3}" | tee "$OUT/build-runsc.jsonl" ;;
    *) IFS=: read -r label conc rt bugs think <<< "$s"; orch "$label" "$conc" "$rt" "$bugs" "${think:-0}" ;;
  esac
done
