import { randomUUID } from "node:crypto";
import {
  AuditAction,
  BillingEventType,
  PaymentStatus,
  Prisma,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";
import { addBillingMonths } from "./billing-cycle.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";

const BILLING_SWEEP_LOCK_NAMESPACE = 91347;
const BILLING_SWEEP_LOCK_ID = 1;
const DEFAULT_GRACE_PERIOD_DAYS = 3;
const DEFAULT_SWEEP_BATCH_SIZE = 250;

export class BillingLifecycleError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "BillingLifecycleError";
  }
}

function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function addDays(anchor: Date, days: number): Date {
  const result = new Date(anchor);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function graceDays(service: {
  billing_policy: { grace_period_days: number } | null;
  subscription: { grace_period_days: number } | null;
}): number {
  return (
    service.billing_policy?.grace_period_days ??
    service.subscription?.grace_period_days ??
    DEFAULT_GRACE_PERIOD_DAYS
  );
}

async function takeBillingSweepLock(transaction: Prisma.TransactionClient): Promise<boolean> {
  const lock = await transaction.$queryRaw<{ acquired: boolean }[]>`
    SELECT pg_try_advisory_xact_lock(
      ${BILLING_SWEEP_LOCK_NAMESPACE}::int,
      ${BILLING_SWEEP_LOCK_ID}::int
    ) AS acquired
  `;
  return lock[0]?.acquired === true;
}

export async function tryAcquireBillingLifecycleLock(
  transaction: Prisma.TransactionClient,
): Promise<boolean> {
  return takeBillingSweepLock(transaction);
}

async function enqueueProvisioningTask(
  transaction: Prisma.TransactionClient,
  input: {
    customerId: string;
    serviceId: string;
    action: "SUSPEND_PPPOE_USER" | "REACTIVATE_PPPOE_USER";
    idempotencyKey: string;
    reason: string;
    subscriptionId?: string | null;
  },
): Promise<string> {
  const existing = await transaction.provisioningTask.findUnique({
    where: { idempotency_key: input.idempotencyKey },
    select: { id: true },
  });
  if (existing) return existing.id;

  const task = await transaction.provisioningTask.create({
    data: {
      business_id: `BILL-${randomUUID()}`,
      customer_id: input.customerId,
      customer_service_id: input.serviceId,
      action: input.action,
      status: "PENDING",
      idempotency_key: input.idempotencyKey,
      payload: {
        reason: input.reason,
        ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}),
      },
    },
    select: { id: true },
  });
  return task.id;
}

async function radiusEntitlementScope(
  transaction: Prisma.TransactionClient,
  serviceId: string,
  subscriptionId: string | null,
): Promise<{ where: Prisma.RadiusEntitlementWhereInput; taskSubscriptionId: string | null }> {
  const serviceEntitlement = await transaction.radiusEntitlement.findFirst({
    where: { customer_service_id: serviceId },
    select: { id: true },
  });
  if (serviceEntitlement || !subscriptionId) {
    return { where: { customer_service_id: serviceId }, taskSubscriptionId: null };
  }
  return { where: { subscription_id: subscriptionId }, taskSubscriptionId: subscriptionId };
}

export type BillingLifecycleSweepResult = {
  asOf: string;
  locked: boolean;
  graceEntered: string[];
  suspended: string[];
};

