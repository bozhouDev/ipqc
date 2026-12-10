# syntax=docker/dockerfile:1
FROM node:22-alpine AS builder

WORKDIR /app
COPY package.json tsconfig.json ./
# 仅安装编译所需的生产依赖与 TypeScript/Node 类型（跳过 vitest 等测试链，规避 npm 10 arborist edgesOut 缺陷并加速构建）
RUN npm install --omit=dev --no-audit --no-fund \
  && npm install --no-save --no-audit --no-fund typescript@^5.9.3 @types/node@^22.15.0
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4100

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 engine \
  && chown -R engine:nodejs /app

USER engine

EXPOSE 4100

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
