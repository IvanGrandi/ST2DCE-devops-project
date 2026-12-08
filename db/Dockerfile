# syntax=docker/dockerfile:1
FROM postgres:17.6-alpine3.22

# Scripts exécutés automatiquement au premier démarrage,
# uniquement quand le volume de données est vide.
COPY init/ /docker-entrypoint-initdb.d/

# Utilisateur "postgres" de l'image officielle (UID 70 sur Alpine).
USER postgres

EXPOSE 5432

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" || exit 1

# Pas de mot de passe ici : POSTGRES_USER, POSTGRES_PASSWORD et POSTGRES_DB
# sont fournis au lancement (fichier .env en local, Secret dans Kubernetes).
