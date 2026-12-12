import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import {
  executeProvisioningTask,
  ProvisioningTaskBlockedError,
  runProvisioningTaskBatch,
} from "../src/modules/provisioning-worker.js";

test("provisioning worker claims tasks once and records completion", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `PRV-WORKER-${suffix}`, name: "Provisioning Worker Test", type: "HOME" },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-TASK-${suffix}`,
      customer_id: customer.id,
      action: "REACTIVATE",
      status: "PENDING",
    },
    select: { id: true, business_id: true },
  });
  try {
    let executionCount = 0;
    const execute = async () => {
      executionCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return "[SIMULATED] RADIUS authorization state confirmed.";
    };
    const results = await Promise.all([
      runProvisioningTaskBatch({ execute, taskIds: [task.id] }),
      runProvisioningTaskBatch({ execute, taskIds: [task.id] }),
    ]);

    assert.equal(executionCount, 1);
    assert.equal(results.flatMap((result) => result.completed).length, 1);
    const persisted = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(persisted.status, "COMPLETED");
    assert.equal(persisted.result_message, "[SIMULATED] RADIUS authorization state confirmed.");
    assert.equal(persisted.execution_simulated, true);
    assert.equal(persisted.error_message, null);
    assert.equal(persisted.locked_until, null);

    const audits = await prisma.auditLog.findMany({
      where: { module: "provisioning", entity_id: task.id },
      select: { entity_type: true },
    });
    assert.ok(audits.some(({ entity_type }) => entity_type === "TASK_PROCESSING"));
    assert.ok(audits.some(({ entity_type }) => entity_type === "TASK_COMPLETED"));
  } finally {
    await prisma.auditLog.deleteMany({ where: { module: "provisioning", entity_id: task.id } });
    await prisma.provisioningTask.delete({ where: { id: task.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("provisioning worker fences status writes with the current lease token", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `PRV-FENCE-${suffix}`, name: "Provisioning Fence Test", type: "HOME" },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-FENCE-TASK-${suffix}`,
      customer_id: customer.id,
      action: "REACTIVATE",
      status: "PENDING",
    },
    select: { id: true, business_id: true },
  });
  try {
    const result = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: async () => {
        await prisma.provisioningTask.update({
          where: { id: task.id },
          data: { lease_token: randomUUID() },
        });
        return "Stale worker result.";
      },
    });
    assert.deepEqual(result.skipped, [task.business_id]);
    const persisted = await prisma.provisioningTask.findUniqueOrThrow({
      where: { id: task.id },
    });
    assert.equal(persisted.status, "PROCESSING");
    assert.equal(persisted.result_message, null);
  } finally {
    await prisma.auditLog.deleteMany({ where: { module: "provisioning", entity_id: task.id } });
    await prisma.provisioningTask.delete({ where: { id: task.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("provisioning worker retries transient failures and blocks unconfigured tasks", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `PRV-RETRY-${suffix}`, name: "Provisioning Retry Test", type: "HOME" },
    select: { id: true },
  });
  const retryTask = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-RETRY-TASK-${suffix}`,
      customer_id: customer.id,
      action: "SUSPEND",
      status: "PENDING",
      max_retries: 2,
    },
    select: { id: true },
  });
  const blockedTask = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-BLOCKED-TASK-${suffix}`,
      customer_id: customer.id,
      action: "ACTIVATE",
      status: "PENDING",
    },
    select: { id: true },
  });
  try {
    const now = new Date("2099-01-01T00:00:00.000Z");
    const first = await runProvisioningTaskBatch({
      now,
      taskIds: [retryTask.id, blockedTask.id],
      execute: async (task) => {
        if (task.id === blockedTask.id) {
          throw new ProvisioningTaskBlockedError("RADIUS profile setup is required.");
        }
        throw new Error("NAS timeout.");
      },
    });
    assert.equal(first.retried.length, 1);
    assert.equal(first.blocked.length, 1);

    const retryState = await prisma.provisioningTask.findUniqueOrThrow({
      where: { id: retryTask.id },
    });
    assert.equal(retryState.status, "RETRY");
    assert.equal(retryState.retry_count, 1);
    assert.equal(retryState.error_message, "NAS timeout.");
    assert.ok(retryState.next_retry_at && retryState.next_retry_at > now);
    assert.equal(
      (await prisma.provisioningTask.findUniqueOrThrow({ where: { id: blockedTask.id } })).status,
      "BLOCKED",
    );

    const early = await runProvisioningTaskBatch({
      now: new Date(now.getTime() + 10_000),
      taskIds: [retryTask.id, blockedTask.id],
      execute: async () => "Should not run before retry deadline.",
    });
    assert.deepEqual(early.completed, []);

    const due = await runProvisioningTaskBatch({
      now: new Date(now.getTime() + 30_000),
      taskIds: [retryTask.id, blockedTask.id],
      execute: async () => "NAS acknowledged disconnect.",
    });
    assert.deepEqual(due.completed, [`PRV-RETRY-TASK-${suffix}`]);
    assert.equal(
      (await prisma.provisioningTask.findUniqueOrThrow({ where: { id: retryTask.id } })).retry_count,
      1,
    );

    const audits = await prisma.auditLog.findMany({
      where: { module: "provisioning", entity_id: { in: [retryTask.id, blockedTask.id] } },
      select: { entity_type: true },
    });
    assert.ok(audits.some(({ entity_type }) => entity_type === "TASK_RETRY"));
    assert.ok(audits.some(({ entity_type }) => entity_type === "TASK_BLOCKED"));
  } finally {
    await prisma.auditLog.deleteMany({
      where: {
        module: "provisioning",
        entity_id: { in: [retryTask.id, blockedTask.id] },
      },
    });
    await prisma.provisioningTask.deleteMany({ where: { id: { in: [retryTask.id, blockedTask.id] } } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("provisioning worker marks exhausted retries as failed", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `PRV-FAILED-${suffix}`, name: "Provisioning Failure Test", type: "HOME" },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-FAILED-TASK-${suffix}`,
      customer_id: customer.id,
      action: "SUSPEND",
      status: "PENDING",
      max_retries: 1,
    },
    select: { id: true },
  });
  try {
    const result = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: async () => {
        throw new Error("NAS rejected disconnect.");
      },
    });
    assert.equal(result.failed.length, 1);
    const persisted = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(persisted.status, "FAILED");
    assert.equal(persisted.retry_count, 1);
    assert.equal(persisted.next_retry_at, null);
    const audits = await prisma.auditLog.findMany({
      where: { module: "provisioning", entity_id: task.id },
      select: { entity_type: true },
    });
    assert.ok(audits.some(({ entity_type }) => entity_type === "TASK_FAILED"));
  } finally {
    await prisma.auditLog.deleteMany({ where: { module: "provisioning", entity_id: task.id } });
    await prisma.provisioningTask.delete({ where: { id: task.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("suspension is retried until the live NAS confirms the disconnect", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `PRV-COA-${suffix}`, name: "Provisioning NAS Test", type: "HOME" },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: { customer_id: customer.id, service_type: "INTERNET", status: "SUSPENDED" },
    select: { id: true },
  });
  const user = await prisma.radiusUser.create({
    data: {
      business_id: `PRV-COA-USER-${suffix}`,
      username: `prv-coa-${suffix}`,
      customer_id: customer.id,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `PRV-COA-ENT-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      radius_user_id: user.id,
      state: "SUSPENDED",
    },
    select: { id: true },
  });
  const nas = await prisma.nasDevice.create({
    data: {
      business_id: `PRV-COA-NAS-${suffix}`,
      identifier: `prv-coa-${suffix}`,
      name: "Provisioning worker test NAS",
      enabled: true,
    },
    select: { id: true },
  });
  const session = await prisma.radiusAccountSession.create({
    data: {
      business_id: `PRV-COA-SESSION-${suffix}`,
      session_id: `session-${suffix}`,
      radius_user_id: user.id,
      nas_device_id: nas.id,
      state: "STARTED",
    },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PRV-COA-TASK-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      action: "SUSPEND",
      status: "PENDING",
    },
    select: { id: true },
  });
  try {
    const simulated = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: (claimedTask) =>
        executeProvisioningTask(claimedTask, {
          sendDisconnect: async () => ({
            delivered: true,
            simulated: true,
            action: "disconnect",
            nasDeviceId: nas.id,
            nasIdentifier: `prv-coa-${suffix}`,
            source: "mock",
            message: "Simulated disconnect.",
          }),
        }),
    });
    assert.deepEqual(simulated.retried, [`PRV-COA-TASK-${suffix}`]);
    assert.equal(
      (await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } })).status,
      "RETRY",
    );

    const acknowledgedAt = new Date(Date.now() + 30_000);
    const acknowledged = await runProvisioningTaskBatch({
      taskIds: [task.id],
      now: acknowledgedAt,
      execute: (claimedTask) =>
        executeProvisioningTask(claimedTask, {
          sendDisconnect: async () => ({
            delivered: true,
            simulated: false,
            action: "disconnect",
            nasDeviceId: nas.id,
            nasIdentifier: `prv-coa-${suffix}`,
            source: "live",
            message: "NAS acknowledged disconnect.",
          }),
        }),
    });
    assert.deepEqual(acknowledged.completed, [`PRV-COA-TASK-${suffix}`]);
    const persisted = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(persisted.status, "COMPLETED");
    assert.equal(persisted.result_message, "NAS acknowledged disconnect for 1 active session(s).");
    assert.equal(persisted.retry_count, 1);
  } finally {
    await prisma.auditLog.deleteMany({ where: { module: "provisioning", entity_id: task.id } });
    await prisma.provisioningTask.delete({ where: { id: task.id } });
    await prisma.radiusAccountSession.delete({ where: { id: session.id } });
    await prisma.radiusEntitlement.delete({ where: { id: entitlement.id } });
    await prisma.nasDevice.delete({ where: { id: nas.id } });
    await prisma.radiusUser.delete({ where: { id: user.id } });
    await prisma.customerService.delete({ where: { id: service.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});
