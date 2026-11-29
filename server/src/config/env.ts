import "dotenv/config";

const port = Number.parseInt(process.env.PORT ?? "5000", 10);

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be a valid number between 1 and 65535");
}

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error("REDIS_URL is required");
}

let parsedRedisUrl: URL;
try {
  parsedRedisUrl = new URL(redisUrl);
} catch {
  throw new Error("REDIS_URL must be a valid Redis or TLS-enabled Redis URL");
}

if (!["redis:", "rediss:"].includes(parsedRedisUrl.protocol) || !parsedRedisUrl.hostname || (parsedRedisUrl.pathname.length > 1 && !/^\/\d+$/.test(parsedRedisUrl.pathname))) {
  throw new Error("REDIS_URL must use redis:// or rediss:// and an optional numeric database path");
}
const jwtSecret = process.env.JWT_SECRET;

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters");
}

const bcryptRounds = Number.parseInt(process.env.BCRYPT_ROUNDS ?? "12", 10);

if (!Number.isInteger(bcryptRounds) || bcryptRounds < 10 || bcryptRounds > 15) {
  throw new Error("BCRYPT_ROUNDS must be an integer between 10 and 15");
}

const encryptionKey = process.env.ENCRYPTION_KEY;

if (!encryptionKey || !/^[a-f0-9]{64}$/i.test(encryptionKey)) {
  throw new Error("ENCRYPTION_KEY must be a 64-character hex key");
}

const clientOrigins = (process.env.CLIENT_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const configuredApiUrl = process.env.API_PUBLIC_URL ?? "http://localhost:5000";
const requestTimeoutMs = Number.parseInt(process.env.REQUEST_TIMEOUT_MS ?? "15000", 10);
const logLevel = process.env.LOG_LEVEL ?? "info";
const sentryDsn = process.env.SENTRY_DSN?.trim() || undefined;
const sentryTracesSampleRate = Number.parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE ?? "0.1");
const metricsToken = process.env.METRICS_TOKEN?.trim() || undefined;
const alertWebhookUrl = process.env.ALERT_WEBHOOK_URL?.trim() || undefined;
const alertErrorThreshold = Number.parseInt(process.env.ALERT_ERROR_THRESHOLD ?? "10", 10);
const alertCooldownMs = Number.parseInt(process.env.ALERT_COOLDOWN_MS ?? "300000", 10);

if (!clientOrigins.length || clientOrigins.some((origin) => !/^https?:\/\/[^/]+$/i.test(origin))) {
  throw new Error("CLIENT_ORIGIN must contain one or more comma-separated HTTP(S) origins");
}

let apiPublicUrl: URL;
try {
  apiPublicUrl = new URL(configuredApiUrl);
} catch {
  throw new Error("API_PUBLIC_URL must be a valid public HTTP(S) origin");
}

if (!["http:", "https:"].includes(apiPublicUrl.protocol) || apiPublicUrl.pathname !== "/" || apiPublicUrl.search || apiPublicUrl.hash || apiPublicUrl.username || apiPublicUrl.password) {
  throw new Error("API_PUBLIC_URL must be a public HTTP(S) origin without a path");
}

if (process.env.NODE_ENV === "production" && (apiPublicUrl.protocol !== "https:" || apiPublicUrl.hostname === "localhost" || apiPublicUrl.hostname.endsWith(".local"))) {
  throw new Error("API_PUBLIC_URL must use a public HTTPS origin in production");
}

if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1000 || requestTimeoutMs > 120000) {
  throw new Error("REQUEST_TIMEOUT_MS must be between 1000 and 120000");
}

if (!["fatal", "error", "warn", "info", "debug", "trace", "silent"].includes(logLevel)) {
  throw new Error("LOG_LEVEL must be fatal, error, warn, info, debug, trace, or silent");
}

if (!Number.isFinite(sentryTracesSampleRate) || sentryTracesSampleRate < 0 || sentryTracesSampleRate > 1) {
  throw new Error("SENTRY_TRACES_SAMPLE_RATE must be a number between 0 and 1");
}

if (sentryDsn) {
  let parsedSentryDsn: URL;
  try {
    parsedSentryDsn = new URL(sentryDsn);
  } catch {
    throw new Error("SENTRY_DSN must be a valid Sentry URL");
  }
  if (!["http:", "https:"].includes(parsedSentryDsn.protocol) || (process.env.NODE_ENV === "production" && parsedSentryDsn.protocol !== "https:")) {
    throw new Error("SENTRY_DSN must use HTTPS in production");
  }
}

if (metricsToken && metricsToken.length < 32) {
  throw new Error("METRICS_TOKEN must be at least 32 characters when configured");
}

if (alertWebhookUrl) {
  let parsedAlertWebhookUrl: URL;
  try {
    parsedAlertWebhookUrl = new URL(alertWebhookUrl);
  } catch {
    throw new Error("ALERT_WEBHOOK_URL must be a valid URL");
  }
  if (!["http:", "https:"].includes(parsedAlertWebhookUrl.protocol) || parsedAlertWebhookUrl.username || parsedAlertWebhookUrl.password || (process.env.NODE_ENV === "production" && parsedAlertWebhookUrl.protocol !== "https:")) {
    throw new Error("ALERT_WEBHOOK_URL must use HTTPS in production and must not contain credentials");
  }
}

if (!Number.isInteger(alertErrorThreshold) || alertErrorThreshold < 1 || alertErrorThreshold > 1000) {
  throw new Error("ALERT_ERROR_THRESHOLD must be an integer between 1 and 1000");
}

if (!Number.isInteger(alertCooldownMs) || alertCooldownMs < 30_000 || alertCooldownMs > 86_400_000) {
  throw new Error("ALERT_COOLDOWN_MS must be between 30000 and 86400000");
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port,
  clientOrigins,
  apiPublicUrl: apiPublicUrl.origin,
  databaseUrl,
  redisUrl,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "1d",
  bcryptRounds,
  encryptionKey,
  requestTimeoutMs,
  logLevel,
  sentryDsn,
  sentryTracesSampleRate,
  metricsToken,
  alertWebhookUrl,
  alertErrorThreshold,
  alertCooldownMs,
};
