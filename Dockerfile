# syntax=docker/dockerfile:1

# ---------- Étape 1 : dépendances de production ----------
FROM node:24.11.1-alpine3.22 AS deps
WORKDIR /app
# On copie d'abord les manifestes seuls : tant qu'ils ne changent pas,
# Docker réutilise le cache et ne refait pas le npm ci.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---------- Étape 2 : image finale ----------
FROM node:24.11.1-alpine3.22 AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# Les fichiers restent la propriété de root : l'application peut les lire
# mais pas les modifier.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

# Utilisateur "node" (créé par l'image officielle), donné par son UID numérique
# pour que Kubernetes puisse vérifier runAsNonRoot.
USER 1000:1000

EXPOSE 3000

# Utilisé par Docker et docker compose (Kubernetes utilisera ses propres probes).
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