export async function runScheduledLifecycleSweep(
  referenceDate = new Date(),
  serviceIds?: string[],
): Promise<BillingLifecycleSweepResult> {
  if (!Number.isFinite(referenceDate.getTime())) {
    throw new BillingLifecycleError("A valid reference date is required.", 400, "invalid_date");
  }

  const result = await prisma.$transaction(async (transaction) => {
    const asOf = referenceDate.toISOString();
    const result: BillingLifecycleSweepResult = {
      asOf,
      locked: false,
      graceEntered: [],
      suspended: [],
    };
    if (!(await takeBillingSweepLock(transaction))) {
      result.locked = true;
      return result;
    }

    while (true) {
      const candidates = await transaction.customerService.findMany({
        where: {
          ...(serviceIds ? { id: { in: serviceIds } } : {}),
          deletedAt: null,
          OR: [
            {
              status: ServiceLifecycleStatus.ACTIVE,
              original_expiry_at: { lte: referenceDate },
            },
            {
              status: ServiceLifecycleStatus.GRACE_PERIOD,
              effective_cutoff_at: { lte: referenceDate },
              OR: [
                { billing_policy_id: null },
                { billing_policy: { is: { auto_suspend_enabled: true } } },
              ],
            },
          ],
        },
        include: {
          billing_policy: { select: { grace_period_days: true, auto_suspend_enabled: true } },
          subscription: { select: { grace_period_days: true } },
        },
        orderBy: { id: "asc" },
        take: DEFAULT_SWEEP_BATCH_SIZE,
      });
      if (candidates.length === 0) break;

      for (const candidate of candidates) {
        let lifecycleStatus = candidate.status;
        let effectiveCutoffAt = candidate.effective_cutoff_at;

        if (
          lifecycleStatus === ServiceLifecycleStatus.ACTIVE &&
          candidate.original_expiry_at &&
          candidate.original_expiry_at <= referenceDate
        ) {
          effectiveCutoffAt = addDays(candidate.original_expiry_at, graceDays(candidate));
          const transitioned = await transaction.customerService.updateMany({
            where: {
              id: candidate.id,
              status: ServiceLifecycleStatus.ACTIVE,
              original_expiry_at: { lte: referenceDate },
            },
            data: {
              status: ServiceLifecycleStatus.GRACE_PERIOD,
              effective_cutoff_at: effectiveCutoffAt,
              grace_granted_at: referenceDate,
            },
          });
          if (transitioned.count !== 1) continue;

          lifecycleStatus = ServiceLifecycleStatus.GRACE_PERIOD;
          result.graceEntered.push(candidate.id);
          const expiryDate = dateKey(candidate.original_expiry_at);
          await transaction.billingLifecycleEvent.createMany({
            data: [
              {
                service_id: candidate.id,
                event_type: BillingEventType.CYCLE_EVALUATED,
                idempotency_key: `cycle:${candidate.id}:${expiryDate}`,
                occurred_at: referenceDate,
                metadata: { originalExpiryAt: candidate.original_expiry_at.toISOString() },
              },
              {
                service_id: candidate.id,
                event_type: BillingEventType.GRACE_ENTERED,
                idempotency_key: `grace:${candidate.id}:${expiryDate}`,
                occurred_at: referenceDate,
                metadata: {
                  gracePeriodDays: graceDays(candidate),
                  effectiveCutoffAt: effectiveCutoffAt.toISOString(),
                },
              },
            ],
            skipDuplicates: true,
          });
        }

        const autoSuspendEnabled = candidate.billing_policy?.auto_suspend_enabled ?? true;
        if (
          !autoSuspendEnabled ||
          lifecycleStatus !== ServiceLifecycleStatus.GRACE_PERIOD ||
          !effectiveCutoffAt ||
          effectiveCutoffAt > referenceDate
        ) {
          continue;
        }

        const suspended = await transaction.customerService.updateMany({
          where: {
            id: candidate.id,
            status: {
              in: [ServiceLifecycleStatus.ACTIVE, ServiceLifecycleStatus.GRACE_PERIOD],
            },
            effective_cutoff_at: { lte: referenceDate },
          },
          data: {
            status: ServiceLifecycleStatus.SUSPENDED,
            suspended_at: referenceDate,
          },
        });
        if (suspended.count !== 1) continue;

        const cutoffDate = dateKey(effectiveCutoffAt);
        const suspensionKey = `suspend:${candidate.id}:${cutoffDate}`;
        const entitlementScope = await radiusEntitlementScope(
          transaction,
          candidate.id,
          candidate.subscription_id,
        );
        const entitlements = await transaction.radiusEntitlement.findMany({
          where: entitlementScope.where,
          select: { radius_user_id: true },
        });
        await transaction.radiusEntitlement.updateMany({
          where: entitlementScope.where,
          data: { state: "SUSPENDED", reason: "Prepaid service grace period expired" },
        });
        const radiusUserIds = [
          ...new Set(entitlements.flatMap(({ radius_user_id }) => radius_user_id ?? [])),
        ];
        if (radiusUserIds.length > 0) {
          await transaction.radiusUser.updateMany({
            where: { id: { in: radiusUserIds } },
            data: { status: "SUSPENDED" },
          });
        }
        await enqueueProvisioningTask(transaction, {
          customerId: candidate.customer_id,
          serviceId: candidate.id,
          action: "SUSPEND_PPPOE_USER",
          idempotencyKey: suspensionKey,
          reason: "Prepaid service grace period expired",
          subscriptionId: entitlementScope.taskSubscriptionId,
        });
        await transaction.billingLifecycleEvent.createMany({
          data: [
            {
              service_id: candidate.id,
              event_type: BillingEventType.AUTO_SUSPENDED,
              idempotency_key: suspensionKey,
              occurred_at: referenceDate,
              metadata: { effectiveCutoffAt: effectiveCutoffAt.toISOString() },
            },
          ],
          skipDuplicates: true,
        });
        await transaction.auditLog.create({
          data: {
            action: AuditAction.STATUS_CHANGE,
            module: "billing",
            entity_type: "CUSTOMER_SERVICE_AUTO_SUSPENDED",
            entity_id: candidate.id,
            old_value: { status: lifecycleStatus },
            new_value: { status: ServiceLifecycleStatus.SUSPENDED, asOf },
            reason: "Prepaid service grace period expired; provisioning queued.",
          },
        });
        result.suspended.push(candidate.id);
      }
    }

    return result;
  });

  await radiusAaaCache
    .invalidateForServices([...new Set([...result.graceEntered, ...result.suspended])])
    .catch(() => undefined);
  return result;
}

