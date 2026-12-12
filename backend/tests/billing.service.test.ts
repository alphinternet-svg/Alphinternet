import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { InvoiceStatus, PaymentStatus } from "@prisma/client";

import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { app } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth-session.js";
import { MockBillingRepository } from "../src/modules/billing.mock-repository.js";
import { PrismaBillingRepository } from "../src/modules/billing.prisma-repository.js";
import { BillingService, BillingServiceError } from "../src/modules/billing.service.js";
import { runBillingEnforcement } from "../src/modules/billing-enforcement.js";
import {
  addBillingMonths,
  billingCycleMonths,
  nextAnchoredExpiry,
  prepaidStatusForDate,
} from "../src/modules/billing-cycle.js";

test("date-to-date billing preserves the original day and grace boundary", () => {
  const originalExpiry = new Date("2024-01-31T00:00:00.000Z");
  assert.equal(billingCycleMonths("MONTHLY"), 1);
  assert.equal(billingCycleMonths("QUARTERLY"), 3);
  assert.equal(billingCycleMonths("unsupported"), null);
  assert.equal(addBillingMonths(originalExpiry, 1).toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(addBillingMonths(originalExpiry, 2).toISOString(), "2024-03-31T00:00:00.000Z");
  assert.equal(
    nextAnchoredExpiry(originalExpiry, 1, new Date("2024-02-29T00:00:00.000Z")).toISOString(),
    "2024-03-31T00:00:00.000Z",
  );
  assert.equal(
    prepaidStatusForDate(
      new Date("2026-04-10T00:00:00.000Z"),
      3,
      new Date("2026-04-09T00:00:00.000Z"),
    ),
    "ACTIVE",
  );
  assert.equal(
    prepaidStatusForDate(
      new Date("2026-04-10T00:00:00.000Z"),
      3,
      new Date("2026-04-12T00:00:00.000Z"),
    ),
    "GRACE_PERIOD",
  );
  assert.equal(
    prepaidStatusForDate(
      new Date("2026-04-10T00:00:00.000Z"),
      3,
      new Date("2026-04-13T00:00:00.000Z"),
    ),
    "SUSPENDED",
  );
});

test("scheduled prepaid enforcement keeps grace active and queues idempotent suspension", async () => {
  const unique = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `BILLING-ENFORCEMENT-${unique}`,
      type: "HOME",
      name: "Billing Enforcement Test",
    },
    select: { id: true },
  });
  const subscription = await prisma.subscription.create({
    data: {
      customer_id: customer.id,
      package_name: "Test Monthly",
      billing_cycle: "MONTHLY",
      status: "ACTIVE",
      start_date: new Date("2098-12-10T00:00:00.000Z"),
      expire_date: new Date("2099-01-10T00:00:00.000Z"),
      original_expire_date: new Date("2099-01-10T00:00:00.000Z"),
      grace_period_days: 3,
    },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      subscription_id: subscription.id,
      service_type: "INTERNET",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const invoice = await prisma.invoice.create({
    data: {
      business_id: `BILLING-INVOICE-${unique}`,
      customer_id: customer.id,
      subscription_id: subscription.id,
      amount: 100,
      total: 100,
      due_date: new Date("2099-01-09T00:00:00.000Z"),
      status: InvoiceStatus.DUE,
    },
    select: { id: true },
  });
  const key = `suspend:${service.id}:2099-01-13`;
  try {
    const grace = await runBillingEnforcement(new Date("2099-01-10T12:00:00.000Z"), "UTC");
    assert.deepEqual(grace.graceSubscriptions, [subscription.id]);
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: service.id } })).status,
      "GRACE_PERIOD",
    );
    assert.equal(
      (await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status,
      InvoiceStatus.GRACE_PERIOD,
    );

    const suspended = await runBillingEnforcement(new Date("2099-01-13T00:00:00.000Z"), "UTC");
    assert.deepEqual(suspended.suspendedSubscriptions, [subscription.id]);
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: service.id } })).status,
      "SUSPENDED",
    );
    assert.equal(
      await prisma.provisioningTask.count({ where: { idempotency_key: key, status: "PENDING" } }),
      1,
    );

    await runBillingEnforcement(new Date("2099-01-14T00:00:00.000Z"), "UTC");
    assert.equal(await prisma.provisioningTask.count({ where: { idempotency_key: key } }), 1);
  } finally {
    await prisma.provisioningTask.deleteMany({ where: { idempotency_key: key } });
    await prisma.billingLifecycleEvent.deleteMany({ where: { service_id: service.id } });
    await prisma.invoiceStatusHistory.deleteMany({ where: { invoice_id: invoice.id } });
    await prisma.invoice.delete({ where: { id: invoice.id } });
    await prisma.customerService.delete({ where: { id: service.id } });
    await prisma.subscription.delete({ where: { id: subscription.id } });
    await prisma.auditLog.deleteMany({
      where: { entity_id: { in: [subscription.id, invoice.id, service.id] } },
    });
    await prisma.customer.delete({ where: { id: customer.id } });
  }
});

