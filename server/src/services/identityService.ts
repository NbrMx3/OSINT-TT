import crypto from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { SAML, ValidateInResponseTo, type CacheItem, type CacheProvider, type Profile } from "@node-saml/node-saml";
import { Prisma, RoleName } from "@prisma/client";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { AppError } from "../utils/appError";
import { decryptSecret, encryptSecret } from "../utils/secretCrypto";
import { authenticateFederatedUser } from "./authService";

const transactionLifetimeMs = 10 * 60 * 1000;
const publicProviderSelect = { id: true, tenantId: true, providerKey: true, label: true, protocol: true, enabled: true, configEncrypted: true } as const;
const samlCacheProviders = new Map<string, CacheProvider>();

export type IdentityProviderInput = {
  providerKey: string;
  label: string;
  protocol: "oidc" | "saml";
  enabled: boolean;
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  entryPoint?: string;
  idpIssuer?: string;
  idpCert?: string;
};

type OidcConfig = { issuer: string; clientId: string; clientSecret: string };
type SamlConfig = { entryPoint: string; idpIssuer: string; idpCert: string };
type ProviderConfig = OidcConfig | SamlConfig;

export async function listLoginProviders(tenantSlug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug }, select: { id: true } });
  if (!tenant) throw new AppError(404, "Workspace not found", "TENANT_NOT_FOUND");
  const providers = await prisma.identityProvider.findMany({
    where: { tenantId: tenant.id, enabled: true },
    select: { providerKey: true, label: true, protocol: true },
    orderBy: { createdAt: "asc" },
  });
  return providers;
}

export async function listTenantIdentityProviders(tenantId: string) {
  const providers = await prisma.identityProvider.findMany({ where: { tenantId }, select: publicProviderSelect, orderBy: { createdAt: "asc" } });
  return providers.map(({ configEncrypted, ...provider }) => ({
    ...provider,
    callbackUri: provider.protocol === "saml"
      ? `${env.apiPublicUrl}/api/identity/sso/saml/${provider.id}/callback`
      : `${env.apiPublicUrl}/api/identity/sso/callback`,
    ...(provider.protocol === "saml" ? { metadataUri: `${env.apiPublicUrl}/api/identity/saml/provider/${provider.id}/metadata` } : {}),
  }));
}

export async function saveIdentityProvider(tenantId: string, input: IdentityProviderInput) {
  const config = buildConfig(input);
  return prisma.identityProvider.upsert({
    where: { tenantId_providerKey: { tenantId, providerKey: input.providerKey } },
    create: { tenantId, providerKey: input.providerKey, label: input.label.trim(), protocol: input.protocol, enabled: input.enabled, configEncrypted: encryptSecret(JSON.stringify(config)) },
    update: { label: input.label.trim(), protocol: input.protocol, enabled: input.enabled, configEncrypted: encryptSecret(JSON.stringify(config)) },
    select: { id: true, providerKey: true, label: true, protocol: true, enabled: true, updatedAt: true },
  });
}

export async function deleteIdentityProvider(tenantId: string, providerKey: string): Promise<void> {
  const deleted = await prisma.identityProvider.deleteMany({ where: { tenantId, providerKey } });
  if (!deleted.count) throw new AppError(404, "Identity provider not found", "IDENTITY_PROVIDER_NOT_FOUND");
}

export async function getSamlMetadata(providerId: string): Promise<string> {
  const provider = await prisma.identityProvider.findFirst({ where: { id: providerId, enabled: true, protocol: "saml" }, select: publicProviderSelect });
  if (!provider) throw new AppError(404, "Enabled SAML identity provider not found", "IDENTITY_PROVIDER_NOT_FOUND");
  const config = decryptConfig<SamlConfig>(provider.configEncrypted);
  return makeSamlClient(provider, config).generateServiceProviderMetadata(null, null);
}

