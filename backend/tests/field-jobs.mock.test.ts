import assert from "node:assert/strict";
import test from "node:test";

import { MockTicketRepository } from "../src/modules/ticket.mock-repository.js";
import { TicketService } from "../src/modules/ticket.service.js";

test("mock field-job completion enters customer confirmation before ticket closure", async () => {
  const service = new TicketService(new MockTicketRepository());
  const ticket = await service.create({
    customerId: "MOCK-CUSTOMER",
    issueType: "PHYSICAL_LINE",
    issue: "Mock field-job lifecycle regression",
    priority: "MEDIUM",
  });

  try {
    const created = await service.createFieldJob(
      ticket.id,
      { notes: "Inspect the mock customer connection." },
      "MOCK-EMPLOYEE",
      true,
    );
    const fieldJobId = String(created.fieldJobs[0]?.["id"] ?? "");
    assert.ok(fieldJobId);

    await service.updateFieldJob(fieldJobId, { action: "start" }, "MOCK-EMPLOYEE", true);
    const completed = await service.updateFieldJob(
      fieldJobId,
      {
        action: "complete",
        work: "Repaired the connection.",
        outcome: "Service restored.",
      },
      "MOCK-EMPLOYEE",
      true,
    );
    assert.equal(completed.status, "COMPLETED");

    const accepted = await service.updateFieldJob(
      fieldJobId,
      { action: "review", decision: "ACCEPT", reason: "Work verified." },
      "MOCK-EMPLOYEE",
      true,
    );
    assert.equal(accepted.status, "COMPLETED");
    assert.equal(accepted.ticketStatus, "CUSTOMER_CONFIRMATION");

    const closed = await service.confirm(ticket.id, {
      outcome: "CONFIRMED",
      contactedByEmployeeId: "MOCK-EMPLOYEE",
      note: "Customer confirmed resolution.",
    });
    assert.equal(closed.status, "CLOSED");
  } finally {
    await service.softDelete(ticket.id);
  }
});

test("mock physical-ticket field jobs can enter the material-request workflow", async () => {
  const service = new TicketService(new MockTicketRepository());
  const ticket = await service.create({
    customerId: "MOCK-CUSTOMER",
    issueType: "PHYSICAL_LINE",
    issue: "Mock field-job material request regression",
    priority: "MEDIUM",
  });

  try {
    const created = await service.createFieldJob(
      ticket.id,
      { notes: "Inspect before requesting materials." },
      "MOCK-EMPLOYEE",
      true,
    );
    const fieldJobId = String(created.fieldJobs[0]?.["id"] ?? "");
    assert.ok(fieldJobId);
    assert.equal(created.status, "ASSIGNED");

    const waiting = await service.createMaterialRequest(ticket.id, {
      inventoryItemId: "MOCK-ITEM",
      quantity: 1,
      fieldJobId,
    }, "MOCK-EMPLOYEE", true);
    assert.equal(waiting.status, "WAITING_MATERIAL");
    assert.equal(waiting.fieldJobs[0]?.["status"], "WAITING_MATERIAL");
    assert.equal(waiting.materialRequests[0]?.status, "REQUESTED");
  } finally {
    await service.softDelete(ticket.id);
  }
});
