FROM node:22-alpine AS build

WORKDIR /app
COPY package.json package-lock.json ./
COPY services/alert-api/package.json services/alert-api/package.json
COPY apps/dashboard/package.json apps/dashboard/package.json
COPY apps/user-web/package.json apps/user-web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
COPY services/alert-api/package.json services/alert-api/package.json
COPY apps/dashboard/package.json apps/dashboard/package.json
COPY apps/user-web/package.json apps/user-web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --omit=dev --workspaces=false

COPY --from=build --chown=node:node /app/dist ./dist
RUN mkdir -p /app/dist/server/data /app/dist/download/videos \
    && chown -R node:node /app/dist/server/data /app/dist/download/videos
RUN mkdir -p /var/data && chown node:node /var/data

VOLUME ["/var/data"]

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/server.js"]
