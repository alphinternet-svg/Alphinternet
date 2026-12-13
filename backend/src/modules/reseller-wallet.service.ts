import { randomUUID } from "node:crypto";
import {
  AuditAction,
  BillingEventType,
  ResellerStatus,
  ResellerWalletEntryType,
  ResellerWalletReferenceType,
  ServiceLifecycleStatus,
  PaymentStatus,
  Prisma,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";
import { addBillingMonths, billingCycleMonths } from "./billing-cycle.js";
import { tryAcquireBillingLifecycleLock } from "./billing-grace.service.js";

export class ResellerWalletError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "ResellerWalletError";
  }
}

type WalletEntry = Prisma.ResellerWalletTransactionGetPayload<object>;
type WalletOperation = {
  resellerId: string;
  amount: Prisma.Decimal;
  idempotencyKey: string;
  transactionType: ResellerWalletEntryType;
  referenceType: ResellerWalletReferenceType;
  referenceId?: string;
  notes?: string;
  createdById?: string;
  createdByName?: string;
};

function normalizedAmount(amount: Prisma.Decimal | string | number): Prisma.Decimal {
  let value: Prisma.Decimal;
  try {
    value = new Prisma.Decimal(amount);
  } catch {
    throw new ResellerWalletError("A valid wallet amount is required.", 400, "invalid_amount");
  }
  if (!value.isFinite() || !value.isPositive() || value.decimalPlaces() > 2) {
    throw new ResellerWalletError(
      "Wallet amount must be positive and have no more than two decimal places.",
      400,
      "invalid_amount",
    );
  }
  return value;
}

