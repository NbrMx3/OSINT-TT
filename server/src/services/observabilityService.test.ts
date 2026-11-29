import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.API_PUBLIC_URL = "http://localhost:5000";
process.env.CLIENT_ORIGIN = "http://localhost:5173";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.REDIS_URL = "redis://localhost:6379/0";
process.env.JWT_SECRET = "test-secret-with-more-than-thirty-two-characters";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.METRICS_TOKEN = "test-metrics-token-with-at-least-32-characters";
process.env.LOG_LEVEL = "silent";
process.env.SENTRY_DSN = "";
process.env.SENTRY_TRACES_SAMPLE_RATE = "0";
process.env.ALERT_WEBHOOK_URL = "";
process.env.ALERT_ERROR_THRESHOLD = "10";
process.env.ALERT_COOLDOWN_MS = "300000";

test("protects Prometheus metrics and returns correlated request IDs", async () => {
  const express = (await import("express")).default;
  const { metricsHandler, requestObservability } = await import("./observabilityService");
  const app = express();
  app.use(requestObservability);
  app.get("/metrics", metricsHandler);
  app.use((_request, response) => response.sendStatus(404));
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const unauthenticated = await fetch(`${baseUrl}/metrics`, { headers: { "x-request-id": "observability-test" } });
    assert.equal(unauthenticated.status, 404);
    assert.equal(unauthenticated.headers.get("x-request-id"), "observability-test");

    const notFound = await fetch(`${baseUrl}/not-a-route`, { headers: { "x-request-id": "invalid request id" } });
    assert.equal(notFound.status, 404);
    const generatedRequestId = notFound.headers.get("x-request-id") ?? "";
    assert.match(generatedRequestId, /^[0-9a-f-]{36}$/i);

    const metrics = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: `Bearer ${process.env.METRICS_TOKEN}` },
    });
    assert.equal(metrics.status, 200);
    assert.match(metrics.headers.get("content-type") ?? "", /^text\/plain; version=0\.0\.4/);
    const body = await metrics.text();
    assert.match(body, /osint_x_http_requests_total\{method="GET",route="unmatched",status_code="404"\} 1/);
    assert.match(body, /osint_x_process_uptime_seconds/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
