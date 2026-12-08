# syntax=docker/dockerfile:1
FROM postgres:17.6-alpine3.22

# Run on first start only (empty data volume)
COPY init/ /docker-entrypoint-initdb.d/

USER postgres

EXPOSE 5432

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" || exit 1

# POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB come from .env (local) or a Secret (Kubernetes)
