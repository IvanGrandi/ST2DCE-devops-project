docker compose up --build -d
docker compose ps                     # api et db doivent être "healthy"
curl localhost:3000/health            # → OK
curl localhost:3000/ready             # → READY (la base répond)
curl localhost:3000/items             # → liste des items en JSON
curl -X POST localhost:3000/items -H "Content-Type: application/json" -d '{"name":"stylo"}'
curl localhost:3000/metrics           # → métriques Prometheus

docker compose logs -f api            # suivre les logs JSON de l'API
docker compose exec db psql -U items -d items   # console SQL de la base
docker compose up --build -d          # reconstruire après une modification du code
docker compose down                   # arrêter (les données sont conservées)
docker compose down -v                # arrêter ET effacer la base

npm ci
npx eslint .
npm test                              # n'a pas besoin de la base
