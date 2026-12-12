import assert from "node:assert/strict";
import {
  constants,
  createHash,
  createHmac,
  createSign,
  createVerify,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomUUID,
} from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { after, mock, test } from "node:test";

import {
  BillingEventType,
  InvoiceStatus,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  PaymentStatus,
  Prisma,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { BkashGatewayAdapter } from "../src/integrations/payments/bkash.adapter.js";
import {
  registerPaymentGatewayAdapter,
  resetPaymentGatewayAdapters,
} from "../src/integrations/payments/gateway-registry.js";
import { PaymentGatewayError } from "../src/integrations/payments/payment-gateway.interface.js";
import { SslCommerzGatewayAdapter } from "../src/integrations/payments/sslcommerz.adapter.js";
import { NagadGatewayAdapter } from "../src/integrations/payments/nagad.adapter.js";
import { SESSION_COOKIE_NAME, createSessionToken, hashSessionToken } from "../src/modules/auth-session.js";
import { CUSTOMER_SESSION_COOKIE_NAME } from "../src/modules/customer-auth-session.js";
import {
  fulfillVerifiedGatewayPayment,
  initiatePaymentCheckout,
} from "../src/modules/payment-gateway.service.js";
import {
  paymentCheckoutRouter,
  paymentWebhooksRouter,
} from "../src/modules/payment-webhooks.js";
import { provisioningWorker } from "../src/modules/provisioning-worker.js";

const BKASH_TOPIC_ARN = "arn:aws:sns:us-east-1:000000000000:payment-test";
const BKASH_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const NAGAD_MERCHANT_ID = "payment-test-merchant";
const NAGAD_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const SSL_STORE_ID = "payment-test-store";
const SSL_STORE_PASSWORD = "payment-test-store-password";
const PAYMENT_WEBHOOK_SECRET = "payment-test-webhook-secret";

after(async () => {
  await prisma.$disconnect();
});

type Fixture = {
  customerId: string;
  serviceId: string;
  subscriptionId: string;
  invoiceId: string;
  policyId: string;
  profileId: string;
  radiusUserId: string;
  entitlementId: string;
  amount: Prisma.Decimal;
};

function captureRawBody(request: express.Request, _response: express.Response, buffer: Buffer): void {
  request.rawBody = Buffer.from(buffer);
}

async function withPaymentServer(
  callback: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json({ verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, verify: captureRawBody }));
  app.use("/api/v1/payments", paymentCheckoutRouter);
  app.use("/api/v1/webhooks/payments", paymentWebhooksRouter);
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
}

function useMockAdapters(): void {
  resetPaymentGatewayAdapters();
  registerPaymentGatewayAdapter(
    new BkashGatewayAdapter({
      mode: "mock",
      snsTopicArn: BKASH_TOPIC_ARN,
      snsPublicKey: BKASH_KEYS.publicKey,
    }),
  );
  registerPaymentGatewayAdapter(
    new NagadGatewayAdapter({
      mode: "mock",
      merchantId: NAGAD_MERCHANT_ID,
      merchantPrivateKey: NAGAD_KEYS.privateKey,
      pgPublicKey: NAGAD_KEYS.publicKey,
      webhookSecret: PAYMENT_WEBHOOK_SECRET,
    }),
  );
  registerPaymentGatewayAdapter(
    new SslCommerzGatewayAdapter({
      mode: "mock",
      storeId: SSL_STORE_ID,
      storePassword: SSL_STORE_PASSWORD,
    }),
  );
}

