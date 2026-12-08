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

module.exports = {
  query: (text, params) => pool.query(text, params),
  close: () => pool.end(),
};
