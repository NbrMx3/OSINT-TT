# OSINT-X

Phase 1 establishes the full-stack foundation for a professional open source intelligence platform.

## Stack

- `client/`: React, TypeScript, Vite, Tailwind CSS, shadcn-style UI primitives, Axios, React Router, TanStack Query, Lucide React, Recharts
- `server/`: Node.js, Express, TypeScript, Prisma ORM, PostgreSQL, JWT, bcrypt, Zod, CORS, dotenv, Helmet, express-rate-limit

## Requirements

- Node.js 20 or newer
- npm 10 or newer

## Install

From the project root:

```powershell
cd client
npm install

cd ..\server
npm install
```

The server reads `PORT`, `CLIENT_ORIGIN`, `API_PUBLIC_URL`, `DATABASE_URL`, and `REDIS_URL` from `server/.env`. Copy `server/.env.example` to `server/.env`, then replace the placeholder `DATABASE_URL` with your Neon connection string and run a Redis-compatible service for `REDIS_URL`. Never commit `server/.env`.

`CLIENT_ORIGIN` accepts a comma-separated allowlist of exact browser origins. `API_PUBLIC_URL` must be the API's public origin and is used to build SSO callback and SAML metadata URLs; production requires HTTPS. `REQUEST_TIMEOUT_MS` bounds incoming requests (1-120 seconds). Tenant retention settings are managed through the governance API. In production, use HTTPS origins, a high-entropy `JWT_SECRET`, a random 64-character hexadecimal `ENCRYPTION_KEY`, and `NODE_ENV=production`.

The API uses a pooled `pg` client with TLS and verifies the PostgreSQL connection during startup. `GET /api/health` also performs a live `SELECT 1` check and reports `database: "connected"` when Neon is available.

Observability writes structured JSON logs to stdout with request and trace correlation, request-duration and error-rate metrics, and redaction for common secret fields. Metrics are exposed at `GET /metrics` only when `METRICS_TOKEN` is configured, and require `Authorization: Bearer <token>`; use a random token of at least 32 characters and keep the endpoint private to your scraper. Configure `SENTRY_DSN` to enable Sentry error tracking and distributed tracing; `SENTRY_TRACES_SAMPLE_RATE` controls trace sampling from 0 to 1. Sentry events and spans strip request headers, cookies, bodies, query strings, and full URL attributes. Configure `ALERT_WEBHOOK_URL` to receive JSON alerts for repeated API 5xx responses and investigation worker failures. The 5xx alert threshold defaults to 10 errors in five minutes; `ALERT_ERROR_THRESHOLD` and `ALERT_COOLDOWN_MS` tune the threshold and per-alert cooldown. Production Sentry and alert URLs must use HTTPS. No request bodies, query strings, cookies, or authorization headers are included in request logs.

Phase 3 adds Prisma migrations and seeded roles, httpOnly-cookie authentication, tenant-scoped persistence, password reset flow, profile management, role authorization, and AES-256-GCM encryption for stored API configurations. Use `npm run db:generate`, `npm run db:migrate`, and `npm run db:seed` from `server/` when provisioning a new environment.

The system administrator console is independent from analyst accounts. Apply migrations, set `ADMIN_EMAIL`, `ADMIN_NAME`, and a strong `ADMIN_PASSWORD` in `server/.env`, then run `npm run db:seed` to create or update the separate administrator account. Administrators sign in at `/admin/login`; the console at `/admin/dashboard` can review users, tenants, investigations, and paginated cross-tenant activity logs. Admin sessions use a separate httpOnly cookie and authentication path from user sessions.

Security settings now support TOTP authenticator MFA and one-time recovery codes for both users and administrators. Users manage MFA and active sessions from `/profile`; administrators use `/admin/security`. Passwords require at least 12 characters with uppercase, lowercase, numeric, and special characters. MFA secrets are encrypted with `ENCRYPTION_KEY`, recovery codes are stored as hashes, and sessions can be individually revoked or force-logged-out.

