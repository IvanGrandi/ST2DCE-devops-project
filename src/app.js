const express = require("express");
const client = require("prom-client");
const db = require("./db");
const log = require("./logger");

const app = express();

// Accès à la base. Les tests peuvent le remplacer par un faux objet
// { query: async () => ({ rows: [...] }) } sans avoir besoin de PostgreSQL.
app.locals.db = db;

app.use(express.json({ limit: "10kb" }));

// ---------- Métriques Prometheus ----------
client.collectDefaultMetrics();

const httpRequests = new client.Counter({
  name: "http_requests_total",
  help: "Total HTTP requests",
  labelNames: ["method", "route", "status"],
});

const httpDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "Request latency in seconds",
  labelNames: ["method", "route"],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2],
});

function routeLabel(req) {
  return req.route ? req.baseUrl + req.route.path : "unmatched";
}

// ---------- Log + métriques pour chaque requête ----------
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    const route = routeLabel(req);
    httpRequests.inc({ method: req.method, route, status: res.statusCode });
    httpDuration.observe({ method: req.method, route }, seconds);
    const fields = {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Math.round(seconds * 1000),
    };
    if (res.statusCode >= 500) {
      log.error("request completed", fields);
    } else {
      log.info("request completed", fields);
    }
  });
  next();
});

// ---------- Validation ----------
const MAX_ID = 2147483647; // limite d'une colonne SERIAL (int4)
const MAX_NAME_LENGTH = 100;

function parseId(raw) {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return id >= 1 && id <= MAX_ID ? id : null;
}

function parseName(body) {
  const name = body && body.name;
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) return null;
  return trimmed;
}

// ---------- Routes techniques ----------
app.get("/", (req, res) => {
  res.status(200).json({ name: "items-api", status: "running" });
});

// Liveness : le processus répond. Ne dépend volontairement pas de la base,
// pour que Kubernetes ne redémarre pas les pods quand seule la base est en panne.
app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Readiness : le pod peut recevoir du trafic seulement si la base répond.
app.get("/ready", async (req, res) => {
  try {
    await req.app.locals.db.query("SELECT 1");
    res.status(200).send("READY");
  } catch (err) {
    log.warn("readiness check failed", { error: err.message });
    res.status(503).send("NOT READY");
  }
});

app.get("/metrics", async (req, res) => {
  res.set("Content-Type", client.register.contentType);
  res.end(await client.register.metrics());
});

// ---------- API REST /items ----------
app.get("/items", async (req, res, next) => {
  try {
    const result = await req.app.locals.db.query(
      "SELECT id, name, created_at FROM items ORDER BY id",
    );
    res.status(200).json(result.rows);
  } catch (err) {
    next(err);
  }
});

app.get("/items/:id", async (req, res, next) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ error: "id must be a positive integer" });
  }
  try {
    const result = await req.app.locals.db.query(
      "SELECT id, name, created_at FROM items WHERE id = $1",
      [id],
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "item not found" });
    }
    res.status(200).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

app.post("/items", async (req, res, next) => {
  const name = parseName(req.body);
  if (name === null) {
    return res.status(400).json({
      error: `name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`,
    });
  }
  try {
    const result = await req.app.locals.db.query(
      "INSERT INTO items (name) VALUES ($1) RETURNING id, name, created_at",
      [name],
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

app.delete("/items/:id", async (req, res, next) => {
  const id = parseId(req.params.id);
  if (id === null) {
    return res.status(400).json({ error: "id must be a positive integer" });
  }
  try {
    const result = await req.app.locals.db.query(
      "DELETE FROM items WHERE id = $1",
      [id],
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "item not found" });
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ---------- Routes de démonstration (pour les alertes latence / erreurs) ----------
app.get("/slow", (req, res) => {
  const delay = Math.random() * 2000;
  setTimeout(() => {
    res.status(200).send(`Slow response after ${Math.round(delay)} ms`);
  }, delay);
});

app.get("/error", (req, res) => {
  if (Math.random() < 0.3) {
    res.status(500).send("Internal Server Error");
  } else {
    res.status(200).send("OK");
  }
});

// ---------- 404 et erreurs ----------
app.use((req, res) => {
  res.status(404).json({ error: "not found" });
});

// Express reconnaît un gestionnaire d'erreurs à ses 4 paramètres : "next" doit rester.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // Les erreurs client (ex. JSON invalide envoyé à POST /items) gardent leur code 4xx.
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    log.error("unhandled error", {
      error: err.message,
      stack: err.stack,
      path: req.path,
    });
    return res.status(500).json({ error: "internal server error" });
  }
  res.status(status).json({ error: err.message });
});

module.exports = app;