export async function startSso(tenantSlug: string, providerKey: string): Promise<string> {
  const provider = await getProvider(tenantSlug, providerKey);
  const state = crypto.randomBytes(32).toString("base64url");
  const nonce = provider.protocol === "oidc" ? crypto.randomBytes(32).toString("base64url") : null;
  const verifier = provider.protocol === "oidc" ? crypto.randomBytes(32).toString("base64url") : null;
  await prisma.ssoTransaction.create({
    data: {
      providerId: provider.id,
      stateHash: hashToken(state),
      nonce,
      codeVerifierEncrypted: verifier ? encryptSecret(verifier) : null,
      expiresAt: new Date(Date.now() + transactionLifetimeMs),
    },
  });
  const config = decryptConfig<ProviderConfig>(provider.configEncrypted);
  if (provider.protocol === "saml") return makeSamlClient(provider, config as SamlConfig).getAuthorizeUrlAsync(state, {});
  const oidc = await discoverOidc(config as OidcConfig);
  const authorizationUrl = new URL(oidc.authorization_endpoint);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("client_id", (config as OidcConfig).clientId);
  authorizationUrl.searchParams.set("redirect_uri", `${env.apiPublicUrl}/api/identity/sso/callback`);
  authorizationUrl.searchParams.set("scope", "openid email profile");
  authorizationUrl.searchParams.set("state", state);
  authorizationUrl.searchParams.set("nonce", nonce!);
  authorizationUrl.searchParams.set("code_challenge", crypto.createHash("sha256").update(verifier!).digest("base64url"));
  authorizationUrl.searchParams.set("code_challenge_method", "S256");
  return authorizationUrl.toString();
}