Enterprise identity supports tenant-configured Google and Microsoft OIDC, generic OIDC, SAML 2.0, and SCIM 2.0 user provisioning. Identity-provider settings are managed through the authenticated tenant API (`GET/PUT/DELETE /api/identity/providers`) by a user with `MANAGE_USERS`; secrets are encrypted at rest and never returned. OIDC setup accepts `protocol: "oidc"` with `providerKey`, `label`, `clientId`, `clientSecret`, and, for custom providers, `issuer`; Microsoft additionally requires the Entra directory `tenantId`. Google uses the standard Google issuer. SAML setup accepts `protocol: "saml"` with `providerKey`, `label`, `entryPoint`, `idpIssuer`, and the IdP signing `idpCert`. The provider response includes the SAML metadata URL and ACS callback URL. Set the exact API callback/metadata URLs in the IdP console. Users must already belong to the tenant (normally provisioned through SCIM or an invitation); email-domain auto-enrollment is intentionally not enabled. Existing MFA remains required after federated authentication.

The login screen discovers configured SSO providers by workspace slug. SCIM 2.0 endpoints are rooted at `/api/identity/scim/v2`; tenant managers generate or rotate a SCIM bearer token with `POST /api/identity/scim/rotate`, and the raw token is shown only in that response. Configure the IdP to use `/api/identity/scim/v2` and send the token as `Authorization: Bearer ...`; users are created with the least-privileged analyst role, and deactivation revokes their sessions. `GET /api/identity/scim` shows credential status without revealing the token, and `DELETE /api/identity/scim` disables it. Apply the enterprise identity migration with `npm run db:migrate:deploy` during deployment.

Workspace RBAC is permission-based: `VIEW_WORKSPACE`, `COLLECT_INTELLIGENCE`, `EXPORT_REPORTS`, `DELETE_DATA`, `MANAGE_USERS`, and `MANAGE_SYSTEM` are seeded for the four tenant roles. Users with `MANAGE_USERS` can invite or revoke tenant invitations at `/users`; invitees accept a seven-day link at `/invite/:token`. After applying migrations, rerun `npm run db:seed` so existing roles receive their permission mappings.

Phase 4 adds tenant-scoped investigation CRUD, target and module selection, persisted lifecycle status, asynchronous job progress with retry/cancel handling, analyst notes, audit history, saved execution summaries, and explicit empty results until real intelligence modules write findings. Investigation jobs use Redis and BullMQ with a separate worker process, up to three exponential-backoff attempts, queue-wide rate limiting, delayed scheduling, and a dead-letter queue. Start or schedule an investigation with `POST /api/investigations/:id/start` and an optional `{ "delaySeconds": 3600 }` body (maximum 30 days). Failed terminal jobs are retained in the dead-letter queue and can be listed by tenant administrators with `GET /api/investigations/dead-letters`; retry an investigation through its existing retry endpoint. Run the API and worker separately in development (`npm run dev` and `npm run build && npm run worker` from `server/`). Configure `REDIS_URL` for both services in production. Investigation endpoints are under `/api/investigations`.

Tenant data governance is managed by users with `MANAGE_SYSTEM` through `/api/governance`: `GET/PATCH /policy` configures data and audit retention days, report exports, and PII masking; `GET/POST /legal-holds` lists and creates tenant-wide or investigation-specific legal holds; `DELETE /legal-holds/:id` releases a hold. Daily retention cleanup deletes expired unheld investigation data and audit logs, while legal holds protect their case data and a tenant-wide hold suspends cleanup. Report/PDF/JSON/CSV generation and downloads respect the export switch; PII masking is enabled by default for report content and downloads. `DELETE /api/governance/tenant` permanently deletes the current tenant after the caller confirms its exact slug; deletion is blocked while any legal hold is active. Audit retention can remove old rows from the global integrity chain; chain verification validates retained entries and links across contiguous retained ranges.

Phase 5 adds the tenant-scoped Domain Intelligence Engine. `POST /api/domain/intelligence` validates a public domain and collects RDAP registration data, DNS records (A, AAAA, MX, TXT, NS, CNAME, and DNSSEC), certificate-transparency records from crt.sh, public website metadata, associated IP addresses, and reputation from configured VirusTotal credentials. Results and available-source evidence are persisted in PostgreSQL through Prisma. `GET /api/domain/history` lists saved collections and `GET /api/domain/results/:id` retrieves a result. Every collector has a timeout and source reference; unavailable records are returned as unavailable and are never fabricated.

Phase 6 adds tenant-scoped IPv4 and IPv6 intelligence. `POST /api/ip/intelligence`, `GET /api/ip/history`, and `GET /api/ip/results/:id` collect local address classification, public RDAP and geolocation, reverse DNS, associated domains, and configured AbuseIPDB, VirusTotal, and Shodan intelligence. Provider credentials are tenant-scoped and encrypted at rest; they are never sent to the browser or stored in results. Private and reserved targets are classified locally and are not sent to external providers. Shodan lookups use its passive host database and never request a scan. IP geolocation is an estimate about a network address and does not identify or locate a person.

