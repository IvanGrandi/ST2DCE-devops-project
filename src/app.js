const express = require("express");
const client = require("prom-client");
const db = require("./db");
const log = require("./logger");

const app = express();

// Replaced by a fake in tests
app.locals.db = db;

app.use(express.json({ limit: "10kb" }));

// ---------- Prometheus metrics ----------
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

// ---------- Request logging and metrics ----------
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
const MAX_ID = 2147483647; // SERIAL (int4) max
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

// ---------- Technical routes ----------
app.get("/", (req, res) => {
  res.status(200).json({ name: "items-api", status: "running" });
});

// Liveness: does not check the database, so pods are not restarted when only the database is down
app.get("/health", (req, res) => {
  res.status(200).send("OK");
});

// Readiness: receive traffic only if the database responds and the table exists.
// Done here, not at startup, because the probe retries until Postgres is up.
app.get("/ready", async (req, res) => {
  try {
    await req.app.locals.db.ensureSchema();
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
      "SELECT id, name, created_at, updated_at FROM items WHERE id = $1",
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

// ---------- Demo routes for latency and error alerts ----------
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

// ---------- 404 and errors ----------
app.use((req, res) => {
  res.status(404).json({ error: "not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // Client errors (e.g. invalid JSON) keep their 4xx status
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