async function cleanupBillingFixture({
  customerId,
  subscriptionId,
  invoiceId,
  paymentId,
}: {
  customerId?: string;
  subscriptionId?: string;
  invoiceId?: string;
  paymentId?: string;
}) {
  const invoiceIds = invoiceId
    ? [invoiceId]
    : customerId
      ? await prisma.invoice
          .findMany({ where: { customer_id: customerId }, select: { id: true } })
          .then((records) => records.map(({ id }) => id))
      : [];
  const subscriptionIds = subscriptionId
    ? [subscriptionId]
    : customerId
      ? (
          await prisma.subscription.findMany({
            where: { customer_id: customerId },
            select: { id: true },
          })
        ).map(({ id }) => id)
      : [];
  const paymentIds = paymentId
    ? [paymentId]
    : invoiceIds.length > 0
      ? (
          await prisma.payment.findMany({
            where: {
              OR: [
                { invoice_id: { in: invoiceIds } },
                ...(customerId ? [{ customer_id: customerId }] : []),
              ],
            },
            select: { id: true },
          })
        ).map(({ id }) => id)
      : customerId
        ? (
            await prisma.payment.findMany({
              where: { customer_id: customerId },
              select: { id: true },
            })
          ).map(({ id }) => id)
        : [];
  const allocations = await prisma.paymentAllocation.findMany({
    where: {
      OR: [
        ...(paymentIds.length > 0 ? [{ payment_id: { in: paymentIds } }] : []),
        ...(invoiceIds.length > 0 ? [{ invoice_id: { in: invoiceIds } }] : []),
      ],
    },
    select: { id: true, payment_id: true, invoice_id: true },
  });
  const entityIds = [
    ...invoiceIds,
    ...subscriptionIds,
    ...paymentIds,
    ...allocations.map(({ id }) => id),
  ];
  if (entityIds.length > 0) {
    await prisma.auditLog.deleteMany({
      where: { module: "billing", entity_id: { in: entityIds } },
    });
  }
  if (invoiceIds.length > 0) {
    await prisma.invoiceStatusHistory.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await prisma.suspensionEvent.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await prisma.reconnectionEvent.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
  }
  if (allocations.length > 0) {
    await prisma.paymentAllocation.deleteMany({
      where: { id: { in: allocations.map(({ id }) => id) } },
    });
  }
  if (paymentIds.length > 0) {
    await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  }
  if (invoiceIds.length > 0) {
    await prisma.invoiceItem.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
  }
  if (subscriptionIds.length > 0) {
    await prisma.subscription.deleteMany({ where: { id: { in: subscriptionIds } } });
  }
  if (customerId) {
    await prisma.provisioningTask.deleteMany({
      where: {
        customer_id: customerId,
        idempotency_key: { startsWith: "billing-reconnection:" },
      },
    });
    await prisma.customerService.deleteMany({ where: { customer_id: customerId } });
    await prisma.customerPackage.deleteMany({ where: { customer_id: customerId } });
    await prisma.customer.delete({ where: { id: customerId } }).catch(() => undefined);
  }
}