Phase 7 adds separate tenant-scoped Email and Username Intelligence modules at `/email` and `/username`. Their API endpoints are `POST /api/email/intelligence`, `GET /api/email/history`, `GET /api/email/results/:id`, `POST /api/username/intelligence`, `GET /api/username/history`, and `GET /api/username/results/:id`. Email collection checks MX, SPF, DMARC and common DKIM selectors through the configured system DNS resolver, and reads registration details via RDAP. SPF is inspected but not recursively evaluated. Authorized breach checks are opt-in per request and require encrypted Have I Been Pwned credentials; the email page discloses when the address is sent to HIBP. Public code references use a user-initiated Grep.app link. OSINT-X does not automate or scrape Grep.app, consistent with its [Terms of Service](https://grep.app/terms). Results contain source status, collection timestamps and saved evidence; no breach or profile results are fabricated.

Username collection uses GitHub's public users API and may show similar GitHub search candidates when no exact profile exists. Reddit lookup is disabled until current written approval and an authorized Reddit application are configured; store its `clientId`, `clientSecret`, and registered `userAgent` in encrypted provider settings. Set the non-secret `REDDIT_DATA_API_APPROVED=true` only after confirming current approval and terms-compliant use. Use Reddit only in accordance with its current [Developer Terms](https://redditinc.com/policies/developer-terms) and [Data API Terms](https://redditinc.com/policies/data-api-terms). Confidence is a handle-match assessment, not proof that profiles across platforms belong to the same person. No password discovery, account access, or private scraping is performed.

Phase 9 adds the tenant-scoped Threat Intelligence Engine at `/threat`. `POST /api/threat/intelligence`, `GET /api/threat/history`, and `GET /api/threat/results/:id` accept IP addresses, domains, HTTP(S) URLs, and MD5/SHA-1/SHA-256 file hashes. The engine normalizes provider responses from VirusTotal, AbuseIPDB, AlienVault OTX, Shodan, and URLhaus, persists historical results and source evidence, and reports provider verdicts separately from the OSINT-X aggregate classification. Provider credentials are read from encrypted tenant API configurations using the matching provider name and an `apiKey` property. URLhaus is queried without credentials for supported URLs and hashes. Unsupported indicator/provider combinations and unavailable providers are explicitly marked; no threat result is fabricated. Requests have bounded timeouts, retries for transient failures, response-size limits, and route rate limits.

Phase 10 adds the tenant-scoped Intelligence Correlation and Graph Engine at `/graph`. `POST /api/graph/correlate` normalizes stored domain, IP, email, username, website, social, and threat results into deduplicated entities and confidence-scored relationships. `GET /api/graph` returns graph entities, relationship attribution, confidence factors, and supporting evidence; entities and relationships can also be added directly. Graph layouts can be saved through `/api/graph/layouts`. The React Flow workspace supports zoom, pan, drag layout, minimap, search, entity-type filtering, node selection, relationship detail, correlation execution, layout saving, and JSON export. Relationship confidence combines source reliability, evidence quality, corroboration, and freshness. Shared IPs, names, handles, or other identifiers remain investigative leads and never automatically establish common ownership or identity.

Phase 11 adds reporting and analytics. `POST /api/reports` generates a branded PDF from real tenant-scoped investigation records, findings, collection results, graph relationships, evidence, and analyst notes. Reports can be listed and filtered through `GET /api/reports`, downloaded as PDF through `/api/reports/:id/pdf`, exported as JSON or CSV through `/api/reports/:id/export?format=json|csv`, viewed through `/api/reports/:id`, and deleted through `DELETE /api/reports/:id`. The Reports workspace supports generation, search, status filtering, downloads, structured exports, and confirmation-gated deletion. `GET /api/dashboard` now returns database-backed investigation statistics, trends, findings by category, source status, threat distribution, analyst activity, and completion rates. Reports distinguish recorded observations, source attribution, confidence, limitations, and conclusions; unsupported conclusions are not presented as facts.

Phase 12 tracks tenant-scoped provider reliability and source quality. Every completed domain, IP, email, username, website, social, and threat collection records attempted and successful provider observations; source references include reliability, freshness, heuristic confidence, and matching-claim corroboration where the collected data supports it. Reliability is a smoothed success rate, freshness decays with a seven-day half-life, and corroboration requires overlapping normalized claims from distinct sources. `GET /api/system-health` exposes per-tenant aggregates in the System Health dashboard. Scores do not prove truth, attribution, or identity. Apply the `20261201120000_provider_reliability` Prisma migration before deploying this version.

Phase 13 adds Timeline Analysis at `/timeline` and `GET /api/timeline`. The tenant-scoped timeline visualizes investigation activity, evidence capture, findings, domain snapshots and detected registrar/expiration/nameserver/address changes, repeated IP observations, account lookups, and dated public social activity references. Filter by event type, time range, and search text; events link back to their investigation and public source where available. Timeline dates represent the recorded collection or activity time, except public account references, which use their published timestamp when present. Domain changes are only reported when consecutive stored snapshots contain different values; no missing historical values are inferred.

Phase 14 extends Graph Analysis with tenant-scoped entity resolution for domains, emails, usernames, websites, IP addresses, and organizations. Type-aware normalization deduplicates exact identifiers across collection results, including URL/domain variants, case differences, handle prefixes, and equivalent IPv6 notation. Explicit aliases are preserved in entity metadata; duplicate normalized records and shared-alias candidates include confidence and a human-readable rationale. Exact normalized identifiers are resolved deterministically, while alias candidates remain review-only and are never merged automatically. Person records are not automatically deduplicated by name alone. Public profile organization claims and network registration organizations are represented as attributed relationships with confidence factors and caveats, not proof of identity, employment, or ownership.

Phase 15 adds graph path finding, relationship type/confidence/evidence filters, confidence overlays, and tenant-scoped immutable graph snapshots. `GET /api/graph/path` returns the shortest path between two tenant-owned entities, with configurable relationship types, minimum confidence, evidence requirement, and hop limit. `POST /api/graph/snapshots`, `GET /api/graph/snapshots`, and `GET /api/graph/snapshots/:id` capture, list, and load graph snapshots. Apply the `20261201140000_graph_snapshots` Prisma migration before deploying this version.

Store provider credentials using the authenticated `POST /api/configurations` endpoint (requires `MANAGE_SYSTEM`). The request body is `{ "name": "VirusTotal", "provider": "VirusTotal", "config": { "apiKey": "..." } }`; supported provider names and fields are VirusTotal, AbuseIPDB, Shodan, AlienVault OTX, Have I Been Pwned, and YouTube with `apiKey`; GitHub with optional `apiKey`; and Reddit with `clientId`, `clientSecret`, and `userAgent`. Configuration payloads are encrypted at rest with AES-256-GCM using `ENCRYPTION_KEY`, never included in list responses, and scoped to the current tenant. Use `GET /api/configurations` to list metadata and `DELETE /api/configurations/:id` to remove a configuration; rotate by creating a replacement and deleting the old entry. Re-enter existing provider credentials through this endpoint before removing their old environment settings. Keep `ENCRYPTION_KEY` in your deployment's protected secret store and back it up securely because losing it makes stored provider credentials unreadable. Public API availability and permitted use can change, so use current provider documentation for [Have I Been Pwned](https://haveibeenpwned.com/API/v3), [GitHub REST](https://docs.github.com/en/rest/users/users), and [Reddit's API](https://www.reddit.com/dev/api/).

## Production deployment

Build the API with `npm run build` in `server/`, apply migrations with `npm run db:migrate:deploy`, and start it with `npm start`. Run `npm run worker` as a separate background service using the same database and Redis credentials; the Render blueprint defines both the API and worker, and requires a protected `REDIS_URL` on each. `GET /api/health` checks both PostgreSQL and Redis. Set `DATABASE_URL` to the Neon pooled connection string and configure the production `CLIENT_ORIGIN` to the Vercel deployment origin. Build the client with `npm run build` in `client/` and set `VITE_API_URL` only when the API is hosted on a different origin; same-origin deployments use the Vite `/api` proxy during development.

## Development

Run each service in its own terminal:

```powershell
cd client
npm run dev
```

The frontend is available at `http://localhost:5173` and proxies `/api` requests to the backend.

```powershell
cd server
npm run dev
```

The API is available at `http://localhost:5000`; the health check is `GET /api/health` and the typed dashboard contract is `GET /api/dashboard`.

## Verification

```powershell
cd client
npm run build

cd ..\server
npm run build
```

The frontend dashboard calls `/api/health` through the Vite proxy and displays API readiness. Domain and IP Intelligence pages are available at `/domain` and `/ip` after authentication.
