import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../utils/appError";
import { getTimeline, type TimelineEventType } from "../services/timelineService";

const querySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  type: z.enum(["activity", "domain_change", "ip_history", "account_activity", "evidence", "collection", "finding"]).optional(),
  search: z.string().trim().max(120).optional(),
});

export async function timeline(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    if (!request.auth) throw new AppError(401, "Authentication required", "AUTH_REQUIRED");
    const query = querySchema.parse(request.query);
    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - 90 * 24 * 60 * 60 * 1000);
    if (from >= to) throw new AppError(400, "Timeline start must be before its end", "INVALID_TIMELINE_RANGE");
    response.json(await getTimeline(request.auth.tenantId, { from, to, type: query.type as TimelineEventType | undefined, search: query.search }));
  } catch (error) {
    next(error);
  }
}
