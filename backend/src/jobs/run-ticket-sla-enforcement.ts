import { assertProductionSafeguards } from "../config/env.js";
import { prisma } from "../database/prisma.js";

try {
  await assertProductionSafeguards();
  const { runTicketSlaEnforcement } = await import("../modules/ticket-sla-enforcement.js");
  const result = await runTicketSlaEnforcement();
  console.log(JSON.stringify(result));
} catch (error) {
  console.error("Ticket SLA enforcement failed.", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
