#!/usr/bin/env bash
# AC0 第 1 项：工具往返延迟（测量用，docs/06 §16.17 第 3 条）。
#   bash tools/ac0-proto/run-latency.sh [输出目录]
# 四种跑法各量一次 read / search / exec / write / 批量 10 读 / 顺序 10 读的 p50、p95：
#   in-sandbox   基线：Pi 在沙箱里直接调工具（容器里进程内直接做）
#   host-gw      网关在宿主（macOS 上的 Node），执行器在 OrbStack 容器里——跨了一层虚拟机网络，近似跨机器
#   box-gw       网关和执行器都在容器里、同一个 docker 网络——近似单机自部署
#   box-gw-pg    同上，每个调用前后各写一次 PostgreSQL（出口认领 + 结果事件）
#   host-gw-pg   网关在宿主 + 每个调用写库
# 只停自己起的容器（按名字）；PostgreSQL 是一次性的临时容器（trust 认证、不存数据）。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="${1:-${TMPDIR:-/tmp}/ac0-latency}"
IMAGE="${AC0_IMAGE:-cloudcraft/sandbox:0828a8b88817}"
NODE24="${AC0_NODE:-$HOME/.nvm/versions/node/v24.15.0/bin/node}"
PNPM_DIR="${AC0_PNPM_DIR:-$(cd "$REPO/../../.." 2>/dev/null && pwd)/node_modules/.pnpm}"
[ -d "$PNPM_DIR" ] || PNPM_DIR="$REPO/node_modules/.pnpm"
PORT=47311; PGPORT=47312; N="${AC0_N:-300}"
NET=ac0-lat; PG=ac0-lat-pg; GW=ac0-lat-gw
mkdir -p "$OUT"; WORK="$OUT/work"; rm -rf "$WORK"; mkdir -p "$WORK"
cp -R "$REPO/fixtures/demo-web" "$REPO/fixtures/demo-lib" "$WORK/"
rm -rf "$WORK"/*/node_modules; chmod -R a+rwX "$WORK"

cleanup() { docker rm -f "$PG" "$GW" ac0-lat-ex >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker network create "$NET" >/dev/null
ex() { # $1=网关地址
  docker run --rm --name ac0-lat-ex --network "$NET" --add-host=host.docker.internal:host-gateway \
    -v "$WORK:/work" -v "$HERE:/ac0:ro" -e AC0_GATEWAY="$1" "$IMAGE" node /ac0/executor.mjs
}

echo "== in-sandbox"
docker run --rm -v "$WORK:/work" -v "$HERE:/ac0:ro" -e AC0_N="$N" "$IMAGE" node /ac0/baseline.mjs | tee "$OUT/in-sandbox.json"

echo "== host-gw"
AC0_PORT=$PORT AC0_N=$N "$NODE24" "$HERE/gateway.mjs" > "$OUT/host-gw.json" & GWPID=$!
sleep 0.5; ex "ws://host.docker.internal:$PORT"; wait $GWPID; cat "$OUT/host-gw.json"

echo "== box-gw"
docker run -d --name "$GW" --network "$NET" -v "$HERE:/ac0:ro" -e AC0_PORT=$PORT -e AC0_N=$N "$IMAGE" node /ac0/gateway.mjs >/dev/null
sleep 1; ex "ws://$GW:$PORT"; docker wait "$GW" >/dev/null; docker logs "$GW" 2>/dev/null | tee "$OUT/box-gw.json"; docker rm -f "$GW" >/dev/null

echo "== PostgreSQL（临时）"
docker run -d --name "$PG" --network "$NET" -p 127.0.0.1:$PGPORT:5432 -e POSTGRES_HOST_AUTH_METHOD=trust "${AC0_PG_IMAGE:-cloudcraft/postgres:16.16-bigm}" >/dev/null
for i in $(seq 1 60); do docker exec "$PG" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done; sleep 2

echo "== box-gw-pg"
docker run -d --name "$GW" --network "$NET" -v "$HERE:/ac0:ro" -v "$PNPM_DIR:/pnpm:ro" -e AC0_PORT=$PORT -e AC0_N=$N \
  -e AC0_PG_URL="postgres://postgres@$PG:5432/postgres" -e AC0_PG_MODULE=/pnpm/pg@8.23.1/node_modules/pg "$IMAGE" node /ac0/gateway.mjs >/dev/null
sleep 1; ex "ws://$GW:$PORT"; docker wait "$GW" >/dev/null; docker logs "$GW" 2>/dev/null | tee "$OUT/box-gw-pg.json"; docker rm -f "$GW" >/dev/null

echo "== host-gw-pg"
AC0_PORT=$PORT AC0_N=$N AC0_PG_URL="postgres://postgres@127.0.0.1:$PGPORT/postgres" AC0_PG_MODULE="$PNPM_DIR/pg@8.23.1/node_modules/pg" \
  "$NODE24" "$HERE/gateway.mjs" > "$OUT/host-gw-pg.json" & GWPID=$!
sleep 0.5; ex "ws://host.docker.internal:$PORT"; wait $GWPID; cat "$OUT/host-gw-pg.json"
