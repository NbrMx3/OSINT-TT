import { JobStatus, InvestigationStatus, Prisma } from "@prisma/client";
import { Job, Queue, Worker } from "bullmq";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { captureException, logger, sendAlert } from "./observabilityService";

const queueName = "investigations";
const deadLetterQueueName = "investigations-dead-letter";
const connection = redisConnection();
const queue = new Queue<{ jobId: string }>(queueName, {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
    removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10_000 },
    removeOnFail: false,
  },
});
const deadLetterQueue = new Queue<{ jobId: string; investigationId: string; tenantId: string; failedReason: string; attemptsMade: number; failedAt: string }>(deadLetterQueueName, {
  connection,
  defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
});

export async function enqueueInvestigation(jobId: string, delaySeconds = 0): Promise<void> {
  await queue.add("investigation", { jobId }, { jobId, delay: delaySeconds * 1000 });
}

export async function cancelQueuedInvestigation(jobId: string): Promise<void> {
  const queueJob = await queue.getJob(jobId);
  if (!queueJob) return;
  const state = await queueJob.getState();
  if (state === "waiting" || state === "delayed") await queueJob.remove();
}

export async function listDeadLetterJobs(tenantId: string) {
  const jobs = await deadLetterQueue.getJobs(["waiting", "delayed", "active", "completed", "failed"], 0, 99, true);
  return jobs.flatMap((job) => job.data.tenantId === tenantId ? [{
    id: job.id,
    investigationJobId: job.data.jobId,
    investigationId: job.data.investigationId,
    failedReason: job.data.failedReason,
    attemptsMade: job.data.attemptsMade,
    failedAt: job.data.failedAt,
  }] : []);
}

export async function getInvestigationQueueHealth() {
  const counts = await queue.getJobCounts("waiting", "active", "delayed", "failed");
  return { status: "connected", ...counts };
}

export function startInvestigationWorker(): Worker<{ jobId: string }> {
  const worker = new Worker<{ jobId: string }>(queueName, async (job) => processInvestigation(job), {
    connection,
    concurrency: 5,
    limiter: { max: 10, duration: 60_000 },
  });
  worker.on("failed", (job, error) => {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    void sendAlert("investigation_job_failed", "Investigation job exhausted its retries", {
      jobId: job.id,
      investigationId: job.data.jobId,
    });
    void moveToDeadLetter(job, error).catch((failure: unknown) => {
      logger.error({ err: failure, jobId: job.id }, "Unable to record investigation in dead-letter queue");
      captureException(failure);
    });
  });
  worker.on("error", (error) => {
    logger.error({ err: error }, "Investigation worker error");
    captureException(error);
    void sendAlert("investigation_worker_error", "Investigation worker reported an error", { errorName: error.name });
  });
  return worker;
}

export async function recoverPendingInvestigations(): Promise<void> {
  const pending = await prisma.investigationJob.findMany({
    where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
    select: { id: true },
  });
  for (const job of pending) {
    const queuedJob = await queue.getJob(job.id);
    if (!queuedJob) {
      await enqueueInvestigation(job.id);
    } else if (await queuedJob.getState() === "failed" && queuedJob.attemptsMade >= (queuedJob.opts.attempts ?? 1)) {
      await moveToDeadLetter(queuedJob, new Error(queuedJob.failedReason || "Investigation job exhausted its retries"));
    }
  }
}

export async function closeInvestigationQueues(): Promise<void> {
  await Promise.all([queue.close(), deadLetterQueue.close()]);
}

