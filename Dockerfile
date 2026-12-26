# syntax=docker/dockerfile:1
FROM node:22-alpine AS base

FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json pnpm-lock.yaml* ./
RUN corepack enable && pnpm i --frozen-lockfile

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_BASE_URL=https://ipqc.cc
ARG NEXT_PUBLIC_HOME_ENTRY_TRIAL=off
ARG NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL=off
ARG NEXT_PUBLIC_UMAMI_URL
ARG NEXT_PUBLIC_UMAMI_WEBSITE_ID
ARG NEXT_PUBLIC_UMAMI_SCRIPT_URL
ARG GIT_COMMIT_SHA

ENV NEXT_TELEMETRY_DISABLED=1

RUN mkdir -p public && corepack enable && DOCKER_BUILD=true pnpm build

FROM base AS runner
WORKDIR /app
RUN apk add --no-cache unzip

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
RUN mkdir -p .next data && chown -R nextjs:nodejs .next data

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/scripts/build-datasets.mjs ./scripts/build-datasets.mjs
COPY --from=builder /app/scripts/lib/reference-db.mjs /app/scripts/lib/iplocate.mjs /app/scripts/lib/REFERENCE-LICENSES.txt ./scripts/lib/
COPY --from=builder /app/scripts/own-library/avastel-1d-lib.mjs ./scripts/own-library/avastel-1d-lib.mjs

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/version').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
