import { shutdownInstrumentation } from "./instrumentation";
import { verifyDatabaseConnection } from "./config/database";
import { prisma } from "./config/prisma";
import { closeInvestigationQueues, recoverPendingInvestigations, startInvestigationWorker } from "./services/investigationJobService";
import { captureException, logger, sendAlert } from "./services/observabilityService";

async function startWorker(): Promise<void> {
  await verifyDatabaseConnection();
  await recoverPendingInvestigations();
  const worker = startInvestigationWorker();
  await worker.waitUntilReady();
  logger.info("OSINT-X investigation worker is ready");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down investigation worker");
    try {
      await worker.close();
      await closeInvestigationQueues();
      await prisma.$disconnect();
      await shutdownInstrumentation();
    } catch (error) {
      logger.error({ err: error }, "Unable to shut down investigation worker cleanly");
      captureException(error);
      process.exitCode = 1;
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

startWorker().catch((error: unknown) => {
  logger.fatal({ err: error }, "Unable to start OSINT-X investigation worker");
  captureException(error);
  void sendAlert("investigation_worker_startup_failed", "Investigation worker failed during startup", { errorName: error instanceof Error ? error.name : "UnknownError" });
  void shutdownInstrumentation();
  process.exitCode = 1;
});
