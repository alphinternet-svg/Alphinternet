import { assertProductionSafeguards } from "../config/env.js";
import { prisma } from "../database/prisma.js";

try {
  await assertProductionSafeguards();
  const { runOpticalTelemetrySweep } = await import("../modules/optical-telemetry-worker.js");
  const result = await runOpticalTelemetrySweep();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error("Optical telemetry sweep failed.", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
