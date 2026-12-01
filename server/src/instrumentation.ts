import * as Sentry from "@sentry/node";
import { env } from "./config/env";

if (env.sentryDsn) {
  Sentry.init({
    dsn: env.sentryDsn,
    environment: env.nodeEnv,
    tracesSampleRate: env.sentryTracesSampleRate,
    beforeSend(event) {
      if (event.request) {
        if (event.request.url) event.request.url = redactUrl(event.request.url);
        delete event.request.headers;
        delete event.request.cookies;
        delete event.request.data;
        delete event.request.query_string;
      }
      return event;
    },
    beforeSendSpan(span) {
      span.name = span.name.replace(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S.+$/i, "$1 request");
      for (const key of Object.keys(span.attributes)) {
        if (/url|uri|http\.target|http\.request\.header|http\.request\.body|http\.query/i.test(key)) {
          delete span.attributes[key];
        }
      }
      return span;
    },
  });
}

export async function shutdownInstrumentation(): Promise<void> {
  if (env.sentryDsn) await Sentry.close(2_000);
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.origin;
  } catch {
    return "[redacted-url]";
  }
}
