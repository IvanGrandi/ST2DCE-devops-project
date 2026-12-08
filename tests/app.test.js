const request = require("supertest");
const app = require("../src/app");

describe("GET /", () => {
  it("responds with the app name", async () => {
    const res = await request(app).get("/");

    expect(res.statusCode).toBe(200);
    expect(res.body.name).toBe("items-api");
  });
});

describe("GET /health", () => {
  it("responds with 200 and OK", async () => {
    const res = await request(app).get("/health");

    expect(res.statusCode).toBe(200);
    expect(res.text).toBe("OK");
  });
});

describe("GET /ready", () => {
  const realDb = app.locals.db;
  afterEach(() => {
    app.locals.db = realDb;
  });

  it("creates the schema, then answers 200", async () => {
    const fakeDb = {
      ensureSchema: jest.fn().mockResolvedValue(),
      query: jest.fn().mockResolvedValue({ rows: [] }),
    };
    app.locals.db = fakeDb;

    const res = await request(app).get("/ready");

    expect(res.statusCode).toBe(200);
    expect(fakeDb.ensureSchema).toHaveBeenCalled();
  });

  it("answers 503 when the database is down", async () => {
    app.locals.db = {
      ensureSchema: jest.fn().mockRejectedValue(new Error("connection refused")),
      query: jest.fn(),
    };

    const res = await request(app).get("/ready");

    expect(res.statusCode).toBe(503);
  });
});

describe("GET /metrics", () => {
  it("exposes the request metrics", async () => {
    await request(app).get("/health");
    const res = await request(app).get("/metrics");

    expect(res.statusCode).toBe(200);
    expect(res.text).toContain("http_requests_total");
    expect(res.text).toContain("http_request_duration_seconds");
  });

  it("uses the route pattern as label, never the raw URL", async () => {
    await request(app).get("/does-not-exist-123");
    const res = await request(app).get("/metrics");

    expect(res.text).toContain('route="unmatched"');
    expect(res.text).not.toContain("does-not-exist-123");
  });
});

describe("GET /error", () => {
  it("answers 200 or 500", async () => {
    const res = await request(app).get("/error");

    expect([200, 500]).toContain(res.statusCode);
  });
});
