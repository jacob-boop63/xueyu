# syntax=docker/dockerfile:1.7
# 学屿 API 多阶段构建：deps → build → runtime
# 构建上下文为仓库根目录（monorepo），见根目录 docker-compose.yml
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
RUN npx prisma generate --schema apps/api/prisma/schema.prisma \
 && npm run build --workspace @xueyu/api

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache openssl
COPY --from=build /app ./
WORKDIR /app/apps/api
EXPOSE 3000
# 启动前执行数据库迁移（幂等）；迁移失败容器直接退出，避免带着旧结构对外服务
CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx src/server.ts"]
