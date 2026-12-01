import { InvestigationStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { AppError } from "../utils/appError";
import { appendAuditLogInTransaction } from "./auditService";

export const defaultGovernancePolicy = {
  dataRetentionDays: 30,
  auditRetentionDays: 365,
  exportsEnabled: true,
  maskPiiInExports: true,
} as const;

export async function getGovernancePolicy(tenantId: string) {
  const policy = await prisma.tenantGovernancePolicy.findUnique({ where: { tenantId } });
  return policy ?? { tenantId, ...defaultGovernancePolicy };
}

export async function updateGovernancePolicy(tenantId: string, userId: string, input: typeof defaultGovernancePolicy | { dataRetentionDays?: number; auditRetentionDays?: number; exportsEnabled?: boolean; maskPiiInExports?: boolean }) {
  const policy = await prisma.tenantGovernancePolicy.upsert({
    where: { tenantId },
    create: { tenantId, ...defaultGovernancePolicy, ...input },
    update: input,
  });
  await prisma.activityLog.create({
    data: { tenantId, userId, action: "GOVERNANCE_POLICY_UPDATED", entityType: "TenantGovernancePolicy", entityId: policy.id, metadata: { ...policy } as Prisma.InputJsonValue },
  });
  return policy;
}

export async function assertTenantExportsEnabled(tenantId: string): Promise<{ maskPiiInExports: boolean }> {
  const policy = await getGovernancePolicy(tenantId);
  if (!policy.exportsEnabled) throw new AppError(403, "Tenant exports are disabled by governance policy", "EXPORTS_DISABLED");
  return { maskPiiInExports: policy.maskPiiInExports };
}

export async function listLegalHolds(tenantId: string) {
  return prisma.legalHold.findMany({
    where: { tenantId },
    include: { investigation: { select: { id: true, name: true } }, createdBy: { select: { id: true, name: true } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function createLegalHold(input: { tenantId: string; userId: string; investigationId?: string; reason: string; reference?: string }) {
  if (input.investigationId) {
    const investigation = await prisma.investigation.findFirst({ where: { id: input.investigationId, tenantId: input.tenantId }, select: { id: true } });
    if (!investigation) throw new AppError(404, "Investigation not found", "INVESTIGATION_NOT_FOUND");
  }
  return prisma.legalHold.create({
    data: { tenantId: input.tenantId, createdById: input.userId, investigationId: input.investigationId, reason: input.reason, reference: input.reference },
  });
}

export async function releaseLegalHold(tenantId: string, id: string) {
  const hold = await prisma.legalHold.findFirst({ where: { id, tenantId, releasedAt: null }, select: { id: true } });
  if (!hold) throw new AppError(404, "Active legal hold not found", "LEGAL_HOLD_NOT_FOUND");
  return prisma.legalHold.update({ where: { id }, data: { releasedAt: new Date() } });
}

export async function assertNotOnLegalHold(tenantId: string, investigationId?: string | null, client: Prisma.TransactionClient = prisma): Promise<void> {
  const hold = await client.legalHold.findFirst({
    where: { tenantId, releasedAt: null, ...(investigationId ? { OR: [{ investigationId: null }, { investigationId }] } : { investigationId: null }) },
    select: { id: true },
  });
  if (hold) throw new AppError(409, "Data covered by an active legal hold cannot be deleted", "LEGAL_HOLD_ACTIVE");
}

export async function deleteTenantData(tenantId: string, userId: string, confirmation: string): Promise<void> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true } });
  if (!tenant) throw new AppError(404, "Tenant not found", "TENANT_NOT_FOUND");
  if (confirmation !== tenant.slug) throw new AppError(400, "Confirmation must exactly match the tenant slug", "CONFIRMATION_REQUIRED");
  await prisma.$transaction(async (transaction) => {
    const activeHold = await transaction.legalHold.findFirst({ where: { tenantId, releasedAt: null }, select: { id: true } });
    if (activeHold) throw new AppError(409, "Tenant data cannot be deleted while a legal hold is active", "LEGAL_HOLD_ACTIVE");
    await appendAuditLogInTransaction(transaction, {
      action: "TENANT_DATA_DELETED",
      entityType: "Tenant",
      entityId: tenantId,
      metadata: { tenantName: tenant.name, tenantSlug: tenant.slug, requestedBy: userId },
    });
    await transaction.tenant.delete({ where: { id: tenantId } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function purgeExpiredGovernedData(now = new Date()): Promise<{ tenantsProcessed: number; recordsDeleted: number }> {
  const tenants = await prisma.tenant.findMany({
    select: { id: true, governancePolicy: true },
  });
  let recordsDeleted = 0;
  for (const tenant of tenants) {
    const policy = { ...defaultGovernancePolicy, ...tenant.governancePolicy };
    const dataCutoff = new Date(now.getTime() - policy.dataRetentionDays * 86_400_000);
    const auditCutoff = new Date(now.getTime() - policy.auditRetentionDays * 86_400_000);
    const results = await prisma.$transaction(async (transaction) => {
      const legalHolds = await transaction.legalHold.findMany({ where: { tenantId: tenant.id, releasedAt: null }, select: { investigationId: true } });
      if (legalHolds.some((hold) => hold.investigationId === null)) return [];
      const activeInvestigations = await transaction.investigation.findMany({
        where: { tenantId: tenant.id, status: { in: [InvestigationStatus.PENDING, InvestigationStatus.RUNNING] } },
        select: { id: true },
      });
      const protectedInvestigationIds = [
        ...legalHolds.flatMap((hold) => hold.investigationId ? [hold.investigationId] : []),
        ...activeInvestigations.map((investigation) => investigation.id),
      ];
      return Promise.all([
        transaction.investigation.deleteMany({
          where: { tenantId: tenant.id, createdAt: { lte: dataCutoff }, id: { notIn: protectedInvestigationIds }, status: { notIn: [InvestigationStatus.PENDING, InvestigationStatus.RUNNING] } },
        }),
        transaction.domainIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.ipIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.emailIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.usernameIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.websiteIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.socialIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.threatIntelligenceResult.deleteMany({ where: { tenantId: tenant.id, collectedAt: { lte: dataCutoff }, investigationId: { notIn: protectedInvestigationIds } } }),
        transaction.report.deleteMany({ where: { tenantId: tenant.id, createdAt: { lte: dataCutoff }, OR: [{ investigationId: null }, { investigationId: { notIn: protectedInvestigationIds } }] } }),
        transaction.activityLog.deleteMany({ where: { tenantId: tenant.id, createdAt: { lte: auditCutoff }, OR: [{ investigationId: null }, { investigationId: { notIn: protectedInvestigationIds } }] } }),
      ]);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    recordsDeleted += results.reduce((sum, result) => sum + result.count, 0);
  }
  return { tenantsProcessed: tenants.length, recordsDeleted };
}