test("billing service works with PostgreSQL repository and explicit mock mode", async (t) => {
  await prisma.$connect();

  const service = new BillingService(new PrismaBillingRepository());
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `BILLING-TEST-${suffix}`,
      type: "HOME",
      name: `Temporary billing test ${suffix}`,
    },
  });

  const actorEmployee = await prisma.employee.findFirst({
    where: { status: "ACTIVE" },
    select: { id: true, full_name: true },
  });
  assert.ok(actorEmployee, "active employee required for billing audit assertions");
  const actor = { employeeId: actorEmployee.id, fullName: actorEmployee.full_name };

  try {
    await t.test("lists subscriptions and loads a detail record", async () => {
      const list = await service.listSubscriptions({ page: 1, limit: 20 });
      assert.ok(list.total >= 1);
      assert.ok(list.data.length >= 1);
      const record = list.data[0];
      assert.ok(record.id);
      const detail = await service.getSubscription(record.id);
      assert.equal(detail.id, record.id);
    });

    await t.test("creates and updates a subscription with valid data", async () => {
      const subscription = await service.createSubscription(
        {
          customerId: customer.id,
          packageName: `Billing package ${randomUUID()}`,
          billingCycle: "MONTHLY",
          status: "ACTIVE",
          startDate: new Date().toISOString(),
        },
        actor,
      );
      assert.equal(subscription.customerId, customer.id);
      assert.equal(subscription.packageName.includes("Billing package"), true);
      assert.ok(subscription.expireDate);
      assert.equal(subscription.originalExpireDate, subscription.expireDate);
      assert.equal(subscription.gracePeriodDays, 0);

      const updated = await service.updateSubscription(
        subscription.id,
        {
          status: "PAUSED",
          billingCycle: "MONTHLY",
        },
        actor,
      );
      assert.equal(updated.id, subscription.id);
      assert.equal(updated.billingCycle, "MONTHLY");
      assert.equal(updated.status, "PAUSED");
      await assert.rejects(
        service.updateSubscription(subscription.id, { status: "NOT_A_STATUS" }, actor),
        (error: unknown) =>
          error instanceof BillingServiceError && error.code === "invalid_subscription_transition",
      );
      const reactivated = await service.updateSubscription(
        subscription.id,
        { status: "ACTIVE" },
        actor,
      );
      assert.equal(reactivated.status, "ACTIVE");
      const cancelled = await service.updateSubscription(
        subscription.id,
        { status: "CANCELLED" },
        actor,
      );
      assert.equal(cancelled.status, "CANCELLED");
      await assert.rejects(
        service.updateSubscription(subscription.id, { status: "ACTIVE" }, actor),
        (error: unknown) =>
          error instanceof BillingServiceError && error.code === "invalid_subscription_transition",
      );
      const subscriptionAudit = await prisma.auditLog.findFirst({
        where: {
          actor_id: actor.employeeId,
          module: "billing",
          entity_type: "Subscription",
          entity_id: subscription.id,
          action: "STATUS_CHANGE",
        },
      });
      assert.ok(subscriptionAudit);
    });

    await t.test(
      "rejects invalid invoice status transitions and invalid customer record",
      async () => {
        const invoice = await service.createInvoice({
          customerId: customer.id,
          period: `TEST-${randomUUID()}`,
          amount: 1000,
          dueDate: new Date(Date.now() + 86400000).toISOString(),
          description: "Test invoice",
        });
        assert.equal(invoice.total, 1000);
        const editableDraft = await service.createInvoice({
          customerId: customer.id,
          period: `EDIT-${randomUUID()}`,
          amount: 1000,
          description: "Draft invoice edit",
          status: "DRAFT",
        });
        const recalculatedDraft = await service.updateInvoice(editableDraft.id, {
          amount: 1250,
          discount: 100,
          adjustment: 25,
          lineItems: [
            { description: "Internet service", amount: 750 },
            { description: "Installation service", amount: 500 },
          ],
        });
        assert.equal(recalculatedDraft.amount, 1250);
        assert.equal(recalculatedDraft.discount, 100);
        assert.equal(recalculatedDraft.taxableAmount, 1150);
        assert.equal(recalculatedDraft.total, 1175);
        assert.deepEqual(
          recalculatedDraft.items.map(({ description, amount }) => ({ description, amount })),
          [
            { description: "Internet service", amount: 750 },
            { description: "Installation service", amount: 500 },
          ],
        );
        await assert.rejects(
          service.updateInvoice(editableDraft.id, { discount: 1300 }),
          (error: unknown) =>
            error instanceof BillingServiceError && error.code === "invalid_tax_discount",
        );
        assert.equal((await service.getInvoice(editableDraft.id)).total, 1175);
        await assert.rejects(
          service.updateInvoice(invoice.id, { discount: 10 }),
          (error: unknown) =>
            error instanceof BillingServiceError && error.code === "invoice_not_draft",
        );
        await assert.rejects(
          service.updateInvoice(invoice.id, { status: "NOT_A_REAL_STATUS" as InvoiceStatus }),
          (error: unknown) =>
            error instanceof BillingServiceError && error.code === "invalid_invoice_transition",
        );
        await assert.rejects(
          service.createInvoice({
            customerId: "00000000-0000-0000-0000-000000000000",
            period: "BAD",
            amount: 50,
          }),
          (error: unknown) => error instanceof Error && error.message === "Customer not found",
        );
        await cleanupBillingFixture({ invoiceId: editableDraft.id });
        await cleanupBillingFixture({ invoiceId: invoice.id });
      },
    );

    await t.test("creates invoice items, totals, and payment allocation flows", async () => {
      const actorEmployee = await prisma.employee.findFirst({
        where: { status: "ACTIVE" },
        select: { id: true, full_name: true },
      });
      assert.ok(actorEmployee, "active employee required for billing audit assertions");

      const invoice = await service.createInvoice(
        {
          customerId: customer.id,
          period: `INV-${randomUUID()}`,
          amount: 1000,
          dueDate: new Date(Date.now() + 86400000).toISOString(),
          description: "Allocated invoice",
        },
        actor,
      );
      assert.equal(invoice.amount, 1000);
      assert.equal(invoice.total, 1000);
      assert.equal(invoice.items[0]?.description, "Allocated invoice");

      const pendingInvoice = await service.createInvoice(
        {
          customerId: customer.id,
          period: `PENDING-${randomUUID()}`,
          amount: 50,
          dueDate: new Date(Date.now() + 86400000).toISOString(),
          description: "Pending payment must not settle invoice",
        },
        actor,
      );
      await service.createPayment(
        {
          customerId: customer.id,
          invoiceId: pendingInvoice.id,
          amount: 50,
          method: "BANK_TRANSFER",
          reference: `PAY-${randomUUID()}`,
          status: PaymentStatus.PENDING,
        },
        actor,
      );
      assert.equal((await service.getInvoice(pendingInvoice.id)).dueAmount, 50);
      assert.equal(
        await prisma.paymentAllocation.count({ where: { invoice_id: pendingInvoice.id } }),
        0,
      );
      const reminder = await service.updateInvoice(
        invoice.id,
        { status: InvoiceStatus.REMINDER },
        actor,
      );
      assert.equal(reminder.status, InvoiceStatus.REMINDER);
      const gracePeriod = await service.updateInvoice(
        invoice.id,
        { status: InvoiceStatus.GRACE_PERIOD },
        actor,
      );
      assert.equal(gracePeriod.status, InvoiceStatus.GRACE_PERIOD);
      const suspended = await service.updateInvoice(
        invoice.id,
        { status: InvoiceStatus.SUSPENDED },
        actor,
      );
      assert.equal(suspended.status, InvoiceStatus.SUSPENDED);
      await assert.rejects(
        service.updateInvoice(invoice.id, { status: InvoiceStatus.REMINDER }, actor),
        (error: unknown) =>
          error instanceof BillingServiceError && error.code === "invalid_invoice_transition",
      );

      const invoiceAudit = await prisma.auditLog.findFirst({
        where: {
          actor_id: actorEmployee.id,
          module: "billing",
          entity_type: "Invoice",
          entity_id: invoice.id,
          action: "CREATE",
        },
      });
      assert.ok(invoiceAudit, "invoice create audit should be persisted");

      const firstPayment = await service.createPayment(
        {
          customerId: customer.id,
          invoiceId: invoice.id,
          amount: 400,
          method: "BANK_TRANSFER",
          reference: `PAY-${randomUUID()}`,
          status: PaymentStatus.PAID,
        },
        { employeeId: actorEmployee.id, fullName: actorEmployee.full_name },
      );
      assert.equal(firstPayment.amount, 400);
      const firstInvoice = await service.getInvoice(invoice.id);
      assert.equal(firstInvoice.dueAmount, 600);
      assert.equal(firstInvoice.status, InvoiceStatus.SUSPENDED);

      const beforeOverAllocation = await prisma.$transaction(async (tx) => ({
        payments: await tx.payment.count({ where: { invoice_id: invoice.id } }),
        allocations: await tx.paymentAllocation.count({ where: { invoice_id: invoice.id } }),
      }));
      await assert.rejects(
        service.createPayment({
          customerId: customer.id,
          invoiceId: invoice.id,
          amount: 700,
          method: "BANK_TRANSFER",
          reference: `PAY-${randomUUID()}`,
          status: PaymentStatus.PAID,
        }),
        (error: unknown) => error instanceof Error && error.message.includes("remaining") === true,
      );
      const afterOverAllocation = await prisma.$transaction(async (tx) => ({
        payments: await tx.payment.count({ where: { invoice_id: invoice.id } }),
        allocations: await tx.paymentAllocation.count({ where: { invoice_id: invoice.id } }),
      }));
      assert.deepEqual(afterOverAllocation, beforeOverAllocation);
      const afterFailedAllocation = await service.getInvoice(invoice.id);
      assert.equal(afterFailedAllocation.dueAmount, 600);
      assert.equal(afterFailedAllocation.status, InvoiceStatus.SUSPENDED);

      const paymentAudit = await prisma.auditLog.findFirst({
        where: {
          actor_id: actorEmployee.id,
          module: "billing",
          entity_type: "Payment",
          entity_id: firstPayment.id,
          action: "PAYMENT",
        },
      });
      assert.ok(paymentAudit, "payment create audit should be persisted");
      const firstAllocation = await prisma.paymentAllocation.findFirst({
        where: { payment_id: firstPayment.id, invoice_id: invoice.id },
      });
      assert.ok(firstAllocation);
      const allocationAudit = await prisma.auditLog.findFirst({
        where: {
          actor_id: actor.employeeId,
          module: "billing",
          entity_type: "PaymentAllocation",
          entity_id: firstAllocation.id,
          action: "PAYMENT",
        },
      });
      assert.ok(allocationAudit, "payment allocation audit should be persisted");

      const renewalSubscription = await prisma.subscription.create({
        data: {
          customer_id: customer.id,
          package_name: "Anchored monthly subscription",
          billing_cycle: "MONTHLY",
          status: "SUSPENDED",
          start_date: new Date("2023-12-31T00:00:00.000Z"),
          expire_date: new Date("2024-01-31T00:00:00.000Z"),
          original_expire_date: new Date("2024-01-31T00:00:00.000Z"),
        },
      });
      const renewalService = await prisma.customerService.create({
        data: {
          customer_id: customer.id,
          subscription_id: renewalSubscription.id,
          service_type: "INTERNET",
          status: "SUSPENDED",
        },
        select: { id: true },
      });
      const renewalInvoice = await prisma.invoice.create({
        data: {
          business_id: `BILLING-RENEWAL-${randomUUID()}`,
          customer_id: customer.id,
          subscription_id: renewalSubscription.id,
          amount: 50,
          total: 50,
          due_date: new Date("2024-01-31T00:00:00.000Z"),
          status: InvoiceStatus.SUSPENDED,
        },
      });
      const renewalPayment = await service.createPayment({
        customerId: customer.id,
        invoiceId: renewalInvoice.id,
        amount: 50,
        method: "BANK_TRANSFER",
        reference: `PAY-${randomUUID()}`,
        paidAt: "2024-01-31T12:00:00.000Z",
        status: PaymentStatus.PAID,
      });
      const renewedSubscription = await prisma.subscription.findUniqueOrThrow({
        where: { id: renewalSubscription.id },
      });
      assert.equal(renewedSubscription.status, "ACTIVE");
      assert.equal(
        renewedSubscription.original_expire_date?.toISOString(),
        "2024-02-29T00:00:00.000Z",
      );
      assert.equal(renewedSubscription.expire_date?.toISOString(), "2024-02-29T00:00:00.000Z");
      const renewedService = await prisma.customerService.findUniqueOrThrow({
        where: { id: renewalService.id },
      });
      assert.equal(renewedService.status, "ACTIVE");
      assert.equal(renewedService.original_expiry_at?.toISOString(), "2024-02-29T00:00:00.000Z");
      assert.equal(
        await prisma.provisioningTask.count({
          where: {
            customer_id: customer.id,
            idempotency_key: `renewal-reactivate:${renewalService.id}:${renewalPayment.id}`,
            status: "PENDING",
          },
        }),
        1,
      );

      const secondPayment = await service.createPayment(
        {
          customerId: customer.id,
          invoiceId: invoice.id,
          amount: 600,
          method: "BANK_TRANSFER",
          reference: `PAY-${randomUUID()}`,
          status: PaymentStatus.PAID,
        },
        actor,
      );
      assert.equal(secondPayment.amount, 600);
      const finalInvoice = await service.getInvoice(invoice.id);
      assert.equal(finalInvoice.dueAmount, 0);
      assert.equal(finalInvoice.status, InvoiceStatus.PAID);
      const allocations = await prisma.paymentAllocation.findMany({
        where: { invoice_id: invoice.id },
        orderBy: { createdAt: "asc" },
      });
      assert.equal(allocations.length, 2);
      assert.equal(
        allocations.reduce((sum, allocation) => sum + Number(allocation.amount), 0),
        1000,
      );
      const history = await prisma.invoiceStatusHistory.findMany({
        where: { invoice_id: invoice.id },
        orderBy: { createdAt: "asc" },
        select: { status: true },
      });
      assert.deepEqual(
        history.map(({ status }) => status),
        [
          InvoiceStatus.DUE,
          InvoiceStatus.REMINDER,
          InvoiceStatus.GRACE_PERIOD,
          InvoiceStatus.SUSPENDED,
          InvoiceStatus.PAID,
        ],
      );
      assert.equal(await prisma.suspensionEvent.count({ where: { invoice_id: invoice.id } }), 1);
      assert.equal(await prisma.reconnectionEvent.count({ where: { invoice_id: invoice.id } }), 1);

      await assert.rejects(
        service.createPayment({
          customerId: customer.id,
          invoiceId: invoice.id,
          amount: 1,
          method: "BANK_TRANSFER",
          reference: `PAY-${randomUUID()}`,
          status: PaymentStatus.PAID,
        }),
        (error: unknown) => error instanceof Error && error.message.includes("remaining") === true,
      );

      await cleanupBillingFixture({ invoiceId: invoice.id, paymentId: firstPayment.id });
      await cleanupBillingFixture({ paymentId: secondPayment.id });
    });

    await t.test(
      "uses Decimal-safe invoice totals and rejects invalid payment references",
      async () => {
        const invoice = await service.createInvoice({
          customerId: customer.id,
          period: `DECIMAL-${randomUUID()}`,
          amount: 10.11,
          discount: 0.1,
          adjustment: 0.01,
          description: "Decimal precision invoice",
        });
        assert.equal(invoice.total, 10.02);
        await assert.rejects(
          service.createPayment({
            customerId: customer.id,
            invoiceId: randomUUID(),
            amount: 1,
          }),
          (error: unknown) => error instanceof Error && error.message === "Invoice not found",
        );
        await cleanupBillingFixture({ invoiceId: invoice.id });
      },
    );

    await t.test("returns a billing summary for a customer", async () => {
      const invoice = await service.createInvoice({
        customerId: customer.id,
        period: `SUM-${randomUUID()}`,
        amount: 500,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        description: "Summary invoice",
      });
      const payment = await service.createPayment({
        customerId: customer.id,
        invoiceId: invoice.id,
        amount: 250,
        method: "CARD",
        reference: `PAY-${randomUUID()}`,
        status: PaymentStatus.PAID,
      });
      const summary = await service.getCustomerBillingSummary(customer.id);
      assert.ok(summary);
      assert.equal(summary.customerId, customer.id);
      assert.ok(summary.latestInvoice);
      assert.ok(summary.latestPayment);
      assert.ok(summary.paymentHistorySummary.totalPayments >= 1);
      await cleanupBillingFixture({ invoiceId: invoice.id, paymentId: payment.id });
    });

    await t.test("supports explicit mock repository selection", async () => {
      const mock = new MockBillingRepository();
      const mockList = await mock.listSubscriptions({ page: 1, limit: 10 });
      const mockInvoice = await mock.createInvoice({
        customerId: "mock-customer",
        amount: 250,
        dueDate: new Date().toISOString(),
        description: "Mock invoice",
      });
      assert.ok(Array.isArray(mockList.data));
      assert.equal(mockInvoice.amount, 250);
    });
  } finally {
    await cleanupBillingFixture({ customerId: customer.id });
    await prisma.$disconnect();
  }
});