async function createSuspendedFixture(amount = "500.00"): Promise<Fixture> {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `PAYMENT-CUSTOMER-${suffix}`,
      type: "HOME",
      name: "Payment Gateway Test Customer",
      email: `payment-${suffix}@example.invalid`,
    },
    select: { id: true },
  });
  const policy = await prisma.billingPolicy.create({
    data: {
      business_id: `PAYMENT-POLICY-${suffix}`,
      name: "Payment gateway test policy",
      grace_period_days: 3,
    },
    select: { id: true },
  });
  const oldExpiry = new Date("2026-11-01T00:00:00.000Z");
  const cutoff = new Date("2026-11-04T00:00:00.000Z");
  const subscription = await prisma.subscription.create({
    data: {
      customer_id: customer.id,
      package_name: "Payment Test 100Mbps",
      billing_cycle: "MONTHLY",
      status: "SUSPENDED",
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      expire_date: oldExpiry,
      original_expire_date: oldExpiry,
      grace_period_days: 3,
    },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      subscription_id: subscription.id,
      billing_policy_id: policy.id,
      service_type: "INTERNET",
      package_name: "Payment Test 100Mbps",
      status: ServiceLifecycleStatus.SUSPENDED,
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      original_expiry_at: oldExpiry,
      effective_cutoff_at: cutoff,
      grace_granted_at: oldExpiry,
      suspended_at: cutoff,
    },
    select: { id: true },
  });
  const invoice = await prisma.invoice.create({
    data: {
      business_id: `PAYMENT-INVOICE-${suffix}`,
      customer_id: customer.id,
      subscription_id: subscription.id,
      period: "2026-11",
      amount: new Prisma.Decimal(amount),
      total: new Prisma.Decimal(amount),
      due_date: oldExpiry,
      status: InvoiceStatus.SUSPENDED,
    },
    select: { id: true },
  });
  const profile = await prisma.radiusProfile.create({
    data: {
      business_id: `PAYMENT-PROFILE-${suffix}`,
      name: `Payment Test Profile ${suffix}`,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const radiusUser = await prisma.radiusUser.create({
    data: {
      business_id: `PAYMENT-RADIUS-USER-${suffix}`,
      customer_id: customer.id,
      username: `payment-user-${suffix}`,
      password_hash: "payment-test-password-hash",
      status: "SUSPENDED",
      radius_profile_id: profile.id,
    },
    select: { id: true },
  });
  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `PAYMENT-ENTITLEMENT-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      subscription_id: subscription.id,
      radius_user_id: radiusUser.id,
      radius_profile_id: profile.id,
      state: "SUSPENDED",
      effective_until: oldExpiry,
    },
    select: { id: true },
  });
  return {
    customerId: customer.id,
    serviceId: service.id,
    subscriptionId: subscription.id,
    invoiceId: invoice.id,
    policyId: policy.id,
    profileId: profile.id,
    radiusUserId: radiusUser.id,
    entitlementId: entitlement.id,
    amount: new Prisma.Decimal(amount),
  };
}

async function cleanupFixture(fixture: Fixture): Promise<void> {
  const accounts = await prisma.customerAccount.findMany({
    where: { customer_id: fixture.customerId },
    select: { id: true },
  });
  const accountIds = accounts.map(({ id }) => id);
  await prisma.customerSession.deleteMany({ where: { account_id: { in: accountIds } } });
  await prisma.customerAccount.deleteMany({ where: { id: { in: accountIds } } });
  const payments = await prisma.payment.findMany({
    where: { invoice_id: fixture.invoiceId },
    select: { id: true },
  });
  const paymentIds = payments.map(({ id }) => id);
  const tasks = await prisma.provisioningTask.findMany({
    where: { customer_service_id: fixture.serviceId },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);
  await prisma.paymentAllocation.deleteMany({ where: { invoice_id: fixture.invoiceId } });
  await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  await prisma.paymentIntent.deleteMany({ where: { invoice_id: fixture.invoiceId } });
  await prisma.invoiceStatusHistory.deleteMany({ where: { invoice_id: fixture.invoiceId } });
  await prisma.reconnectionEvent.deleteMany({ where: { invoice_id: fixture.invoiceId } });
  await prisma.invoice.deleteMany({ where: { id: fixture.invoiceId } });
  await prisma.billingLifecycleEvent.deleteMany({ where: { service_id: fixture.serviceId } });
  await prisma.provisioningTask.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.auditLog.deleteMany({
    where: {
      entity_id: {
        in: [fixture.serviceId, fixture.invoiceId, ...paymentIds, ...taskIds],
      },
    },
  });
  await prisma.radiusEntitlement.deleteMany({ where: { id: fixture.entitlementId } });
  await prisma.radiusUser.deleteMany({ where: { id: fixture.radiusUserId } });
  await prisma.radiusProfile.deleteMany({ where: { id: fixture.profileId } });
  await prisma.customerService.deleteMany({ where: { id: fixture.serviceId } });
  await prisma.subscription.deleteMany({ where: { id: fixture.subscriptionId } });
  await prisma.billingPolicy.deleteMany({ where: { id: fixture.policyId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

async function createCheckout(provider: PaymentGatewayProvider, fixture: Fixture) {
  const idempotencyKey = `payment-checkout-${randomUUID()}`;
  const checkout = await initiatePaymentCheckout({
    provider,
    invoiceId: fixture.invoiceId,
    customerServiceId: fixture.serviceId,
    idempotencyKey,
  });
  const intent = await prisma.paymentIntent.findUniqueOrThrow({
    where: { idempotency_key: idempotencyKey },
  });
  assert.equal(intent.duration_months, 1);
  assert.ok(checkout.gatewayPaymentId);
  assert.ok(checkout.redirectUrl);
  return checkout;
}

function snsCanonical(envelope: Record<string, string>): string {
  return [
    "Message",
    "MessageId",
    "Subject",
    "SubscribeURL",
    "Timestamp",
    "Token",
    "TopicArn",
    "Type",
  ]
    .filter((field) => envelope[field] !== undefined)
    .map((field) => `${field}\n${envelope[field]}\n`)
    .join("");
}

function bkashWebhook(
  checkout: { gatewayPaymentId: string; businessId: string },
  amount: string,
  transactionId = `BKASH-TRX-${randomUUID()}`,
) {
  const message = {
    paymentId: checkout.gatewayPaymentId,
    merchantInvoiceNumber: checkout.businessId,
    trxID: transactionId,
    transactionStatus: "Completed",
    amount,
    currency: "BDT",
  };
  const envelope: Record<string, string> = {
    Type: "Notification",
    MessageId: randomUUID(),
    TopicArn: BKASH_TOPIC_ARN,
    Timestamp: new Date().toISOString(),
    SignatureVersion: "1",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/payment-test.pem",
    Message: JSON.stringify(message),
  };
  envelope.Signature = createSign("RSA-SHA1")
    .update(snsCanonical(envelope))
    .sign(BKASH_KEYS.privateKey, "base64");
  const rawBody = Buffer.from(JSON.stringify(envelope));
  return {
    transactionId,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", "x-amz-sns-message-type": "Notification" },
      body: rawBody,
    },
  };
}

function nagadWebhook(checkout: { gatewayPaymentId: string; businessId: string }) {
  const body = JSON.stringify({
    payment_ref_id: checkout.gatewayPaymentId,
    order_id: checkout.businessId,
    status: "Success",
  });
  return {
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-payment-signature": `sha256=${createHmac("sha256", PAYMENT_WEBHOOK_SECRET)
          .update(body)
          .digest("hex")}`,
      },
      body,
    },
  };
}

function sslcommerzWebhook(
  checkout: { gatewayPaymentId: string; redirectUrl: string },
  amount: string,
  valIdOverride?: string,
) {
  const redirect = new URL(checkout.redirectUrl);
  const valId = valIdOverride ?? redirect.searchParams.get("val_id");
  assert.ok(valId);
  const fields: Record<string, string> = {
    val_id: valId,
    tran_id: checkout.gatewayPaymentId,
    amount,
    currency: "BDT",
    status: "VALID",
  };
  const verifyKey = Object.keys(fields).sort().join(",");
  const hash = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("&");
  const verifySign = createHash("md5")
    .update(`${hash}&store_passwd=${createHash("md5").update(SSL_STORE_PASSWORD).digest("hex")}`)
    .digest("hex");
  const form = new URLSearchParams({ ...fields, verify_key: verifyKey, verify_sign: verifySign });
  return {
    valId,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    },
  };
}

async function postWebhook(baseUrl: string, provider: string, init: RequestInit): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/webhooks/payments/${provider}`, init);
}

for (const provider of [
  PaymentGatewayProvider.BKASH,
  PaymentGatewayProvider.NAGAD,
  PaymentGatewayProvider.SSLCOMMERZ,
]) {
  test(`${provider} webhook settles invoice, reactivates service, and is replay-safe`, async () => {
    useMockAdapters();
    const fixture = await createSuspendedFixture();
    const wake = mock.method(provisioningWorker, "triggerImmediatePoll", async () => undefined);
    try {
      const checkout = await createCheckout(provider, fixture);
      const webhook =
        provider === PaymentGatewayProvider.BKASH
          ? bkashWebhook(checkout, fixture.amount.toFixed(2))
          : provider === PaymentGatewayProvider.NAGAD
            ? nagadWebhook(checkout)
            : sslcommerzWebhook(checkout, fixture.amount.toFixed(2));
      await withPaymentServer(async (baseUrl) => {
        const first = await postWebhook(baseUrl, provider.toLowerCase(), webhook.init);
        assert.equal(first.status, 200);
        assert.equal(((await first.json()) as { duplicate: boolean }).duplicate, false);
        const replay = await postWebhook(baseUrl, provider.toLowerCase(), webhook.init);
        assert.equal(replay.status, 200);
        assert.equal(((await replay.json()) as { duplicate: boolean }).duplicate, true);
      });

      const service = await prisma.customerService.findUniqueOrThrow({ where: { id: fixture.serviceId } });
      assert.equal(service.status, ServiceLifecycleStatus.ACTIVE);
      assert.equal(service.suspended_at, null);
      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: fixture.invoiceId } });
      assert.equal(invoice.status, InvoiceStatus.PAID);
      const payments = await prisma.payment.findMany({ where: { invoice_id: fixture.invoiceId } });
      assert.equal(payments.length, 1);
      assert.equal(payments[0].status, PaymentStatus.PAID);
      assert.ok(payments[0].paid_at);
      const expectedExpiry = new Date(payments[0].paid_at.getTime() + 30 * 86_400_000);
      assert.equal(service.original_expiry_at?.toISOString(), expectedExpiry.toISOString());
      const allocations = await prisma.paymentAllocation.findMany({
        where: { invoice_id: fixture.invoiceId },
      });
      assert.equal(allocations.length, 1);
      assert.ok(allocations[0].amount.equals(fixture.amount));
      const intent = await prisma.paymentIntent.findFirstOrThrow({
        where: { invoice_id: fixture.invoiceId },
      });
      assert.equal(intent.status, PaymentIntentStatus.VERIFIED);
      assert.equal(intent.payment_id, payments[0].id);
      if (provider === PaymentGatewayProvider.NAGAD) {
        assert.ok(intent.gateway_transaction_id);
      } else {
        assert.equal(
          intent.gateway_transaction_id,
          "transactionId" in webhook ? webhook.transactionId : webhook.valId,
        );
      }
      const renewalEvents = await prisma.billingLifecycleEvent.findMany({
        where: { service_id: fixture.serviceId, event_type: BillingEventType.PAYMENT_REACTIVATED },
      });
      assert.equal(renewalEvents.length, 1);
      const tasks = await prisma.provisioningTask.findMany({
        where: { customer_service_id: fixture.serviceId, action: "REACTIVATE_PPPOE_USER" },
      });
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].status, "PENDING");
      assert.equal(
        (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: fixture.entitlementId } })).state,
        "ACTIVE",
      );
      assert.equal(
        (await prisma.radiusUser.findUniqueOrThrow({ where: { id: fixture.radiusUserId } })).status,
        "ACTIVE",
      );
      assert.equal(wake.mock.callCount(), 1);
      assert.deepEqual(wake.mock.calls[0].arguments[0]?.taskIds, [tasks[0].id]);
    } finally {
      wake.mock.restore();
      await cleanupFixture(fixture);
      resetPaymentGatewayAdapters();
    }
  });
}

