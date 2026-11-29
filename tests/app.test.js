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
