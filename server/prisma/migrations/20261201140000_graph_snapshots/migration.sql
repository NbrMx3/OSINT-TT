CREATE TABLE "GraphSnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "investigationId" TEXT,
    "name" TEXT NOT NULL,
    "entityCount" INTEGER NOT NULL,
    "relationshipCount" INTEGER NOT NULL,
    "entities" JSONB NOT NULL,
    "relationships" JSONB NOT NULL,
    "resolutionCandidates" JSONB NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GraphSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GraphSnapshot_tenantId_capturedAt_idx" ON "GraphSnapshot"("tenantId", "capturedAt");
CREATE INDEX "GraphSnapshot_investigationId_capturedAt_idx" ON "GraphSnapshot"("investigationId", "capturedAt");

ALTER TABLE "GraphSnapshot" ADD CONSTRAINT "GraphSnapshot_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GraphSnapshot" ADD CONSTRAINT "GraphSnapshot_investigationId_fkey"
    FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