test("tampered bKash SNS, invalid SSLCommerz val_id, and forged Nagad notices do not fulfill payment", async () => {
  useMockAdapters();
  const bkashFixture = await createSuspendedFixture();
  const sslFixture = await createSuspendedFixture();
  const nagadFixture = await createSuspendedFixture();
  try {
    const bkashCheckout = await createCheckout(PaymentGatewayProvider.BKASH, bkashFixture);
    const bkash = bkashWebhook(bkashCheckout, bkashFixture.amount.toFixed(2));
    const sslCheckout = await createCheckout(PaymentGatewayProvider.SSLCOMMERZ, sslFixture);
    const ssl = sslcommerzWebhook(sslCheckout, sslFixture.amount.toFixed(2), "INVALID-VAL-ID");
    const nagadCheckout = await createCheckout(PaymentGatewayProvider.NAGAD, nagadFixture);
    await withPaymentServer(async (baseUrl) => {
      const envelope = JSON.parse(bkash.init.body.toString()) as {
        Message: string;
        [key: string]: unknown;
      };
      const message = JSON.parse(envelope.Message) as Record<string, unknown>;
      message.amount = "1.00";
      envelope.Message = JSON.stringify(message);
      const tampered = await postWebhook(baseUrl, "bkash", {
        ...bkash.init,
        body: Buffer.from(JSON.stringify(envelope)),
      });
      assert.equal(tampered.status, 401);
      const invalidValId = await postWebhook(baseUrl, "sslcommerz", ssl.init);
      assert.equal(invalidValId.status, 400);
      const forgedNagad = await postWebhook(baseUrl, "nagad", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          payment_ref_id: nagadCheckout.gatewayPaymentId,
          order_id: "WRONGORDER",
          status: "Success",
        }),
      });
      assert.equal(forgedNagad.status, 401);
    });
    for (const fixture of [bkashFixture, sslFixture, nagadFixture]) {
      assert.equal(
        (await prisma.customerService.findUniqueOrThrow({ where: { id: fixture.serviceId } })).status,
        ServiceLifecycleStatus.SUSPENDED,
      );
      assert.equal(
        (await prisma.invoice.findUniqueOrThrow({ where: { id: fixture.invoiceId } })).status,
        InvoiceStatus.SUSPENDED,
      );
      assert.equal(await prisma.payment.count({ where: { invoice_id: fixture.invoiceId } }), 0);
      assert.equal(
        await prisma.provisioningTask.count({ where: { customer_service_id: fixture.serviceId } }),
        0,
      );
    }
  } finally {
    await cleanupFixture(bkashFixture);
    await cleanupFixture(sslFixture);
    await cleanupFixture(nagadFixture);
    resetPaymentGatewayAdapters();
  }
});

