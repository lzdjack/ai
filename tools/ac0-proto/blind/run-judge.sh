#!/usr/bin/env bash
# AC0 第 4 项：在沙箱镜像里装好两仓依赖（干净代码），对 written.json 逐题判定。
#   bash tools/ac0-proto/blind/run-judge.sh <written.json> <结果.json>
# 依赖从 run-compact.sh 准备的模拟机缓存里离线装（要先跑过一次 run-compact.sh）。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
IN="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
OUT="$2"
IMAGE="${AC0_IMAGE:-cloudcraft/sandbox:0828a8b88817}"
BOX=ac0-box
docker exec "$BOX" sh -c 'rm -rf /data/blind && mkdir -p /data/blind/repo && chown -R 1000:1000 /data/blind'
tar -C "$REPO" --exclude node_modules --exclude dist -cf - fixtures/demo-lib fixtures/demo-web fixtures/bugs tools/ac0-proto/blind \
  | docker exec -i "$BOX" tar -C /data/blind/repo -xf -
docker cp -q "$IN" "$BOX:/data/blind/written.json"
docker cp -q "$(dirname "$IN")/inject-order.json" "$BOX:/data/blind/inject-order.json"
docker exec "$BOX" chown -R 1000:1000 /data/blind
docker exec "$BOX" docker run --rm --network none -v /data/blind/repo:/repo:ro -v /data/blind:/out -v /data/cache:/deps "$IMAGE" sh -c '
  set -e; P="pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-workspace --reporter=silent --store-dir /deps/store --cache-dir /deps/cache"
  for r in demo-lib demo-web; do cp -R /repo/fixtures/$r /work/$r; (cd /work/$r && git init -q -b main && git -c user.email=a@b -c user.name=a add -A && git -c user.email=a@b -c user.name=a commit -qm base); done
  (cd /work/demo-lib && $P) && (cd /work/demo-web && $P)
  node /repo/tools/ac0-proto/blind/judge.mjs /out/written.json /out/judged.json'
docker cp -q "$BOX:/data/blind/judged.json" "$OUT"