test("authenticated billing HTTP writes persist audit identity and transactional state", async () => {
  await prisma.$connect();
  const suffix = randomUUID();
  const businessId = `BILLING-AUTH-${suffix}`;
  const password = `BillingTest-${randomUUID()}-Password`;
  const origin = env.AUTH_ALLOWED_ORIGINS[0] ?? "";
  const permissionNames = ["billing.read", "billing.update"] as const;
  const permissionFixtures: Array<{
    id: string;
    created: boolean;
    originalState: { active: boolean; deletedAt: Date | null } | null;
  }> = [];
  const employees: Array<{ id: string; businessId: string; email: string; password: string }> = [];
  let customerId: string | undefined;
  let server: ReturnType<typeof app.listen> | undefined;

  try {
    for (const name of permissionNames) {
      const existing = await prisma.permission.findUnique({
        where: { name },
        select: { id: true, active: true, deletedAt: true },
      });
      if (existing) {
        if (!existing.active || existing.deletedAt) {
          await prisma.permission.update({
            where: { id: existing.id },
            data: { active: true, deletedAt: null },
          });
        }
        permissionFixtures.push({
          id: existing.id,
          created: false,
          originalState: { active: existing.active, deletedAt: existing.deletedAt },
        });
      } else {
        const permission = await prisma.permission.create({
          data: { name, module: "billing", action: name.endsWith(".read") ? "read" : "update" },
          select: { id: true },
        });
        permissionFixtures.push({ id: permission.id, created: true, originalState: null });
      }
    }
    const customerRead = await prisma.permission.findUnique({
      where: { name: "customers.read" },
      select: { id: true, active: true, deletedAt: true },
    });
    assert.ok(customerRead?.active && !customerRead.deletedAt, "customers.read must be active");
    const activePermissions = [
      ...permissionFixtures.map(({ id }) => ({ permission_id: id })),
      { permission_id: customerRead.id },
    ];

    const customer = await prisma.customer.create({
      data: {
        business_id: `BILLING-AUTH-CUSTOMER-${suffix}`,
        type: "HOME",
        name: `Temporary authenticated billing customer ${suffix}`,
      },
      select: { id: true },
    });
    customerId = customer.id;
    await prisma.customerService.create({
      data: { customer_id: customer.id, service_type: "FIBER", status: "ACTIVE" },
    });

    const authorizedEmail = `billing-auth-${suffix}@example.invalid`;
    const unauthorizedEmail = `billing-noauth-${suffix}@example.invalid`;
    const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
    const authorized = await prisma.employee.create({
      data: {
        business_id: businessId,
        full_name: `Temporary billing auditor ${suffix}`,
        email: authorizedEmail,
        password_hash: passwordHash,
        status: "ACTIVE",
        access_state: "ACTIVE",
        permissions: { create: activePermissions },
      },
      select: { id: true },
    });
    const unauthorized = await prisma.employee.create({
      data: {
        business_id: `BILLING-NOAUTH-${suffix}`,
        full_name: `Temporary unauthorized billing employee ${suffix}`,
        email: unauthorizedEmail,
        password_hash: passwordHash,
        status: "ACTIVE",
        access_state: "ACTIVE",
      },
      select: { id: true },
    });
    employees.push(
      { id: authorized.id, businessId, email: authorizedEmail, password },
      {
        id: unauthorized.id,
        businessId: `BILLING-NOAUTH-${suffix}`,
        email: unauthorizedEmail,
        password,
      },
    );

    server = app.listen(0);
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;

    async function assertHttpStatus(response: Response, expectedStatus: number): Promise<void> {
      if (response.status !== expectedStatus) {
        assert.fail(
          `Expected HTTP ${expectedStatus}, received ${response.status}: ${await response.text()}`,
        );
      }
    }

    async function login(employee: (typeof employees)[number]): Promise<string> {
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ identifier: employee.businessId, password: employee.password }),
      });
      await assertHttpStatus(response, 200);
      const setCookie = response.headers.get("set-cookie");
      assert.ok(setCookie?.startsWith("alphinternet_session="));
      return setCookie.split(";")[0]!;
    }

    const authorizedCookie = await login(employees[0]!);
    const unauthorizedCookie = await login(employees[1]!);
    const anonymous = await fetch(`${baseUrl}/billing/invoices`, { headers: { origin } });
    assert.equal(anonymous.status, 401);
    const forbidden = await fetch(`${baseUrl}/billing/invoices`, {
      headers: { cookie: unauthorizedCookie, origin },
    });
    assert.equal(forbidden.status, 403);

    const headers = { cookie: authorizedCookie, origin };
    const subscriptionCreate = await fetch(`${baseUrl}/billing/subscriptions`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        packageName: `Authenticated ${suffix}`,
        billingCycle: "MONTHLY",
      }),
    });
    await assertHttpStatus(subscriptionCreate, 201);
    const subscriptionBody = (await subscriptionCreate.json()) as { data: { id: string } };
    const subscriptionId = subscriptionBody.data.id;
    const subscriptionList = await fetch(`${baseUrl}/billing/subscriptions`, { headers });
    assert.equal(subscriptionList.status, 200);
    const subscriptionDetail = await fetch(`${baseUrl}/billing/subscriptions/${subscriptionId}`, {
      headers,
    });
    assert.equal(subscriptionDetail.status, 200);
    const subscriptionUpdate = await fetch(`${baseUrl}/billing/subscriptions/${subscriptionId}`, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ status: "PAUSED" }),
    });
    await assertHttpStatus(subscriptionUpdate, 200);

    const spoofedInvoice = await fetch(`${baseUrl}/billing/invoices`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        amount: 1000,
        actorId: unauthorized.id,
        employeeId: unauthorized.id,
      }),
    });
    assert.equal(spoofedInvoice.status, 400);

    const invoiceResponse = await fetch(`${baseUrl}/billing/invoices`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        subscriptionId,
        amount: 1000,
        description: "Authenticated billing smoke",
      }),
    });
    await assertHttpStatus(invoiceResponse, 201);
    const invoiceBody = (await invoiceResponse.json()) as { data: { id: string; total: number } };
    const invoiceId = invoiceBody.data.id;
    assert.equal(invoiceBody.data.total, 1000);
    const invoiceList = await fetch(`${baseUrl}/billing/invoices`, { headers });
    assert.equal(invoiceList.status, 200);
    const invoiceDetail = await fetch(`${baseUrl}/billing/invoices/${invoiceId}`, { headers });
    assert.equal(invoiceDetail.status, 200);
    const invoiceUpdate = await fetch(`${baseUrl}/billing/invoices/${invoiceId}`, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ amount: 1000 }),
    });
    assert.equal(invoiceUpdate.status, 200);

    for (const status of [
      InvoiceStatus.REMINDER,
      InvoiceStatus.GRACE_PERIOD,
      InvoiceStatus.SUSPENDED,
    ]) {
      const transition = await fetch(`${baseUrl}/billing/invoices/${invoiceId}`, {
        method: "PATCH",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      await assertHttpStatus(transition, 200);
    }

    const firstPaymentResponse = await fetch(`${baseUrl}/billing/payments`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        invoiceId,
        amount: 400,
        method: "BANK_TRANSFER",
        reference: `BILLING-AUTH-PAY-1-${suffix}`,
        status: "PAID",
      }),
    });
    await assertHttpStatus(firstPaymentResponse, 201);
    const firstPaymentBody = (await firstPaymentResponse.json()) as { data: { id: string } };
    const firstPaymentId = firstPaymentBody.data.id;
    assert.equal(
      (
        await prisma.paymentAllocation.aggregate({
          where: { invoice_id: invoiceId },
          _sum: { amount: true },
        })
      )._sum.amount?.toString(),
      "400",
    );

    const stateBeforeOverAllocation = {
      payments: await prisma.payment.count({ where: { invoice_id: invoiceId } }),
      allocations: await prisma.paymentAllocation.count({ where: { invoice_id: invoiceId } }),
    };
    const overAllocation = await fetch(`${baseUrl}/billing/payments`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        invoiceId,
        amount: 700,
        method: "BANK_TRANSFER",
        reference: `BILLING-AUTH-OVER-${suffix}`,
        status: "PAID",
      }),
    });
    assert.equal(overAllocation.status, 400);
    assert.deepEqual(
      {
        payments: await prisma.payment.count({ where: { invoice_id: invoiceId } }),
        allocations: await prisma.paymentAllocation.count({ where: { invoice_id: invoiceId } }),
      },
      stateBeforeOverAllocation,
    );
    const afterOverAllocation = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { status: true },
    });
    assert.equal(afterOverAllocation.status, InvoiceStatus.SUSPENDED);
    assert.equal(
      (
        await prisma.paymentAllocation.aggregate({
          where: { invoice_id: invoiceId },
          _sum: { amount: true },
        })
      )._sum.amount?.toString(),
      "400",
    );

    const secondPaymentResponse = await fetch(`${baseUrl}/billing/payments`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        customerId: customer.id,
        invoiceId,
        amount: 600,
        method: "BANK_TRANSFER",
        reference: `BILLING-AUTH-PAY-2-${suffix}`,
        status: "PAID",
      }),
    });
    await assertHttpStatus(secondPaymentResponse, 201);
    const secondPaymentBody = (await secondPaymentResponse.json()) as { data: { id: string } };
    const secondPaymentId = secondPaymentBody.data.id;
    const paymentList = await fetch(`${baseUrl}/billing/payments`, { headers });
    assert.equal(paymentList.status, 200);
    const paymentDetail = await fetch(`${baseUrl}/billing/payments/${secondPaymentId}`, {
      headers,
    });
    assert.equal(paymentDetail.status, 200);

    const finalInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { status: true, total: true },
    });
    assert.equal(finalInvoice.status, InvoiceStatus.PAID);
    const finalAllocated = await prisma.paymentAllocation.aggregate({
      where: { invoice_id: invoiceId },
      _sum: { amount: true },
    });
    assert.equal(finalAllocated._sum.amount?.toString(), "1000");
    assert.equal(await prisma.reconnectionEvent.count({ where: { invoice_id: invoiceId } }), 1);
    assert.equal(await prisma.suspensionEvent.count({ where: { invoice_id: invoiceId } }), 1);

    const summaryResponse = await fetch(
      `${baseUrl}/billing/customers/${customer.id}/billing-summary`,
      { headers },
    );
    await assertHttpStatus(summaryResponse, 200);
    const summaryBody = (await summaryResponse.json()) as {
      data: {
        serviceCount: number;
        subscriptionCount: number;
        invoiceCount: number;
        paymentCount: number;
        allocatedAmount: number;
        totalOutstanding: number;
        billingStatus: string;
        paymentHistorySummary: { totalPayments: number; totalCollected: number };
      };
    };
    assert.deepEqual(
      {
        serviceCount: summaryBody.data.serviceCount,
        subscriptionCount: summaryBody.data.subscriptionCount,
        invoiceCount: summaryBody.data.invoiceCount,
        paymentCount: summaryBody.data.paymentCount,
        allocatedAmount: summaryBody.data.allocatedAmount,
        totalOutstanding: summaryBody.data.totalOutstanding,
        billingStatus: summaryBody.data.billingStatus,
        totalPayments: summaryBody.data.paymentHistorySummary.totalPayments,
        totalCollected: summaryBody.data.paymentHistorySummary.totalCollected,
      },
      {
        serviceCount: await prisma.customerService.count({
          where: { customer_id: customer.id, deletedAt: null },
        }),
        subscriptionCount: await prisma.subscription.count({
          where: { customer_id: customer.id },
        }),
        invoiceCount: await prisma.invoice.count({ where: { customer_id: customer.id } }),
        paymentCount: await prisma.payment.count({ where: { customer_id: customer.id } }),
        allocatedAmount: 1000,
        totalOutstanding: 0,
        billingStatus: "PAID",
        totalPayments: 2,
        totalCollected: 1000,
      },
    );

    const persistedAudit = await prisma.auditLog.findMany({
      where: {
        actor_id: authorized.id,
        module: "billing",
        entity_id: { in: [subscriptionId, invoiceId, firstPaymentId, secondPaymentId] },
      },
      orderBy: { createdAt: "asc" },
      select: {
        actor_id: true,
        action: true,
        module: true,
        entity_type: true,
        entity_id: true,
        createdAt: true,
      },
    });
    assert.ok(persistedAudit.some((entry) => entry.entity_type === "Subscription"));
    assert.ok(persistedAudit.some((entry) => entry.entity_type === "Invoice"));
    assert.ok(persistedAudit.some((entry) => entry.entity_type === "Payment"));
    assert.ok(persistedAudit.every((entry) => entry.actor_id === authorized.id));
    const allocationAudit = await prisma.auditLog.findMany({
      where: {
        actor_id: authorized.id,
        module: "billing",
        entity_type: "PaymentAllocation",
        entity_id: {
          in: (
            await prisma.paymentAllocation.findMany({
              where: { invoice_id: invoiceId },
              select: { id: true },
            })
          ).map(({ id }) => id),
        },
      },
    });
    assert.equal(allocationAudit.length, 2);
    assert.ok(allocationAudit.every((entry) => entry.actor_id === authorized.id));
    assert.ok(
      persistedAudit.length > 0,
      "AuditLog rows must be persisted by authenticated billing requests",
    );
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    const employeeIds = employees.map(({ id }) => id);
    if (employeeIds.length > 0) {
      await prisma.employeeSession.deleteMany({ where: { employee_id: { in: employeeIds } } });
      await prisma.auditLog.deleteMany({ where: { actor_id: { in: employeeIds } } });
      await prisma.employeePermission.deleteMany({
        where: { employee_id: { in: employeeIds } },
      });
      await prisma.employee.deleteMany({ where: { id: { in: employeeIds } } });
    }
    for (const fixture of permissionFixtures) {
      if (fixture.created) {
        await prisma.permission.delete({ where: { id: fixture.id } });
      } else if (fixture.originalState) {
        await prisma.permission.update({
          where: { id: fixture.id },
          data: fixture.originalState,
        });
      }
    }
    if (customerId) {
      await cleanupBillingFixture({ customerId });
    }
    await prisma.$disconnect();
  }
});
