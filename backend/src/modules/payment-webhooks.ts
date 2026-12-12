import { PaymentGatewayProvider } from "@prisma/client";
import ipaddr from "ipaddr.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { requestIsAllowedOrigin } from "../security/network-policy.js";
import { SESSION_COOKIE_NAME, authenticateRequest } from "./auth-session.js";
import { BillingLifecycleError } from "./billing-grace.service.js";
import {
  CUSTOMER_SESSION_COOKIE_NAME,
  authenticateCustomerToken,
} from "./customer-auth-session.js";
import { getPaymentGatewayAdapter } from "../integrations/payments/gateway-registry.js";
import {
  PaymentGatewayError,
  type WebhookVerificationContext,
} from "../integrations/payments/payment-gateway.interface.js";
import {
  PaymentGatewayServiceError,
  findPaymentIntentVerificationContext,
  fulfillVerifiedGatewayPayment,
  initiatePaymentCheckout,
} from "./payment-gateway.service.js";

const checkoutRouter = Router();
const webhookRouter = Router();
const checkoutSchema = z
  .object({
    provider: z.nativeEnum(PaymentGatewayProvider),
    invoiceId: z.string().trim().min(1).max(100),
    customerServiceId: z.string().trim().min(1).max(100),
  })
  .strict();
const reconciliationResolutionSchema = z
  .object({
    resolution: z.enum(["REFUND_PENDING", "REFUNDED", "CONFIRMED_NOT_CAPTURED"]),
    note: z.string().trim().min(5).max(1000),
    providerReference: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
const RATE_WINDOW_MS = 60_000;
const CHECKOUT_LIMIT = 20;
const WEBHOOK_LIMIT = 120;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function cookieValue(request: Request, name: string): string | undefined {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!cookie) return undefined;
  try {
    return decodeURIComponent(cookie.slice(name.length + 1));
  } catch {
    return undefined;
  }
}

async function loadCheckoutAuthentication(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  if (request.method === "OPTIONS") {
    next();
    return;
  }
  if (!requestIsAllowedOrigin(request)) {
    response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
    return;
  }
  const customerToken = cookieValue(request, CUSTOMER_SESSION_COOKIE_NAME);
  const customer = customerToken ? await authenticateCustomerToken(customerToken) : null;
  if (customer) {
    request.customerAuth = customer;
    next();
    return;
  }
  const employeeToken = cookieValue(request, SESSION_COOKIE_NAME);
  const employee = employeeToken ? await authenticateRequest(employeeToken) : null;
  if (!employee) {
    response.status(401).json({ error: "unauthorized", message: "Authentication is required." });
    return;
  }
  if (!employee.permissions.includes("billing.update")) {
    response.status(403).json({
      error: "forbidden",
      message: "The billing.update permission is required.",
    });
    return;
  }
  request.auth = employee;
  next();
}

function requireCheckoutAuthentication(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  void loadCheckoutAuthentication(request, response, next).catch(next);
}

function rateLimit(request: Request, response: Response, key: string, limit: number): boolean {
  const now = Date.now();
  const bucketKey = `${key}:${request.ip ?? "unknown"}`;
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(bucketKey, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 10_000) {
    for (const [entryKey, entry] of rateBuckets) {
      if (entry.resetAt <= now) rateBuckets.delete(entryKey);
    }
    if (rateBuckets.size > 10_000) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest) rateBuckets.delete(oldest);
    }
  }
  if (bucket.count <= limit) return true;
  response.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
  response.status(429).json({
    error: "payment_rate_limited",
    message: "Too many payment requests. Please try again later.",
  });
  return false;
}

function sourceNetworkAllowed(
  request: Request,
  cidrs: ReturnType<typeof ipaddr.parseCIDR>[],
): boolean {
  if (cidrs.length === 0) return true;
  if (!request.ip) return false;
  try {
    const address = ipaddr.process(request.ip);
    return cidrs.some(
      ([network, prefix]) => address.kind() === network.kind() && address.match(network, prefix),
    );
  } catch {
    return false;
  }
}

function webhookSecurity(provider: PaymentGatewayProvider, cidrValues: string[]) {
  const cidrs = cidrValues.map((cidr) => ipaddr.parseCIDR(cidr));
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!sourceNetworkAllowed(request, cidrs)) {
      response.status(403).json({
        error: "payment_webhook_source_denied",
        message: "The payment webhook source is not allowed.",
      });
      return;
    }
    if (!rateLimit(request, response, `webhook:${provider}`, WEBHOOK_LIMIT)) return;
    next();
  };
}

