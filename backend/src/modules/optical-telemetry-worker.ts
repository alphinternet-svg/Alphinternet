import { prisma } from "../database/prisma.js";
import {
  createConfiguredOpticalTelemetryService,
  type OpticalSweepResult,
} from "./optical-telemetry.service.js";

const OPTICAL_SWEEP_LOCK_NAMESPACE = 74100;
const OPTICAL_SWEEP_LOCK_ID = 1;

export type OpticalWorkerResult = OpticalSweepResult & { locked: boolean };

export async function runOpticalTelemetrySweep(): Promise<OpticalWorkerResult> {
  const service = await createConfiguredOpticalTelemetryService();
  const readings = await service.collectReadings();
  return prisma.$transaction(
    async (transaction) => {
      const lock = await transaction.$queryRaw<Array<{ acquired: boolean }>>`
        SELECT pg_try_advisory_xact_lock(
          ${OPTICAL_SWEEP_LOCK_NAMESPACE}::int,
          ${OPTICAL_SWEEP_LOCK_ID}::int
        ) AS acquired
      `;
      if (lock[0]?.acquired !== true) {
        return {
          locked: true,
          polled: readings.length,
          unreachable: readings.filter((reading) => !reading.reachable).length,
          alertsCreated: 0,
          recoveries: 0,
        };
      }
      return { locked: false, ...(await service.persistReadings(readings, transaction)) };
    },
    { timeout: 120_000 },
  );
}
