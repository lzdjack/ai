#!/bin/sh
# 拉备份的那台机器登录后只能跑这个（authorized_keys 里写成 command="…/serve.sh <备份目录>"，docs/07 §4.7）：
# 只读地 rsync 备份目录；拉完核对过了，报一声。别的命令一律不认。
set -eu
dir=${1:?备份目录}
asked=${SSH_ORIGINAL_COMMAND:-}
case "$asked" in
  'rsync --server --sender '*)
    # rsync 自带的限制脚本，只许读这个目录；红帽系把它放在说明文档里，不能直接执行
    if command -v rrsync >/dev/null 2>&1; then exec rrsync -ro "$dir"; fi
    exec python3 /usr/share/doc/rsync/support/rrsync -ro "$dir"
    ;;
  'copied '*)
    stamp=${asked#copied }
    case "$stamp" in
      '' | *[!0-9TZ-]*) ;;
      *)
        if [ -f "$dir/$stamp/manifest.json" ]; then
          printf '%s\n' "$stamp" >"$dir/.copied"
          exit 0
        fi
        ;;
    esac
    ;;
esac
echo '不认识的命令' >&2
exit 1
