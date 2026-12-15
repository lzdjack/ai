#!/bin/sh
# 云匠执行器安装脚本（01 §14.5「一行命令接入」；06 §16.14）。由「接入执行器」弹窗生成的命令调用：
#   curl -fsSL <地址>/runner/install.sh | sudo sh -s -- <令牌> --server <地址> --role bot|release
#        [--ca-sha256 <证书指纹>] [--proxy <代理地址>] [--no-proxy <不走代理的地址>] [--docker]
# Linux 装成 systemd 服务（开机自启，安装要 root；服务以专用用户 cloudcraft-runner 运行，在 docker 组里）；
# macOS 装成当前用户的 launchd 后台服务（登录后自启）。
# --docker（只在 Linux）：下载执行器镜像、docker load，起成 --restart unless-stopped 的容器；以普通用户运行，
# 数据目录按宿主机上的同一路径挂进去（修单执行器经 Docker 套接字在宿主机上起隔离容器，挂载路径要一致）。
# 服务端用自签证书时，先下载证书、核对 --ca-sha256 给的指纹，对上了才信任；对不上就停下，没有跳过检查的选项。
set -eu
# 不随调用方的 umask：目录 755、数据目录 700，配置文件下面单独用 600
umask 022

say() { printf '%s\n' "$*" >&2; }
die() { say "云匠执行器安装失败：$*"; exit 1; }

TOKEN=""; SERVER=""; ROLE="bot"; CA_SHA=""; PROXY=""; NO_PROXY_LIST=""; DOCKER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="${2:-}"; shift 2 ;;
    --role) ROLE="${2:-}"; shift 2 ;;
    --ca-sha256) CA_SHA="${2:-}"; shift 2 ;;
    --proxy) PROXY="${2:-}"; shift 2 ;;
    --no-proxy) NO_PROXY_LIST="${2:-}"; shift 2 ;;
    --docker) DOCKER=1; shift ;;
    --*) die "不认识的参数 $1" ;;
    *) TOKEN="$1"; shift ;;
  esac
done
[ -n "$TOKEN" ] || die "缺少接入令牌，请回到「接入执行器」弹窗重新复制命令"
[ -n "$SERVER" ] || die "缺少 --server，请回到「接入执行器」弹窗重新复制命令"
case "$ROLE" in bot|release) ;; *) die "--role 只能是 bot 或 release" ;; esac
SERVER="${SERVER%/}"

OS="$(uname -s)"; ARCH="$(uname -m)"
case "$OS" in Linux) OS=linux ;; Darwin) OS=darwin ;; *) die "不支持的系统 $OS" ;; esac
case "$ARCH" in x86_64|amd64) ARCH=x64 ;; arm64|aarch64) ARCH=arm64 ;; *) die "不支持的处理器 $ARCH" ;; esac

if [ -n "$DOCKER" ]; then
  [ "$OS" = linux ] || die "Docker 方式只用在 Linux 上，macOS 请改用 macOS 方式接入"
  command -v docker >/dev/null 2>&1 || die "这台机器没有装 Docker"
  docker info >/dev/null 2>&1 || die "用不了 Docker：当前用户要在 docker 组里，或者用 sudo 运行"
  if [ "$(id -u)" = 0 ]; then CONF_DIR=/etc/cloudcraft-runner; DATA_DIR=/var/lib/cloudcraft-runner
  else CONF_DIR="$HOME/.cloudcraft-runner"; DATA_DIR="$HOME/.cloudcraft-runner/data"; fi
  HOME_DIR="$CONF_DIR"
elif [ "$OS" = linux ]; then
  [ "$(id -u)" = 0 ] || die "Linux 上要用 sudo 运行（装成系统服务）"
  command -v systemctl >/dev/null 2>&1 || die "这台机器没有 systemd，请改用 Docker 方式接入"
  HOME_DIR=/usr/local/lib/cloudcraft-runner; CONF_DIR=/etc/cloudcraft-runner; DATA_DIR=/var/lib/cloudcraft-runner
else
  [ "$(id -u)" != 0 ] || die "macOS 上不要用 sudo，装在当前用户下"
  HOME_DIR="$HOME/Library/Application Support/CloudCraft Runner"; CONF_DIR="$HOME_DIR"; DATA_DIR="$HOME_DIR/data"
fi
SERVICE="cloudcraft-runner-$ROLE"

# 代理：下载和之后连云匠都走它
if [ -n "$PROXY" ]; then
  export HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY" https_proxy="$PROXY" http_proxy="$PROXY"
  [ -z "$NO_PROXY_LIST" ] || export NO_PROXY="$NO_PROXY_LIST" no_proxy="$NO_PROXY_LIST"
