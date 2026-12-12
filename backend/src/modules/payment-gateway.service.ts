import { randomBytes, randomUUID } from "node:crypto";

import {
  InvoiceStatus,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  PaymentStatus,
  Prisma,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { getPaymentGatewayAdapter } from "../integrations/payments/gateway-registry.js";
import { currencyString } from "../integrations/payments/gateway-http.js";
import { processPrepaidRenewal } from "./billing-grace.service.js";
import { billingCycleMonths } from "./billing-cycle.js";
import { calculateInvoiceBalance } from "./invoice-balance.js";
import { provisioningWorker } from "./provisioning-worker.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";

export class PaymentGatewayServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "PaymentGatewayServiceError";
  }
}

export type InitiatePaymentCheckoutInput = {
  provider: PaymentGatewayProvider;
  invoiceId: string;
  customerServiceId: string;
  idempotencyKey: string;
  customerId?: string;
};

export type FulfillVerifiedGatewayPaymentInput = {
  provider: PaymentGatewayProvider;
  gatewayTransactionId: string;
  gatewayPaymentId: string;
  paidAmount: string | number | Prisma.Decimal;
  currency?: string;
  rawPayload: Record<string, unknown>;
};

export type PaymentFulfillmentResult = {
  accepted: boolean;
  duplicate: boolean;
  paymentIntentId: string;
  paymentId: string | null;
  invoiceId: string | null;
  customerServiceId: string;
  renewalEventId: string | null;
  provisioningTaskId: string | null;
  code?: string;
};

function checkoutCallbackUrl(provider: PaymentGatewayProvider, intentBusinessId: string): string {
  const callback = new URL(env.PAYMENT_CHECKOUT_CALLBACK_BASE_URL);
  callback.searchParams.set("provider", provider.toLowerCase());
  callback.searchParams.set("intent", intentBusinessId);
  return callback.toString();
}

function sameCheckout(
  intent: {
    provider: PaymentGatewayProvider;
    invoice_id: string | null;
    customer_id: string;
    customer_service_id: string;
    amount: Prisma.Decimal;
    currency: string;
    duration_months: number;
  },
  input: InitiatePaymentCheckoutInput,
  invoiceId: string,
  customerId: string,
  amount: Prisma.Decimal,
  durationMonths: number,
): boolean {
  return (
    intent.provider === input.provider &&
    intent.invoice_id === invoiceId &&
    intent.customer_id === customerId &&
    intent.customer_service_id === input.customerServiceId &&
    intent.amount.equals(amount) &&
    intent.currency === "BDT" &&
    intent.duration_months === durationMonths
  );
}

async function replayCheckout(
  intent: {
    id: string;
    business_id: string;
    provider: PaymentGatewayProvider;
    invoice_id: string | null;
    customer_id: string;
    customer_service_id: string;
    amount: Prisma.Decimal;
    currency: string;
    duration_months: number;
    status: PaymentIntentStatus;
    gateway_payment_id: string | null;
    redirect_url: string | null;
  },
  input: InitiatePaymentCheckoutInput,
  invoiceId: string,
  customerId: string,
  amount: Prisma.Decimal,
  durationMonths: number,
) {
  if (!sameCheckout(intent, input, invoiceId, customerId, amount, durationMonths)) {
    throw new PaymentGatewayServiceError(
      "This idempotency key was already used for a different checkout.",
      409,
      "payment_intent_idempotency_conflict",
    );
  }
  if (
    intent.status === PaymentIntentStatus.FAILED ||
    intent.status === PaymentIntentStatus.EXPIRED ||
    intent.status === PaymentIntentStatus.REFUNDED
  ) {
    throw new PaymentGatewayServiceError(
      "This payment intent cannot be retried with the same idempotency key.",
      409,
      "payment_intent_not_retryable",
    );
  }
  if (!intent.redirect_url || !intent.gateway_payment_id) {
    throw new PaymentGatewayServiceError(
      "This payment intent is still being initialized; retry shortly.",
      409,
      "payment_intent_initializing",
    );
  }
  return {
    id: intent.id,
    businessId: intent.business_id,
    provider: intent.provider,
    status: intent.status,
    amount: intent.amount.toFixed(2),
    currency: intent.currency,
    gatewayPaymentId: intent.gateway_payment_id,
    redirectUrl: intent.redirect_url,
    duplicate: true,
  };
}