export type PrepaidRenewalInput = {
  serviceId: string;
  paymentTransactionId: string;
  durationDays?: number;
  durationMonths?: number;
  paidAt: Date;
};

export type PrepaidRenewalResult = {
  service: { id: string; status: ServiceLifecycleStatus; original_expiry_at: Date | null };
  eventId: string;
  alreadyProcessed: boolean;
  provisioningTaskId: string | null;
};

async function runPrepaidRenewal(
  transaction: Prisma.TransactionClient,
  input: PrepaidRenewalInput,
  options: { acquireLock?: boolean } = {},
): Promise<PrepaidRenewalResult> {
  const idempotencyKey = `renewal:${input.serviceId}:${input.paymentTransactionId}`;
  if (options.acquireLock !== false) {
    if (!(await takeBillingSweepLock(transaction))) {
      throw new BillingLifecycleError(
        "A billing lifecycle operation is already in progress; retry the renewal.",
        409,
        "billing_lifecycle_busy",
      );
    }
  }

  const existingEvent = await transaction.billingLifecycleEvent.findUnique({
    where: { idempotency_key: idempotencyKey },
    select: { id: true },
  });
  const service = await transaction.customerService.findUnique({
    where: { id: input.serviceId },
    include: {
      billing_policy: { select: { grace_period_days: true } },
      subscription: { select: { grace_period_days: true } },
    },
  });
  if (!service || service.deletedAt) {
    throw new BillingLifecycleError("Customer service not found.", 404, "service_not_found");
  }
  if (existingEvent) {
    return {
      service: {
        id: service.id,
        status: service.status,
        original_expiry_at: service.original_expiry_at,
      },
      eventId: existingEvent.id,
      alreadyProcessed: true,
      provisioningTaskId: null,
    };
  }
  if (
    service.status !== ServiceLifecycleStatus.ACTIVE &&
    service.status !== ServiceLifecycleStatus.GRACE_PERIOD &&
    service.status !== ServiceLifecycleStatus.SUSPENDED
  ) {
    throw new BillingLifecycleError(
      "Only active, grace-period, or suspended services can be renewed.",
      409,
      "service_not_renewable",
    );
  }

  const payment = await transaction.payment.findUnique({
    where: { id: input.paymentTransactionId },
    select: {
      id: true,
      customer_id: true,
      status: true,
      paid_at: true,
      invoice: { select: { subscription_id: true, status: true } },
    },
  });
  if (
    !payment ||
    payment.customer_id !== service.customer_id ||
    payment.status !== PaymentStatus.PAID ||
    (payment.invoice && payment.invoice.status !== "PAID") ||
    (payment.invoice?.subscription_id &&
      payment.invoice.subscription_id !== service.subscription_id)
  ) {
    throw new BillingLifecycleError(
      "A paid payment transaction belonging to this customer is required.",
      409,
      "payment_not_settled",
    );
  }
  const paidAt = payment.paid_at ?? input.paidAt;
  const originalExpiry = service.original_expiry_at ?? paidAt;
  const renewalAfterSuspension = service.status === ServiceLifecycleStatus.SUSPENDED;
  const anchor = renewalAfterSuspension
    ? paidAt
    : service.status === ServiceLifecycleStatus.GRACE_PERIOD || originalExpiry > paidAt
      ? originalExpiry
      : paidAt;
  const nextExpiry =
    input.durationMonths !== undefined
      ? addBillingMonths(anchor, input.durationMonths)
      : addDays(anchor, input.durationDays!);
  const nextCutoff = addDays(nextExpiry, graceDays(service));
  const updated = await transaction.customerService.updateMany({
    where: {
      id: service.id,
      status: service.status,
      original_expiry_at: service.original_expiry_at,
    },
    data: {
      status: ServiceLifecycleStatus.ACTIVE,
      original_expiry_at: nextExpiry,
      effective_cutoff_at: nextCutoff,
      grace_granted_at: null,
      suspended_at: null,
      last_billed_cycle_key: input.paymentTransactionId,
    },
  });
  if (updated.count !== 1) {
    throw new BillingLifecycleError(
      "The service changed while the renewal was being processed; retry the request.",
      409,
      "service_changed",
    );
  }
  if (service.subscription_id) {
    await transaction.subscription.updateMany({
      where: { id: service.subscription_id },
      data: {
        expire_date: nextExpiry,
        status: "ACTIVE",
        ...(renewalAfterSuspension ? { original_expire_date: nextExpiry } : {}),
      },
    });
  }

  let provisioningTaskId: string | null = null;
  if (service.status === ServiceLifecycleStatus.SUSPENDED) {
    const entitlementScope = await radiusEntitlementScope(
      transaction,
      service.id,
      service.subscription_id,
    );
    const entitlements = await transaction.radiusEntitlement.findMany({
      where: entitlementScope.where,
      select: { radius_user_id: true },
    });
    await transaction.radiusEntitlement.updateMany({
      where: entitlementScope.where,
      data: {
        state: "ACTIVE",
        effective_until: nextExpiry,
        reason: "Prepaid renewal payment received",
      },
    });
    const radiusUserIds = [
      ...new Set(entitlements.flatMap(({ radius_user_id }) => radius_user_id ?? [])),
    ];
    if (radiusUserIds.length > 0) {
      await transaction.radiusUser.updateMany({
        where: { id: { in: radiusUserIds } },
        data: { status: "ACTIVE" },
      });
    }
    provisioningTaskId = await enqueueProvisioningTask(transaction, {
      customerId: service.customer_id,
      serviceId: service.id,
      action: "REACTIVATE_PPPOE_USER",
      idempotencyKey: `renewal-reactivate:${service.id}:${input.paymentTransactionId}`,
      reason: "Prepaid renewal payment received after service suspension",
      subscriptionId: entitlementScope.taskSubscriptionId,
    });
  }

  const event = await transaction.billingLifecycleEvent.create({
    data: {
      service_id: service.id,
      event_type: renewalAfterSuspension
        ? BillingEventType.PAYMENT_REACTIVATED
        : BillingEventType.CYCLE_EVALUATED,
      idempotency_key: idempotencyKey,
      occurred_at: paidAt,
      metadata: {
        paymentTransactionId: payment.id,
        ...(input.durationDays !== undefined ? { durationDays: input.durationDays } : {}),
        ...(input.durationMonths !== undefined ? { durationMonths: input.durationMonths } : {}),
        previousExpiryAt: service.original_expiry_at?.toISOString() ?? null,
        nextExpiryAt: nextExpiry.toISOString(),
        renewedAfterSuspension: renewalAfterSuspension,
        provisioningTaskId,
      },
    },
    select: { id: true },
  });
  await transaction.auditLog.create({
    data: {
      action: AuditAction.STATUS_CHANGE,
      module: "billing",
      entity_type: "CUSTOMER_SERVICE_RENEWED",
      entity_id: service.id,
      old_value: {
        status: service.status,
        originalExpiryAt: service.original_expiry_at?.toISOString() ?? null,
      },
      new_value: {
        status: ServiceLifecycleStatus.ACTIVE,
        originalExpiryAt: nextExpiry.toISOString(),
        paymentTransactionId: payment.id,
      },
      reason: "Prepaid renewal payment processed.",
    },
  });
  return {
    service: {
      id: service.id,
      status: ServiceLifecycleStatus.ACTIVE,
      original_expiry_at: nextExpiry,
    },
    eventId: event.id,
    alreadyProcessed: false,
    provisioningTaskId,
  };
}

