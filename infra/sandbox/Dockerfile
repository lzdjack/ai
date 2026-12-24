# 代码与构建沙箱镜像（docs/06 §5.3、docs/07 §4）。
# 阶段 1（准备，联网）和阶段 2（执行，--network=none）用同一个镜像，保证依赖的原生二进制和运行平台一致。
FROM node:24.15.0-bookworm-slim

ARG PNPM_VERSION=12.23.0
ARG AST_GREP_VERSION=0.51.2
# AI 引擎（06 §5.4）：锁定版本，选发布满两周的版本
ARG PI_VERSION=1.5.2

# 定位工具：git（查 log / blame）、ripgrep、ast-grep（06 §5.3「容器里预装定位工具」）
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ripgrep ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g --no-fund --no-audit "pnpm@${PNPM_VERSION}" "@ast-grep/cli@${AST_GREP_VERSION}" \
 && npm cache clean --force

# Pi 单独一层，升级 Pi 不用重装上面的工具
RUN npm install -g --no-fund --no-audit --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}" \
 && npm cache clean --force

# 浏览器（电脑里用 06 §16.8；页面复现和试登录用 §16.21 第 14 条）：Playwright 的无头 Chromium，版本和执行器的 playwright-core 一致；执行器以
# 普通用户起它、经 CDP 连上
ARG PLAYWRIGHT_VERSION=1.65.0
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npx -y "playwright-core@${PLAYWRIGHT_VERSION}" install --with-deps chromium-headless-shell \
 && ln -s "$(find /opt/ms-playwright -name chrome-headless-shell -type f | head -1)" /usr/local/bin/chrome-headless-shell \
 && rm -rf /var/lib/apt/lists/* \
 && npm cache clean --force
ENV CC_BROWSER_EXECUTABLE=/usr/local/bin/chrome-headless-shell

# 页面复现的录屏在容器里编成 H.264（06 §16.21 第 15 条）；单独一层，不动上面装浏览器的那层
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# 非 root 运行；node 镜像自带 uid 1000 的 node 用户
USER node
ENV HOME=/home/node \
    CI=true \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS=false \
    PI_OFFLINE=1 \
    PI_SKIP_VERSION_CHECK=1 \
    PI_TELEMETRY=0
WORKDIR /work
