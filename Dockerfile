# syntax=docker/dockerfile:1

# Pinned for reproducible builds: bump it when Trivy reports a fixed CVE
FROM node:22.24.0-alpine3.25 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22.24.0-alpine3.25 AS runtime
# Patch OS packages and drop npm, which is not needed at runtime
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# Files stay owned by root: the app can read them but not modify them
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

# Numeric UID of the "node" user, so Kubernetes can check runAsNonRoot
USER 1000:1000

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