test("underpayments are rejected without reactivation", async () => {
  useMockAdapters();
  const fixture = await createSuspendedFixture();
  const wake = mock.method(provisioningWorker, "triggerImmediatePoll", async () => undefined);
  try {
    const checkout = await createCheckout(PaymentGatewayProvider.BKASH, fixture);
    const webhook = bkashWebhook(checkout, "400.00");
    await withPaymentServer(async (baseUrl) => {
      const response = await postWebhook(baseUrl, "bkash", webhook.init);
      assert.equal(response.status, 400);
      assert.equal(
        ((await response.json()) as { error: string }).error,
        "bkash_amount_mismatch",
      );
    });
    const rejected = await fulfillVerifiedGatewayPayment({
      provider: PaymentGatewayProvider.BKASH,
      gatewayTransactionId: webhook.transactionId,
      gatewayPaymentId: checkout.gatewayPaymentId,
      paidAmount: "400.00",
      currency: "BDT",
      rawPayload: { test: "underpayment" },
    });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.code, "payment_underpaid");
    assert.equal(
      (await prisma.paymentIntent.findUniqueOrThrow({ where: { id: rejected.paymentIntentId } })).status,
      PaymentIntentStatus.FAILED,
    );
    assert.equal(
      (await prisma.customerService.findUniqueOrThrow({ where: { id: fixture.serviceId } })).status,
      ServiceLifecycleStatus.SUSPENDED,
    );
    assert.equal(await prisma.payment.count({ where: { invoice_id: fixture.invoiceId } }), 0);
    assert.equal(wake.mock.callCount(), 0);
  } finally {
    wake.mock.restore();
    await cleanupFixture(fixture);
    resetPaymentGatewayAdapters();
  }
});

