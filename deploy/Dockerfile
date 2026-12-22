# ANBI 镜像。构建目录是仓库根目录：
#   docker build -f deploy/Dockerfile -t <仓库>/anbi:<版本> .
# 基础镜像和 npm 源都能用构建参数换成自己的。变量说明见 deploy/env.example。
ARG NODE_IMAGE=node:24.13-slim

# ── 打包页面和服务端 ──
FROM ${NODE_IMAGE} AS build
ARG NPM_REGISTRY=https://registry.npmjs.org/
ENV npm_config_registry=${NPM_REGISTRY} npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
# 版本和 package.json 的 packageManager 一致
RUN npm install -g pnpm@10.33.3
WORKDIR /src
# 先只装依赖：代码改了、依赖没变时，这一层直接用缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/react/package.json packages/react/
COPY packages/ai/package.json packages/ai/
COPY packages/server/package.json packages/server/
COPY examples/sales-demo/package.json examples/sales-demo/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm typecheck && pnpm test && pnpm build

# ── 数据库驱动，只有生产模式用 ──
FROM ${NODE_IMAGE} AS driver
ARG NPM_REGISTRY=https://registry.npmjs.org/
ARG MYSQL2_VERSION=3.15.3
WORKDIR /app
RUN npm install --registry=${NPM_REGISTRY} --no-audit --no-fund --no-package-lock --ignore-scripts mysql2@${MYSQL2_VERSION}

# ── 运行：没有源码、没有构建工具，不用 root ──
FROM ${NODE_IMAGE}
ENV NODE_ENV=production ANBI_MODE=production PORT=8080 ANBI_COPY_DIR=/data TZ=Asia/Shanghai NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --from=driver /app/node_modules ./node_modules
COPY --from=build /src/examples/sales-demo/dist ./dist
COPY --from=build /src/examples/sales-demo/dist-server ./dist-server
# /data 放数据网关和平台字典的副本
RUN echo '{"type":"module"}' > package.json && mkdir /data && chown 10001 /data
USER 10001
EXPOSE 8080
# /health 只看进程活着没有，数据库断了不重启；要不要分流量看 /ready
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# 直接用 node 启动才收得到退出信号。退出最多要 35 秒，编排平台的等待时间要比它长
CMD ["node", "dist-server/main.js"]
