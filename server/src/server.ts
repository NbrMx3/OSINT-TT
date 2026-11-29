import app from "./app";
import { verifyDatabaseConnection } from "./config/database";
import { prisma } from "./config/prisma";
import { runDueReportSchedules } from "./services/report.service";
import { closeInvestigationQueues, getInvestigationQueueHealth } from "./services/investigationJobService";
import { pool } from "./config/database";
import { purgeExpiredGovernedData } from "./services/governanceService";
import { env } from "./config/env";

async function startServer(): Promise<void> {
  await verifyDatabaseConnection();
  await getInvestigationQueueHealth();
  await purgeExpiredGovernedData().then((result) => console.log("Governance retention cleanup completed", result));
  const retentionTimer = setInterval(() => {
    void purgeExpiredGovernedData().then((result) => console.log("Governance retention cleanup completed", result)).catch((error: unknown) => console.error("Unable to purge expired governed data", error));
  }, 24 * 60 * 60 * 1000);
  retentionTimer.unref();
  const reportScheduleTimer = setInterval(() => {
    void runDueReportSchedules().catch((error: unknown) => console.error("Unable to process scheduled reports", error));
  }, 60 * 1000);
  reportScheduleTimer.unref();
  void runDueReportSchedules().catch((error: unknown) => console.error("Unable to process scheduled reports", error));
  const server = app.listen(env.port, () => {
    console.log(`OSINT-X API running at http://localhost:${env.port}`);
    console.log("PostgreSQL connection verified");
    console.log("Redis investigation queue verified");
  });
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down API`);
    clearInterval(retentionTimer);
    clearInterval(reportScheduleTimer);
    server.close((error) => {
      if (error) {
        console.error("Unable to close API server cleanly", error);
        process.exitCode = 1;
      }
      void Promise.all([closeInvestigationQueues(), prisma.$disconnect(), pool.end()])
        .catch((failure: unknown) => {
          console.error("Unable to close API connections cleanly", failure);
          process.exitCode = 1;
        });
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((error: unknown) => {
  console.error("Unable to start OSINT-X API", error);
  process.exitCode = 1;
});
