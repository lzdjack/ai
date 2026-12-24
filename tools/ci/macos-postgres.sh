#!/bin/bash
# GitHub 的 macOS 机器上没有 Docker：用 Homebrew 装 PostgreSQL 16 和 pg_bigm，账号由
# infra/postgres/init 的同一份脚本建。只给 .github/workflows/verify.yml 用，本机用 pnpm dev:up。
set -euo pipefail
[ -n "${GITHUB_ACTIONS:-}" ] || { echo '只在 GitHub Actions 里用；本机用 pnpm dev:up' >&2; exit 1; }
root=$(cd "$(dirname "$0")/../.." && pwd)

export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1
brew install --quiet postgresql@16 ffmpeg
export PATH="$(brew --prefix postgresql@16)/bin:$PATH"

arg() { sed -n "s/^ARG $1=//p" "$root/infra/postgres/Dockerfile"; }
version=$(arg PG_BIGM_VERSION)
work=$(mktemp -d)
curl -fsSL -o "$work/pg_bigm.tgz" "https://github.com/pgbigm/pg_bigm/archive/refs/tags/v$version.tar.gz"
echo "$(arg PG_BIGM_SHA256)  $work/pg_bigm.tgz" | shasum -a 256 -c -
tar xzf "$work/pg_bigm.tgz" -C "$work"
make -s -C "$work/pg_bigm-$version" USE_PGXS=1 install

# 配置和密码由 dev:up 的同一段代码生成，测试也从那里读
cd "$root"
node --import tsx --input-type=module -e '
  import { dataDir, ensureDataDirs, ensureEnvFile, ensureMasterKey } from "./tools/dev/lib.ts";
  const dir = dataDir();
  ensureDataDirs(dir);
  ensureEnvFile(dir);
  ensureMasterKey(dir);
'
set -a
. "${CC_DATA_DIR:-$HOME/.cloudcraft-dev}/.env"
set +a
CC_PG_PORT=55432 CC_PG_DATABASE=cloudcraft

initdb -D "$work/pg" -U postgres --auth=scram-sha-256 -E UTF8 \
  --pwfile=<(echo "$CC_PG_SUPERUSER_PASSWORD") > /dev/null
pg_ctl -D "$work/pg" -l "$work/pg.log" -w \
  -o "-p $CC_PG_PORT -c listen_addresses=127.0.0.1 -k $work" start

export PGHOST=127.0.0.1 PGPORT=$CC_PG_PORT PGPASSWORD=$CC_PG_SUPERUSER_PASSWORD
createdb -U postgres "$CC_PG_DATABASE"
POSTGRES_USER=postgres POSTGRES_DB=$CC_PG_DATABASE \
  CC_MIGRATOR_PASSWORD=$CC_PG_MIGRATOR_PASSWORD CC_APP_PASSWORD=$CC_PG_APP_PASSWORD \
  CC_CHECKER_PASSWORD=$CC_PG_CHECKER_PASSWORD bash "$root"/infra/postgres/init/*.sh
