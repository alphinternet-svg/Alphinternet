import { assertProductionSafeguards } from "../config/env.js";
import { prisma } from "../database/prisma.js";

try {
  await assertProductionSafeguards();
  const { runBillingEnforcement } = await import("../modules/billing-enforcement.js");
  const result = await runBillingEnforcement();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error("Prepaid billing enforcement failed.", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
