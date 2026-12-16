# 单机部署的服务端运行环境（docs/06 §16.14「客户自部署：单机」，docs/07 §4.7）：只有 Node 和服务端要调的 Git，
# 代码不进镜像，由 compose.yaml 把部署目录只读挂进来，和 prod:up 迁移数据库用的是同一份代码。
# 部署机器连不上 Docker Hub 时，在别的机器上构建好再传过去：
#   docker buildx build --platform linux/amd64 -t cloudcraft/server-runtime:24.15.0 -f infra/deploy/server.Dockerfile --load infra/deploy
#   docker save cloudcraft/server-runtime:24.15.0 | ssh <部署机器> docker load
FROM node:24.15.0-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