/**
 * Renew a prepaid service from a settled payment.
 * Pass `transaction` to participate in an outer atomic fulfillment transaction
 * (e.g. payment-gateway webhook processing) without nesting Prisma transactions.
 */
export async function processPrepaidRenewal(
  input: PrepaidRenewalInput,
  transaction?: Prisma.TransactionClient,
): Promise<PrepaidRenewalResult> {
  if (!Number.isFinite(input.paidAt.getTime())) {
    throw new BillingLifecycleError("A valid payment date is required.", 400, "invalid_paid_at");
  }
  const hasValidDays =
    Number.isInteger(input.durationDays) &&
    input.durationDays! >= 1 &&
    input.durationDays! <= 3660;
  const hasValidMonths =
    Number.isInteger(input.durationMonths) &&
    input.durationMonths! >= 1 &&
    input.durationMonths! <= 24;
  if (hasValidDays === hasValidMonths) {
    throw new BillingLifecycleError(
      "Provide exactly one valid renewal duration in days or months.",
      400,
      "invalid_duration",
    );
  }
  const idempotencyKey = `renewal:${input.serviceId}:${input.paymentTransactionId}`;

  if (transaction) {
    return runPrepaidRenewal(transaction, input, { acquireLock: true });
  }

  try {
    const result = await prisma.$transaction(async (tx) => runPrepaidRenewal(tx, input));
    await radiusAaaCache.refreshForService(input.serviceId).catch(() => undefined);
    return result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const event = await prisma.billingLifecycleEvent.findUnique({
        where: { idempotency_key: idempotencyKey },
        select: { id: true },
      });
      const service = await prisma.customerService.findUnique({
        where: { id: input.serviceId },
        select: { id: true, status: true, original_expiry_at: true },
      });
      if (event && service) {
        await radiusAaaCache.refreshForService(input.serviceId).catch(() => undefined);
        return {
          service,
          eventId: event.id,
          alreadyProcessed: true,
          provisioningTaskId: null,
        };
      }
    }
    throw error;
  }
}