async function ensureWallet(
  transaction: Prisma.TransactionClient,
  resellerId: string,
): Promise<{
  id: string;
  reseller_id: string;
  available_balance: Prisma.Decimal;
  locked_balance: Prisma.Decimal;
  version: number;
  credit_limit: Prisma.Decimal;
  status: ResellerStatus;
  customer_id: string | null;
}> {
  const reseller = await transaction.reseller.findUnique({
    where: { id: resellerId },
    select: { id: true, status: true, credit_limit: true, customer_id: true },
  });
  if (!reseller || reseller.status !== ResellerStatus.ACTIVE) {
    throw new ResellerWalletError("An active reseller is required.", 404, "active_reseller_not_found");
  }
  await transaction.$executeRaw`
    INSERT INTO "ResellerWallet"
      ("id", "reseller_id", "currency", "available_balance", "locked_balance", "version", "updated_at")
    VALUES
      (${randomUUID()}, ${resellerId}, 'BDT', 0, 0, 1, CURRENT_TIMESTAMP)
    ON CONFLICT ("reseller_id") DO NOTHING
  `;
  const locked = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "ResellerWallet" WHERE reseller_id = ${resellerId} FOR UPDATE
  `;
  if (locked.length !== 1) {
    throw new ResellerWalletError("Reseller wallet was not found.", 404, "wallet_not_found");
  }
  const wallet = await transaction.resellerWallet.findUnique({
    where: { reseller_id: resellerId },
  });
  if (!wallet) {
    throw new ResellerWalletError("Reseller wallet was not found.", 404, "wallet_not_found");
  }
  return {
    ...wallet,
    credit_limit: reseller.credit_limit,
    status: reseller.status,
    customer_id: reseller.customer_id,
  };
}

async function updateWalletBalance(
  transaction: Prisma.TransactionClient,
  wallet: {
    id: string;
    version: number;
    available_balance: Prisma.Decimal;
  },
  nextBalance: Prisma.Decimal,
): Promise<void> {
  const result = await transaction.resellerWallet.updateMany({
    where: {
      id: wallet.id,
      version: wallet.version,
      available_balance: wallet.available_balance,
    },
    data: { available_balance: nextBalance, version: { increment: 1 } },
  });
  if (result.count !== 1) {
    throw new ResellerWalletError(
      "The reseller wallet changed during this operation; retry it.",
      409,
      "wallet_changed",
    );
  }
}

function matchesEntry(
  existing: WalletEntry,
  input: {
    resellerId: string;
    amount: Prisma.Decimal;
    transactionType: ResellerWalletEntryType;
    referenceType: ResellerWalletReferenceType;
    referenceId?: string;
    notes?: string;
    createdById?: string;
  },
): boolean {
  return (
    existing.reseller_id === input.resellerId &&
    existing.amount.equals(input.amount) &&
    existing.transaction_type === input.transactionType &&
    existing.reference_type === input.referenceType &&
    existing.reference_id === (input.referenceId ?? null) &&
    existing.notes === (input.notes ?? null) &&
    existing.created_by_id === (input.createdById ?? null)
  );
}

async function findExistingEntry(
  transaction: Prisma.TransactionClient,
  idempotencyKey: string,
  expected: Parameters<typeof matchesEntry>[1],
): Promise<WalletEntry | null> {
  const existing = await transaction.resellerWalletTransaction.findUnique({
    where: { idempotency_key: idempotencyKey },
  });
  if (!existing) return null;
  if (!matchesEntry(existing, expected)) {
    throw new ResellerWalletError(
      "This idempotency key was already used for a different wallet operation.",
      409,
      "idempotency_key_conflict",
    );
  }
  return existing;
}

async function appendWalletEntry(
  transaction: Prisma.TransactionClient,
  input: WalletOperation,
  wallet: {
    id: string;
    available_balance: Prisma.Decimal;
    version: number;
  },
  delta: Prisma.Decimal,
): Promise<WalletEntry> {
  const existing = await findExistingEntry(transaction, input.idempotencyKey, input);
  if (existing) return existing;
  const balanceAfter = wallet.available_balance.plus(delta);
  await updateWalletBalance(transaction, wallet, balanceAfter);
  const entry = await transaction.resellerWalletTransaction.create({
    data: {
      wallet_id: wallet.id,
      reseller_id: input.resellerId,
      idempotency_key: input.idempotencyKey,
      transaction_type: input.transactionType,
      amount: input.amount,
      balance_before: wallet.available_balance,
      balance_after: balanceAfter,
      reference_type: input.referenceType,
      reference_id: input.referenceId,
      notes: input.notes,
      created_by_id: input.createdById,
    },
  });
  await transaction.auditLog.create({
    data: {
      actor_id: input.createdById,
      actor_name: input.createdByName,
      action: AuditAction.PAYMENT,
      module: "resellers",
      entity_type: "RESELLER_WALLET_TRANSACTION",
      entity_id: entry.id,
      old_value: { balance: wallet.available_balance.toFixed(2) },
      new_value: {
        resellerId: input.resellerId,
        transactionType: input.transactionType,
        amount: input.amount.toFixed(2),
        balance: balanceAfter.toFixed(2),
      },
    },
  });
  return entry;
}

async function retryWalletTransaction<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || error.code === "P2002") &&
        attempt < 2
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new ResellerWalletError(
    "The reseller wallet changed during the operation; retry it.",
    409,
    "wallet_conflict",
  );
}

export async function creditResellerWallet(input: {
  resellerId: string;
  amount: Prisma.Decimal | string | number;
  idempotencyKey: string;
  transactionType: ResellerWalletEntryType;
  referenceType: ResellerWalletReferenceType;
  referenceId?: string;
  notes?: string;
  createdById?: string;
  createdByName?: string;
}): Promise<{ transaction: WalletEntry; alreadyProcessed: boolean }> {
  const amount = normalizedAmount(input.amount);
  if (
    input.transactionType !== ResellerWalletEntryType.TOPUP_CREDIT &&
    input.transactionType !== ResellerWalletEntryType.COMMISSION_CREDIT &&
    input.transactionType !== ResellerWalletEntryType.REFUND_CREDIT &&
    input.transactionType !== ResellerWalletEntryType.MANUAL_ADJUSTMENT
  ) {
    throw new ResellerWalletError("This transaction type cannot credit a wallet.", 400, "invalid_credit_type");
  }
  const operation: WalletOperation = { ...input, amount };
  return retryWalletTransaction(() =>
    prisma.$transaction(
      async (transaction) => {
        const existing = await findExistingEntry(transaction, input.idempotencyKey, operation);
        if (existing) return { transaction: existing, alreadyProcessed: true };
        let wallet: Awaited<ReturnType<typeof ensureWallet>> | null = null;
        if (operation.referenceType === ResellerWalletReferenceType.PAYMENT) {
          if (!input.referenceId) {
            throw new ResellerWalletError(
              "A payment reference is required for a payment-funded wallet credit.",
              400,
              "topup_payment_required",
            );
          }
          await transaction.$executeRaw`
            SELECT pg_advisory_xact_lock(hashtext(${input.referenceId}))
          `;
          const payments = await transaction.$queryRaw<
            Array<{
              status: PaymentStatus;
              amount: Prisma.Decimal;
              customer_id: string;
              invoice_id: string | null;
            }>
          >(Prisma.sql`
            SELECT "status", "amount", "customer_id", "invoice_id"
            FROM "Payment"
            WHERE "id" = ${input.referenceId}
            FOR UPDATE
          `);
          const payment = payments[0];
          if (
            !payment ||
            payment.status !== PaymentStatus.PAID ||
            !payment.amount.equals(amount)
          ) {
            throw new ResellerWalletError(
              "A settled payment matching the top-up amount is required.",
              409,
              "topup_payment_unsettled",
            );
          }
          const [invoiceAllocation, invoiceIntent] = await Promise.all([
            transaction.paymentAllocation.findFirst({
              where: { payment_id: input.referenceId },
              select: { id: true },
            }),
            transaction.paymentIntent.findFirst({
              where: { payment_id: input.referenceId, invoice_id: { not: null } },
              select: { id: true },
            }),
          ]);
          if (payment.invoice_id || invoiceAllocation || invoiceIntent) {
            throw new ResellerWalletError(
              "A payment allocated to an invoice cannot fund a reseller wallet.",
              409,
              "topup_payment_already_allocated",
            );
          }
          wallet = await ensureWallet(transaction, input.resellerId);
          if (!wallet.customer_id || wallet.customer_id !== payment.customer_id) {
            throw new ResellerWalletError(
              "The payment customer does not own this reseller wallet.",
              409,
              "topup_payment_customer_mismatch",
            );
          }
          const previousCredit = await transaction.resellerWalletTransaction.findFirst({
            where: {
              reference_type: ResellerWalletReferenceType.PAYMENT,
              reference_id: input.referenceId,
            },
            select: { id: true },
          });
          if (previousCredit) {
            throw new ResellerWalletError(
              "This payment has already funded a reseller wallet credit.",
              409,
              "topup_payment_already_used",
            );
          }
        }
        const lockedWallet =
          operation.referenceType === ResellerWalletReferenceType.PAYMENT && wallet
            ? wallet
            : await ensureWallet(transaction, input.resellerId);
        const existingAfterLock = await findExistingEntry(
          transaction,
          input.idempotencyKey,
          operation,
        );
        if (existingAfterLock) {
          return { transaction: existingAfterLock, alreadyProcessed: true };
        }
        const entry = await appendWalletEntry(
          transaction,
          operation,
          lockedWallet,
          amount,
        );
        return { transaction: entry, alreadyProcessed: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    ),
  );
}

export async function transferWalletBalance(input: {
  fromResellerId: string;
  toResellerId: string;
  amount: Prisma.Decimal | string | number;
  idempotencyKey: string;
  createdById?: string;
  createdByName?: string;
}): Promise<{
  debit: WalletEntry;
  credit: WalletEntry;
  alreadyProcessed: boolean;
}> {
  const amount = normalizedAmount(input.amount);
  if (input.fromResellerId === input.toResellerId) {
    throw new ResellerWalletError("A reseller cannot transfer to itself.", 400, "self_transfer");
  }
  const debitKey = `${input.idempotencyKey}:debit`;
  const creditKey = `${input.idempotencyKey}:credit`;
  const referenceId = input.idempotencyKey;
  return retryWalletTransaction(() =>
    prisma.$transaction(
      async (transaction) => {
        const child = await transaction.reseller.findUnique({
          where: { id: input.toResellerId },
          select: { parent_reseller_id: true },
        });
        if (child?.parent_reseller_id !== input.fromResellerId) {
          throw new ResellerWalletError(
            "Funds may only be transferred to a direct child reseller.",
            403,
            "invalid_transfer_relationship",
          );
        }
        const existingDebit = await findExistingEntry(transaction, debitKey, {
          resellerId: input.fromResellerId,
          amount,
          transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
          referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
          referenceId,
          notes: `Transfer to ${input.toResellerId}`,
          createdById: input.createdById,
        });
        const existingCredit = await findExistingEntry(transaction, creditKey, {
          resellerId: input.toResellerId,
          amount,
          transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
          referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
          referenceId,
          notes: `Transfer from ${input.fromResellerId}`,
          createdById: input.createdById,
        });
        if (existingDebit || existingCredit) {
          if (!existingDebit || !existingCredit) {
            throw new ResellerWalletError(
              "The transfer ledger is incomplete; contact finance before retrying.",
              409,
              "incomplete_transfer",
            );
          }
          return { debit: existingDebit, credit: existingCredit, alreadyProcessed: true };
        }
        const wallets = new Map<string, Awaited<ReturnType<typeof ensureWallet>>>();
        for (const resellerId of [input.fromResellerId, input.toResellerId].sort()) {
          wallets.set(resellerId, await ensureWallet(transaction, resellerId));
        }
        const fromWallet = wallets.get(input.fromResellerId);
        const toWallet = wallets.get(input.toResellerId);
        if (!fromWallet || !toWallet) {
          throw new ResellerWalletError(
            "The reseller wallet could not be loaded.",
            404,
            "wallet_not_found",
          );
        }
        const debitAfterLock = await findExistingEntry(transaction, debitKey, {
          resellerId: input.fromResellerId,
          amount,
          transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
          referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
          referenceId,
          notes: `Transfer to ${input.toResellerId}`,
          createdById: input.createdById,
        });
        const creditAfterLock = await findExistingEntry(transaction, creditKey, {
          resellerId: input.toResellerId,
          amount,
          transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
          referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
          referenceId,
          notes: `Transfer from ${input.fromResellerId}`,
          createdById: input.createdById,
        });
        if (debitAfterLock || creditAfterLock) {
          if (!debitAfterLock || !creditAfterLock) {
            throw new ResellerWalletError(
              "The transfer ledger is incomplete; contact finance before retrying.",
              409,
              "incomplete_transfer",
            );
          }
          return { debit: debitAfterLock, credit: creditAfterLock, alreadyProcessed: true };
        }
        if (fromWallet.available_balance.lessThan(amount)) {
          throw new ResellerWalletError(
            "The reseller wallet has insufficient funds.",
            409,
            "insufficient_funds",
          );
        }
        const debit = await appendWalletEntry(
          transaction,
          {
            resellerId: input.fromResellerId,
            amount,
            idempotencyKey: debitKey,
            transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
            referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
            referenceId,
            notes: `Transfer to ${input.toResellerId}`,
            createdById: input.createdById,
          },
          fromWallet,
          amount.negated(),
        );
        const credit = await appendWalletEntry(
          transaction,
          {
            resellerId: input.toResellerId,
            amount,
            idempotencyKey: creditKey,
            transactionType: ResellerWalletEntryType.MANUAL_ADJUSTMENT,
            referenceType: ResellerWalletReferenceType.SUB_RESELLER_TRANSFER,
            referenceId,
            notes: `Transfer from ${input.fromResellerId}`,
            createdById: input.createdById,
          },
          toWallet,
          amount,
        );
        return { debit, credit, alreadyProcessed: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    ),
  );
}

export async function activateOrRenewSubClientService(input: {
  resellerId: string;
  customerId: string;
  serviceId: string;
  packageId: string;
  idempotencyKey: string;
  createdById?: string;
  createdByName?: string;
}): Promise<{
  service: {
    id: string;
    status: ServiceLifecycleStatus;
    original_expiry_at: Date | null;
    effective_cutoff_at: Date | null;
  };
  walletTransaction: WalletEntry;
  provisioningTaskId: string | null;
  alreadyProcessed: boolean;
}> {
  const walletKey = `subservice:${input.serviceId}:${input.idempotencyKey}`;
  const lifecycleKey = `reseller-renewal:${input.serviceId}:${input.idempotencyKey}`;
  return retryWalletTransaction(() =>
    prisma.$transaction(
      async (transaction) => {
        if (!(await tryAcquireBillingLifecycleLock(transaction))) {
          throw new ResellerWalletError(
            "A billing lifecycle operation is in progress; retry this request.",
            409,
            "billing_lifecycle_busy",
          );
        }
        const reseller = await transaction.reseller.findUnique({
          where: { id: input.resellerId },
          select: { id: true, status: true, credit_limit: true },
        });
        if (!reseller || reseller.status !== ResellerStatus.ACTIVE) {
          throw new ResellerWalletError("An active reseller is required.", 404, "active_reseller_not_found");
        }
        const service = await transaction.customerService.findUnique({
          where: { id: input.serviceId },
          include: {
            billing_policy: { select: { grace_period_days: true } },
            subscription: { select: { grace_period_days: true, billing_cycle: true } },
          },
        });
        if (
          !service ||
          service.deletedAt ||
          service.customer_id !== input.customerId ||
          service.reseller_id !== reseller.id
        ) {
          throw new ResellerWalletError(
            "The customer service is outside this reseller's scope.",
            404,
            "sub_client_service_not_found",
          );
        }
        const customer = await transaction.customer.findFirst({
          where: { id: input.customerId, reseller_id: reseller.id, deletedAt: null },
          select: { id: true },
        });
        if (!customer) {
          throw new ResellerWalletError(
            "The customer is outside this reseller's scope.",
            404,
            "sub_client_not_found",
          );
        }
        const existing = await transaction.resellerWalletTransaction.findUnique({
          where: { idempotency_key: walletKey },
        });
        if (existing) {
          if (
            (existing.transaction_type !== ResellerWalletEntryType.SUBCLIENT_ACTIVATION_DEBIT &&
              existing.transaction_type !== ResellerWalletEntryType.SUBCLIENT_RENEWAL_DEBIT) ||
            existing.reseller_id !== reseller.id ||
            existing.reference_type !== ResellerWalletReferenceType.CUSTOMER_SERVICE ||
            existing.reference_id !== service.id ||
            existing.created_by_id !== (input.createdById ?? null)
          ) {
            throw new ResellerWalletError(
              "This idempotency key was already used for a different service operation.",
              409,
              "idempotency_key_conflict",
            );
          }
          const event = await transaction.billingLifecycleEvent.findUnique({
            where: { idempotency_key: lifecycleKey },
            select: { metadata: true },
          });
          const metadata =
            event?.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
              ? event.metadata
              : {};
          if (
            !event ||
            !("packageId" in metadata && metadata.packageId === input.packageId) ||
            !(
              "durationMonths" in metadata &&
              typeof metadata.durationMonths === "number" &&
              Number.isInteger(metadata.durationMonths)
            ) ||
            !("walletTransactionId" in metadata && metadata.walletTransactionId === existing.id)
          ) {
            throw new ResellerWalletError(
              "This idempotency key was already used for a different service operation.",
              409,
              "idempotency_key_conflict",
            );
          }
          const taskId =
            "provisioningTaskId" in metadata && typeof metadata.provisioningTaskId === "string"
              ? metadata.provisioningTaskId
              : null;
          return {
            service: {
              id: service.id,
              status: service.status,
              original_expiry_at: service.original_expiry_at,
              effective_cutoff_at: service.effective_cutoff_at,
            },
            walletTransaction: existing,
            provisioningTaskId: taskId,
            alreadyProcessed: true,
          };
        }
        if (
          service.status !== ServiceLifecycleStatus.PENDING_ACTIVATION &&
          service.status !== ServiceLifecycleStatus.ACTIVE &&
          service.status !== ServiceLifecycleStatus.GRACE_PERIOD &&
          service.status !== ServiceLifecycleStatus.SUSPENDED
        ) {
          throw new ResellerWalletError(
            "This customer service cannot be activated or renewed.",
            409,
            "service_not_renewable",
          );
        }
        const durationMonths = billingCycleMonths(service.subscription?.billing_cycle ?? "MONTHLY");
        if (durationMonths === null) {
          throw new ResellerWalletError(
            "The customer service must have a supported billing cycle.",
            409,
            "billing_cycle_unavailable",
          );
        }
        const packageRate = await transaction.resellerPackageRate.findUnique({
          where: {
            reseller_id_package_id: {
              reseller_id: reseller.id,
              package_id: input.packageId,
            },
          },
          include: { package: { select: { id: true, name: true, active: true } } },
        });
        if (!packageRate || !packageRate.package.active) {
          throw new ResellerWalletError(
            "An active package rate is required for this reseller.",
            404,
            "reseller_package_rate_not_found",
          );
        }
        const now = new Date();
        const oldExpiry = service.original_expiry_at;
        const renewAfterSuspension =
          service.status === ServiceLifecycleStatus.SUSPENDED &&
          service.effective_cutoff_at !== null &&
          service.effective_cutoff_at <= now;
        const anchor = oldExpiry
          ? new Date(Math.max(now.getTime(), oldExpiry.getTime()))
          : now;
        const nextExpiry = addBillingMonths(anchor, durationMonths);
        const price = packageRate.wholesale_price
          .mul(durationMonths)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
        const wallet = await ensureWallet(transaction, reseller.id);
        if (wallet.available_balance.plus(wallet.credit_limit).lessThan(price)) {
          throw new ResellerWalletError(
            "The reseller wallet and credit limit are insufficient.",
            409,
            "insufficient_funds",
          );
        }
        const graceDays =
          service.billing_policy?.grace_period_days ??
          service.subscription?.grace_period_days ??
          3;
        const cutoff = new Date(nextExpiry);
        cutoff.setUTCDate(cutoff.getUTCDate() + graceDays);
        const transactionType =
          service.status === ServiceLifecycleStatus.PENDING_ACTIVATION
            ? ResellerWalletEntryType.SUBCLIENT_ACTIVATION_DEBIT
            : ResellerWalletEntryType.SUBCLIENT_RENEWAL_DEBIT;
        const walletEntry = await appendWalletEntry(
          transaction,
          {
            resellerId: reseller.id,
            amount: price,
            idempotencyKey: walletKey,
            transactionType,
            referenceType: ResellerWalletReferenceType.CUSTOMER_SERVICE,
            referenceId: service.id,
            notes: `Package ${packageRate.package.name}, ${durationMonths} billing month(s)`,
            createdById: input.createdById,
            createdByName: input.createdByName,
          },
          wallet,
          price.negated(),
        );
        const changed = await transaction.customerService.updateMany({
          where: {
            id: service.id,
            customer_id: input.customerId,
            reseller_id: reseller.id,
            status: service.status,
            original_expiry_at: service.original_expiry_at,
          },
          data: {
            status: ServiceLifecycleStatus.ACTIVE,
            package_name: packageRate.package.name,
            start_date: service.start_date ?? now,
            end_date: nextExpiry,
            original_expiry_at: nextExpiry,
            effective_cutoff_at: cutoff,
            grace_granted_at: null,
            suspended_at: null,
            last_billed_cycle_key: walletEntry.id,
          },
        });
        if (changed.count !== 1) {
          throw new ResellerWalletError(
            "The customer service changed while the renewal was being processed.",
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
              ...(renewAfterSuspension ? { original_expire_date: nextExpiry } : {}),
            },
          });
        }
        const shouldProvision =
          service.status === ServiceLifecycleStatus.PENDING_ACTIVATION ||
          service.status === ServiceLifecycleStatus.SUSPENDED;
        let provisioningTaskId: string | null = null;
        if (shouldProvision) {
          if (service.status === ServiceLifecycleStatus.SUSPENDED) {
            const entitlementCount = await transaction.radiusEntitlement.count({
              where: { customer_service_id: service.id },
            });
            const entitlementWhere: Prisma.RadiusEntitlementWhereInput =
              entitlementCount > 0
                ? { customer_service_id: service.id }
                : service.subscription_id
                  ? { subscription_id: service.subscription_id }
                  : { customer_service_id: service.id };
            const entitlements = await transaction.radiusEntitlement.findMany({
              where: entitlementWhere,
              select: { radius_user_id: true },
            });
            await transaction.radiusEntitlement.updateMany({
              where: entitlementWhere,
              data: {
                state: "ACTIVE",
                effective_until: nextExpiry,
                reason: "Reseller prepaid renewal",
              },
            });
            const radiusUserIds = [
              ...new Set(entitlements.flatMap(({ radius_user_id }) => radius_user_id ?? [])),
            ];
            if (radiusUserIds.length) {
              await transaction.radiusUser.updateMany({
                where: { id: { in: radiusUserIds } },
                data: { status: "ACTIVE" },
              });
            }
          }
          const task = await transaction.provisioningTask.create({
            data: {
              business_id: `RSP-${randomUUID()}`,
              customer_id: service.customer_id,
              customer_service_id: service.id,
              action:
                service.status === ServiceLifecycleStatus.PENDING_ACTIVATION
                  ? "ACTIVATE_PPPOE_USER"
                  : "REACTIVATE_PPPOE_USER",
              status: "PENDING",
              idempotency_key: `reseller-service:${service.id}:${input.idempotencyKey}`,
              payload: {
                resellerId: reseller.id,
                packageId: input.packageId,
                reason:
                  service.status === ServiceLifecycleStatus.PENDING_ACTIVATION
                    ? "Reseller service activation paid from wallet"
                    : "Reseller prepaid renewal reactivation",
              },
            },
            select: { id: true },
          });
          provisioningTaskId = task.id;
        }
        await transaction.billingLifecycleEvent.create({
          data: {
            service_id: service.id,
            event_type:
              service.status === ServiceLifecycleStatus.SUSPENDED
                ? BillingEventType.PAYMENT_REACTIVATED
                : BillingEventType.CYCLE_EVALUATED,
            idempotency_key: lifecycleKey,
            occurred_at: now,
            metadata: {
              resellerId: reseller.id,
              walletTransactionId: walletEntry.id,
              packageId: input.packageId,
              durationMonths,
              renewalIdempotencyKey: input.idempotencyKey,
              previousExpiryAt: oldExpiry?.toISOString() ?? null,
              nextExpiryAt: nextExpiry.toISOString(),
              provisioningTaskId,
            },
          },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: input.createdById,
            action: AuditAction.PAYMENT,
            actor_name: input.createdByName,
            module: "resellers",
            entity_type: "RESELLER_SUBCLIENT_SERVICE_RENEWED",
            entity_id: service.id,
            old_value: {
              status: service.status,
              originalExpiryAt: oldExpiry?.toISOString() ?? null,
            },
            new_value: {
              status: ServiceLifecycleStatus.ACTIVE,
              originalExpiryAt: nextExpiry.toISOString(),
              resellerId: reseller.id,
              walletTransactionId: walletEntry.id,
              provisioningTaskId,
            },
          },
        });
        return {
          service: {
            id: service.id,
            status: ServiceLifecycleStatus.ACTIVE,
            original_expiry_at: nextExpiry,
            effective_cutoff_at: cutoff,
          },
          walletTransaction: walletEntry,
          provisioningTaskId,
          alreadyProcessed: false,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    ),
  );
}

export async function getResellerDescendantIds(resellerId: string): Promise<string[]> {
  const descendants = new Set<string>([resellerId]);
  let frontier = [resellerId];
  while (frontier.length) {
    const children = await prisma.reseller.findMany({
      where: { parent_reseller_id: { in: frontier } },
      select: { id: true },
    });
    frontier = children.map(({ id }) => id).filter((id) => !descendants.has(id));
    frontier.forEach((id) => descendants.add(id));
  }
  return [...descendants];
}
