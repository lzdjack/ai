#!/bin/sh
# 云匠执行器安装脚本（01 §14.5「一行命令接入」；06 §16.14）。由「接入执行器」弹窗生成的命令调用：
#   curl -fsSL <地址>/runner/install.sh | sudo sh -s -- <令牌> --server <地址> --role bot|release
#        [--ca-sha256 <证书指纹>] [--proxy <代理地址>] [--no-proxy <不走代理的地址>] [--docker]
# Linux 装成 systemd 服务（开机自启，安装要 root；服务以专用用户 cloudcraft-runner 运行，在 docker 组里）；
# 修单执行器（--role bot）在 Linux（含 Windows WSL）上会按机器自动装 AI 同事电脑的强隔离运行环境：
# 有 /dev/kvm 装 Kata Containers（microVM），没有装 gVisor（runsc），核对官方校验和并登记进 Docker；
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

# AI 同事电脑隔离运行环境（06 §16.8 AC8c、§16.14；07 §4.8、AC8b）：固定版本与官方校验和
KATA_VERSION="4.4.0"
KATA_SHIM="/opt/kata/runtime-rs/bin/containerd-shim-kata-v2"
KATA_SHA256_AMD64="ccbc0cbc591089d0c57012b78da64b23ef43e0bac0f869dc7bfebe8588c33986"
KATA_SHA256_ARM64="9dd4407d4b756858fe9ce33322a605f5a932743839a8ec47108e8513dcc3aaa3"

GVISOR_VERSION="20261130.0"
GVISOR_SHA512_X86_64_ZSTD="8550a08e09926743e0973073ee0b15d2af3fb32e749dbf4b892c7cd76bdd9d5f57c43faffb602bd8e663c5c4004505c1e11281790fbbbe3fa00b5f34e4604aaf"
GVISOR_SHA512_X86_64_BZ2="8f8f9763dc3dc7df0962ad1cd694d06542154f9b56bfc5d385d94efb698a55e5bef9835841840f173725c3a8f029c33d786f6902225dbd05edeb5984fa2c2a55"
GVISOR_SHA512_AARCH64_ZSTD="bf540b950619dfc9fff9941914314c2cf892914c0b871eb7281314fcb8c4690156f50d4c3fa7a317c82842049dec0374a0d5d3cbd2fb649e2254f9761e0ce4ca"
GVISOR_SHA512_AARCH64_BZ2="a4b84d18a5908a9aecf9fc4267d0832d8232a7cb199bd0b29a71c7f08aace9935a2fc98f543b29ac1479524a59a2837ba5e1716d2cf81cf1d0714cb83d07c617"

docker_has_runtime() {
  docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q "\"$1\":"
}

verify_hash() {
  _vh_algo="$1"; _vh_file="$2"; _vh_want="$3"
  if command -v "${_vh_algo}sum" >/dev/null 2>&1; then
    _vh_got="$("${_vh_algo}sum" "$_vh_file" | awk '{print $1}')"
  elif command -v openssl >/dev/null 2>&1; then
    _vh_got="$(openssl dgst "-$_vh_algo" "$_vh_file" | awk '{print $NF}')"
  else
    return 1
  fi
  [ "$(printf '%s' "$_vh_got" | tr 'A-F' 'a-f')" = "$_vh_want" ]
}

ensure_zstd() {
  if command -v zstd >/dev/null 2>&1; then return 0; fi
  say "安装解压工具 zstd..."
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq zstd >/dev/null 2>&1 || true
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q zstd >/dev/null 2>&1 || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q zstd >/dev/null 2>&1 || true
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache -q zstd >/dev/null 2>&1 || true
  elif command -v zypper >/dev/null 2>&1; then
    zypper --non-interactive install -y zstd >/dev/null 2>&1 || true
  fi
  command -v zstd >/dev/null 2>&1
}

# 下载隔离安装包：优先从云匠服务端 /runner/bundle/ 取（断外网部署把官方包放进 runner-bundles 即可），404 再走官方源
fetch_isolation_archive() {
  _fa_mirror="$1"; _fa_upstream="$2"; _fa_dest="$3"
  # shellcheck disable=SC2086
  _fa_code="$(curl -sSL $CURL_CA -o "$_fa_dest" -w '%{http_code}' "$SERVER/runner/bundle/$_fa_mirror" 2>/dev/null || true)"
  if [ "$_fa_code" = 200 ]; then
    say "已从服务端取得 $_fa_mirror"
    return 0
  fi
  rm -f "$_fa_dest"
  say "下载 $_fa_upstream"
  curl -fSL -o "$_fa_dest" "$_fa_upstream"
}

