import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import test from "node:test";

import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { ConnectionRequestService } from "../src/modules/connection-request.service.js";
import { publicConnectionRequestsRouter } from "../src/modules/connection-requests.js";

test("public connection request endpoint enforces origin, payload validation, and rate limits", async () => {
  const app = express();
  app.use(express.json());
  app.use("/connection-requests", publicConnectionRequestsRouter);
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/connection-requests`;
  const allowedOrigin = env.AUTH_ALLOWED_ORIGINS[0];
  assert.ok(allowedOrigin);

  try {
    const invalidOrigin = await fetch(baseUrl, {
      method: "POST",
      headers: { origin: "https://not-allowed.example", "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(invalidOrigin.status, 403);

    const missingOrigin = await fetch(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingOrigin.status, 403);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const invalidPayload = await fetch(baseUrl, {
        method: "POST",
        headers: { origin: allowedOrigin, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(invalidPayload.status, 400);
    }

    const rateLimited = await fetch(baseUrl, {
      method: "POST",
      headers: { origin: allowedOrigin, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(rateLimited.status, 429);
    assert.ok(Number(rateLimited.headers.get("retry-after")) > 0);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("installation completion creates one customer, service, and pending provisioning task", async () => {
  const service = new ConnectionRequestService();
  const unique = randomUUID();
  const popBusinessId = `TEST-POP-${unique}`;
  const mobile = `+8801${Math.floor(100000000 + Math.random() * 899999999)}`;
  const connectionRequestIds: string[] = [];
  const leadBusinessIds: string[] = [];
  const customerServiceIds: string[] = [];
  let customerId: string | undefined;
  let popId: string | undefined;
  let technicianId: string | undefined;

  await prisma.$connect();
  try {
    const pop = await prisma.pop.create({
      data: { business_id: popBusinessId, name: `Test POP ${unique}`, area: "Test area" },
      select: { id: true },
    });
    popId = pop.id;
    const technician = await prisma.technician.create({
      data: { name: `Test technician ${unique}`, status: "ACTIVE" },
      select: { id: true },
    });
    technicianId = technician.id;

    const created = await service.create({
      name: "Connection Workflow Test",
      mobile,
      email: `connection-${unique}@example.com`,
      customerType: "HOME",
      area: "Test area",
      address: "100 Test Street, Test area",
      packageId: "test-package",
      packageName: "Test 100",
      preferredInstallationAt: new Date(Date.now() + 86_400_000),
    });
    connectionRequestIds.push(created.id);
    leadBusinessIds.push(created.lead_business_id);

    await service.update(created.business_id, { workflowStatus: "UNDER_REVIEW" });
    await service.update(created.business_id, { workflowStatus: "APPROVED" });
    await service.update(created.business_id, {
      workflowStatus: "SCHEDULED",
      assignedPopId: pop.id,
      assignedTechnicianId: technician.id,
      preferredInstallationAt: new Date(Date.now() + 86_400_000),
    });
    await service.update(created.business_id, { workflowStatus: "INSTALLING" });
    const completed = await service.update(created.business_id, { workflowStatus: "COMPLETED" });
    if (completed.customer_service_id) customerServiceIds.push(completed.customer_service_id);
    const customerServiceId = completed.customer_service_id ?? undefined;
    assert.ok(customerServiceId);
    customerId = completed.customer_service?.customer_id ?? undefined;
    assert.ok(customerId);
    assert.equal(completed.workflow_status, "COMPLETED");
    assert.equal(completed.lead.business_id, leadBusinessIds[0]);

    const task = await prisma.provisioningTask.findUnique({
      where: { idempotency_key: `connection-request:${created.id}` },
    });
    assert.equal(task?.status, "PENDING");
    assert.equal(task?.customer_service_id, customerServiceId);

    await service.update(created.business_id, { workflowStatus: "COMPLETED" });
    assert.equal(
      await prisma.customerService.count({ where: { id: customerServiceId } }),
      1,
      "replaying completion must not create another service",
    );
    assert.equal(
      await prisma.customer.count({ where: { id: customerId } }),
      1,
      "installation must link the created customer profile",
    );
    const address = await prisma.customerAddress.findFirst({
      where: { customer_id: customerId },
    });
    assert.equal(address?.address_line_1, "100 Test Street, Test area");

    const secondRequest = await service.create({
      name: "Connection Workflow Test Follow-up",
      mobile,
      email: `connection-${unique}@example.com`,
      customerType: "HOME",
      area: "Second test area",
      address: "101 Test Street, Second area",
      packageName: "Test 100",
    });
    connectionRequestIds.push(secondRequest.id);
    leadBusinessIds.push(secondRequest.lead_business_id);
    await service.update(secondRequest.business_id, { workflowStatus: "UNDER_REVIEW" });
    await service.update(secondRequest.business_id, { workflowStatus: "APPROVED" });
    await service.update(secondRequest.business_id, {
      workflowStatus: "SCHEDULED",
      assignedPopId: pop.id,
      assignedTechnicianId: technician.id,
      preferredInstallationAt: new Date(Date.now() + 86_400_000),
    });
    await service.update(secondRequest.business_id, { workflowStatus: "INSTALLING" });
    const secondCompleted = await service.update(secondRequest.business_id, {
      workflowStatus: "COMPLETED",
    });
    if (secondCompleted.customer_service_id) {
      customerServiceIds.push(secondCompleted.customer_service_id);
    }
    assert.equal(secondCompleted.customer_service?.customer_id, customerId);
    assert.equal(
      await prisma.customerAddress.count({ where: { customer_id: customerId } }),
      2,
      "a reused customer must retain the new service address",
    );
    assert.equal(
      await prisma.customerAddress.count({ where: { customer_id: customerId, is_primary: true } }),
      1,
      "a second installation address must not become a duplicate primary address",
    );
  } finally {
    for (const id of connectionRequestIds) {
      await prisma.provisioningTask.deleteMany({
        where: { idempotency_key: `connection-request:${id}` },
      });
    }
    for (const businessId of leadBusinessIds) {
      const lead = await prisma.lead.findUnique({
        where: { business_id: businessId },
        select: { id: true },
      });
      if (lead) {
        await prisma.leadStatusHistory.deleteMany({ where: { lead_id: lead.id } });
        await prisma.lead.delete({ where: { id: lead.id } });
      }
    }
    for (const id of customerServiceIds) {
      await prisma.customerService.deleteMany({ where: { id } });
    }
    if (customerId) {
      await prisma.customerContact.deleteMany({ where: { customer_id: customerId } });
      await prisma.customerAddress.deleteMany({ where: { customer_id: customerId } });
      await prisma.customer.deleteMany({ where: { id: customerId } });
    }
    if (popId) await prisma.pop.deleteMany({ where: { id: popId } });
    if (technicianId) await prisma.technician.deleteMany({ where: { id: technicianId } });
  }
});