fi

mkdir -p "$HOME_DIR" "$CONF_DIR" "$DATA_DIR"
CURL_CA=""
if [ -n "$CA_SHA" ]; then
  command -v openssl >/dev/null 2>&1 || die "核对证书要用 openssl，请先装上"
  HOSTPORT="$(printf '%s' "$SERVER" | sed -E 's#^https://([^/]+).*#\1#')"
  case "$HOSTPORT" in *:*) ;; *) HOSTPORT="$HOSTPORT:443" ;; esac
  HOST="${HOSTPORT%:*}"
  PROXY_ARG=""
  if [ -n "$PROXY" ]; then PROXY_ARG="-proxy $(printf '%s' "$PROXY" | sed -E 's#^[a-z]+://##; s#/.*$##')"; fi
  TMP="$(mktemp -d)"
  # shellcheck disable=SC2086
  openssl s_client -showcerts -connect "$HOSTPORT" -servername "$HOST" $PROXY_ARG </dev/null 2>/dev/null \
    | awk -v d="$TMP" '/BEGIN CERT/{n++; f=d"/c"n".pem"} f{print > f} /END CERT/{f=""}'
  WANT="$(printf '%s' "$CA_SHA" | tr 'a-f' 'A-F')"
  FOUND=""
  for c in "$TMP"/c*.pem; do
    [ -f "$c" ] || continue
    FP="$(openssl x509 -in "$c" -noout -fingerprint -sha256 | sed 's/.*=//')"
    if [ "$FP" = "$WANT" ]; then FOUND="$c"; fi
  done
  [ -n "$FOUND" ] || { rm -rf "$TMP"; die "服务端证书的指纹对不上（要的是 $WANT）。地址可能被别人冒充了，已停下"; }
  cp "$FOUND" "$CONF_DIR/server-ca.pem"; rm -rf "$TMP"
  CURL_CA="--cacert $CONF_DIR/server-ca.pem"
  say "证书指纹对上了，只信任这张证书"
fi

# 安装包（Docker 方式是镜像）：没放这个系统的就停下
if [ -n "$DOCKER" ]; then PKG="image-$OS-$ARCH"; else PKG="$OS-$ARCH"; fi
BUNDLE="$SERVER/runner/bundle/$PKG.tar.gz"
say "下载执行器 $BUNDLE"
TMPB="$(mktemp)"
# shellcheck disable=SC2086
CODE="$(curl -sSL $CURL_CA -o "$TMPB" -w '%{http_code}' "$BUNDLE")" || die "下载不了，检查这台机器能不能打开 $SERVER"
[ "$CODE" != 404 ] || { rm -f "$TMPB"; die "这套部署还没放 $PKG 的执行器安装包，请联系部署云匠的管理员"; }
[ "$CODE" = 200 ] || { rm -f "$TMPB"; die "下载失败（HTTP $CODE）"; }
if [ -n "$DOCKER" ]; then
  IMAGE="$(docker load -i "$TMPB" | sed -n 's/^Loaded image: //p' | tail -1)"; rm -f "$TMPB"
  [ -n "$IMAGE" ] || die "执行器镜像载入失败"
else
  rm -rf "$HOME_DIR/app"; mkdir -p "$HOME_DIR/app"
  # -o：文件归装的人（root 时就是 root），不沿用包里记的属主
  tar -xozf "$TMPB" -C "$HOME_DIR/app"; rm -f "$TMPB"
  [ -x "$HOME_DIR/app/run" ] || die "安装包里没有启动程序 run"
fi

# Linux：执行器不能以 root 运行（它起的容器会以 root 改宿主机上的文件），用专用系统用户
RUN_USER=""
if [ "$OS" = linux ] && [ "$(id -u)" = 0 ]; then
  RUN_USER=cloudcraft-runner
  if ! id "$RUN_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$RUN_USER" \
      || die "建不了系统用户 $RUN_USER"
  fi
  if getent group docker >/dev/null 2>&1; then
    usermod -aG docker "$RUN_USER"
  elif [ "$ROLE" = bot ] && [ -z "$DOCKER" ]; then
    say "提醒：这台机器还没装 Docker，修单执行器要用它隔离 AI 的工作区，装好后重启服务 $SERVICE"
  fi
  mkdir -p "$DATA_DIR/$ROLE"
  chown -R "$RUN_USER:" "$DATA_DIR"
fi
mkdir -p "$DATA_DIR/$ROLE"
# 身份和工作区只给执行器自己的用户
chmod 700 "$DATA_DIR" "$DATA_DIR/$ROLE"