export async function completeOidcSso(input: { state: string; code: string }, metadata: { userAgent?: string; ipAddress?: string }) {
  const transaction = await consumeSsoTransaction(input.state, "oidc");
  if (!transaction.nonce || !transaction.codeVerifierEncrypted) throw new AppError(400, "SSO transaction is invalid", "SSO_TRANSACTION_INVALID");
  const provider = transaction.provider;
  const config = decryptConfig<OidcConfig>(provider.configEncrypted);
  const oidc = await discoverOidc(config);
  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(oidc.token_endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: `${env.apiPublicUrl}/api/identity/sso/callback`,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code_verifier: decryptSecret(transaction.codeVerifierEncrypted),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(502, "Unable to exchange the OIDC authorization code", "OIDC_TOKEN_EXCHANGE_FAILED");
  }
  if (!tokenResponse.ok) throw new AppError(401, "Identity provider rejected the authorization code", "SSO_CODE_REJECTED");
  const tokenBody = await tokenResponse.json() as { id_token?: unknown };
  if (typeof tokenBody.id_token !== "string") throw new AppError(401, "Identity provider did not return an ID token", "SSO_TOKEN_MISSING");
  const keySet = createRemoteJWKSet(new URL(oidc.jwks_uri), {
    timeoutDuration: 10_000,
    [customFetch]: (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
  });
  let payload;
  try {
    ({ payload } = await jwtVerify(tokenBody.id_token, keySet, { issuer: config.issuer, audience: config.clientId, algorithms: ["RS256"] }));
  } catch {
    throw new AppError(401, "Identity provider ID token is invalid", "SSO_ID_TOKEN_INVALID");
  }
  if (payload.nonce !== transaction.nonce) throw new AppError(401, "Identity provider nonce did not match", "SSO_NONCE_INVALID");
  const email = typeof payload.email === "string" ? payload.email : typeof payload.preferred_username === "string" && provider.providerKey === "microsoft" ? payload.preferred_username : null;
  const verified = payload.email_verified === true || provider.providerKey === "microsoft" && typeof payload.tid === "string";
  if (!email || !verified) throw new AppError(401, "Identity provider did not provide a verified email address", "SSO_EMAIL_UNVERIFIED");
  if (provider.providerKey === "microsoft") {
    const tenantId = (config.issuer.split("/").at(-2) ?? "").toLowerCase();
    if (typeof payload.tid !== "string" || payload.tid.toLowerCase() !== tenantId) throw new AppError(401, "Microsoft tenant claim did not match", "SSO_TENANT_MISMATCH");
  }
  return authenticateFederatedUser(email, provider.tenantId, metadata);
}

export async function completeSamlSso(providerId: string, state: string, body: Record<string, string>, metadata: { userAgent?: string; ipAddress?: string }) {
  const transaction = await consumeSsoTransaction(state, "saml");
  if (transaction.provider.id !== providerId) throw new AppError(401, "SAML response was sent to the wrong identity provider", "SAML_PROVIDER_MISMATCH");
  const config = decryptConfig<SamlConfig>(transaction.provider.configEncrypted);
  let profile: Profile | null;
  try {
    ({ profile } = await makeSamlClient(transaction.provider, config).validatePostResponseAsync(body));
  } catch {
    throw new AppError(401, "SAML response could not be validated", "SAML_RESPONSE_INVALID");
  }
  if (!profile) throw new AppError(401, "SAML response did not contain a user profile", "SAML_PROFILE_MISSING");
  const email = profile.email ?? profile.mail ?? profile.nameID;
  if (!email || !email.includes("@")) throw new AppError(401, "SAML identity did not include an email address", "SSO_EMAIL_MISSING");
  return authenticateFederatedUser(email, transaction.provider.tenantId, metadata);
}

export async function createScimCredential(tenantId: string) {
  const token = `scim_${crypto.randomBytes(32).toString("base64url")}`;
  const tokenPrefix = token.slice(0, 12);
  await prisma.scimCredential.upsert({
    where: { tenantId },
    create: { tenantId, tokenHash: hashToken(token), tokenPrefix },
    update: { tokenHash: hashToken(token), tokenPrefix, disabledAt: null, lastUsedAt: null, createdAt: new Date() },
  });
  return { token, tokenPrefix };
}

export async function disableScimCredential(tenantId: string): Promise<void> {
  await prisma.scimCredential.updateMany({ where: { tenantId, disabledAt: null }, data: { disabledAt: new Date() } });
}

export async function getScimStatus(tenantId: string) {
  const credential = await prisma.scimCredential.findUnique({ where: { tenantId }, select: { tokenPrefix: true, createdAt: true, lastUsedAt: true, disabledAt: true } });
  return { enabled: Boolean(credential && !credential.disabledAt), credential };
}

export async function authenticateScimToken(authorization: string | undefined): Promise<string> {
  const token = authorization?.match(/^Bearer (scim_[A-Za-z0-9_-]{32,})$/)?.[1];
  if (!token) throw new AppError(401, "A valid SCIM bearer token is required", "SCIM_AUTH_REQUIRED");
  const credential = await prisma.scimCredential.findUnique({ where: { tokenHash: hashToken(token) }, select: { tenantId: true, disabledAt: true } });
  if (!credential || credential.disabledAt) throw new AppError(401, "A valid SCIM bearer token is required", "SCIM_AUTH_INVALID");
  await prisma.scimCredential.update({ where: { tenantId: credential.tenantId }, data: { lastUsedAt: new Date() } });
  return credential.tenantId;
}

export async function createProvisionedUser(tenantId: string, input: { email: string; name: string; externalId: string; active?: boolean }) {
  const role = await prisma.role.findUnique({ where: { name: RoleName.ANALYST }, select: { id: true } });
  if (!role) throw new AppError(500, "Default analyst role is not configured", "ROLE_NOT_CONFIGURED");
  const email = input.email.trim().toLowerCase();
  const [existing, external] = await Promise.all([
    prisma.user.findUnique({ where: { email }, select: { id: true, tenantId: true } }),
    prisma.user.findFirst({ where: { tenantId, scimExternalId: input.externalId }, select: { id: true } }),
  ]);
  if (external) throw new AppError(409, "SCIM externalId is already assigned", "SCIM_EXTERNAL_ID_EXISTS");
  if (existing) throw new AppError(409, existing.tenantId === tenantId ? "User already exists" : "Email is already assigned to another workspace", "SCIM_USER_EXISTS");
  const user = await prisma.user.create({
    data: {
      tenantId,
      roleId: role.id,
      email,
      name: input.name.trim(),
      scimExternalId: input.externalId,
      passwordHash: null,
      isActive: input.active ?? true,
    },
    select: scimUserSelect,
  });
  return toScimUser(user);
}

const scimUserSelect = { id: true, email: true, name: true, isActive: true, scimExternalId: true, createdAt: true, updatedAt: true } as const;

export async function listScimUsers(tenantId: string, startIndex: number, count: number, filterEmail?: string) {
  const where = { tenantId, ...(filterEmail ? { email: { equals: filterEmail, mode: "insensitive" as const } } : {}) };
  const [totalResults, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, orderBy: { createdAt: "asc" }, skip: startIndex - 1, take: count, select: scimUserSelect }),
  ]);
  return { schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults, startIndex, itemsPerPage: users.length, Resources: users.map(toScimUser) };
}