function sendError(response: Response, error: unknown): void {
  if (
    error instanceof PaymentGatewayServiceError ||
    error instanceof PaymentGatewayError ||
    error instanceof BillingLifecycleError
  ) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(400).json({ error: "invalid_payment_request", issues: error.issues });
    return;
  }
  console.error("Payment API failed.", error);
  response.status(500).json({
    error: "internal_server_error",
    message: "The payment request could not be processed.",
  });
}

checkoutRouter.post(
  "/reconciliation/:identifier/resolve",
  requireCheckoutAuthentication,
  async (request: Request, response: Response) => {
    const operator = request.auth;
    if (!operator) {
      response.status(403).json({
        error: "forbidden",
        message: "An employee with billing.update permission is required.",
      });
      return;
    }
    const parsed = reconciliationResolutionSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: "invalid_payment_resolution",
        issues: parsed.error.issues,
      });
      return;
    }
    if (
      parsed.data.resolution !== "REFUND_PENDING" &&
      !parsed.data.providerReference
    ) {
      response.status(400).json({
        error: "provider_reference_required",
        message: "A provider reference is required for a completed resolution.",
      });
      return;
    }
    try {
      const { resolution, note, providerReference } = parsed.data;
      const updated = await prisma.$transaction(async (transaction) => {
        const locked = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "PaymentIntent"
          WHERE "id" = ${request.params.identifier}
             OR "business_id" = ${request.params.identifier}
          FOR UPDATE
        `;
        if (locked.length !== 1) {
          response.status(404).json({ error: "payment_intent_not_found" });
          return null;
        }
        const intent = await transaction.paymentIntent.findUniqueOrThrow({
          where: { id: locked[0].id },
        });
        if (
          intent.status !== "NEEDS_RECONCILIATION" &&
          intent.status !== "REFUND_PENDING"
        ) {
          response.status(409).json({
            error: "payment_intent_not_reconcilable",
            message: `Payment intent is ${intent.status}.`,
          });
          return null;
        }
        if (
          resolution === "CONFIRMED_NOT_CAPTURED" &&
          intent.status !== "NEEDS_RECONCILIATION"
        ) {
          response.status(409).json({
            error: "payment_refund_already_pending",
            message: "A pending refund cannot be resolved as an uncaptured payment.",
          });
          return null;
        }
        const status =
          resolution === "CONFIRMED_NOT_CAPTURED" ? "FAILED" : resolution;
        const reason = `${resolution}:${note}${providerReference ? `;reference=${providerReference}` : ""}`;
        const changed = await transaction.paymentIntent.update({
          where: { id: intent.id },
          data: {
            status,
            reconciliation_reason: reason,
          },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: operator.employeeId,
            actor_name: operator.fullName,
            action: "STATUS_CHANGE",
            module: "payments",
            entity_type: "PaymentIntent",
            entity_id: intent.id,
            old_value: { status: intent.status, reason: intent.reconciliation_reason },
            new_value: { status, reason },
            reason: note,
            ip_address: request.ip,
            user_agent: request.get("user-agent") ?? null,
          },
        });
        return changed;
      });
      if (updated) response.json({ data: updated });
    } catch (error) {
      sendError(response, error);
    }
  },
);

checkoutRouter.post(
  "/checkout/initiate",
  requireCheckoutAuthentication,
  async (request: Request, response: Response) => {
    if (!rateLimit(request, response, "checkout", CHECKOUT_LIMIT)) return;
    const parsed = checkoutSchema.safeParse(request.body);
    const idempotencyKey = request.get("idempotency-key")?.trim();
    if (!parsed.success || !idempotencyKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      response.status(400).json({
        error: "invalid_payment_checkout",
        message: "Provide a valid checkout payload and Idempotency-Key header.",
        ...(parsed.success ? {} : { issues: parsed.error.issues }),
      });
      return;
    }
    try {
      const result = await initiatePaymentCheckout({
        ...parsed.data,
        idempotencyKey,
        customerId: request.customerAuth?.customerId,
      });
      response.status(result.duplicate ? 200 : 201).json({ data: result });
    } catch (error) {
      sendError(response, error);
    }
  },
);

function webhookLookup(
  provider: PaymentGatewayProvider,
  body: unknown,
): { gatewayPaymentId?: string; intentBusinessId?: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const payload = body as Record<string, unknown>;
  if (provider === PaymentGatewayProvider.BKASH) {
    let message = payload.Message;
    if (typeof message === "string") {
      try {
        message = JSON.parse(message) as unknown;
      } catch {
        return {};
      }
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) return {};
    const invoice = (message as Record<string, unknown>).merchantInvoiceNumber;
    return typeof invoice === "string" && invoice.trim()
      ? { intentBusinessId: invoice.trim() }
      : {};
  }
  if (provider === PaymentGatewayProvider.NAGAD) {
    const reference = payload.payment_ref_id ?? payload.paymentRefId ?? payload.paymentReferenceId;
    const orderId = payload.order_id ?? payload.orderId;
    return {
      ...(typeof reference === "string" && reference.trim()
        ? { gatewayPaymentId: reference.trim() }
        : {}),
      ...(typeof orderId === "string" && orderId.trim()
        ? { intentBusinessId: orderId.trim() }
        : {}),
    };
  }
  if (provider === PaymentGatewayProvider.SSLCOMMERZ) {
    const transactionId = payload.tran_id;
    return typeof transactionId === "string" && transactionId.trim()
      ? { gatewayPaymentId: transactionId.trim(), intentBusinessId: transactionId.trim() }
      : {};
  }
  return {};
}

async function handleWebhook(
  request: Request,
  response: Response,
  provider: PaymentGatewayProvider,
): Promise<void> {
  try {
    let context: WebhookVerificationContext | undefined;
    if (
      provider === PaymentGatewayProvider.BKASH ||
      provider === PaymentGatewayProvider.NAGAD ||
      provider === PaymentGatewayProvider.SSLCOMMERZ
    ) {
      const lookup = webhookLookup(provider, request.body);
      if (lookup.gatewayPaymentId || lookup.intentBusinessId) {
        context = await findPaymentIntentVerificationContext(provider, lookup);
      }
    }
    const verified = await getPaymentGatewayAdapter(provider).verifyWebhook(
      request.headers,
      request.body,
      request.rawBody,
      context,
    );
    if ("acknowledged" in verified) {
      response.status(200).json({ status: "acknowledged" });
      return;
    }
    const result = await fulfillVerifiedGatewayPayment({
      provider,
      gatewayTransactionId: verified.gatewayTransactionId,
      gatewayPaymentId: verified.gatewayPaymentId,
      paidAmount: verified.paidAmount,
      currency: verified.currency,
      rawPayload: verified.rawPayload,
    });
    if (!result.accepted) {
      const status =
        result.code === "payment_underpaid" ||
        result.code === "payment_overpaid" ||
        result.code === "currency_mismatch" ||
        result.code === "invoice_balance_changed"
          ? 400
          : 409;
      response.status(status).json({
        error: result.code ?? "payment_not_fulfilled",
        message: "The verified payment was not applied to the invoice.",
      });
      return;
    }
    response.status(200).json({
      status: "accepted",
      duplicate: result.duplicate,
      paymentIntentId: result.paymentIntentId,
    });
  } catch (error) {
    sendError(response, error);
  }
}

webhookRouter.post(
  "/bkash",
  webhookSecurity(PaymentGatewayProvider.BKASH, env.BKASH_WEBHOOK_IP_CIDRS),
  (request, response) => void handleWebhook(request, response, PaymentGatewayProvider.BKASH),
);
webhookRouter.post(
  "/nagad",
  webhookSecurity(PaymentGatewayProvider.NAGAD, env.NAGAD_WEBHOOK_IP_CIDRS),
  (request, response) => void handleWebhook(request, response, PaymentGatewayProvider.NAGAD),
);
webhookRouter.post(
  "/sslcommerz",
  webhookSecurity(PaymentGatewayProvider.SSLCOMMERZ, env.SSLCOMMERZ_WEBHOOK_IP_CIDRS),
  (request, response) => void handleWebhook(request, response, PaymentGatewayProvider.SSLCOMMERZ),
);

export { checkoutRouter as paymentCheckoutRouter, webhookRouter as paymentWebhooksRouter };
