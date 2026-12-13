import { app } from "./app.js";
import { assertProductionSafeguards, env } from "./config/env.js";
import { runScheduledLifecycleSweep } from "./modules/billing-grace.service.js";
import { runOpticalTelemetrySweep } from "./modules/optical-telemetry-worker.js";
import { startProvisioningWorker } from "./modules/provisioning-worker.js";

const port = Number(process.env.PORT ?? env.API_PORT);

try {
  await assertProductionSafeguards();
} catch (error) {
  console.error("Alpha Network API startup safeguards failed.", error);
  process.exit(1);
}

app.listen(port, () => {
  console.log(`ALPHINTERNET backend listening on http://localhost:${port}`);
  if (
    env.ENABLE_IN_PROCESS_SCHEDULER &&
    env.RADIUS_DATA_SOURCE === "database"
  ) {
    startProvisioningWorker();
  }
  if (
    env.ENABLE_IN_PROCESS_SCHEDULER &&
    env.BILLING_LIFECYCLE_INTERVAL_MS > 0 &&
    env.BILLING_DATA_SOURCE === "database"
  ) {
    const sweep = async () => {
      try {
        const result = await runScheduledLifecycleSweep();
        if (result.graceEntered.length || result.suspended.length) {
          console.info(
            `Billing lifecycle sweep: ${result.graceEntered.length} entered grace, ${result.suspended.length} suspended.`,
          );
        }
      } catch (error) {
        console.error("Billing lifecycle sweep failed.", error);
      }
    };

    void sweep();
    const timer = setInterval(() => void sweep(), env.BILLING_LIFECYCLE_INTERVAL_MS);
    timer.unref();
  }

  if (env.ENABLE_IN_PROCESS_SCHEDULER && env.OPTICAL_POLL_INTERVAL_MS > 0) {
    const opticalSweep = async () => {
      try {
        const result = await runOpticalTelemetrySweep();
        if (!result.locked && (result.alertsCreated || result.recoveries || result.unreachable)) {
          console.info(
            `Optical telemetry sweep: ${result.polled} polled, ${result.alertsCreated} alerts, ${result.recoveries} recoveries, ${result.unreachable} unreachable.`,
          );
        }
      } catch (error) {
        console.error("Optical telemetry sweep failed.", error);
      }
    };

    void opticalSweep();
    const timer = setInterval(() => void opticalSweep(), env.OPTICAL_POLL_INTERVAL_MS);
    timer.unref();
  }
});
