import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import test from "node:test";

import { PaymentStatus, ServiceLifecycleStatus } from "@prisma/client";

import { prisma } from "../src/database/prisma.js";
import {
  processPrepaidRenewal,
  runScheduledLifecycleSweep,
} from "../src/modules/billing-grace.service.js";
import { createBillingRouter } from "../src/modules/billing.js";
import { PrismaBillingRepository } from "../src/modules/billing.prisma-repository.js";

const expiry = new Date("2099-01-10T00:00:00.000Z");
const graceCutoff = new Date("2099-01-13T00:00:00.000Z");

test("prepaid lifecycle transitions and renewals are idempotent", async () => {
  const unique = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `BILLING-LIFECYCLE-${unique}`,
      type: "HOME",
      name: "Billing Lifecycle Test",
    },
    select: { id: true },
  });

  const policy = await prisma.billingPolicy.create({
    data: {
      business_id: `BILLING-POLICY-${unique}`,
      name: "Lifecycle integration test",
      grace_period_days: 3,
      auto_suspend_enabled: true,
    },
    select: { id: true },
  });
  const graceService = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      billing_policy_id: policy.id,
      service_type: "INTERNET",
      status: ServiceLifecycleStatus.ACTIVE,
      original_expiry_at: expiry,
    },
    select: { id: true },
  });
  const graceRenewalService = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      billing_policy_id: policy.id,
      service_type: "INTERNET",
      status: ServiceLifecycleStatus.GRACE_PERIOD,
      original_expiry_at: expiry,
      effective_cutoff_at: graceCutoff,
      grace_granted_at: expiry,
    },
    select: { id: true },
  });
  const suspendedService = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      billing_policy_id: policy.id,
      service_type: "INTERNET",
      status: ServiceLifecycleStatus.SUSPENDED,
      original_expiry_at: expiry,
      effective_cutoff_at: graceCutoff,
      grace_granted_at: expiry,
      suspended_at: graceCutoff,
    },
    select: { id: true },
  });
  const gracePayment = await prisma.payment.create({
    data: {
      business_id: `BILLING-PAYMENT-GRACE-${unique}`,
      customer_id: customer.id,
      amount: 100,
      status: PaymentStatus.PAID,
      paid_at: new Date("2099-01-11T00:00:00.000Z"),
    },
    select: { id: true },
  });
  const suspendedPayment = await prisma.payment.create({
    data: {
      business_id: `BILLING-PAYMENT-SUSPENDED-${unique}`,
      customer_id: customer.id,
      amount: 100,
      status: PaymentStatus.PAID,
      paid_at: new Date("2099-01-14T00:00:00.000Z"),
    },
    select: { id: true },
  });

  const suspendKey = `suspend:${graceService.id}:2099-01-13`;
  const renewalKey = `renewal:${graceRenewalService.id}:${gracePayment.id}`;
  const reactivateKey = `renewal-reactivate:${suspendedService.id}:${suspendedPayment.id}`;
  try {
    const simultaneousSweeps = await Promise.all([
      runScheduledLifecycleSweep(expiry, [graceService.id]),
      runScheduledLifecycleSweep(expiry, [graceService.id]),
    ]);
    assert.equal(
      simultaneousSweeps.filter(({ graceEntered }) => graceEntered.includes(graceService.id))
        .length,
      1,
    );
    assert.deepEqual(
      simultaneousSweeps.find(({ graceEntered }) => graceEntered.length > 0)?.suspended,
      [],
    );
    const graceRecord = await prisma.customerService.findUniqueOrThrow({
      where: { id: graceService.id },
    });
    assert.equal(graceRecord.status, ServiceLifecycleStatus.GRACE_PERIOD);
    assert.equal(graceRecord.effective_cutoff_at?.toISOString(), graceCutoff.toISOString());

    const duplicateGraceSweep = await runScheduledLifecycleSweep(expiry, [graceService.id]);
    assert.deepEqual(duplicateGraceSweep.graceEntered, []);
    assert.equal(
      await prisma.billingLifecycleEvent.count({
        where: { service_id: graceService.id, event_type: "GRACE_ENTERED" },
      }),
      1,
    );

    const suspended = await runScheduledLifecycleSweep(graceCutoff, [graceService.id]);
    assert.deepEqual(suspended.suspended, [graceService.id]);
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: graceService.id } })).status,
      ServiceLifecycleStatus.SUSPENDED,
    );
    const suspendTask = await prisma.provisioningTask.findUnique({
      where: { idempotency_key: suspendKey },
    });
    assert.equal(suspendTask?.action, "SUSPEND_PPPOE_USER");
    const duplicateSuspensionSweep = await runScheduledLifecycleSweep(graceCutoff, [
      graceService.id,
    ]);
    assert.deepEqual(duplicateSuspensionSweep.suspended, []);
    assert.equal(
      await prisma.provisioningTask.count({ where: { idempotency_key: suspendKey } }),
      1,
    );

    const graceRenewal = await processPrepaidRenewal({
      serviceId: graceRenewalService.id,
      paymentTransactionId: gracePayment.id,
      durationDays: 30,
      paidAt: new Date("2099-01-11T00:00:00.000Z"),
    });
    assert.equal(graceRenewal.alreadyProcessed, false);
    assert.equal(
      graceRenewal.service.original_expiry_at?.toISOString(),
      "2099-02-09T00:00:00.000Z",
    );
    assert.equal(graceRenewal.provisioningTaskId, null);
    const duplicateGraceRenewal = await processPrepaidRenewal({
      serviceId: graceRenewalService.id,
      paymentTransactionId: gracePayment.id,
      durationDays: 30,
      paidAt: new Date("2099-01-11T00:00:00.000Z"),
    });
    assert.equal(duplicateGraceRenewal.alreadyProcessed, true);
    assert.equal(
      duplicateGraceRenewal.service.original_expiry_at?.toISOString(),
      "2099-02-09T00:00:00.000Z",
    );
    assert.equal(
      await prisma.billingLifecycleEvent.count({ where: { idempotency_key: renewalKey } }),
      1,
    );

    const suspendedRenewal = await processPrepaidRenewal({
      serviceId: suspendedService.id,
      paymentTransactionId: suspendedPayment.id,
      durationDays: 30,
      paidAt: new Date("2099-01-14T00:00:00.000Z"),
    });
    assert.equal(suspendedRenewal.alreadyProcessed, false);
    assert.equal(
      suspendedRenewal.service.original_expiry_at?.toISOString(),
      "2099-02-13T00:00:00.000Z",
    );
    assert.ok(suspendedRenewal.provisioningTaskId);
    const reactivateTask = await prisma.provisioningTask.findUnique({
      where: { idempotency_key: reactivateKey },
    });
    assert.equal(reactivateTask?.action, "REACTIVATE_PPPOE_USER");
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: suspendedService.id } }))
        .status,
      ServiceLifecycleStatus.ACTIVE,
    );
    assert.equal(
      await prisma.billingLifecycleEvent.count({
        where: {
          service_id: suspendedService.id,
          idempotency_key: `renewal:${suspendedService.id}:${suspendedPayment.id}`,
          event_type: "PAYMENT_REACTIVATED",
        },
      }),
      1,
    );
  } finally {
    await prisma.provisioningTask.deleteMany({
      where: { idempotency_key: { in: [suspendKey, reactivateKey] } },
    });
    await prisma.billingLifecycleEvent.deleteMany({
      where: {
        service_id: { in: [graceService.id, graceRenewalService.id, suspendedService.id] },
      },
    });
    await prisma.customerService.deleteMany({
      where: { id: { in: [graceService.id, graceRenewalService.id, suspendedService.id] } },
    });
    await prisma.payment.deleteMany({
      where: { id: { in: [gracePayment.id, suspendedPayment.id] } },
    });
    await prisma.billingPolicy.delete({ where: { id: policy.id } });
    await prisma.auditLog.deleteMany({
      where: {
        entity_id: { in: [graceService.id, graceRenewalService.id, suspendedService.id] },
      },
    });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("billing lifecycle endpoints manage policies and service assignments", async () => {
  const unique = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `BILLING-API-${unique}`,
      type: "HOME",
      name: "Billing Lifecycle API Test",
    },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "INTERNET",
      status: ServiceLifecycleStatus.ACTIVE,
    },
    select: { id: true },
  });
  const app = express();
  app.use(express.json());
  app.use("/billing", createBillingRouter(new PrismaBillingRepository()));
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/billing`;
  let policyId: string | undefined;

  try {
    const createResponse = await fetch(`${baseUrl}/policies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        businessId: `BILLING-POLICY-API-${unique}`,
        name: "API lifecycle policy",
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()) as {
      data: { id: string; grace_period_days: number; auto_suspend_enabled: boolean };
    };
    policyId = created.data.id;
    assert.equal(created.data.grace_period_days, 3);
    assert.equal(created.data.auto_suspend_enabled, true);

    const updateResponse = await fetch(`${baseUrl}/policies/${policyId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gracePeriodDays: 5, reminderDaysBefore: [3, 1] }),
    });
    assert.equal(updateResponse.status, 200);

    const assignmentResponse = await fetch(`${baseUrl}/services/${service.id}/billing-policy`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ billingPolicyId: policyId }),
    });
    assert.equal(assignmentResponse.status, 200);

    const listResponse = await fetch(`${baseUrl}/policies`);
    const policies = (await listResponse.json()) as { data: Array<{ id: string }> };
    assert.ok(policies.data.some(({ id }) => id === policyId));

    const historyResponse = await fetch(`${baseUrl}/services/${service.id}/lifecycle-events`);
    const history = (await historyResponse.json()) as { data: unknown[] };
    assert.equal(historyResponse.status, 200);
    assert.deepEqual(history.data, []);
  } finally {
    server.close();
    await once(server, "close");
    await prisma.auditLog.deleteMany({
      where: {
        entity_id: { in: [policyId ?? "", service.id] },
        module: "billing",
      },
    });
    await prisma.customerService.delete({ where: { id: service.id } });
    if (policyId) await prisma.billingPolicy.delete({ where: { id: policyId } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});
