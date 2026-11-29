import { verifyDatabaseConnection } from "./config/database";
import { prisma } from "./config/prisma";
import { closeInvestigationQueues, recoverPendingInvestigations, startInvestigationWorker } from "./services/investigationJobService";

async function startWorker(): Promise<void> {
  await verifyDatabaseConnection();
  await recoverPendingInvestigations();
  const worker = startInvestigationWorker();
  await worker.waitUntilReady();
  console.log("OSINT-X investigation worker is ready");

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}; shutting down investigation worker`);
    try {
      await worker.close();
      await closeInvestigationQueues();
      await prisma.$disconnect();
    } catch (error) {
      console.error("Unable to shut down investigation worker cleanly", error);
      process.exitCode = 1;
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

startWorker().catch((error: unknown) => {
  console.error("Unable to start OSINT-X investigation worker", error);
  process.exitCode = 1;
});
