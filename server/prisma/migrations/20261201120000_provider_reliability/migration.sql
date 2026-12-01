CREATE TABLE "ProviderReliability" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "providerKey" TEXT NOT NULL,
    "providerName" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "corroboratedCount" INTEGER NOT NULL DEFAULT 0,
    "corroboratingSourceCount" INTEGER NOT NULL DEFAULT 0,
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "lastObservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderReliability_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProviderReliability_tenantId_providerKey_key" ON "ProviderReliability"("tenantId", "providerKey");
CREATE INDEX "ProviderReliability_tenantId_lastObservedAt_idx" ON "ProviderReliability"("tenantId", "lastObservedAt");

ALTER TABLE "ProviderReliability" ADD CONSTRAINT "ProviderReliability_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
