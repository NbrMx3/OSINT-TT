import { shutdownInstrumentation } from "./instrumentation";
import app from "./app";
import { verifyDatabaseConnection } from "./config/database";
import { prisma } from "./config/prisma";
import { runDueReportSchedules } from "./services/report.service";
import { closeInvestigationQueues, getInvestigationQueueHealth } from "./services/investigationJobService";
import { pool } from "./config/database";
import { purgeExpiredGovernedData } from "./services/governanceService";
import { env } from "./config/env";
import { captureException, logger, sendAlert } from "./services/observabilityService";

async function startServer(): Promise<void> {
  await verifyDatabaseConnection();
  await getInvestigationQueueHealth();
  await purgeExpiredGovernedData().then((result) => logger.info({ ...result }, "Governance retention cleanup completed"));
  const retentionTimer = setInterval(() => {
    void purgeExpiredGovernedData().then((result) => logger.info({ ...result }, "Governance retention cleanup completed")).catch((error: unknown) => {
      logger.error({ err: error }, "Unable to purge expired governed data");
      captureException(error);
    });
  }, 24 * 60 * 60 * 1000);
  retentionTimer.unref();
  const reportScheduleTimer = setInterval(() => {
    void runDueReportSchedules().catch((error: unknown) => {
      logger.error({ err: error }, "Unable to process scheduled reports");
      captureException(error);
    });
  }, 60 * 1000);
  reportScheduleTimer.unref();
  void runDueReportSchedules().catch((error: unknown) => {
    logger.error({ err: error }, "Unable to process scheduled reports");
    captureException(error);
  });
  const server = app.listen(env.port, () => {
    logger.info({ port: env.port }, "OSINT-X API is listening");
    logger.info("PostgreSQL connection verified");
    logger.info("Redis investigation queue verified");
  });
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down API");
    clearInterval(retentionTimer);
    clearInterval(reportScheduleTimer);
    server.close((error) => {
      if (error) {
        logger.error({ err: error }, "Unable to close API server cleanly");
        process.exitCode = 1;
      }
      void Promise.all([closeInvestigationQueues(), prisma.$disconnect(), pool.end(), shutdownInstrumentation()])
        .catch((failure: unknown) => {
          logger.error({ err: failure }, "Unable to close API connections cleanly");
          process.exitCode = 1;
        });
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((error: unknown) => {
  logger.fatal({ err: error }, "Unable to start OSINT-X API");
  captureException(error);
  void sendAlert("api_startup_failed", "API failed during startup", { errorName: error instanceof Error ? error.name : "UnknownError" });
  void shutdownInstrumentation();
  process.exitCode = 1;
});
