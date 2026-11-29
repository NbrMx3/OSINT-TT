import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../utils/appError";
import { authCookieName, authCookieOptions, verifyUserMfa } from "../services/authService";
import {
  authenticateScimToken,
  completeOidcSso,
  completeSamlSso,
  createProvisionedUser,
  createScimCredential,
  deleteIdentityProvider,
  disableScimCredential,
  getSamlMetadata,
  getScimStatus,
  getScimUser,
  listLoginProviders,
  listScimUsers,
  listTenantIdentityProviders,
  saveIdentityProvider,
  startSso,
  updateScimUser,
} from "../services/identityService";

const providerSchema = z.object({
  providerKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,49}$/),
  label: z.string().trim().min(2).max(100),
  protocol: z.enum(["oidc", "saml"]),
  enabled: z.boolean().default(true),
  issuer: z.string().max(500).optional(),
  clientId: z.string().max(500).optional(),
  clientSecret: z.string().min(1).max(2000).optional(),
  tenantId: z.string().max(100).optional(),
  entryPoint: z.string().max(2000).optional(),
  idpIssuer: z.string().max(1000).optional(),
  idpCert: z.string().max(10000).optional(),
}).strict();
const provisionSchema = z.object({ userName: z.string().trim().email().max(254), externalId: z.string().trim().min(1).max(255).optional(), active: z.boolean().optional(), name: z.object({ givenName: z.string().trim().max(100).optional(), familyName: z.string().trim().max(100).optional() }).optional(), displayName: z.string().trim().min(1).max(200).optional() });

const mfaCookieName = "osintx_sso_mfa";
const mfaCookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/api/auth/sso/mfa", maxAge: 5 * 60 * 1000 };

export async function loginProviders(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json({ providers: await listLoginProviders(String(request.params.tenantSlug)) }); } catch (error) { next(error); }
}

export async function beginSso(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.redirect(302, await startSso(String(request.params.tenantSlug), String(request.params.providerKey))); } catch (error) { next(error); }
}

export async function oidcCallback(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    if (typeof request.query.error === "string") throw new AppError(401, "Identity provider sign-in was cancelled or denied", "SSO_ACCESS_DENIED");
    const state = request.query.state;
    const code = request.query.code;
    if (typeof state !== "string" || typeof code !== "string") throw new AppError(400, "SSO callback is missing required parameters", "SSO_CALLBACK_INVALID");
    await finishSignIn(response, await completeOidcSso({ state, code }, metadata(request)));
  } catch (error) { next(error); }
}

export async function samlCallback(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const state = request.body?.RelayState;
    if (typeof state !== "string" || typeof request.body?.SAMLResponse !== "string") throw new AppError(400, "SAML callback is missing required parameters", "SAML_CALLBACK_INVALID");
    const body = Object.fromEntries(Object.entries(request.body as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    await finishSignIn(response, await completeSamlSso(String(request.params.providerId), state, body, metadata(request)));
  } catch (error) { next(error); }
}

export async function verifySsoMfa(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const challengeToken = request.cookies?.[mfaCookieName];
    if (typeof challengeToken !== "string") throw new AppError(401, "SSO MFA challenge is missing or expired", "MFA_CHALLENGE_INVALID");
    const code = z.string().trim().min(6).max(32).parse(request.body?.code);
    const result = await verifyUserMfa(challengeToken, code, metadata(request));
    response.clearCookie(mfaCookieName, mfaCookieOptions);
    response.cookie(authCookieName, result.token, { ...authCookieOptions, maxAge: 24 * 60 * 60 * 1000 });
    response.json({ user: result.user });
  } catch (error) { next(error); }
}

export async function listProviders(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json({ providers: await listTenantIdentityProviders(requireTenant(request)) }); } catch (error) { next(error); }
}

export async function upsertProvider(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const result = providerSchema.safeParse(request.body);
    if (!result.success) throw new AppError(400, result.error.issues.map((issue) => issue.message).join("; "), "VALIDATION_ERROR");
    response.status(200).json({ provider: await saveIdentityProvider(requireTenant(request), result.data) });
  } catch (error) { next(error); }
}

export async function removeProvider(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { await deleteIdentityProvider(requireTenant(request), String(request.params.providerKey)); response.status(204).send(); } catch (error) { next(error); }
}

export async function samlMetadata(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.type("application/xml").send(await getSamlMetadata(String(request.params.providerId))); } catch (error) { next(error); }
}

export async function scimStatus(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json(await getScimStatus(requireTenant(request))); } catch (error) { next(error); }
}

export async function rotateScimToken(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.setHeader("Cache-Control", "no-store"); response.status(201).json(await createScimCredential(requireTenant(request))); } catch (error) { next(error); }
}

export async function disableScim(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { await disableScimCredential(requireTenant(request)); response.status(204).send(); } catch (error) { next(error); }
}

