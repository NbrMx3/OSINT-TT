import type { NextFunction, Request, Response } from "express";
import { verifyDatabaseConnection } from "../config/database";
import { getSystemHealth } from "../services/healthCenter.service";
import { getInvestigationQueueHealth } from "../services/investigationJobService";
import { AppError } from "../utils/appError";

export async function getHealth(_request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    await verifyDatabaseConnection();
    const queue = await getInvestigationQueueHealth();
    response.json({
      status: queue.status === "connected" ? "ok" : "degraded",
      service: "osint-x-api",
      database: "connected",
      queue,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
}

export async function getSystemHealthCenter(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    if (!request.auth) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
    response.json(await getSystemHealth(request.auth.tenantId));
  } catch (error) { next(error); }
}