export async function initiatePaymentCheckout(input: InitiatePaymentCheckoutInput) {
  if (input.provider === PaymentGatewayProvider.MANUAL_CASH) {
    throw new PaymentGatewayServiceError(
      "Manual cash does not use a checkout gateway.",
      400,
      "manual_cash_checkout_unsupported",
    );
  }
  const existing = await prisma.paymentIntent.findUnique({
    where: { idempotency_key: input.idempotencyKey },
  });
  const invoice = await prisma.invoice.findFirst({
    where: { OR: [{ id: input.invoiceId }, { business_id: input.invoiceId }] },
    select: {
      id: true,
      customer_id: true,
      subscription_id: true,
      subscription: { select: { billing_cycle: true } },
      total: true,
      status: true,
    },
  });
  if (!invoice) {
    throw new PaymentGatewayServiceError("Invoice not found.", 404, "invoice_not_found");
  }
  if (input.customerId && input.customerId !== invoice.customer_id) {
    throw new PaymentGatewayServiceError(
      "The invoice does not belong to the authenticated customer.",
      403,
      "invoice_customer_mismatch",
    );
  }
  const service = await prisma.customerService.findFirst({
    where: { id: input.customerServiceId, customer_id: invoice.customer_id, deletedAt: null },
    select: { id: true, subscription_id: true, status: true },
  });
  if (!service) {
    throw new PaymentGatewayServiceError(
      "Customer service not found for this invoice.",
      404,
      "customer_service_not_found",
    );
  }
  if (invoice.subscription_id && service.subscription_id !== invoice.subscription_id) {
    throw new PaymentGatewayServiceError(
      "The customer service does not match the invoice subscription.",
      409,
      "service_invoice_mismatch",
    );
  }
  const durationMonths = billingCycleMonths(invoice.subscription?.billing_cycle ?? "");
  if (!durationMonths) {
    throw new PaymentGatewayServiceError(
      "The invoice subscription must have a supported billing cycle.",
      409,
      "billing_cycle_unavailable",
    );
  }
  if (service.status === ServiceLifecycleStatus.TERMINATED) {
    throw new PaymentGatewayServiceError(
      "Terminated services cannot be renewed through checkout.",
      409,
      "service_not_renewable",
    );
  }
  const [allocations, creditNotes] = await Promise.all([
    prisma.paymentAllocation.aggregate({
      where: { invoice_id: invoice.id },
      _sum: { amount: true },
    }),
    prisma.creditNote.aggregate({
      where: { invoice_id: invoice.id },
      _sum: { adjustment_amount: true },
    }),
  ]);
  const amount = calculateInvoiceBalance({
    total: invoice.total,
    paidAmount: allocations._sum.amount ?? 0,
    creditedAmount: creditNotes._sum.adjustment_amount ?? 0,
  }).dueAmount;
  if (invoice.status === InvoiceStatus.PAID || amount.lte(0)) {
    throw new PaymentGatewayServiceError("Invoice is already paid.", 409, "invoice_already_paid");
  }
  if (amount.decimalPlaces() > 2) {
    throw new PaymentGatewayServiceError(
      "Invoice balance has invalid precision.",
      409,
      "invalid_invoice_amount",
    );
  }
  const canonicalAmount = amount.toFixed(2);

  if (existing) {
    return replayCheckout(existing, input, invoice.id, invoice.customer_id, amount, durationMonths);
  }

  const businessId = `PMT${randomBytes(8).toString("hex").toUpperCase()}`;
  let intent: Awaited<ReturnType<typeof prisma.paymentIntent.create>>;
  try {
    intent = await prisma.paymentIntent.create({
      data: {
        business_id: businessId,
        customer_id: invoice.customer_id,
        customer_service_id: service.id,
        invoice_id: invoice.id,
        provider: input.provider,
        amount: canonicalAmount,
        currency: "BDT",
        idempotency_key: input.idempotencyKey,
        status: PaymentIntentStatus.INITIATED,
        duration_months: durationMonths,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const concurrent = await prisma.paymentIntent.findUnique({
        where: { idempotency_key: input.idempotencyKey },
      });
      if (concurrent) {
        return replayCheckout(
          concurrent,
          input,
          invoice.id,
          invoice.customer_id,
          amount,
          durationMonths,
        );
      }
    }
    throw error;
  }

  const adapter = getPaymentGatewayAdapter(input.provider);
  try {
    const checkout = await adapter.initiateCheckout({
      amount: canonicalAmount,
      currency: "BDT",
      customerId: invoice.customer_id,
      intentBusinessId: businessId,
      idempotencyKey: input.idempotencyKey,
      callbackUrl: checkoutCallbackUrl(input.provider, businessId),
      invoiceId: invoice.id,
    });
    const updated = await prisma.paymentIntent.update({
      where: { id: intent.id },
      data: {
        status: PaymentIntentStatus.PENDING_GATEWAY,
        gateway_payment_id: checkout.gatewayPaymentId,
        gateway_challenge: checkout.verificationChallenge ?? null,
        redirect_url: checkout.redirectUrl,
      },
    });
    return {
      id: updated.id,
      businessId: updated.business_id,
      provider: updated.provider,
      status: updated.status,
      amount: updated.amount.toFixed(2),
      currency: updated.currency,
      gatewayPaymentId: updated.gateway_payment_id,
      redirectUrl: updated.redirect_url,
      duplicate: false,
    };
  } catch (error) {
    const reason =
      error instanceof Error ? `gateway_initiation_uncertain:${error.name}` : "gateway_initiation_uncertain";
    await prisma.paymentIntent.updateMany({
      where: { id: intent.id, status: PaymentIntentStatus.INITIATED },
      data: {
        status: PaymentIntentStatus.NEEDS_RECONCILIATION,
        reconciliation_reason: reason,
      },
    });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new PaymentGatewayServiceError(
        "The gateway payment reference is already linked to another intent.",
        409,
        "gateway_payment_conflict",
      );
    }
    throw error;
  }
}

function assertReplayMatches(
  intent: {
    provider: PaymentGatewayProvider;
    gateway_transaction_id: string | null;
    gateway_payment_id: string | null;
    amount: Prisma.Decimal;
    currency: string;
  },
  input: FulfillVerifiedGatewayPaymentInput,
  paidAmount: Prisma.Decimal,
  currency: string,
): void {
  if (
    intent.provider !== input.provider ||
    (intent.gateway_transaction_id &&
      intent.gateway_transaction_id !== input.gatewayTransactionId) ||
    (intent.gateway_payment_id && intent.gateway_payment_id !== input.gatewayPaymentId) ||
    !intent.amount.equals(paidAmount) ||
    intent.currency !== currency
  ) {
    throw new PaymentGatewayServiceError(
      "The verified payment does not match the original payment intent.",
      409,
      "payment_intent_mismatch",
    );
  }
}

async function rejectIntent(
  transaction: Prisma.TransactionClient,
  intentId: string,
  input: FulfillVerifiedGatewayPaymentInput,
  code: string,
): Promise<PaymentFulfillmentResult> {
  const rejected = await transaction.paymentIntent.update({
    where: { id: intentId },
    data: {
      status: PaymentIntentStatus.NEEDS_RECONCILIATION,
      reconciliation_reason: code,
      gateway_transaction_id: input.gatewayTransactionId,
      gateway_payment_id: input.gatewayPaymentId,
      raw_webhook_payload: input.rawPayload as Prisma.InputJsonValue,
    },
    select: { customer_service_id: true, invoice_id: true },
  });
  return {
    accepted: false,
    duplicate: false,
    paymentIntentId: intentId,
    paymentId: null,
    invoiceId: rejected.invoice_id,
    customerServiceId: rejected.customer_service_id,
    renewalEventId: null,
    provisioningTaskId: null,
    code,
  };
}

export async function fulfillVerifiedGatewayPayment(
  input: FulfillVerifiedGatewayPaymentInput,
): Promise<PaymentFulfillmentResult> {
  const gatewayTransactionId = input.gatewayTransactionId.trim();
  const gatewayPaymentId = input.gatewayPaymentId.trim();
  if (!gatewayTransactionId || !gatewayPaymentId) {
    throw new PaymentGatewayServiceError(
      "Verified gateway identifiers are required.",
      400,
      "missing_gateway_identifiers",
    );
  }
  let paidAmount: Prisma.Decimal;
  try {
    paidAmount = new Prisma.Decimal(String(input.paidAmount));
  } catch {
    throw new PaymentGatewayServiceError(
      "Verified payment amount is invalid.",
      400,
      "invalid_payment_amount",
    );
  }
  if (!paidAmount.isFinite() || paidAmount.lte(0) || paidAmount.decimalPlaces() > 2) {
    throw new PaymentGatewayServiceError(
      "Verified payment amount is invalid.",
      400,
      "invalid_payment_amount",
    );
  }
  const currency = currencyString(input.currency ?? "BDT");
  const candidates = await prisma.paymentIntent.findMany({
    where: {
      provider: input.provider,
      OR: [
        { gateway_transaction_id: gatewayTransactionId },
        { gateway_payment_id: gatewayPaymentId },
      ],
    },
    take: 3,
  });
  if (candidates.length === 0) {
    throw new PaymentGatewayServiceError(
      "No payment intent matches the verified gateway payment.",
      404,
      "payment_intent_not_found",
    );
  }
  if (candidates.length > 1) {
    throw new PaymentGatewayServiceError(
      "The gateway identifiers match multiple payment intents.",
      409,
      "payment_intent_ambiguous",
    );
  }

  const result = await prisma.$transaction(async (transaction) => {
    const locked = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "PaymentIntent" WHERE id = ${candidates[0].id} FOR UPDATE
      `);
    if (locked.length !== 1) {
      throw new PaymentGatewayServiceError(
        "Payment intent not found.",
        404,
        "payment_intent_not_found",
      );
    }
    const intent = await transaction.paymentIntent.findUniqueOrThrow({
      where: { id: candidates[0].id },
    });
    if (
      intent.status === PaymentIntentStatus.VERIFIED ||
      intent.status === PaymentIntentStatus.FAILED ||
      intent.status === PaymentIntentStatus.EXPIRED ||
      intent.status === PaymentIntentStatus.REFUNDED
    ) {
      assertReplayMatches(intent, input, paidAmount, currency);
      return {
        accepted: intent.status === PaymentIntentStatus.VERIFIED,
        duplicate: true,
        paymentIntentId: intent.id,
        paymentId: intent.payment_id,
        invoiceId: intent.invoice_id,
        customerServiceId: intent.customer_service_id,
        renewalEventId: null,
        provisioningTaskId: null,
      } satisfies PaymentFulfillmentResult;
    }

    const transactionOwner = await transaction.paymentIntent.findUnique({
      where: { gateway_transaction_id: gatewayTransactionId },
      select: { id: true },
    });
    const paymentOwner = await transaction.paymentIntent.findUnique({
      where: { gateway_payment_id: gatewayPaymentId },
      select: { id: true },
    });
    if (
      (transactionOwner && transactionOwner.id !== intent.id) ||
      (paymentOwner && paymentOwner.id !== intent.id) ||
      (intent.gateway_transaction_id && intent.gateway_transaction_id !== gatewayTransactionId) ||
      (intent.gateway_payment_id && intent.gateway_payment_id !== gatewayPaymentId)
    ) {
      throw new PaymentGatewayServiceError(
        "The verified gateway identifiers do not match the payment intent.",
        409,
        "payment_intent_mismatch",
      );
    }
    if (!intent.invoice_id) {
      return rejectIntent(transaction, intent.id, input, "invoice_required");
    }
    const invoiceLock = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM "Invoice" WHERE id = ${intent.invoice_id} FOR UPDATE
      `);
    if (invoiceLock.length !== 1) {
      throw new PaymentGatewayServiceError("Invoice not found.", 404, "invoice_not_found");
    }
    const [invoice, service] = await Promise.all([
      transaction.invoice.findUnique({ where: { id: intent.invoice_id } }),
      transaction.customerService.findUnique({ where: { id: intent.customer_service_id } }),
    ]);
    if (!invoice || !service || service.deletedAt) {
      throw new PaymentGatewayServiceError(
        "The invoice or customer service no longer exists.",
        404,
        "payment_intent_target_missing",
      );
    }
    if (service.status === ServiceLifecycleStatus.TERMINATED) {
      return rejectIntent(transaction, intent.id, input, "service_terminated");
    }
    if (
      invoice.customer_id !== intent.customer_id ||
      service.customer_id !== intent.customer_id ||
      (invoice.subscription_id && invoice.subscription_id !== service.subscription_id)
    ) {
      throw new PaymentGatewayServiceError(
        "The payment intent targets inconsistent billing records.",
        409,
        "payment_intent_target_mismatch",
      );
    }
    if (intent.currency !== currency) {
      return rejectIntent(transaction, intent.id, input, "currency_mismatch");
    }
    if (!intent.amount.equals(paidAmount)) {
      return rejectIntent(
        transaction,
        intent.id,
        input,
        paidAmount.lt(intent.amount) ? "payment_underpaid" : "payment_overpaid",
      );
    }
    if (invoice.status === InvoiceStatus.PAID) {
      return rejectIntent(transaction, intent.id, input, "invoice_already_paid");
    }
    const [allocated, creditNotes] = await Promise.all([
      transaction.paymentAllocation.aggregate({
        where: { invoice_id: invoice.id },
        _sum: { amount: true },
      }),
      transaction.creditNote.aggregate({
        where: { invoice_id: invoice.id },
        _sum: { adjustment_amount: true },
      }),
    ]);
    const outstanding = calculateInvoiceBalance({
      total: invoice.total,
      paidAmount: allocated._sum.amount ?? 0,
      creditedAmount: creditNotes._sum.adjustment_amount ?? 0,
    }).dueAmount;
    if (!outstanding.equals(paidAmount)) {
      return rejectIntent(
        transaction,
        intent.id,
        input,
        outstanding.gt(paidAmount) ? "payment_underpaid" : "invoice_balance_changed",
      );
    }

    const paidAt = new Date();
    const payment = await transaction.payment.create({
      data: {
        business_id: `PAY-${randomUUID()}`,
        invoice_id: invoice.id,
        customer_id: intent.customer_id,
        amount: paidAmount,
        method: input.provider,
        reference: `${input.provider}:${gatewayTransactionId}`,
        status: PaymentStatus.PAID,
        paid_at: paidAt,
      },
    });
    await transaction.paymentAllocation.create({
      data: {
        payment_id: payment.id,
        invoice_id: invoice.id,
        amount: paidAmount,
        note: `Verified ${input.provider} payment ${gatewayTransactionId}`,
      },
    });
    await transaction.invoice.update({
      where: { id: invoice.id },
      data: { status: InvoiceStatus.PAID },
    });
    await transaction.invoiceStatusHistory.create({
      data: {
        invoice_id: invoice.id,
        status: InvoiceStatus.PAID,
        reason: `Invoice settled by verified ${input.provider} payment`,
      },
    });
    if (invoice.status === InvoiceStatus.SUSPENDED) {
      await transaction.reconnectionEvent.create({
        data: {
          invoice_id: invoice.id,
          reason: "Suspended invoice paid through verified gateway payment",
        },
      });
    }

    const renewal = await processPrepaidRenewal(
      {
        serviceId: intent.customer_service_id,
        paymentTransactionId: payment.id,
        durationMonths: intent.duration_months,
        paidAt,
      },
      transaction,
    );
    const verified = await transaction.paymentIntent.update({
      where: { id: intent.id },
      data: {
        status: PaymentIntentStatus.VERIFIED,
        gateway_transaction_id: gatewayTransactionId,
        gateway_payment_id: gatewayPaymentId,
        payment_id: payment.id,
        raw_webhook_payload: input.rawPayload as Prisma.InputJsonValue,
        verified_at: paidAt,
      },
      select: { customer_service_id: true, invoice_id: true },
    });
    return {
      accepted: true,
      duplicate: false,
      paymentIntentId: intent.id,
      paymentId: payment.id,
      invoiceId: verified.invoice_id,
      customerServiceId: verified.customer_service_id,
      renewalEventId: renewal.eventId,
      provisioningTaskId: renewal.provisioningTaskId,
    } satisfies PaymentFulfillmentResult;
  });

  if (result.accepted) {
    await radiusAaaCache.refreshForService(result.customerServiceId).catch(() => undefined);
  }
  if (result.accepted && result.provisioningTaskId) {
    void provisioningWorker.triggerImmediatePoll({ taskIds: [result.provisioningTaskId] });
  }
  return result;
}