async function processInvestigation(queueJob: Job<{ jobId: string }>): Promise<void> {
  const jobId = queueJob.data.jobId;
  const job = await prisma.investigationJob.findUnique({ where: { id: jobId }, include: { investigation: { include: { targets: true } } } });
  if (!job || job.status === JobStatus.CANCELLED || job.status === JobStatus.COMPLETED) return;
  const modules = readStringArray(job.investigation.selectedModules);
  const stages = modules.length ? modules : ["Preparation"];
  await prisma.$transaction([
    prisma.investigationJob.update({ where: { id: jobId }, data: { status: JobStatus.RUNNING, progress: 5, currentStage: "Initializing", startedAt: job.startedAt ?? new Date(), errorMessage: null } }),
    prisma.investigation.update({ where: { id: job.investigationId }, data: { status: InvestigationStatus.RUNNING, progress: 5, startedAt: job.investigation.startedAt ?? new Date(), failureReason: null, cancelledAt: null } }),
    prisma.activityLog.create({ data: { tenantId: job.investigation.tenantId, userId: job.investigation.ownerId, investigationId: job.investigationId, action: "INVESTIGATION_STARTED", entityType: "Investigation", entityId: job.investigationId, metadata: { queueAttempt: queueJob.attemptsMade } } }),
  ]);
  try {
    for (const [index, stage] of stages.entries()) {
      await delay(180);
      const current = await prisma.investigationJob.findUnique({ where: { id: jobId }, select: { status: true } });
      if (!current || current.status === JobStatus.CANCELLED) return;
      const progress = Math.min(90, 10 + Math.round(((index + 1) / stages.length) * 80));
      await prisma.$transaction([
        prisma.investigationJob.update({ where: { id: jobId }, data: { progress, currentStage: stage } }),
        prisma.investigation.update({ where: { id: job.investigationId }, data: { progress } }),
      ]);
    }
    const results = { execution: "completed", findingsCreated: 0, targetsReceived: job.investigation.targets.length, modulesRequested: modules, note: "No intelligence findings were generated. Findings are created only by configured collection modules." } satisfies Prisma.InputJsonObject;
    await prisma.$transaction([
      prisma.investigationJob.update({ where: { id: jobId }, data: { status: JobStatus.COMPLETED, progress: 100, currentStage: "Complete", completedAt: new Date() } }),
      prisma.investigation.update({ where: { id: job.investigationId }, data: { status: InvestigationStatus.COMPLETED, progress: 100, completedAt: new Date(), results } }),
      prisma.activityLog.create({ data: { tenantId: job.investigation.tenantId, userId: job.investigation.ownerId, investigationId: job.investigationId, action: "INVESTIGATION_COMPLETED", entityType: "Investigation", entityId: job.investigationId, metadata: results } }),
    ]);
  } catch (error) {
    await prisma.investigationJob.update({ where: { id: jobId }, data: { errorMessage: error instanceof Error ? error.message : "Investigation job failed" } });
    throw error;
  }
}

async function moveToDeadLetter(queueJob: Job<{ jobId: string }>, error: Error): Promise<void> {
  const investigationJob = await prisma.investigationJob.findUnique({
    where: { id: queueJob.data.jobId },
    include: { investigation: { select: { id: true, tenantId: true, ownerId: true } } },
  });
  if (!investigationJob || investigationJob.status === JobStatus.CANCELLED) return;
  const failedAt = new Date();
  const failedReason = error.message.slice(0, 2000);
  await prisma.$transaction([
    prisma.investigationJob.update({ where: { id: investigationJob.id }, data: { status: JobStatus.FAILED, errorMessage: failedReason, completedAt: failedAt } }),
    prisma.investigation.update({ where: { id: investigationJob.investigationId }, data: { status: InvestigationStatus.FAILED, failureReason: failedReason } }),
    prisma.activityLog.create({ data: { tenantId: investigationJob.investigation.tenantId, userId: investigationJob.investigation.ownerId, investigationId: investigationJob.investigationId, action: "INVESTIGATION_FAILED", entityType: "Investigation", entityId: investigationJob.investigationId, metadata: { failedReason, attemptsMade: queueJob.attemptsMade } } }),
  ]);
  await deadLetterQueue.add("failed-investigation", {
    jobId: investigationJob.id,
    investigationId: investigationJob.investigationId,
    tenantId: investigationJob.investigation.tenantId,
    failedReason,
    attemptsMade: queueJob.attemptsMade,
    failedAt: failedAt.toISOString(),
  }, { jobId: `failed-${investigationJob.id}` });
}

function redisConnection() {
  const url = new URL(env.redisUrl);
  const database = url.pathname.length > 1 ? Number.parseInt(url.pathname.slice(1), 10) : 0;
  if (!Number.isInteger(database) || database < 0) throw new Error("REDIS_URL database path must be a non-negative integer");
  return {
    host: url.hostname,
    port: url.port ? Number.parseInt(url.port, 10) : 6379,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    db: database,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

function readStringArray(value: Prisma.JsonValue | null): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
function delay(milliseconds: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }
