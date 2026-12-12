import { assertProductionSafeguards, env } from "./config/env.js";
import { prisma } from "./database/prisma.js";
import { runScheduledLifecycleSweep } from "./modules/billing-grace.service.js";
import { runOpticalTelemetrySweep } from "./modules/optical-telemetry-worker.js";
import { reconcileStalePaymentIntents } from "./modules/payment-gateway.service.js";
import { runProvisioningTaskBatch } from "./modules/provisioning-worker.js";
import { ipamService } from "./modules/ipam.service.js";
import { radiusAaaCache } from "./modules/radius-aaa-cache.service.js";

type WorkerJob = {
  name: string;
  intervalMs: number;
  run: () => Promise<unknown>;
};

const jobs: WorkerJob[] = [
  {
    name: "Billing lifecycle sweep",
    intervalMs: env.BILLING_DATA_SOURCE === "database" ? env.BILLING_LIFECYCLE_INTERVAL_MS : 0,
    run: () => runScheduledLifecycleSweep(),
  },
  {
    name: "Provisioning task batch",
    intervalMs: env.RADIUS_DATA_SOURCE === "database" ? env.PROVISIONING_WORKER_INTERVAL_MS : 0,
    run: () => runProvisioningTaskBatch({ limit: 25 }),
  },
  {
    name: "Payment intent reconciliation sweep",
    intervalMs: env.PAYMENT_RECONCILIATION_INTERVAL_MS,
    run: () => reconcileStalePaymentIntents(),
  },
  {
    name: "Optical telemetry sweep",
    intervalMs: env.OPTICAL_POLL_INTERVAL_MS,
    run: () => runOpticalTelemetrySweep(),
  },
  {
    name: "IP reservation expiry sweep",
    intervalMs: env.IPAM_RESERVATION_SWEEP_INTERVAL_MS,
    run: () => ipamService.expireAddressReservations(),
  },
];

const timers = new Set<NodeJS.Timeout>();
const activeRuns = new Set<Promise<void>>();
let stopping = false;
let shutdownPromise: Promise<void> | null = null;

function scheduleJob(job: WorkerJob): void {
  if (job.intervalMs <= 0) return;
  let running = false;
  const run = () => {
    if (stopping || running) return;
    running = true;
    const pending: Promise<void> = (async () => {
      try {
        await job.run();
      } catch (error) {
        console.error(`${job.name} failed.`, error);
      }
    })().finally(() => {
      running = false;
      activeRuns.delete(pending);
    });
    activeRuns.add(pending);
  };

  void run();
  const timer = setInterval(run, job.intervalMs);
  timers.add(timer);
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  stopping = true;
  for (const timer of timers) clearInterval(timer);
  timers.clear();
  console.info(`Alpha Network worker received ${signal}; draining in-flight jobs.`);

  shutdownPromise = (async () => {
    await Promise.allSettled([...activeRuns]);
    try {
      await radiusAaaCache.disconnect();
    } catch (error) {
      console.error("Failed to disconnect the AAA cache.", error);
      process.exitCode = 1;
    }
    try {
      await prisma.$disconnect();
    } catch (error) {
      console.error("Failed to disconnect PostgreSQL.", error);
      process.exitCode = 1;
    }
    console.info("Alpha Network worker stopped.");
  })();
  return shutdownPromise;
}

try {
  await assertProductionSafeguards();
} catch (error) {
  console.error("Alpha Network worker startup safeguards failed.", error);
  process.exit(1);
}

for (const job of jobs) scheduleJob(job);
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
console.info("Alpha Network worker started.");