export async function getScimUser(tenantId: string, userId: string) {
  const user = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: scimUserSelect });
  if (!user) throw new AppError(404, "SCIM user not found", "SCIM_USER_NOT_FOUND");
  return toScimUser(user);
}

export async function updateScimUser(tenantId: string, userId: string, changes: { email?: string; name?: string; givenName?: string; familyName?: string; active?: boolean }) {
  const existing = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true, name: true } });
  if (!existing) throw new AppError(404, "SCIM user not found", "SCIM_USER_NOT_FOUND");
  if (changes.email) {
    const emailOwner = await prisma.user.findUnique({ where: { email: changes.email.trim().toLowerCase() }, select: { id: true } });
    if (emailOwner && emailOwner.id !== userId) throw new AppError(409, "Email is already assigned to another user", "SCIM_EMAIL_EXISTS");
  }
  const [currentGivenName, ...currentFamilyNames] = existing.name.split(/\s+/);
  const name = changes.name ?? (changes.givenName !== undefined || changes.familyName !== undefined
    ? [changes.givenName ?? currentGivenName, changes.familyName ?? currentFamilyNames.join(" ")].filter(Boolean).join(" ")
    : undefined);
  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(changes.email ? { email: changes.email.trim().toLowerCase() } : {}),
      ...(name ? { name: name.trim() } : {}),
      ...(changes.active !== undefined ? { isActive: changes.active, tokenVersion: changes.active ? undefined : { increment: 1 } } : {}),
    },
    select: scimUserSelect,
  });
  if (changes.active === false) await prisma.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  return toScimUser(user);
}

function toScimUser(user: { id: string; email: string; name: string; isActive: boolean; scimExternalId: string | null; createdAt: Date; updatedAt: Date }) {
  const [givenName, ...familyNames] = user.name.split(/\s+/);
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    id: user.id,
    externalId: user.scimExternalId ?? undefined,
    userName: user.email,
    name: { givenName, familyName: familyNames.join(" ") },
    displayName: user.name,
    emails: [{ value: user.email, type: "work", primary: true }],
    active: user.isActive,
    meta: { resourceType: "User", created: user.createdAt.toISOString(), lastModified: user.updatedAt.toISOString(), location: `${env.apiPublicUrl}/api/scim/v2/Users/${user.id}` },
  };
}

function buildConfig(input: IdentityProviderInput): ProviderConfig {
  if (input.protocol === "oidc") {
    const issuer = input.providerKey === "google" ? "https://accounts.google.com" : input.providerKey === "microsoft" ? `https://login.microsoftonline.com/${input.tenantId}/v2.0` : input.issuer;
    if (!issuer || !isSecureUrl(issuer) || new URL(issuer).search || new URL(issuer).hash || !input.clientId || !input.clientSecret) throw new AppError(400, "OIDC requires a secure issuer, client ID, and client secret", "IDENTITY_CONFIG_INVALID");
    if (input.providerKey === "microsoft" && !input.tenantId) throw new AppError(400, "Microsoft SSO requires a directory tenant ID", "IDENTITY_CONFIG_INVALID");
    return { issuer, clientId: input.clientId, clientSecret: input.clientSecret };
  }
  if (!input.entryPoint || !isSecureUrl(input.entryPoint) || !input.idpIssuer || !input.idpCert) throw new AppError(400, "SAML requires an HTTPS entry point, issuer, and signing certificate", "IDENTITY_CONFIG_INVALID");
  return { entryPoint: input.entryPoint, idpIssuer: input.idpIssuer, idpCert: input.idpCert };
}