export async function reconcileStalePaymentIntents(input: {
  limit?: number;
  minimumAgeMs?: number;
  retryDelayMs?: number;
} = {}): Promise<{ checked: number; reconciled: number; errors: number }> {
  const now = new Date();
  const minimumAge = input.minimumAgeMs ?? 120_000;
  const retryDelay = input.retryDelayMs ?? 120_000;
  const candidates = await prisma.paymentIntent.findMany({
    where: {
      status: {
        in: [
          PaymentIntentStatus.INITIATED,
          PaymentIntentStatus.PENDING_GATEWAY,
          PaymentIntentStatus.NEEDS_RECONCILIATION,
        ],
      },
      gateway_payment_id: { not: null },
      createdAt: { lte: new Date(now.getTime() - minimumAge) },
      OR: [
        { provider_checked_at: null },
        { provider_checked_at: { lte: new Date(now.getTime() - retryDelay) } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: input.limit ?? 50,
    select: {
      id: true,
      provider: true,
      business_id: true,
      gateway_payment_id: true,
      amount: true,
      currency: true,
      status: true,
    },
  });
  let checked = 0;
  let reconciled = 0;
  let errors = 0;
  for (const intent of candidates) {
    const claimed = await prisma.paymentIntent.updateMany({
      where: {
        id: intent.id,
        status: intent.status,
        OR: [
          { provider_checked_at: null },
          { provider_checked_at: { lte: new Date(now.getTime() - retryDelay) } },
        ],
      },
      data: { provider_checked_at: now },
    });
    if (claimed.count !== 1 || !intent.gateway_payment_id) continue;
    checked += 1;
    try {
      const verified = await getPaymentGatewayAdapter(intent.provider).queryPaymentForReconciliation({
        gatewayPaymentId: intent.gateway_payment_id,
        intentBusinessId: intent.business_id,
        amount: intent.amount.toFixed(2),
        currency: intent.currency,
      });
      if (!verified) continue;
      const result = await fulfillVerifiedGatewayPayment({
        provider: verified.provider,
        gatewayTransactionId: verified.gatewayTransactionId,
        gatewayPaymentId: verified.gatewayPaymentId,
        paidAmount: verified.paidAmount,
        currency: verified.currency,
        rawPayload: verified.rawPayload,
      });
      if (result.accepted) reconciled += 1;
    } catch (error) {
      errors += 1;
      console.error(`Payment intent ${intent.business_id} reconciliation query failed.`, error);
    }
  }
  return { checked, reconciled, errors };
}

export async function findPaymentIntentVerificationContext(
  provider: PaymentGatewayProvider,
  lookup: { gatewayPaymentId?: string; intentBusinessId?: string },
): Promise<{
  expectedChallenge?: string;
  expectedGatewayPaymentId?: string;
  expectedIntentBusinessId?: string;
  expectedAmount?: string;
  expectedCurrency?: string;
}> {
  if (!lookup.gatewayPaymentId && !lookup.intentBusinessId) return {};
  const intent = await prisma.paymentIntent.findFirst({
    where: {
      provider,
      ...(lookup.gatewayPaymentId
        ? { gateway_payment_id: lookup.gatewayPaymentId }
        : { business_id: lookup.intentBusinessId }),
    },
    select: {
      business_id: true,
      gateway_payment_id: true,
      gateway_challenge: true,
      amount: true,
      currency: true,
    },
  });
  if (!intent) return {};
  return {
    expectedChallenge: intent.gateway_challenge ?? undefined,
    expectedGatewayPaymentId: intent.gateway_payment_id ?? undefined,
    expectedIntentBusinessId: intent.business_id,
    expectedAmount: intent.amount.toFixed(2),
    expectedCurrency: intent.currency,
  };
}