# 安全把运行时写入 /etc/docker/daemon.json（首次修改自动备份为 daemon.json.before-cloudcraft，保留原有配置）
register_docker_runtime() {
  _rd_name="$1"; _rd_key="$2"; _rd_val="$3"
  _rd_file="/etc/docker/daemon.json"
  mkdir -p /etc/docker
  if [ -f "$_rd_file" ] && [ ! -f "$_rd_file.before-cloudcraft" ]; then
    cp -p "$_rd_file" "$_rd_file.before-cloudcraft"
  fi
  _rd_tmp="$_rd_file.cloudcraft.tmp"
  rm -f "$_rd_tmp"
  _rd_node=""
  if [ -x "$HOME_DIR/app/tools/node/bin/node" ]; then
    _rd_node="$HOME_DIR/app/tools/node/bin/node"
  elif command -v node >/dev/null 2>&1; then
    _rd_node="$(command -v node)"
  fi
  if [ -n "$_rd_node" ]; then
    "$_rd_node" -e '
      const fs = require("fs");
      const [f, tmp, name, key, val] = process.argv.slice(1);
      const raw = fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : "";
      const d = raw ? JSON.parse(raw) : {};
      if (!d || typeof d !== "object" || Array.isArray(d)) process.exit(1);
      if (!d.runtimes || typeof d.runtimes !== "object" || Array.isArray(d.runtimes)) d.runtimes = {};
      d.runtimes[name] = { [key]: val };
      fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + "\n", { mode: 0o644 });
    ' "$_rd_file" "$_rd_tmp" "$_rd_name" "$_rd_key" "$_rd_val" || { rm -f "$_rd_tmp"; return 1; }
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, os, sys
f, tmp, name, key, val = sys.argv[1:6]
raw = open(f).read().strip() if os.path.exists(f) else ""
d = json.loads(raw) if raw else {}
if not isinstance(d, dict): raise SystemExit(1)
rt = d.get("runtimes")
if not isinstance(rt, dict): rt = {}
rt[name] = {key: val}
d["runtimes"] = rt
with open(tmp, "w") as out: json.dump(d, out, indent=2); out.write("\n")
' "$_rd_file" "$_rd_tmp" "$_rd_name" "$_rd_key" "$_rd_val" || { rm -f "$_rd_tmp"; return 1; }
  elif command -v jq >/dev/null 2>&1; then
    if [ -s "$_rd_file" ]; then
      jq --arg n "$_rd_name" --arg k "$_rd_key" --arg v "$_rd_val" \
        '.runtimes = ((.runtimes // {}) + {($n): {($k): $v}})' "$_rd_file" > "$_rd_tmp" || { rm -f "$_rd_tmp"; return 1; }
    else
      jq -n --arg n "$_rd_name" --arg k "$_rd_key" --arg v "$_rd_val" \
        '{runtimes: {($n): {($k): $v}}}' > "$_rd_tmp" || { rm -f "$_rd_tmp"; return 1; }
    fi
  elif [ ! -s "$_rd_file" ]; then
    printf '{\n  "runtimes": {\n    "%s": {\n      "%s": "%s"\n    }\n  }\n}\n' \
      "$_rd_name" "$_rd_key" "$_rd_val" > "$_rd_tmp"
  else
    return 1
  fi
  chmod 644 "$_rd_tmp"
  mv "$_rd_tmp" "$_rd_file"
}

restart_docker() {
  say "重启 Docker 使隔离运行时生效..."
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active docker >/dev/null 2>&1; then
    systemctl restart docker || return 1
  elif command -v service >/dev/null 2>&1; then
    service docker restart || return 1
  else
    return 1
  fi
  _dw=0
  while [ "$_dw" -lt 30 ]; do
    if docker info >/dev/null 2>&1; then return 0; fi
    sleep 1
    _dw=$((_dw + 1))
  done
  return 1
}

