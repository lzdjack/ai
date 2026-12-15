# 执行器镜像（07 RC1-b；06 §16.14）：pnpm runner:pack -- --image 在 Linux 安装包旁边构建，上下文里的 app/ 就是安装包。
# 由 install.sh --docker 下载、docker load 后运行：数据目录按宿主机上的同一路径挂进来，修单执行器经挂进来的
# Docker 套接字在宿主机上起隔离容器（挂载路径要和宿主机一致）；以宿主机上的普通用户运行，不用 root。
FROM debian:bookworm-slim

# 修单执行器起隔离容器用的 docker 命令行（静态编译，只要命令行，不带守护进程）
COPY --from=docker:27.5.1-cli /usr/local/bin/docker /usr/local/bin/docker

# 系统证书库：执行器除了 Node 自带的根证书，也认系统里的（runner/network.ts）；libcurl：安装包里的 Git 走
# HTTPS 时用系统的（GitHub Desktop 的便携版 Git 不自带）
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libcurl4 \
 && rm -rf /var/lib/apt/lists/*

# 安装包自带 Node、pnpm、Git 和 ripgrep，系统里不用再装
COPY app/ /opt/cloudcraft-runner/

ENTRYPOINT ["/opt/cloudcraft-runner/run"]
CMD ["bot"]
