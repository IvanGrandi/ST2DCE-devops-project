const { Pool } = require("pg");
const log = require("./logger");

// Les paramètres de connexion sont lus automatiquement par "pg" dans les
// variables d'environnement PGHOST, PGPORT, PGUSER, PGPASSWORD et PGDATABASE.
// Le pool ne se connecte qu'à la première requête : charger ce module
// (par exemple dans les tests) n'ouvre aucune connexion.
const pool = new Pool({
  max: Number(process.env.PG_POOL_MAX) || 10,
  connectionTimeoutMillis: 2000,
  idleTimeoutMillis: 30000,
});

// Une connexion inactive qui tombe (base redémarrée, coupure réseau) ne doit
// pas faire planter le processus : on la journalise, le pool en ouvrira une autre.
pool.on("error", (err) => {
  log.error("idle database client error", { error: err.message });
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  close: () => pool.end(),
};
