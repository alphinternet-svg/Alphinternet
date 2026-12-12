import { assertProductionSafeguards } from "../config/env.js";
import { prisma } from "../database/prisma.js";

try {
  await assertProductionSafeguards();
  const { runProvisioningTaskBatch } = await import("../modules/provisioning-worker.js");
  const result = await runProvisioningTaskBatch();
  console.log(JSON.stringify(result));
  if (result.failed.length > 0 || result.blocked.length > 0) process.exitCode = 1;
} catch (error) {
  console.error("Provisioning task runner failed.", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