ENV_FILE="$CONF_DIR/$ROLE.env"
umask 077
{
  echo "CC_RUNNER_SERVER=$SERVER"
  echo "CC_RUNNER_ENROLL_TOKEN=$TOKEN"
  echo "CC_RUNNER_DIR=$DATA_DIR/$ROLE"
  echo "CC_DATA_DIR=$DATA_DIR"
  [ -z "$CA_SHA" ] || echo "CC_RUNNER_CA_FILE=$CONF_DIR/server-ca.pem"
  [ -z "$PROXY" ] || echo "HTTPS_PROXY=$PROXY"
  [ -z "$NO_PROXY_LIST" ] || echo "NO_PROXY=$NO_PROXY_LIST"
  # launchd 给服务的 PATH 只有系统目录，Docker Desktop、OrbStack 的 docker 在 /usr/local/bin 或自己的目录：
  # 用装的人当时的 PATH（换了 Docker 重装一次）
  [ "$OS" != darwin ] || echo "PATH=$PATH"
} > "$ENV_FILE"
umask 022
if [ -n "$RUN_USER" ]; then
  chown "$RUN_USER:" "$ENV_FILE"
  [ -z "$CA_SHA" ] || chown "$RUN_USER:" "$CONF_DIR/server-ca.pem"
fi

if [ -n "$DOCKER" ]; then
  # 修单执行器要宿主机的 Docker；它连回云匠、连自己起的插件服务（端口只开在 127.0.0.1）都和装在宿主机上一样，
  # 所以用宿主机网络。容器里的执行器就是装在宿主机上的那个，SELinux 标签不再隔它（它本来就能用 Docker）
  if [ -n "$RUN_USER" ]; then UIDGID="$(id -u "$RUN_USER"):$(id -g "$RUN_USER")"; else UIDGID="$(id -u):$(id -g)"; fi
  SOCK=/var/run/docker.sock
  set -- --user "$UIDGID" -e "HOME=$DATA_DIR/$ROLE" -v "$DATA_DIR:$DATA_DIR"
  [ -z "$CA_SHA" ] || set -- "$@" -v "$CONF_DIR/server-ca.pem:$CONF_DIR/server-ca.pem:ro"
  if [ "$ROLE" = bot ]; then
    [ -S "$SOCK" ] || die "找不到 Docker 套接字 $SOCK"
    set -- "$@" -v "$SOCK:$SOCK" --group-add "$(stat -c %g "$SOCK")"
  fi
  docker rm -f "$SERVICE" >/dev/null 2>&1 || true
  docker run -d --name "$SERVICE" --restart unless-stopped --init --network host \
    --security-opt label=disable --env-file "$ENV_FILE" "$@" "$IMAGE" "$ROLE" >/dev/null \
    || die "执行器容器起不来"
  say "已起成容器 $SERVICE（$IMAGE），开机后跟着 Docker 自启。看日志：docker logs --tail 50 $SERVICE"
elif [ "$OS" = linux ]; then
  cat > "/etc/systemd/system/$SERVICE.service" <<UNIT
[Unit]
Description=CloudCraft runner ($ROLE)
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
EnvironmentFile=$ENV_FILE
ExecStart=$HOME_DIR/app/run $ROLE
Restart=always
RestartSec=5
# 3：服务端不认它了（解绑），再起也连不上
RestartPreventExitStatus=3

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable "$SERVICE" >/dev/null 2>&1
  # 重装时换了令牌、证书或代理：重启才用上新的
  systemctl restart "$SERVICE"
  say "已装成系统服务 $SERVICE，开机自启。看日志：journalctl -u $SERVICE -n 50"
else
  # env 文件一行一个「名=值」、值不加引号（systemd 和 docker --env-file 都这么读）；路径里有空格
  # （Application Support），所以逐行 export，不能 source。退出码 3 是服务端不认它了（解绑）：当成
  # 正常结束，launchd 只在异常退出时再起
  PLIST="$HOME/Library/LaunchAgents/com.cloudcraft.runner.$ROLE.plist"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.cloudcraft.runner.$ROLE</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>while IFS= read -r l || [ -n "\$l" ]; do case "\$l" in ''|'#'*) ;; *) export "\$l" ;; esac; done &lt; "$ENV_FILE"; "$HOME_DIR/app/run" $ROLE || [ \$? = 3 ]</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardErrorPath</key><string>$DATA_DIR/$ROLE.log</string>
  <key>StandardOutPath</key><string>$DATA_DIR/$ROLE.log</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)/com.cloudcraft.runner.$ROLE" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  say "已装成后台服务，登录后自启。看日志：tail -n 50 \"$DATA_DIR/$ROLE.log\""
fi
say "装好了，回到页面等这台机器上线"