test("checkout initiation requires authentication and scopes customers to their own invoice", async () => {
  useMockAdapters();
  const fixture = await createSuspendedFixture();
  const otherFixture = await createSuspendedFixture();
  const suffix = randomUUID();
  const account = await prisma.customerAccount.create({
    data: {
      customer_id: fixture.customerId,
      email: `checkout-${suffix}@example.invalid`,
      password_hash: "unused-test-hash",
      email_verified_at: new Date(),
    },
    select: { id: true },
  });
  const token = createSessionToken();
  await prisma.customerSession.create({
    data: {
      account_id: account.id,
      token_hash: hashSessionToken(token),
      expires_at: new Date(Date.now() + 3_600_000),
    },
  });
  try {
    await withPaymentServer(async (baseUrl) => {
      const unauthenticated = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] },
        body: JSON.stringify({
          provider: PaymentGatewayProvider.BKASH,
          invoiceId: fixture.invoiceId,
          customerServiceId: fixture.serviceId,
        }),
      });
      assert.equal(unauthenticated.status, 401);
      const crossCustomer = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0],
          cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
          "idempotency-key": `checkout-cross-customer-${randomUUID()}`,
        },
        body: JSON.stringify({
          provider: PaymentGatewayProvider.BKASH,
          invoiceId: otherFixture.invoiceId,
          customerServiceId: fixture.serviceId,
        }),
      });
      assert.equal(crossCustomer.status, 403);
      assert.equal(
        ((await crossCustomer.json()) as { error: string }).error,
        "invoice_customer_mismatch",
      );
      const callerSelectedDuration = await fetch(
        `${baseUrl}/api/v1/payments/checkout/initiate`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: env.AUTH_ALLOWED_ORIGINS[0],
            cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
            "idempotency-key": `checkout-duration-${randomUUID()}`,
          },
          body: JSON.stringify({
            provider: PaymentGatewayProvider.BKASH,
            invoiceId: fixture.invoiceId,
            customerServiceId: fixture.serviceId,
            durationDays: 3660,
          }),
        },
      );
      assert.equal(callerSelectedDuration.status, 400);
      const idempotencyKey = `checkout-auth-${randomUUID()}`;
      const authenticated = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0],
          cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          provider: PaymentGatewayProvider.BKASH,
          invoiceId: fixture.invoiceId,
          customerServiceId: fixture.serviceId,
        }),
      });
      assert.equal(authenticated.status, 201);
      const result = (await authenticated.json()) as {
        data: { redirectUrl: string; gatewayPaymentId: string; amount: string };
      };
      assert.equal(result.data.amount, "500.00");
      assert.ok(result.data.redirectUrl);
      assert.ok(result.data.gatewayPaymentId);
      const replay = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0],
          cookie: `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          provider: PaymentGatewayProvider.BKASH,
          invoiceId: fixture.invoiceId,
          customerServiceId: fixture.serviceId,
        }),
      });
      assert.equal(replay.status, 200);
      assert.equal(((await replay.json()) as { data: { duplicate: boolean } }).data.duplicate, true);
    });
  } finally {
    await cleanupFixture(fixture);
    await cleanupFixture(otherFixture);
    resetPaymentGatewayAdapters();
  }
});

test("staff checkout requires billing.update and accepts authorized employees", async () => {
  useMockAdapters();
  const fixture = await createSuspendedFixture();
  const suffix = randomUUID();
  const originalPermission = await prisma.permission.findUnique({
    where: { name: "billing.update" },
    select: { active: true, deletedAt: true },
  });
  const permission = await prisma.permission.upsert({
    where: { name: "billing.update" },
    create: { name: "billing.update", module: "billing", action: "update" },
    update: { active: true, deletedAt: null },
    select: { id: true },
  });
  const authorized = await prisma.employee.create({
    data: {
      business_id: `PAYMENT-STAFF-${suffix}`,
      full_name: "Payment checkout operator",
      email: `payment-staff-${suffix}@example.invalid`,
      status: "ACTIVE",
      access_state: "ACTIVE",
      permissions: { create: { permission_id: permission.id } },
    },
    select: { id: true },
  });
  const unauthorized = await prisma.employee.create({
    data: {
      business_id: `PAYMENT-NO-BILLING-${suffix}`,
      full_name: "Payment checkout viewer",
      email: `payment-viewer-${suffix}@example.invalid`,
      status: "ACTIVE",
      access_state: "ACTIVE",
    },
    select: { id: true },
  });
  const authorizedToken = createSessionToken();
  const unauthorizedToken = createSessionToken();
  await prisma.employeeSession.createMany({
    data: [
      {
        employee_id: authorized.id,
        token_hash: hashSessionToken(authorizedToken),
        expires_at: new Date(Date.now() + 3_600_000),
      },
      {
        employee_id: unauthorized.id,
        token_hash: hashSessionToken(unauthorizedToken),
        expires_at: new Date(Date.now() + 3_600_000),
      },
    ],
  });
  try {
    await withPaymentServer(async (baseUrl) => {
      const payload = {
        provider: PaymentGatewayProvider.BKASH,
        invoiceId: fixture.invoiceId,
        customerServiceId: fixture.serviceId,
      };
      const denied = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0],
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(unauthorizedToken)}`,
          "idempotency-key": `staff-denied-${randomUUID()}`,
        },
        body: JSON.stringify(payload),
      });
      assert.equal(denied.status, 403);
      assert.equal(((await denied.json()) as { error: string }).error, "forbidden");
      const accepted = await fetch(`${baseUrl}/api/v1/payments/checkout/initiate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0],
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(authorizedToken)}`,
          "idempotency-key": `staff-accepted-${randomUUID()}`,
        },
        body: JSON.stringify(payload),
      });
      assert.equal(accepted.status, 201);
      const result = (await accepted.json()) as { data: { amount: string; gatewayPaymentId: string } };
      assert.equal(result.data.amount, "500.00");
      assert.ok(result.data.gatewayPaymentId);
    });
  } finally {
    await cleanupFixture(fixture);
    await prisma.employeePermission.deleteMany({
      where: { employee_id: { in: [authorized.id, unauthorized.id] } },
    });
    await prisma.employee.deleteMany({ where: { id: { in: [authorized.id, unauthorized.id] } } });
    if (originalPermission) {
      await prisma.permission.update({
        where: { name: "billing.update" },
        data: originalPermission,
      });
    } else {
      await prisma.permission.delete({ where: { name: "billing.update" } });
    }
    resetPaymentGatewayAdapters();
  }
});

