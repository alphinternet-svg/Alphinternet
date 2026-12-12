import assert from "node:assert/strict";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { createPrismaRadiusRepository } from "../src/modules/radius.prisma-repository.js";
import {
  ProvisioningServiceError,
  provisioningService,
} from "../src/modules/provisioning.service.js";
import { RadiusService } from "../src/modules/radius.service.js";

test("Service provisioning: activation and idempotency protection", async () => {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-PRV-${Date.now()}`,
      name: "Provisioning Test Customer",
      type: "HOME",
      status: "PENDING",
    },
  });

  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH_INTERNET",
      package_name: "Fiber 50Mbps",
      status: "PENDING_ACTIVATION",
    },
  });
  const otherService = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH_INTERNET",
      package_name: "Fiber 20Mbps",
      status: "PENDING_ACTIVATION",
    },
    select: { id: true },
  });

  const subscription = await prisma.subscription.create({
    data: {
      customer_id: customer.id,
      package_name: "Fiber 50Mbps",
      status: "PENDING",
    },
  });
  const radiusProfile = await prisma.radiusProfile.create({
    data: {
      business_id: `RPRO-PRV-${Date.now()}`,
      name: `Provisioning Profile ${Date.now()}`,
      status: "ACTIVE",
    },
  });
  const username = `user_${Date.now()}`;
  await new RadiusService(createPrismaRadiusRepository()).createUser({
    businessId: `RUSR-PRV-${Date.now()}`,
    customerId: customer.id,
    username,
    password: "ProvisioningSecure123!",
    radiusProfileId: radiusProfile.id,
    status: "PENDING",
  });

  const idempotencyKey = `idem-${Date.now()}`;

  // 1. Activate service with idempotency key
  const activation1 = await provisioningService.activateService({
    customerServiceId: service.id,
    subscriptionId: subscription.id,
    username,
    radiusProfileId: radiusProfile.id,
    idempotencyKey,
  });

  assert.equal(activation1.service.status, "ACTIVE");

  // Verify database records transitioned to ACTIVE
  const customerAfter = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(customerAfter?.status, "ACTIVE");
  assert.equal(customerAfter?.billing_status, "CURRENT");

  const subAfter = await prisma.subscription.findUnique({ where: { id: subscription.id } });
  assert.equal(subAfter?.status, "ACTIVE");
  const serviceAfter = await prisma.customerService.findUnique({ where: { id: service.id } });
  assert.equal(serviceAfter?.subscription_id, subscription.id);
  assert.equal(
    (await prisma.customerService.findUnique({ where: { id: otherService.id } }))?.status,
    "PENDING_ACTIVATION",
  );

  const entitlement = await prisma.radiusEntitlement.findFirst({
    where: { customer_id: customer.id },
  });
  assert.equal(entitlement?.state, "ACTIVE");

  // 2. Second activation call with same idempotency key must return existing result without re-executing
  const activation2 = await provisioningService.activateService({
    customerServiceId: service.id,
    subscriptionId: subscription.id,
    idempotencyKey,
  });

  assert.equal(activation2.alreadyProcessed, true);
  await assert.rejects(
    provisioningService.activateService({
      customerServiceId: otherService.id,
      idempotencyKey,
    }),
    (error: unknown) =>
      error instanceof ProvisioningServiceError && error.code === "idempotency_key_conflict",
  );
  await prisma.provisioningTask.update({
    where: { id: activation1.task.id },
    data: { status: "BLOCKED", retry_count: 2, error_message: "RADIUS profile missing." },
  });
  const requeued = await provisioningService.retryTask(activation1.task.id);
  assert.equal(requeued.status, "PENDING");
  assert.equal(requeued.retry_count, 0);
  assert.equal(requeued.error_message, null);
  await assert.rejects(
    provisioningService.retryTask(activation1.task.id),
    (error: unknown) =>
      error instanceof ProvisioningServiceError && error.code === "task_not_retryable",
  );

  // Cleanup
  await prisma.auditLog.deleteMany({
    where: { module: "provisioning", entity_id: activation1.task.id },
  });
  await prisma.provisioningTask.deleteMany({ where: { customer_id: customer.id } });
  await prisma.radiusEntitlement.deleteMany({ where: { customer_id: customer.id } });
  await prisma.radiusUser.deleteMany({ where: { customer_id: customer.id } });
  await prisma.radiusProfile.delete({ where: { id: radiusProfile.id } });
  await prisma.subscription.deleteMany({ where: { customer_id: customer.id } });
  await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
  await prisma.customer.delete({ where: { id: customer.id } });
});

test("Service provisioning: refuses activation without configured RADIUS credentials", async () => {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-PRV-NO-RAD-${Date.now()}`,
      name: "Unconfigured Provisioning Customer",
      type: "HOME",
      status: "PENDING",
    },
  });

  test("Service provisioning: terminated and soft-deleted services cannot be activated", async () => {
    const customer = await prisma.customer.create({
      data: {
        business_id: `CUST-PRV-TERMINAL-${Date.now()}`,
        name: "Terminal Provisioning Customer",
        type: "HOME",
        status: "ACTIVE",
      },
    });
    const services = await Promise.all([
      prisma.customerService.create({
        data: {
          customer_id: customer.id,
          service_type: "FTTH_INTERNET",
          status: "TERMINATED",
        },
      }),
      prisma.customerService.create({
        data: {
          customer_id: customer.id,
          service_type: "FTTH_INTERNET",
          status: "PENDING_ACTIVATION",
          deletedAt: new Date(),
        },
      }),
    ]);
    try {
      for (const service of services) {
        await assert.rejects(
          provisioningService.activateService({ customerServiceId: service.id }),
          (error: unknown) =>
            error instanceof ProvisioningServiceError &&
            error.code === "service_activation_denied",
        );
      }
      assert.equal(await prisma.provisioningTask.count({ where: { customer_id: customer.id } }), 0);
    } finally {
      await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
      await prisma.customer.delete({ where: { id: customer.id } });
    }
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH_INTERNET",
      package_name: "Fiber 50Mbps",
      status: "PENDING_ACTIVATION",
    },
  });

  try {
    await assert.rejects(
      provisioningService.activateService({ customerServiceId: service.id }),
      (error: unknown) =>
        error instanceof ProvisioningServiceError && error.code === "radius_user_not_configured",
    );
    assert.equal(
      (await prisma.customerService.findUnique({ where: { id: service.id } }))?.status,
      "PENDING_ACTIVATION",
    );
    assert.equal(
      (await prisma.customer.findUnique({ where: { id: customer.id } }))?.status,
      "PENDING",
    );
  } finally {
    await prisma.provisioningTask.deleteMany({ where: { customer_id: customer.id } });
    await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("Service provisioning: suspension, reactivation, and package change", async () => {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-SUS-${Date.now()}`,
      name: "Suspension Test Customer",
      type: "HOME",
      status: "ACTIVE",
    },
  });

  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH_INTERNET",
      package_name: "Fiber 100Mbps",
      status: "ACTIVE",
    },
  });

  const subscription = await prisma.subscription.create({
    data: {
      customer_id: customer.id,
      package_name: "Fiber 100Mbps",
      status: "ACTIVE",
    },
  });

  // Suspend
  const suspendResult = await provisioningService.suspendService({
    customerId: customer.id,
    reason: "Non-payment of invoice",
  });
  assert.equal(suspendResult.status, "SUSPENDED");

  const custSuspended = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(custSuspended?.status, "SUSPENDED");
  assert.equal(custSuspended?.billing_status, "SUSPENDED");

  const svcSuspended = await prisma.customerService.findUnique({ where: { id: service.id } });
  assert.equal(svcSuspended?.status, "SUSPENDED");

  // Reactivate
  const reactivateResult = await provisioningService.reactivateService({
    customerId: customer.id,
    reason: "Invoice paid via online portal",
  });
  assert.equal(reactivateResult.status, "ACTIVE");

  const custReactivated = await prisma.customer.findUnique({ where: { id: customer.id } });
  assert.equal(custReactivated?.status, "ACTIVE");
  assert.equal(custReactivated?.billing_status, "CURRENT");

  // Package Change
  const packageResult = await provisioningService.changePackage({
    customerServiceId: service.id,
    packageName: "Fiber 200Mbps Turbo",
    speed: "200M/200M",
  });
  assert.equal(packageResult.packageName, "Fiber 200Mbps Turbo");

  const svcChanged = await prisma.customerService.findUnique({ where: { id: service.id } });
  assert.equal(svcChanged?.package_name, "Fiber 200Mbps Turbo");

  // Cleanup
  await prisma.provisioningTask.deleteMany({ where: { customer_id: customer.id } });
  await prisma.subscription.deleteMany({ where: { customer_id: customer.id } });
  await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
  await prisma.customer.delete({ where: { id: customer.id } });
});

test("Service provisioning: selected-service suspension preserves sibling services", async () => {
  const suffix = Date.now();
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-PRV-SCOPE-${suffix}`,
      name: "Provisioning Scope Test Customer",
      type: "HOME",
      status: "ACTIVE",
      billing_status: "CURRENT",
    },
  });
  try {
    const profile = await prisma.radiusProfile.create({
      data: {
        business_id: `RPRO-PRV-SCOPE-${suffix}`,
        name: `Provisioning Scope Profile ${suffix}`,
        status: "ACTIVE",
      },
    });
    const fixtures = [];
    for (const label of ["A", "B"]) {
      const subscription = await prisma.subscription.create({
        data: {
          customer_id: customer.id,
          package_name: `Scope Package ${label}`,
          status: "ACTIVE",
        },
      });
      const service = await prisma.customerService.create({
        data: {
          customer_id: customer.id,
          subscription_id: subscription.id,
          service_type: "FTTH_INTERNET",
          package_name: `Scope Package ${label}`,
          status: "ACTIVE",
        },
      });
      const radiusUser = await prisma.radiusUser.create({
        data: {
          business_id: `RUSR-PRV-SCOPE-${label}-${suffix}`,
          customer_id: customer.id,
          username: `prv-scope-${label}-${suffix}`,
          password_hash: "scope-test-password-hash",
          radius_profile_id: profile.id,
          status: "ACTIVE",
        },
      });
      const entitlement = await prisma.radiusEntitlement.create({
        data: {
          business_id: `RENT-PRV-SCOPE-${label}-${suffix}`,
          customer_id: customer.id,
          customer_service_id: service.id,
          subscription_id: subscription.id,
          radius_user_id: radiusUser.id,
          radius_profile_id: profile.id,
          state: "ACTIVE",
        },
      });
      fixtures.push({ subscription, service, radiusUser, entitlement });
    }
    const [selected, sibling] = fixtures;

    await provisioningService.suspendService({
      customerId: customer.id,
      customerServiceId: selected.service.id,
      reason: "Selected service suspension",
    });

    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: selected.service.id } })).status,
      "SUSPENDED",
    );
    assert.equal(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: selected.subscription.id } })).status,
      "SUSPENDED",
    );
    assert.equal(
      (await prisma.radiusUser.findUniqueOrThrow({ where: { id: selected.radiusUser.id } })).status,
      "SUSPENDED",
    );
    assert.equal(
      (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: selected.entitlement.id } })).state,
      "SUSPENDED",
    );
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: sibling.service.id } })).status,
      "ACTIVE",
    );
    assert.equal(
      (await prisma.subscription.findUniqueOrThrow({ where: { id: sibling.subscription.id } })).status,
      "ACTIVE",
    );
    assert.equal(
      (await prisma.radiusUser.findUniqueOrThrow({ where: { id: sibling.radiusUser.id } })).status,
      "ACTIVE",
    );
    assert.equal(
      (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: sibling.entitlement.id } })).state,
      "ACTIVE",
    );
    const customerAfter = await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } });
    assert.equal(customerAfter.status, "ACTIVE");
    assert.equal(customerAfter.billing_status, "CURRENT");
  } finally {
    const tasks = await prisma.provisioningTask.findMany({
      where: { customer_id: customer.id },
      select: { id: true },
    });
    await prisma.auditLog.deleteMany({
      where: { entity_id: { in: [customer.id, ...tasks.map(({ id }) => id)] } },
    });
    await prisma.provisioningTask.deleteMany({ where: { customer_id: customer.id } });
    await prisma.radiusEntitlement.deleteMany({ where: { customer_id: customer.id } });
    await prisma.radiusUser.deleteMany({ where: { customer_id: customer.id } });
    await prisma.radiusProfile.deleteMany({ where: { business_id: `RPRO-PRV-SCOPE-${suffix}` } });
    await prisma.subscription.deleteMany({ where: { customer_id: customer.id } });
    await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

test("Service reconciliation: inconsistency detection and automatic alignment", async () => {
  // Create an inconsistent state: Customer is ACTIVE, but CustomerService is SUSPENDED
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-REC-${Date.now()}`,
      name: "Reconciliation Test Customer",
      type: "HOME",
      status: "ACTIVE",
      billing_status: "CURRENT",
    },
  });

  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH_INTERNET",
      package_name: "Fiber 50Mbps",
      status: "SUSPENDED", // Inconsistent!
    },
  });

  // Detect inconsistency
  const issues = await provisioningService.detectInconsistencies(customer.id);
  assert.ok(issues.length >= 1);
  assert.equal(issues[0].issue, "CUSTOMER_ACTIVE_SERVICE_SUSPENDED");

  // Reconcile
  const reconResult = await provisioningService.reconcileCustomer(customer.id);
  assert.equal(reconResult.reconciledStatus, "ACTIVE");

  // Verify service is now ACTIVE
  const svcReconciled = await prisma.customerService.findUnique({ where: { id: service.id } });
  assert.equal(svcReconciled?.status, "ACTIVE");

  // Re-check: no issues remaining
  const issuesAfter = await provisioningService.detectInconsistencies(customer.id);
  assert.equal(issuesAfter.length, 0);

  // Cleanup
  await prisma.customerService.deleteMany({ where: { customer_id: customer.id } });
  await prisma.customer.delete({ where: { id: customer.id } });
});
