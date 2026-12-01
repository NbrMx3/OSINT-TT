import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";
import * as Sentry from "@sentry/node";
import pino from "pino";
import { env } from "../config/env";

const requestContext = new AsyncLocalStorage<{ requestId: string }>();

export const logger = pino({
  level: env.logLevel,
  mixin() {
    const requestId = requestContext.getStore()?.requestId;
    const traceHeader = Sentry.getTraceData()["sentry-trace"];
    const traceId = traceHeader?.split("-")[0];
    return {
      ...(requestId ? { requestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
  },
  redact: {
    paths: [
      "authorization",
      "cookie",
      "set-cookie",
      "password",
      "token",
      "secret",
      "clientSecret",
      "accessToken",
      "refreshToken",
      "*.authorization",
      "*.cookie",
      "*.set-cookie",
      "*.password",
      "*.token",
      "*.secret",
    ],
    censor: "[REDACTED]",
  },
});

const durationBucketsSeconds = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
type HttpMetric = { method: string; route: string; count: number; durationSum: number; buckets: number[] };
type RequestCount = { method: string; route: string; statusCode: number; count: number };
const httpMetrics = new Map<string, HttpMetric>();
const requestCounts = new Map<string, RequestCount>();

export const requestObservability: RequestHandler = (request, response, next) => {
  const requestId = getRequestId(request.header("x-request-id"));
  const startedAt = process.hrtime.bigint();
  request.requestId = requestId;
  response.setHeader("x-request-id", requestId);

  requestContext.run({ requestId }, () => {
    response.once("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      const route = getRouteLabel(request);
      const statusCode = response.statusCode;
      const labels = { method: request.method, route };

      recordHttpMetrics(request.method, route, statusCode, durationMs / 1_000);

      const log = {
        method: request.method,
        route,
        statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
        ...(request.auth?.tenantId ? { tenantId: request.auth.tenantId } : {}),
        ...(request.adminAuth ? { actorType: "admin" } : {}),
      };
      if (statusCode >= 500) {
        logger.error(log, "HTTP request failed");
        reportServerError(request, statusCode);
      } else if (statusCode >= 400) {
        logger.warn(log, "HTTP request rejected");
      } else {
        logger.info(log, "HTTP request completed");
      }
    });

    next();
  });
};

export const metricsHandler: RequestHandler = (request, response) => {
  if (!env.metricsToken || !hasValidMetricsToken(request, env.metricsToken)) {
    response.sendStatus(404);
    return;
  }
  try {
    response.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    response.send(renderPrometheusMetrics());
  } catch (error) {
    logger.error({ err: error }, "Unable to render Prometheus metrics");
    response.sendStatus(500);
  }
};

const serverErrorTimestamps: number[] = [];
const lastAlertByType = new Map<string, number>();

function reportServerError(request: Request, statusCode: number): void {
  const now = Date.now();
  while (serverErrorTimestamps.length && serverErrorTimestamps[0] < now - 5 * 60_000) {
    serverErrorTimestamps.shift();
  }
  serverErrorTimestamps.push(now);
  if (serverErrorTimestamps.length < env.alertErrorThreshold) return;

  void sendAlert("http_5xx_burst", "API returned repeated server errors", {
    countInFiveMinutes: serverErrorTimestamps.length,
    threshold: env.alertErrorThreshold,
    requestId: request.requestId,
    statusCode,
  });
}

export async function sendAlert(alertType: string, message: string, context: Record<string, unknown> = {}): Promise<void> {
  const now = Date.now();
  if (now - (lastAlertByType.get(alertType) ?? 0) < env.alertCooldownMs) return;
  lastAlertByType.set(alertType, now);
  const alert = { alertType, message, service: "osint-x", environment: env.nodeEnv, timestamp: new Date().toISOString(), ...context };
  logger.error({ alert }, "Observability alert");
  if (!env.alertWebhookUrl) return;

  try {
    const response = await fetch(env.alertWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alert),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Alert webhook returned HTTP ${response.status}`);
  } catch (error) {
    logger.error({ err: error, alertType }, "Unable to deliver observability alert");
  }
}

export function captureException(error: unknown, request?: Request): void {
  if (!env.sentryDsn) return;
  Sentry.withScope((scope) => {
    if (request?.requestId) scope.setTag("request_id", request.requestId);
    if (request?.method) scope.setTag("http_method", request.method);
    if (request?.path) scope.setTag("http_route", getRouteLabel(request));
    if (request?.auth?.tenantId) scope.setTag("tenant_id", request.auth.tenantId);
    Sentry.captureException(error);
  });
}

export function getRequestId(value: string | undefined): string {
  return value && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value) ? value : crypto.randomUUID();
}

function hasValidMetricsToken(request: Request, expectedToken: string): boolean {
  const supplied = request.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!supplied) return false;
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expectedToken);
  return suppliedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

function getRouteLabel(request: Request): string {
  const routePath = request.route?.path;
  if (typeof routePath === "string") return `${request.baseUrl}${routePath}` || "/";
  if (Array.isArray(routePath)) return `${request.baseUrl}${routePath[0] ?? "/"}`;
  return request.path === "/metrics" ? "/metrics" : "unmatched";
}

function recordHttpMetrics(method: string, route: string, statusCode: number, durationSeconds: number): void {
  const key = JSON.stringify([method, route, statusCode]);
  let count = requestCounts.get(key);
  if (!count) {
    count = { method, route, statusCode, count: 0 };
    requestCounts.set(key, count);
  }
  count.count += 1;

  const metricKey = JSON.stringify([method, route]);
  let metric = httpMetrics.get(metricKey);
  if (!metric) {
    metric = { method, route, count: 0, durationSum: 0, buckets: Array<number>(durationBucketsSeconds.length).fill(0) };
    httpMetrics.set(metricKey, metric);
  }
  metric.count += 1;
  metric.durationSum += durationSeconds;
  const bucketIndex = durationBucketsSeconds.findIndex((bucket) => durationSeconds <= bucket);
  if (bucketIndex >= 0) metric.buckets[bucketIndex] += 1;
}

function renderPrometheusMetrics(): string {
  const lines = [
    "# HELP osint_x_http_requests_total Total HTTP requests handled by the API",
    "# TYPE osint_x_http_requests_total counter",
  ];
  for (const metric of requestCounts.values()) {
    lines.push(`osint_x_http_requests_total{${formatLabels({ method: metric.method, route: metric.route, status_code: String(metric.statusCode) })}} ${metric.count}`);
  }
  lines.push(
    "# HELP osint_x_http_request_duration_seconds HTTP request duration in seconds",
    "# TYPE osint_x_http_request_duration_seconds histogram",
  );
  for (const metric of httpMetrics.values()) {
    const labels = { method: metric.method, route: metric.route };
    let cumulativeCount = 0;
    for (let index = 0; index < durationBucketsSeconds.length; index += 1) {
      cumulativeCount += metric.buckets[index];
      lines.push(`osint_x_http_request_duration_seconds_bucket{${formatLabels({ ...labels, le: String(durationBucketsSeconds[index]) })}} ${cumulativeCount}`);
    }
    lines.push(`osint_x_http_request_duration_seconds_bucket{${formatLabels({ ...labels, le: "+Inf" })}} ${metric.count}`);
    lines.push(`osint_x_http_request_duration_seconds_sum{${formatLabels(labels)}} ${metric.durationSum}`);
    lines.push(`osint_x_http_request_duration_seconds_count{${formatLabels(labels)}} ${metric.count}`);
  }

  const memory = process.memoryUsage();
  lines.push(
    "# HELP osint_x_process_uptime_seconds Process uptime in seconds",
    "# TYPE osint_x_process_uptime_seconds gauge",
    `osint_x_process_uptime_seconds ${process.uptime()}`,
    "# HELP osint_x_process_resident_memory_bytes Resident memory size in bytes",
    "# TYPE osint_x_process_resident_memory_bytes gauge",
    `osint_x_process_resident_memory_bytes ${memory.rss}`,
    "# HELP osint_x_process_heap_used_bytes Process heap used in bytes",
    "# TYPE osint_x_process_heap_used_bytes gauge",
    `osint_x_process_heap_used_bytes ${memory.heapUsed}`,
    "",
  );
  return lines.join("\n");
}

function formatLabels(labels: Record<string, string>): string {
  return Object.entries(labels).map(([name, value]) => `${name}="${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`).join(",");
}