test("sandbox gateway calls honor configurable local endpoints", async () => {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const app = express().use(express.json(), (request, response) => {
    requests.push({ path: request.path, body: request.body as Record<string, unknown> });
    if (request.path.endsWith("/auth/grant-token")) {
      response.json({ id_token: "local-sandbox-token", expires_in: 3600 });
      return;
    }
    if (request.path.endsWith("/payment/create")) {
      response.json({ paymentId: "LOCAL-BKASH-PAY", bkashURL: "http://localhost/checkout" });
      return;
    }
    if (request.path.endsWith("/query/payment")) {
      response.json({
        paymentId: "LOCAL-BKASH-PAY",
        trxId: "LOCAL-BKASH-TRX",
        transactionStatus: "Completed",
        amount: "125.50",
        currency: "BDT",
        merchantInvoiceNumber: "LOCAL-INTENT",
      });
      return;
    }
    response.status(404).json({ error: "not_found" });
  });
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const adapter = new BkashGatewayAdapter({
      mode: "sandbox",
      baseUrl: `http://127.0.0.1:${address.port}/v2/tokenized-checkout`,
      appKey: "local-app-key",
      appSecret: "local-app-secret",
      username: "local-user",
      password: "local-password",
      snsTopicArn: BKASH_TOPIC_ARN,
      snsPublicKey: BKASH_KEYS.publicKey,
      timeoutMs: 1_000,
    });
    const checkout = await adapter.initiateCheckout({
      amount: "125.50",
      currency: "BDT",
      customerId: "local-customer",
      intentBusinessId: "LOCAL-INTENT",
      idempotencyKey: "local-idempotency-key",
      callbackUrl: "http://localhost:5173/payments/return",
    });
    assert.equal(checkout.gatewayPaymentId, "LOCAL-BKASH-PAY");
    const webhook = bkashWebhook(
      { ...checkout, businessId: "LOCAL-INTENT" },
      "125.50",
      "LOCAL-BKASH-TRX",
    );
    const verified = await adapter.verifyWebhook(
      webhook.init.headers,
      JSON.parse(webhook.init.body.toString()),
      webhook.init.body,
      {
        expectedGatewayPaymentId: checkout.gatewayPaymentId,
        expectedIntentBusinessId: checkout.businessId,
        expectedAmount: "125.50",
        expectedCurrency: "BDT",
      },
    );
    assert.ok("gatewayTransactionId" in verified);
    assert.equal(verified.gatewayTransactionId, "LOCAL-BKASH-TRX");
    assert.equal(verified.paidAmount, "125.50");
    const tamperedReplay = JSON.parse(webhook.init.body.toString()) as {
      Message: string;
      [key: string]: unknown;
    };
    tamperedReplay.Message = JSON.stringify({
      ...JSON.parse(tamperedReplay.Message),
      amount: "1.00",
    });
    await assert.rejects(
      () =>
        adapter.verifyWebhook(
          webhook.init.headers,
          tamperedReplay,
          Buffer.from(JSON.stringify(tamperedReplay)),
          {
            expectedGatewayPaymentId: checkout.gatewayPaymentId,
            expectedIntentBusinessId: "LOCAL-INTENT",
            expectedAmount: "125.50",
            expectedCurrency: "BDT",
          },
        ),
      (error: unknown) =>
        error instanceof PaymentGatewayError && error.code === "bkash_invalid_signature",
    );
    assert.deepEqual(
      requests.map(({ path }) => path),
      [
        "/v2/tokenized-checkout/auth/grant-token",
        "/v2/tokenized-checkout/payment/create",
        "/v2/tokenized-checkout/query/payment",
      ],
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});

test("Nagad sandbox checkout validates the RSA handshake and rejects forged initialize signatures", async () => {
  const pgKeys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const requests: Array<{
    path: string;
    headers: Record<string, string | string[] | undefined>;
    body: Record<string, unknown>;
  }> = [];
  const protocolErrors: unknown[] = [];
  let issuedChallenge: string | undefined;
  const decryptRequest = (body: Record<string, unknown>): Record<string, unknown> => {
    if (typeof body.sensitiveData !== "string" || typeof body.signature !== "string") {
      throw new Error("Nagad request signature fields are missing.");
    }
    const plaintext = privateDecrypt(
      { key: pgKeys.privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(body.sensitiveData, "base64"),
    ).toString("utf8");
    assert.equal(
      createVerify("SHA256")
        .update(plaintext)
        .verify(NAGAD_KEYS.publicKey, Buffer.from(body.signature, "base64")),
      true,
    );
    return JSON.parse(plaintext) as Record<string, unknown>;
  };
  const app = express();
  app.use(express.json());
  app.post("/api/dfs/check-out/initialize/:merchantId/:orderId", (request, response) => {
    try {
      requests.push({ path: request.path, headers: request.headers, body: request.body });
      const sensitive = decryptRequest(request.body as Record<string, unknown>);
      assert.equal(request.params.merchantId, NAGAD_MERCHANT_ID);
      assert.equal(sensitive.merchantId, NAGAD_MERCHANT_ID);
      assert.equal(sensitive.orderId, request.params.orderId);
      assert.match(String(sensitive.datetime), /^\d{14}$/);
      assert.match(String(sensitive.challenge), /^[A-F0-9]{40}$/);
      issuedChallenge = String(sensitive.challenge);
      const plaintext = JSON.stringify({
        paymentReferenceId: "LOCAL-NAGAD-REF",
        challenge: issuedChallenge,
        acceptDateTime: sensitive.datetime,
      });
      const signingKey = request.params.orderId === "TAMPER1" ? NAGAD_KEYS.privateKey : pgKeys.privateKey;
      response.json({
        sensitiveData: publicEncrypt(
          { key: NAGAD_KEYS.publicKey, padding: constants.RSA_PKCS1_PADDING },
          Buffer.from(plaintext),
        ).toString("base64"),
        signature: createSign("SHA256").update(plaintext).sign(signingKey, "base64"),
      });
    } catch (error) {
      protocolErrors.push(error);
      response.status(500).json({ error: "fixture_failed" });
    }
  });
  app.post("/api/dfs/check-out/complete/:paymentReferenceId", (request, response) => {
    try {
      requests.push({ path: request.path, headers: request.headers, body: request.body });
      const sensitive = decryptRequest(request.body as Record<string, unknown>);
      assert.equal(request.params.paymentReferenceId, "LOCAL-NAGAD-REF");
      assert.equal(sensitive.merchantId, NAGAD_MERCHANT_ID);
      assert.equal(sensitive.orderId, "LOCALORDER1");
      assert.equal(sensitive.currencyCode, "050");
      assert.equal(sensitive.amount, "250.00");
      assert.equal(sensitive.challenge, issuedChallenge);
      response.json({ status: "Success", callBackUrl: "http://localhost/nagad/checkout" });
    } catch (error) {
      protocolErrors.push(error);
      response.status(500).json({ error: "fixture_failed" });
    }
  });
  app.get("/api/dfs/verify/payment/:paymentReferenceId", (request, response) => {
    requests.push({ path: request.path, headers: request.headers, body: {} });
    assert.equal(request.params.paymentReferenceId, "LOCAL-NAGAD-REF");
    response.json({
      merchantId: NAGAD_MERCHANT_ID,
      orderId: "LOCALORDER1",
      paymentRefId: "LOCAL-NAGAD-REF",
      amount: "250.00",
      status: "Success",
      statusCode: "00_000_000",
      issuerPaymentRefNo: "LOCAL-NAGAD-TRX",
    });
  });
  app.use((_request, response) => response.status(404).json({ error: "not_found" }));
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const adapter = new NagadGatewayAdapter({
      mode: "sandbox",
      baseUrl: `http://127.0.0.1:${address.port}/api/dfs`,
      merchantId: NAGAD_MERCHANT_ID,
      merchantPrivateKey: NAGAD_KEYS.privateKey,
      pgPublicKey: pgKeys.publicKey,
      merchantIp: "127.0.0.1",
      webhookSecret: PAYMENT_WEBHOOK_SECRET,
      timeoutMs: 1_000,
    });
    const checkout = await adapter.initiateCheckout({
      amount: "250.00",
      currency: "BDT",
      customerId: "local-customer",
      intentBusinessId: "LOCALORDER1",
      idempotencyKey: "local-nagad-idempotency-key",
      callbackUrl: "http://localhost:5173/payments/return",
    });
    assert.equal(checkout.gatewayPaymentId, "LOCAL-NAGAD-REF");
    assert.match(checkout.verificationChallenge ?? "", /^[A-F0-9]{40}$/);
    const notification = {
      payment_ref_id: checkout.gatewayPaymentId,
      order_id: "LOCALORDER1",
      status: "Success",
    };
    const context = {
      expectedChallenge: checkout.verificationChallenge,
      expectedGatewayPaymentId: checkout.gatewayPaymentId,
      expectedIntentBusinessId: "LOCALORDER1",
      expectedAmount: "250.00",
      expectedCurrency: "BDT",
    };
    const notificationBody = Buffer.from(JSON.stringify(notification));
    const notificationHeaders = {
      "x-payment-signature": `sha256=${createHmac("sha256", PAYMENT_WEBHOOK_SECRET)
        .update(notificationBody)
        .digest("hex")}`,
    };
    const verified = await adapter.verifyWebhook(
      notificationHeaders,
      notification,
      notificationBody,
      context,
    );
    assert.equal(verified.gatewayTransactionId, "LOCAL-NAGAD-TRX");
    assert.equal(verified.paidAmount, "250.00");
    assert.equal(verified.currency, "BDT");
    const tampered = { ...notification, currency: "USD" };
    const tamperedBody = Buffer.from(JSON.stringify(tampered));
    await assert.rejects(
      () =>
        adapter.verifyWebhook(
          {
            "x-payment-signature": `sha256=${createHmac("sha256", PAYMENT_WEBHOOK_SECRET)
              .update(tamperedBody)
              .digest("hex")}`,
          },
          tampered,
          tamperedBody,
          context,
        ),
      (error: unknown) =>
        error instanceof PaymentGatewayError && error.code === "nagad_currency_mismatch",
    );
    await assert.rejects(
      () =>
        adapter.initiateCheckout({
          amount: "250.00",
          currency: "BDT",
          customerId: "local-customer",
          intentBusinessId: "TAMPER1",
          idempotencyKey: "local-nagad-tampered-key",
          callbackUrl: "http://localhost:5173/payments/return",
        }),
      (error: unknown) =>
        error instanceof PaymentGatewayError && error.code === "nagad_invalid_signature",
    );
    assert.deepEqual(
      requests.map(({ path }) => path),
      [
        `/api/dfs/check-out/initialize/${NAGAD_MERCHANT_ID}/LOCALORDER1`,
        "/api/dfs/check-out/complete/LOCAL-NAGAD-REF",
        "/api/dfs/verify/payment/LOCAL-NAGAD-REF",
        `/api/dfs/check-out/initialize/${NAGAD_MERCHANT_ID}/TAMPER1`,
      ],
    );
    for (const request of requests) {
      assert.equal(request.headers["x-km-ip-v4"], "127.0.0.1");
      assert.equal(request.headers["x-km-client-type"], "PC_WEB");
      assert.equal(request.headers["x-km-api-version"], "v-0.2.0");
    }
    assert.deepEqual(protocolErrors, []);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});

test("SSLCommerz sandbox checkout and IPN validation honor configurable local endpoints", async () => {
  const requests: Array<{ path: string; url: string; body: Record<string, unknown> }> = [];
  const app = express().use(express.urlencoded({ extended: true }), (request, response) => {
    requests.push({
      path: request.path,
      url: request.originalUrl,
      body: request.body as Record<string, unknown>,
    });
    if (request.path === "/gwprocess/v4/api.php") {
      response.json({
        status: "SUCCESS",
        GatewayPageURL: "http://localhost/sslcommerz/checkout",
        sessionkey: "LOCAL-SSL-SESSION",
      });
      return;
    }
    if (request.path === "/validator/api/validationserverAPI.php") {
      response.json({
        val_id: "LOCAL-SSL-VAL",
        tran_id: "LOCALSSL1",
        status: "VALIDATED",
        amount: "325.75",
        currency: "BDT",
        store_id: SSL_STORE_ID,
      });
      return;
    }
    response.status(404).json({ error: "not_found" });
  });
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const adapter = new SslCommerzGatewayAdapter({
      mode: "sandbox",
      baseUrl,
      storeId: SSL_STORE_ID,
      storePassword: SSL_STORE_PASSWORD,
      webhookBaseUrl: "http://localhost:4000",
      timeoutMs: 1_000,
    });
    const checkout = await adapter.initiateCheckout({
      amount: "325.75",
      currency: "BDT",
      customerId: "local-customer",
      intentBusinessId: "LOCALSSL1",
      idempotencyKey: "local-ssl-idempotency-key",
      callbackUrl: "http://localhost:5173/payments/return",
    });
    assert.equal(checkout.gatewayPaymentId, "LOCALSSL1");
    assert.equal(checkout.redirectUrl, "http://localhost/sslcommerz/checkout");
    const webhook = sslcommerzWebhook(checkout, "325.75", "LOCAL-SSL-VAL");
    const body = Object.fromEntries(new URLSearchParams(webhook.init.body.toString()));
    const verified = await adapter.verifyWebhook({}, body, webhook.init.body);
    assert.equal(verified.gatewayTransactionId, "LOCAL-SSL-VAL");
    assert.equal(verified.gatewayPaymentId, "LOCALSSL1");
    assert.equal(verified.paidAmount, "325.75");
    assert.deepEqual(
      requests.map(({ path }) => path),
      ["/gwprocess/v4/api.php", "/validator/api/validationserverAPI.php"],
    );
    assert.equal(requests[0].body.store_id, SSL_STORE_ID);
    assert.equal(requests[0].body.store_passwd, SSL_STORE_PASSWORD);
    assert.equal(requests[0].body.total_amount, "325.75");
    assert.equal(requests[0].body.tran_id, "LOCALSSL1");
    assert.equal(
      requests[0].body.ipn_url,
      "http://localhost:4000/api/v1/webhooks/payments/sslcommerz",
    );
    const validationUrl = new URL(requests[1].url, baseUrl);
    assert.equal(validationUrl.searchParams.get("val_id"), "LOCAL-SSL-VAL");
    assert.equal(validationUrl.searchParams.get("store_id"), SSL_STORE_ID);
    assert.equal(validationUrl.searchParams.get("store_passwd"), SSL_STORE_PASSWORD);
    const liveAdapter = new SslCommerzGatewayAdapter({
      mode: "live",
      baseUrl,
      storeId: SSL_STORE_ID,
      storePassword: "non-mock-live-password",
    });
    await assert.rejects(
      () =>
        liveAdapter.initiateCheckout({
          amount: "325.75",
          currency: "BDT",
          customerId: "local-customer",
          intentBusinessId: "LIVEORDER1",
          idempotencyKey: "live-ssl-idempotency-key",
          callbackUrl: "http://localhost:5173/payments/return",
        }),
      (error: unknown) =>
        error instanceof PaymentGatewayError && error.code === "sslcommerz_not_configured",
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});

test("bKash SNS subscription confirmations are acknowledged without payment fulfillment", async () => {
  useMockAdapters();
  try {
    const envelope: Record<string, string> = {
      Type: "SubscriptionConfirmation",
      MessageId: randomUUID(),
      TopicArn: BKASH_TOPIC_ARN,
      Timestamp: new Date().toISOString(),
      SignatureVersion: "1",
      SigningCertURL: "https://sns.us-east-1.amazonaws.com/payment-test.pem",
      SubscribeURL: "https://sns.us-east-1.amazonaws.com/confirm?Token=test",
      Token: "subscription-token",
      Message: "Subscription confirmation",
    };
    envelope.Signature = createSign("RSA-SHA1")
      .update(snsCanonical(envelope))
      .sign(BKASH_KEYS.privateKey, "base64");
    await withPaymentServer(async (baseUrl) => {
      const response = await postWebhook(baseUrl, "bkash", {
        method: "POST",
        headers: { "content-type": "application/json", "x-amz-sns-message-type": "SubscriptionConfirmation" },
        body: Buffer.from(JSON.stringify(envelope)),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: "acknowledged" });
    });
  } finally {
    resetPaymentGatewayAdapters();
  }
});

test("immediate provisioning poll executes prioritized reactivation without waiting for an interval", async () => {
  useMockAdapters();
  const fixture = await createSuspendedFixture();
  try {
    const checkout = await createCheckout(PaymentGatewayProvider.BKASH, fixture);
    const webhook = bkashWebhook(checkout, fixture.amount.toFixed(2));
    await withPaymentServer(async (baseUrl) => {
      const startedAt = Date.now();
      const response = await postWebhook(baseUrl, "bkash", webhook.init);
      assert.equal(response.status, 200);
      const task = await prisma.provisioningTask.findFirstOrThrow({
        where: { customer_service_id: fixture.serviceId, action: "REACTIVATE_PPPOE_USER" },
      });
      await provisioningWorker.triggerImmediatePoll({ taskIds: [task.id] });
      assert.ok(Date.now() - startedAt < 1000);
      const completed = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
      assert.equal(completed.status, "COMPLETED");
    });
  } finally {
    await cleanupFixture(fixture);
    resetPaymentGatewayAdapters();
  }
});
