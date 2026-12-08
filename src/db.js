const { Pool } = require("pg");
const log = require("./logger");

// Connection settings come from PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE
const pool = new Pool({
  max: Number(process.env.PG_POOL_MAX) || 10,
  connectionTimeoutMillis: 2000,
  idleTimeoutMillis: 30000,
});

// Log idle client errors instead of crashing the process
pool.on("error", (err) => {
  log.error("idle database client error", { error: err.message });
});

// The app owns its schema, so compose, prod and PR namespaces all get the table.
const SCHEMA_SQL = `
  SELECT pg_advisory_xact_lock(4242);
  CREATE TABLE IF NOT EXISTS items (
    id         SERIAL PRIMARY KEY,
    name       TEXT        NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`;

let schemaReady = false;

async function ensureSchema() {
  if (schemaReady) return;
  await pool.query(SCHEMA_SQL);
  schemaReady = true;
  log.info("database schema ready");
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  ensureSchema,
  close: () => pool.end(),
};
