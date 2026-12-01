ALTER TABLE "User"
    ALTER COLUMN "passwordHash" DROP NOT NULL,
    ADD COLUMN "scimExternalId" TEXT;

CREATE TABLE "IdentityProvider" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "configEncrypted" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IdentityProvider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SsoTransaction" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "nonce" TEXT,
    "codeVerifierEncrypted" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SsoTransaction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ScimCredential" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    CONSTRAINT "ScimCredential_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SamlRequestCache" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SamlRequestCache_pkey" PRIMARY KEY ("key")
);

CREATE UNIQUE INDEX "User_tenantId_scimExternalId_key" ON "User"("tenantId", "scimExternalId");
CREATE UNIQUE INDEX "IdentityProvider_tenantId_providerKey_key" ON "IdentityProvider"("tenantId", "providerKey");
CREATE INDEX "IdentityProvider_tenantId_enabled_idx" ON "IdentityProvider"("tenantId", "enabled");
CREATE UNIQUE INDEX "SsoTransaction_stateHash_key" ON "SsoTransaction"("stateHash");
CREATE INDEX "SsoTransaction_expiresAt_idx" ON "SsoTransaction"("expiresAt");
CREATE INDEX "SamlRequestCache_expiresAt_idx" ON "SamlRequestCache"("expiresAt");
CREATE UNIQUE INDEX "ScimCredential_tenantId_key" ON "ScimCredential"("tenantId");
CREATE UNIQUE INDEX "ScimCredential_tokenHash_key" ON "ScimCredential"("tokenHash");

ALTER TABLE "IdentityProvider" ADD CONSTRAINT "IdentityProvider_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SsoTransaction" ADD CONSTRAINT "SsoTransaction_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "IdentityProvider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScimCredential" ADD CONSTRAINT "ScimCredential_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
