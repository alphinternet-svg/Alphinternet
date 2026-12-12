import { AuditAction, InvoiceStatus, Prisma } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { prepaidStatusForDate } from "./billing-cycle.js";
import { runScheduledLifecycleSweep } from "./billing-grace.service.js";
import { calculateInvoiceBalance } from "./invoice-balance.js";

function dateInTimeZone(value: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: "year" | "month" | "day") =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
}

function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export async function runBillingEnforcement(
  now = new Date(),
  timeZone = env.BILLING_TIME_ZONE,
): Promise<{
  asOf: string;
  graceSubscriptions: string[];
  suspendedSubscriptions: string[];
  skippedWithoutDueInvoice: string[];
}> {
  const today = dateInTimeZone(now, timeZone);
  const subscriptions = await prisma.subscription.findMany({
    where: {
      status: { in: ["ACTIVE", "GRACE_PERIOD"] },
      expire_date: { lte: today },
    },
    include: {
      customer_services: { select: { id: true } },
      invoices: {
        where: {
          due_date: { lte: today },
          status: { not: InvoiceStatus.PAID },
        },
        include: {
          payment_allocations: { select: { amount: true } },
          credit_notes: { select: { adjustment_amount: true } },
        },
      },
    },
  });
  const graceSubscriptions: string[] = [];
  const suspendedSubscriptions: string[] = [];
  const skippedWithoutDueInvoice: string[] = [];
  const lifecycleServiceIds: string[] = [];

  for (const subscription of subscriptions) {
    const expireDate = subscription.expire_date;
    const unpaidInvoices = subscription.invoices.filter((invoice) => {
      const allocated = invoice.payment_allocations.reduce(
        (total, allocation) => total.plus(allocation.amount),
        new Prisma.Decimal(0),
      );
      const credited = invoice.credit_notes.reduce(
        (total, note) => total.plus(note.adjustment_amount),
        new Prisma.Decimal(0),
      );
      return calculateInvoiceBalance({
        total: invoice.total,
        paidAmount: allocated,
        creditedAmount: credited,
      }).dueAmount.gt(0);
    });
    if (unpaidInvoices.length === 0 || !expireDate) {
      skippedWithoutDueInvoice.push(subscription.id);
      continue;
    }
    lifecycleServiceIds.push(...subscription.customer_services.map(({ id }) => id));

    const target = prepaidStatusForDate(expireDate, subscription.grace_period_days, today);
    const status = target === "GRACE_PERIOD" ? "GRACE_PERIOD" : "SUSPENDED";
    await prisma.$transaction(async (transaction) => {
      await transaction.customerService.updateMany({
        where: { subscription_id: subscription.id, original_expiry_at: null },
        data: { original_expiry_at: expireDate },
      });
      if (subscription.status !== status) {
        await transaction.subscription.update({
          where: { id: subscription.id },
          data: { status },
        });
        await transaction.auditLog.create({
          data: {
            action: AuditAction.STATUS_CHANGE,
            module: "billing",
            entity_type: "Subscription",
            entity_id: subscription.id,
            old_value: { status: subscription.status },
            new_value: { status, asOf: dateKey(today) },
            reason: "Automated prepaid expiry enforcement",
          },
        });
      }

      for (const invoice of unpaidInvoices) {
        const invoiceStatus =
          status === "GRACE_PERIOD" ? InvoiceStatus.GRACE_PERIOD : InvoiceStatus.SUSPENDED;
        if (invoice.status !== invoiceStatus) {
          await transaction.invoice.update({
            where: { id: invoice.id },
            data: { status: invoiceStatus },
          });
          await transaction.invoiceStatusHistory.create({
            data: {
              invoice_id: invoice.id,
              status: invoiceStatus,
              reason: `Automated prepaid expiry enforcement on ${dateKey(today)}`,
            },
          });
        }
      }
    });

    if (status === "GRACE_PERIOD") graceSubscriptions.push(subscription.id);
    else suspendedSubscriptions.push(subscription.id);
  }

  await runScheduledLifecycleSweep(now, lifecycleServiceIds);

  return {
    asOf: dateKey(today),
    graceSubscriptions,
    suspendedSubscriptions,
    skippedWithoutDueInvoice,
  };
}