export async function scimListUsers(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const tenantId = await authenticateScimToken(request.header("authorization"));
    const startIndex = boundedInt(request.query.startIndex, 1, 1_000_000);
    const count = boundedInt(request.query.count, 100, 500);
    let email: string | undefined;
    if (request.query.filter !== undefined) {
      if (typeof request.query.filter !== "string") throw new AppError(400, "Unsupported SCIM filter", "SCIM_FILTER_INVALID");
      const filter = /^userName\s+eq\s+"([^"]{1,254})"$/i.exec(request.query.filter);
      if (!filter) throw new AppError(400, "Only userName equality filters are supported", "SCIM_FILTER_INVALID");
      email = z.string().email().parse(filter[1]);
    }
    response.type("application/scim+json").json(await listScimUsers(tenantId, startIndex, count, email));
  } catch (error) { next(error); }
}

export async function scimGetUser(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const tenantId = await authenticateScimToken(request.header("authorization"));
    response.type("application/scim+json").json(await getScimUser(tenantId, String(request.params.userId)));
  } catch (error) { next(error); }
}

export async function scimCreateUser(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const tenantId = await authenticateScimToken(request.header("authorization"));
    const input = provisionSchema.safeParse(request.body);
    if (!input.success) throw new AppError(400, "SCIM user requires a valid userName email", "SCIM_USER_INVALID");
    const name = input.data.displayName ?? [input.data.name?.givenName, input.data.name?.familyName].filter(Boolean).join(" ");
    if (!name) throw new AppError(400, "SCIM user requires displayName or name attributes", "SCIM_USER_INVALID");
    const resource = await createProvisionedUser(tenantId, { email: input.data.userName, name, externalId: input.data.externalId ?? input.data.userName.toLowerCase(), active: input.data.active });
    response.type("application/scim+json").status(201).location(resource.meta.location).json(resource);
  } catch (error) { next(error); }
}

export async function scimPatchUser(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const tenantId = await authenticateScimToken(request.header("authorization"));
    const operations = z.object({ Operations: z.array(z.object({ op: z.string(), path: z.string().optional(), value: z.unknown() }).passthrough()).min(1).max(20) }).parse(request.body).Operations;
    const changes: { email?: string; name?: string; givenName?: string; familyName?: string; active?: boolean } = {};
    for (const operation of operations) {
      const op = operation.op.toLowerCase();
      const path = operation.path?.toLowerCase();
      if (!["add", "replace"].includes(op)) throw new AppError(400, "Only SCIM add and replace operations are supported", "SCIM_PATCH_INVALID");
      if (path === "active" && typeof operation.value === "boolean") changes.active = operation.value;
      else if ((path === "username" || path === "emails[type eq \"work\"].value") && typeof operation.value === "string") changes.email = z.string().email().parse(operation.value);
      else if (path === "displayname" && typeof operation.value === "string") changes.name = z.string().trim().min(1).max(200).parse(operation.value);
      else if (path === "name.givenname" && typeof operation.value === "string") changes.givenName = z.string().trim().max(100).parse(operation.value);
      else if (path === "name.familyname" && typeof operation.value === "string") changes.familyName = z.string().trim().max(100).parse(operation.value);
      else if (!path && operation.value && typeof operation.value === "object" && !Array.isArray(operation.value)) {
        const values = operation.value as Record<string, unknown>;
        if (typeof values.active === "boolean") changes.active = values.active;
        if (typeof values.userName === "string") changes.email = z.string().email().parse(values.userName);
        if (typeof values.displayName === "string") changes.name = z.string().trim().min(1).max(200).parse(values.displayName);
        if (values.name && typeof values.name === "object" && !Array.isArray(values.name)) {
          const names = values.name as Record<string, unknown>;
          if (typeof names.givenName === "string") changes.givenName = z.string().trim().max(100).parse(names.givenName);
          if (typeof names.familyName === "string") changes.familyName = z.string().trim().max(100).parse(names.familyName);
        }
      } else throw new AppError(400, "Unsupported SCIM patch path or value", "SCIM_PATCH_INVALID");
    }
    response.type("application/scim+json").json(await updateScimUser(tenantId, String(request.params.userId), changes));
  } catch (error) { next(error); }
}

export async function scimDeleteUser(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const tenantId = await authenticateScimToken(request.header("authorization"));
    await updateScimUser(tenantId, String(request.params.userId), { active: false });
    response.status(204).send();
  } catch (error) { next(error); }
}

async function finishSignIn(response: Response, result: Awaited<ReturnType<typeof completeOidcSso>>): Promise<void> {
  if ("mfaRequired" in result) {
    response.cookie(mfaCookieName, result.challengeToken, mfaCookieOptions);
    response.redirect(302, `${envClientOrigin()}/login?ssoMfa=1`);
    return;
  }
  response.cookie(authCookieName, result.token, { ...authCookieOptions, maxAge: 24 * 60 * 60 * 1000 });
  response.redirect(302, `${envClientOrigin()}/dashboard`);
}

function metadata(request: Request) {
  return { userAgent: request.get("user-agent") ?? undefined, ipAddress: request.ip };
}

function requireTenant(request: Request): string {
  if (!request.auth) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
  return request.auth.tenantId;
}

function boundedInt(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new AppError(400, "Invalid SCIM pagination parameter", "SCIM_PAGINATION_INVALID");
  return parsed;
}

function envClientOrigin(): string {
  return process.env.CLIENT_ORIGIN?.split(",")[0]?.trim() || "http://localhost:5173";
}
