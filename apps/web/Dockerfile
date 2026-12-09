# Hitaba web (Next.js) — kendi sunucumuzda (Hetzner) çalıştırmak için. Depo kökünden derlenir:
#   docker build -f apps/web/Dockerfile -t hitaba-web .
FROM node:22-slim AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @hitaba/web --workspace @hitaba/shared --include-workspace-root

COPY packages/shared packages/shared
COPY apps/web apps/web
# NEXT_PUBLIC_* değerleri derleme anında tarayıcı koduna gömülür.
ARG NEXT_PUBLIC_API_URL=https://hitaba-api.onrender.com
ARG API_INTERNAL_URL=https://hitaba-api.onrender.com
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL API_INTERNAL_URL=$API_INTERNAL_URL
RUN npm run build -w @hitaba/shared && cd apps/web && npx next build
# next.config.ts çalışma anında TypeScript ister; geliştirme bağımlılıkları bu yüzden silinmez.

FROM node:22-slim
WORKDIR /repo
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN useradd --create-home --uid 10001 hitaba
COPY --from=build --chown=hitaba /repo/node_modules node_modules
COPY --from=build --chown=hitaba /repo/packages/shared/package.json packages/shared/package.json
COPY --from=build --chown=hitaba /repo/packages/shared/dist packages/shared/dist
COPY --from=build --chown=hitaba /repo/apps/web apps/web
USER hitaba
WORKDIR /repo/apps/web
EXPOSE 3000
CMD ["npx", "next", "start", "-p", "3000", "-H", "0.0.0.0"]
