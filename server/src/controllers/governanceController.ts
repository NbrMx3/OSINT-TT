import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../utils/appError";
import { createLegalHold, deleteTenantData, getGovernancePolicy, listLegalHolds, releaseLegalHold, updateGovernancePolicy } from "../services/governanceService";

const policySchema = z.object({
  dataRetentionDays: z.number().int().min(1).max(36_500).optional(),
  auditRetentionDays: z.number().int().min(1).max(36_500).optional(),
  exportsEnabled: z.boolean().optional(),
  maskPiiInExports: z.boolean().optional(),
}).strict();
const holdSchema = z.object({
  investigationId: z.string().min(1).optional(),
  reason: z.string().trim().min(3).max(2000),
  reference: z.string().trim().max(200).optional(),
}).strict();
const deleteTenantSchema = z.object({ confirmation: z.string().min(1).max(100) }).strict();

function auth(request: Request) {
  if (!request.auth) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
  return request.auth;
}

export async function policy(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json({ policy: await getGovernancePolicy(auth(request).tenantId) }); } catch (error) { next(error); }
}

export async function updatePolicy(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const current = auth(request);
    const parsed = policySchema.safeParse(request.body);
    if (!parsed.success || !Object.keys(parsed.data ?? {}).length) throw new AppError(400, "Provide at least one valid governance policy setting", "VALIDATION_ERROR");
    response.json({ policy: await updateGovernancePolicy(current.tenantId, current.userId, parsed.data) });
  } catch (error) { next(error); }
}

export async function holds(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json({ holds: await listLegalHolds(auth(request).tenantId) }); } catch (error) { next(error); }
}

export async function placeHold(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const current = auth(request);
    const parsed = holdSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError(400, parsed.error.issues.map((issue) => issue.message).join("; "), "VALIDATION_ERROR");
    response.status(201).json({ hold: await createLegalHold({ ...parsed.data, tenantId: current.tenantId, userId: current.userId }) });
  } catch (error) { next(error); }
}

export async function releaseHold(request: Request, response: Response, next: NextFunction): Promise<void> {
  try { response.json({ hold: await releaseLegalHold(auth(request).tenantId, String(request.params.id)) }); } catch (error) { next(error); }
}

export async function deleteTenant(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const current = auth(request);
    const parsed = deleteTenantSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError(400, "Tenant slug confirmation is required", "CONFIRMATION_REQUIRED");
    await deleteTenantData(current.tenantId, current.userId, parsed.data.confirmation);
    response.status(204).send();
  } catch (error) { next(error); }
}