async function getProvider(tenantSlug: string, providerKey: string, protocol?: string) {
  const provider = await prisma.identityProvider.findFirst({
    where: { providerKey, enabled: true, ...(protocol ? { protocol } : {}), tenant: { slug: tenantSlug } },
    select: publicProviderSelect,
  });
  if (!provider) throw new AppError(404, "Enabled identity provider not found", "IDENTITY_PROVIDER_NOT_FOUND");
  return provider;
}

async function consumeSsoTransaction(state: string, protocol: string) {
  if (state.length < 32 || state.length > 128) throw new AppError(400, "SSO state is invalid", "SSO_STATE_INVALID");
  const stateHash = hashToken(state);
  return prisma.$transaction(async (transaction) => {
    const sso = await transaction.ssoTransaction.findFirst({
      where: { stateHash, expiresAt: { gt: new Date() }, provider: { protocol, enabled: true } },
      include: { provider: { select: publicProviderSelect } },
    });
    if (!sso) throw new AppError(401, "SSO transaction is invalid or expired", "SSO_TRANSACTION_INVALID");
    await transaction.ssoTransaction.delete({ where: { id: sso.id } });
    return sso;
  });
}

async function discoverOidc(config: OidcConfig) {
  const issuer = new URL(config.issuer);
  if (!isSecureUrl(issuer.toString())) throw new AppError(400, "OIDC issuer must use HTTPS", "IDENTITY_CONFIG_INVALID");
  await assertPublicHost(issuer.hostname);
  const discoveryUrl = new URL(".well-known/openid-configuration", `${issuer.toString().replace(/\/+$/, "")}/`);
  let response: Response;
  try {
    response = await fetch(discoveryUrl, { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
  } catch {
    throw new AppError(502, "Unable to retrieve OIDC discovery metadata", "OIDC_DISCOVERY_FAILED");
  }
  if (!response.ok) throw new AppError(502, "Unable to retrieve OIDC discovery metadata", "OIDC_DISCOVERY_FAILED");
  const metadata = await response.json() as Record<string, unknown>;
  if (metadata.issuer !== config.issuer) throw new AppError(502, "OIDC discovery issuer did not match configuration", "OIDC_ISSUER_MISMATCH");
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (typeof metadata[key] !== "string" || !isSecureUrl(metadata[key] as string)) throw new AppError(502, "OIDC metadata contains an invalid endpoint", "OIDC_METADATA_INVALID");
    await assertPublicHost(new URL(metadata[key] as string).hostname);
  }
  return metadata as { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
}

function makeSamlClient(provider: { id: string }, config: SamlConfig) {
  return new SAML({
    entryPoint: config.entryPoint,
    issuer: `${env.apiPublicUrl}/api/identity/saml/provider/${provider.id}/metadata`,
    callbackUrl: `${env.apiPublicUrl}/api/identity/sso/saml/${provider.id}/callback`,
    idpIssuer: config.idpIssuer,
    idpCert: config.idpCert,
    audience: `${env.apiPublicUrl}/api/identity/saml/provider/${provider.id}/metadata`,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: transactionLifetimeMs,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    rejectReplayedAssertions: true,
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    additionalParams: {},
    additionalAuthorizeParams: {},
    acceptedClockSkewMs: 2 * 60 * 1000,
    allowCreate: false,
    disableRequestedAuthnContext: true,
    authnContext: [],
    forceAuthn: false,
    skipRequestCompression: false,
    racComparison: "exact",
    passive: false,
    maxAssertionAgeMs: 5 * 60 * 1000,
    signMetadata: false,
    logoutUrl: "",
    additionalLogoutParams: {},
    cacheProvider: getSamlCacheProvider(provider.id),
  });
}

function getSamlCacheProvider(providerId: string): CacheProvider {
  const cached = samlCacheProviders.get(providerId);
  if (cached) return cached;
  const cache: CacheProvider = {
    async saveAsync(key, value): Promise<CacheItem | null> {
      const namespacedKey = `${providerId}:${key}`;
      const createdAt = Date.now();
      await prisma.samlRequestCache.deleteMany({ where: { key: namespacedKey, expiresAt: { lte: new Date(createdAt) } } });
      try {
        await prisma.samlRequestCache.create({ data: { key: namespacedKey, value, expiresAt: new Date(createdAt + transactionLifetimeMs) } });
        return { value, createdAt };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
        throw error;
      }
    },
    async getAsync(key): Promise<string | null> {
      const namespacedKey = `${providerId}:${key}`;
      const item = await prisma.samlRequestCache.findUnique({ where: { key: namespacedKey } });
      if (!item) return null;
      if (item.expiresAt <= new Date()) {
        await prisma.samlRequestCache.deleteMany({ where: { key: namespacedKey, expiresAt: { lte: new Date() } } });
        return null;
      }
      return item.value;
    },
    async removeAsync(key): Promise<string | null> {
      return key ? consumeCachedRequestId(`${providerId}:${key}`) : null;
    },
    async consumeAsync(key): Promise<string | null> {
      return consumeCachedRequestId(`${providerId}:${key}`);
    },
    async saveIfAbsentAsync(key, value, expiresAtMs): Promise<boolean> {
      try {
        await prisma.samlRequestCache.create({ data: { key: `${providerId}:${key}`, value, expiresAt: new Date(expiresAtMs) } });
        return true;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
        throw error;
      }
    },
  };
  samlCacheProviders.set(providerId, cache);
  return cache;
}

async function consumeCachedRequestId(key: string): Promise<string | null> {
  return prisma.$transaction(async (transaction) => {
    const item = await transaction.samlRequestCache.findUnique({ where: { key } });
    if (!item) return null;
    await transaction.samlRequestCache.delete({ where: { key } });
    return item.expiresAt > new Date() ? item.value : null;
  });
}

function decryptConfig<T extends ProviderConfig>(value: string): T {
  try {
    return JSON.parse(decryptSecret(value)) as T;
  } catch {
    throw new AppError(500, "Stored identity provider configuration is invalid", "IDENTITY_CONFIG_CORRUPT");
  }
}

function isSecureUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && hostname !== "localhost" && !hostname.endsWith(".localhost") && !hostname.endsWith(".local") && !hostname.endsWith(".internal") && !isPrivateAddress(hostname);
  } catch {
    return false;
  }
}

async function assertPublicHost(hostname: string): Promise<void> {
  let addresses: string[];
  try {
    addresses = isIP(hostname) ? [hostname] : (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
  } catch {
    throw new AppError(400, "OIDC endpoint hostname could not be resolved", "OIDC_ENDPOINT_UNAVAILABLE");
  }
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new AppError(400, "OIDC endpoints must resolve to public addresses", "OIDC_ENDPOINT_NOT_PUBLIC");
}

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [first, second] = address.split(".").map(Number);
    return first === 0 || first === 10 || first === 127 || first >= 224
      || first === 169 && second === 254
      || first === 172 && second >= 16 && second <= 31
      || first === 192 && second === 168
      || first === 100 && second >= 64 && second <= 127
      || first === 198 && (second === 18 || second === 19)
      || first === 192 && second === 0
      || first === 198 && second === 51
      || first === 203 && second === 0;
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) return isPrivateAddress(normalized.slice(7));
    return normalized === "::" || normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd")
      || /^fe[89ab]/.test(normalized) || normalized.startsWith("2001:db8:");
  }
  return true;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}