ISOLATION_RESULT=""
setup_computer_isolation() {
  [ "$OS" = linux ] && [ "$ROLE" = bot ] || return 0
  if ! command -v docker >/dev/null 2>&1; then
    return 0
  fi
  if ! docker info >/dev/null 2>&1; then
    ISOLATION_RESULT="提醒：Docker 尚未启动，暂未自动安装隔离运行环境；启动 Docker 后重跑本安装命令即可"
    return 0
  fi

  _has_kvm=0
  [ -c /dev/kvm ] && _has_kvm=1

  if [ "$_has_kvm" = 1 ] && docker_has_runtime kata; then
    ISOLATION_RESULT="这台机器的电脑用 microVM 隔离（已登记 Kata）"
    return 0
  fi
  if [ "$_has_kvm" = 0 ] && docker_has_runtime runsc; then
    ISOLATION_RESULT="这台机器的电脑用 gVisor 隔离（已登记 gVisor）"
    return 0
  fi

  if [ "$(id -u)" != 0 ]; then
    if docker_has_runtime runsc; then
      ISOLATION_RESULT="这台机器的电脑用 gVisor 隔离（已登记 gVisor）"
    else
      ISOLATION_RESULT="提醒：未以 sudo 运行，无法自动安装隔离运行环境（Kata / gVisor）；要托管 AI 同事电脑请用 sudo 重跑安装命令"
    fi
    return 0
  fi

  if [ "$_has_kvm" = 1 ]; then
    say "检测到 /dev/kvm，安装 Kata Containers $KATA_VERSION（microVM 隔离）..."
    if [ "$ARCH" = x64 ]; then
      _k_arch="amd64"; _k_sha="$KATA_SHA256_AMD64"
    else
      _k_arch="arm64"; _k_sha="$KATA_SHA256_ARM64"
    fi
    _k_file="kata-static-${KATA_VERSION}-${_k_arch}.tar.zst"
    _k_url="https://github.com/kata-containers/kata-containers/releases/download/${KATA_VERSION}/${_k_file}"
    if ! ensure_zstd; then
      _iso_warn="缺少解压工具 zstd，未能安装 Kata"
    else
      _k_tmp="$(mktemp)"
      if ! fetch_isolation_archive "$_k_file" "$_k_url" "$_k_tmp"; then
        rm -f "$_k_tmp"
        _iso_warn="下载 $_k_file 失败（请检查网络或代理，也可把该包放到服务端 runner-bundles 目录）"
      else
        if ! verify_hash sha256 "$_k_tmp" "$_k_sha"; then
          rm -f "$_k_tmp"
          die "Kata 安装包 SHA-256 校验未通过（$_k_file），已中止安装"
        fi
        if ! (zstd -dc "$_k_tmp" | tar -xof - -C /) || [ ! -x "$KATA_SHIM" ]; then
          rm -f "$_k_tmp"
          _iso_warn="解压 Kata 安装包失败"
        else
          rm -f "$_k_tmp"
          if command -v restorecon >/dev/null 2>&1; then
            restorecon -RF /opt/kata >/dev/null 2>&1 || true
          fi
          if ! register_docker_runtime kata runtimeType "$KATA_SHIM"; then
            _iso_warn="写入 /etc/docker/daemon.json 失败（请检查该文件是否是合法 JSON）"
          elif ! restart_docker; then
            _iso_warn="重启 Docker 失败，请手动重启 Docker 后确认 kata 运行时已生效"
          elif docker_has_runtime kata; then
            ISOLATION_RESULT="这台机器的电脑用 microVM 隔离（Kata $KATA_VERSION）"
            return 0
          else
            _iso_warn="重启 Docker 后未检测到 kata 运行时"
          fi
        fi
      fi
    fi
    if docker_has_runtime runsc; then
      ISOLATION_RESULT="提醒：$_iso_warn；这台机器的电脑暂用 gVisor 隔离"
    else
      ISOLATION_RESULT="提醒：$_iso_warn；修单照常可用，AI 同事电脑暂不可用，解决后重跑本安装命令即可"
    fi
    return 0
  fi

  say "未检测到 /dev/kvm，安装 gVisor $GVISOR_VERSION（runsc 隔离）..."
  if [ "$ARCH" = x64 ]; then _g_arch="x86_64"; else _g_arch="aarch64"; fi
  _g_ext=""
  if command -v zstd >/dev/null 2>&1; then
    _g_ext="tar.zstd"
  elif command -v bzip2 >/dev/null 2>&1; then
    _g_ext="tar.bz2"
  elif ensure_zstd; then
    _g_ext="tar.zstd"
  fi
  if [ -z "$_g_ext" ]; then
    _iso_warn="缺少解压工具 zstd 或 bzip2，未能安装 gVisor"
  else
    case "${_g_arch}:${_g_ext}" in
      x86_64:tar.zstd) _g_sha="$GVISOR_SHA512_X86_64_ZSTD" ;;
      x86_64:tar.bz2) _g_sha="$GVISOR_SHA512_X86_64_BZ2" ;;
      aarch64:tar.zstd) _g_sha="$GVISOR_SHA512_AARCH64_ZSTD" ;;
      aarch64:tar.bz2) _g_sha="$GVISOR_SHA512_AARCH64_BZ2" ;;
    esac
    _g_mirror="gvisor-${GVISOR_VERSION}-${_g_arch}.${_g_ext}"
    _g_url="https://storage.googleapis.com/gvisor/releases/release/${GVISOR_VERSION}/${_g_arch}/gvisor.${_g_ext}"
    _g_tmp="$(mktemp)"
    if ! fetch_isolation_archive "$_g_mirror" "$_g_url" "$_g_tmp"; then
      rm -f "$_g_tmp"
      _iso_warn="下载 gVisor 安装包失败（请检查网络或代理，也可把 $_g_mirror 放到服务端 runner-bundles 目录）"
    else
      if ! verify_hash sha512 "$_g_tmp" "$_g_sha"; then
        rm -f "$_g_tmp"
        die "gVisor 安装包 SHA-512 校验未通过（$_g_mirror），已中止安装"
      fi
      mkdir -p /usr/local/bin
      _g_ok=0
      if [ "$_g_ext" = "tar.zstd" ]; then
        zstd -dc "$_g_tmp" | tar -xof - -C /usr/local/bin && _g_ok=1 || true
      else
        bzip2 -dc "$_g_tmp" | tar -xof - -C /usr/local/bin && _g_ok=1 || true
      fi
      rm -f "$_g_tmp"
      if [ "$_g_ok" != 1 ] || [ ! -f /usr/local/bin/runsc ]; then
        _iso_warn="解压 gVisor 安装包失败"
      else
        chmod 755 /usr/local/bin/runsc
        [ ! -f /usr/local/bin/containerd-shim-runsc-v1 ] || chmod 755 /usr/local/bin/containerd-shim-runsc-v1
        if command -v restorecon >/dev/null 2>&1; then
          restorecon -RF /usr/local/bin/runsc /usr/local/bin/containerd-shim-runsc-v1 /usr/local/bin/gvisor-bin >/dev/null 2>&1 || true
        fi
        if ! register_docker_runtime runsc path /usr/local/bin/runsc; then
          _iso_warn="写入 /etc/docker/daemon.json 失败（请检查该文件是否是合法 JSON）"
        elif ! restart_docker; then
          _iso_warn="重启 Docker 失败，请手动重启 Docker 后确认 runsc 运行时已生效"
        elif docker_has_runtime runsc; then
          ISOLATION_RESULT="这台机器的电脑用 gVisor 隔离（gVisor $GVISOR_VERSION）"
          return 0
        else
          _iso_warn="重启 Docker 后未检测到 runsc 运行时"
        fi
      fi
    fi
  fi
  ISOLATION_RESULT="提醒：$_iso_warn；修单照常可用，AI 同事电脑暂不可用，解决后重跑本安装命令即可"
}

# 在拉起执行器之前装好并登记隔离运行环境，使执行器首次心跳即可上报可用隔离级别（默认运行时 auto）
setup_computer_isolation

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
  if [ "$ROLE" = bot ]; then
    # 在这台电脑上让 AI 读哪些文件夹里的日志（06 §16.23.1 第 8 条）：以执行器自己的用户跑，读不读得到当场就知道
    mkdir -p /usr/local/bin
    cat > /usr/local/bin/cloudcraft-runner <<CMD
#!/bin/sh
# 云匠执行器在这台电脑上的命令：sudo cloudcraft-runner logs allow <文件夹> | logs list | logs remove <文件夹>
set -eu
[ "\$(id -u)" = 0 ] || { echo "要用 sudo 运行" >&2; exit 1; }
while IFS= read -r l || [ -n "\$l" ]; do case "\$l" in ''|'#'*) ;; *) export "\$l" ;; esac; done < "$ENV_FILE"
cd /
exec runuser -u $RUN_USER -- "$HOME_DIR/app/run" "\$@"
CMD
    chmod 755 /usr/local/bin/cloudcraft-runner
  fi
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
[ -z "$ISOLATION_RESULT" ] || say "$ISOLATION_RESULT"
say "装好了，回到页面等这台机器上线"
