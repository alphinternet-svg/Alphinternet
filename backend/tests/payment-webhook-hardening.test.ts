import assert from "node:assert/strict";
import {
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { after, mock, test } from "node:test";

import {
  InvoiceStatus,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  PaymentStatus,
  Prisma,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { prisma } from "../src/database/prisma.js";
import { BkashGatewayAdapter } from "../src/integrations/payments/bkash.adapter.js";
import {
  registerPaymentGatewayAdapter,
  resetPaymentGatewayAdapters,
} from "../src/integrations/payments/gateway-registry.js";
import { NagadGatewayAdapter } from "../src/integrations/payments/nagad.adapter.js";
import { SslCommerzGatewayAdapter } from "../src/integrations/payments/sslcommerz.adapter.js";
import { PrismaBillingRepository } from "../src/modules/billing.prisma-repository.js";
import { BillingService } from "../src/modules/billing.service.js";
import {
  fulfillVerifiedGatewayPayment,
  initiatePaymentCheckout,
} from "../src/modules/payment-gateway.service.js";
import { paymentWebhooksRouter } from "../src/modules/payment-webhooks.js";
import { provisioningWorker } from "../src/modules/provisioning-worker.js";

const BKASH_TOPIC_ARN = "arn:aws:sns:us-east-1:000000000000:payment-hardening";
const BKASH_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const NAGAD_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const NAGAD_MERCHANT_ID = "hardening-merchant";
const PAYMENT_WEBHOOK_SECRET = "hardening-webhook-secret";
const SSL_STORE_ID = "hardening-store";
const SSL_STORE_PASSWORD = "hardening-store-password";
const billingService = new BillingService(new PrismaBillingRepository());

type Fixture = {
  customerId: string;
  serviceId: string;
  subscriptionId: string;
  policyId: string;
  invoiceId: string;
  taxProfileId: string;
  radiusUserId: string;
  radiusProfileId: string;
  entitlementId: string;
};

type Webhook = {
  status: number;
  body: Record<string, unknown>;
};

after(async () => {
  resetPaymentGatewayAdapters();
  await prisma.$disconnect();
});

test("captured amount mismatches remain available for reconciliation", async () => {
  useMockAdapters();
  const fixture = await createFixture();
  try {
    const checkout = await initiatePaymentCheckout({
      provider: PaymentGatewayProvider.BKASH,
      invoiceId: fixture.invoiceId,
      customerServiceId: fixture.serviceId,
      idempotencyKey: `reconciliation-${randomUUID()}`,
    });
    const result = await fulfillVerifiedGatewayPayment({
      provider: PaymentGatewayProvider.BKASH,
      gatewayTransactionId: `captured-${randomUUID()}`,
      gatewayPaymentId: checkout.gatewayPaymentId,
      paidAmount: "39.99",
      currency: "BDT",
      rawPayload: { test: true },
    });
    assert.equal(result.accepted, false);
    assert.equal(result.code, "payment_underpaid");
    const intent = await prisma.paymentIntent.findUniqueOrThrow({
      where: { id: checkout.id },
    });
    assert.equal(intent.status, PaymentIntentStatus.NEEDS_RECONCILIATION);
    assert.equal(intent.reconciliation_reason, "payment_underpaid");
    assert.equal(await prisma.payment.count({ where: { invoice_id: fixture.invoiceId } }), 0);
  } finally {
    await cleanupFixtures([fixture]);
    resetPaymentGatewayAdapters();
  }
});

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

async function withWebhookServer(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json({ verify: (request, _response, buffer) => {
    request.rawBody = Buffer.from(buffer);
  } }));
  app.use(express.urlencoded({ extended: true, verify: (request, _response, buffer) => {
    request.rawBody = Buffer.from(buffer);
  } }));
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

async function createFixture(): Promise<Fixture> {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `HARDENING-CUSTOMER-${suffix}`,
      type: "HOME",
      name: "Payment Hardening Test Customer",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const policy = await prisma.billingPolicy.create({
    data: {
      business_id: `HARDENING-POLICY-${suffix}`,
      name: "Payment hardening policy",
      grace_period_days: 3,
    },
    select: { id: true },
  });
  const subscription = await prisma.subscription.create({
    data: {
      customer_id: customer.id,
      package_name: "Hardening 100Mbps",
      billing_cycle: "MONTHLY",
      status: "SUSPENDED",
    },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      subscription_id: subscription.id,
      billing_policy_id: policy.id,
      service_type: "INTERNET",
      package_name: "Hardening 100Mbps",
      status: ServiceLifecycleStatus.SUSPENDED,
    },
    select: { id: true },
  });
  const radiusProfile = await prisma.radiusProfile.create({
    data: {
      business_id: `HARDENING-RADIUS-PROFILE-${suffix}`,
      name: `Hardening RADIUS Profile ${suffix}`,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const radiusUser = await prisma.radiusUser.create({
    data: {
      business_id: `HARDENING-RADIUS-USER-${suffix}`,
      customer_id: customer.id,
      username: `hardening-user-${suffix}`,
      password_hash: "hardening-password-hash",
      radius_profile_id: radiusProfile.id,
      status: "SUSPENDED",
    },
    select: { id: true },
  });
  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `HARDENING-ENTITLEMENT-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      subscription_id: subscription.id,
      radius_user_id: radiusUser.id,
      radius_profile_id: radiusProfile.id,
      state: "SUSPENDED",
    },
    select: { id: true },
  });
  const taxProfile = await prisma.taxProfile.create({
    data: {
      business_id: `HARDENING-TAX-PROFILE-${suffix}`,
      name: `Hardening Mushak Profile ${suffix}`,
      legal_name: "Alpha Network Telecom Limited",
      registered_address: "Dhaka, Bangladesh",
      bin_number: `004455667788${suffix.replaceAll("-", "").slice(0, 4)}`,
      vat_rate: "15",
      sd_rate: "5",
      levy_rate: "2",
      vat_on_sd: true,
      invoice_prefix: `HARDEN${suffix.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
      active: true,
    },
    select: { id: true },
  });
  const invoice = await billingService.createInvoice({
    customerId: customer.id,
    subscriptionId: subscription.id,
    taxProfileId: taxProfile.id,
    taxPricingMode: "TAX_INCLUSIVE",
    period: "2026-11",
    amount: 1000,
    dueDate: new Date().toISOString(),
    description: "Payment webhook hardening invoice",
  });
  assert.equal(invoice.total, 1000);
  assert.ok(invoice.taxInvoiceNumber);
  return {
    customerId: customer.id,
    serviceId: service.id,
    subscriptionId: subscription.id,
    policyId: policy.id,
    invoiceId: invoice.id,
    taxProfileId: taxProfile.id,
    radiusUserId: radiusUser.id,
    radiusProfileId: radiusProfile.id,
    entitlementId: entitlement.id,
  };
}

async function cleanupFixtures(fixtures: Fixture[]): Promise<void> {
  if (fixtures.length === 0) return;
  const invoiceIds = fixtures.map(({ invoiceId }) => invoiceId);
  const serviceIds = fixtures.map(({ serviceId }) => serviceId);
  const customerIds = fixtures.map(({ customerId }) => customerId);
  await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_update"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_delete"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_issued_tax_immutable"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "InvoiceItem" DISABLE TRIGGER "InvoiceItem_issued_tax_immutable"'));
    await transaction.paymentAllocation.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.paymentIntent.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.payment.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.invoiceStatusHistory.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.reconnectionEvent.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.creditNote.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.invoiceItem.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
    await transaction.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    await transaction.billingLifecycleEvent.deleteMany({ where: { service_id: { in: serviceIds } } });
    await transaction.provisioningTask.deleteMany({ where: { customer_service_id: { in: serviceIds } } });
    await transaction.auditLog.deleteMany({
      where: { entity_id: { in: [...invoiceIds, ...serviceIds, ...customerIds] } },
    });
    await transaction.radiusEntitlement.deleteMany({
      where: { id: { in: fixtures.map(({ entitlementId }) => entitlementId) } },
    });
    await transaction.radiusUser.deleteMany({
      where: { id: { in: fixtures.map(({ radiusUserId }) => radiusUserId) } },
    });
    await transaction.radiusProfile.deleteMany({
      where: { id: { in: fixtures.map(({ radiusProfileId }) => radiusProfileId) } },
    });
    await transaction.customerService.deleteMany({ where: { id: { in: serviceIds } } });
    await transaction.subscription.deleteMany({
      where: { id: { in: fixtures.map(({ subscriptionId }) => subscriptionId) } },
    });
    await transaction.billingPolicy.deleteMany({
      where: { id: { in: fixtures.map(({ policyId }) => policyId) } },
    });
    await transaction.fiscalInvoiceSequence.deleteMany({
      where: { tax_profile_id: { in: fixtures.map(({ taxProfileId }) => taxProfileId) } },
    });
    await transaction.taxProfile.deleteMany({
      where: { id: { in: fixtures.map(({ taxProfileId }) => taxProfileId) } },
    });
    await transaction.customer.deleteMany({ where: { id: { in: customerIds } } });
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "InvoiceItem" ENABLE TRIGGER "InvoiceItem_issued_tax_immutable"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_issued_tax_immutable"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_delete"'));
    await transaction.$executeRaw(Prisma.raw('ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_update"'));
  });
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

function bkashPayload(
  checkout: { gatewayPaymentId: string; businessId: string },
  amount: string,
): { body: Record<string, unknown>; raw: Buffer; headers: Record<string, string> } {
  const message = {
    paymentId: checkout.gatewayPaymentId,
    merchantInvoiceNumber: checkout.businessId,
    trxID: `BKASH-HARDENING-${randomUUID()}`,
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
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/hardening.pem",
    Message: JSON.stringify(message),
  };
  envelope.Signature = createSign("RSA-SHA1")
    .update(snsCanonical(envelope))
    .sign(BKASH_KEYS.privateKey, "base64");
  const raw = Buffer.from(JSON.stringify(envelope));
  return {
    body: envelope,
    raw,
    headers: { "content-type": "application/json", "x-amz-sns-message-type": "Notification" },
  };
}

function nagadPayload(
  checkout: { gatewayPaymentId: string; businessId: string },
  amount: string,
): { body: Record<string, unknown>; raw: Buffer; headers: Record<string, string> } {
  const body = {
    payment_ref_id: checkout.gatewayPaymentId,
    order_id: checkout.businessId,
    status: "Success",
    amount,
    currency: "BDT",
  };
  const raw = Buffer.from(JSON.stringify(body));
  return {
    body,
    raw,
    headers: {
      "content-type": "application/json",
      "x-payment-signature": `sha256=${createHmac("sha256", PAYMENT_WEBHOOK_SECRET)
        .update(raw)
        .digest("hex")}`,
    },
  };
}

function sslcommerzPayload(
  checkout: { gatewayPaymentId: string; redirectUrl: string },
  amount: string,
): { body: Record<string, string>; raw: Buffer; headers: Record<string, string> } {
  const valId = new URL(checkout.redirectUrl).searchParams.get("val_id");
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
  const body = { ...fields, verify_key: verifyKey, verify_sign: verifySign };
  const raw = Buffer.from(new URLSearchParams(body).toString());
  return { body, raw, headers: { "content-type": "application/x-www-form-urlencoded" } };
}

async function postWebhook(
  baseUrl: string,
  provider: PaymentGatewayProvider,
  raw: Buffer,
  headers: Record<string, string>,
): Promise<Webhook> {
  const response = await fetch(`${baseUrl}/api/v1/webhooks/payments/${provider.toLowerCase()}`, {
    method: "POST",
    headers,
    body: raw,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function assertUnchanged(fixture: Fixture): Promise<void> {
  assert.equal(
    (await prisma.invoice.findUniqueOrThrow({ where: { id: fixture.invoiceId } })).status,
    InvoiceStatus.DUE,
  );
  assert.equal(
    (await prisma.customerService.findUniqueOrThrow({ where: { id: fixture.serviceId } })).status,
    ServiceLifecycleStatus.SUSPENDED,
  );
  assert.equal(
    (await prisma.radiusUser.findUniqueOrThrow({ where: { id: fixture.radiusUserId } })).status,
    "SUSPENDED",
  );
  assert.equal(
    (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: fixture.entitlementId } })).state,
    "SUSPENDED",
  );
  assert.equal(await prisma.payment.count({ where: { invoice_id: fixture.invoiceId } }), 0);
  assert.equal(
    await prisma.provisioningTask.count({ where: { customer_service_id: fixture.serviceId } }),
    0,
  );
}

for (const provider of [
  PaymentGatewayProvider.BKASH,
  PaymentGatewayProvider.NAGAD,
  PaymentGatewayProvider.SSLCOMMERZ,
]) {
  test(`${provider} rejects unsigned, tampered, and underpaid webhooks before duplicate-safe settlement`, async () => {
    useMockAdapters();
    const fixture = await createFixture();
    const wake = mock.method(provisioningWorker, "triggerImmediatePoll", async () => undefined);
    try {
      const checkout = await initiatePaymentCheckout({
        provider,
        invoiceId: fixture.invoiceId,
        customerServiceId: fixture.serviceId,
        idempotencyKey: `hardening-checkout-${randomUUID()}`,
      });
      const valid =
        provider === PaymentGatewayProvider.BKASH
          ? bkashPayload(checkout, "1000.00")
          : provider === PaymentGatewayProvider.NAGAD
            ? nagadPayload(checkout, "1000.00")
            : sslcommerzPayload(checkout, "1000.00");
      const mismatched =
        provider === PaymentGatewayProvider.BKASH
          ? bkashPayload(checkout, "10.00")
          : provider === PaymentGatewayProvider.NAGAD
            ? nagadPayload(checkout, "10.00")
            : sslcommerzPayload(checkout, "10.00");
      const tampered =
        provider === PaymentGatewayProvider.SSLCOMMERZ
          ? { ...valid, body: { ...valid.body, amount: "10.00" } }
          : {
              ...valid,
              body: {
                ...valid.body,
                ...(provider === PaymentGatewayProvider.BKASH
                  ? {
                      Message: JSON.stringify({
                        ...JSON.parse(String(valid.body.Message)),
                        amount: "10.00",
                      }),
                    }
                  : { amount: "10.00" }),
              },
            };
      const tamperedRaw = Buffer.from(
        provider === PaymentGatewayProvider.SSLCOMMERZ
          ? new URLSearchParams(tampered.body).toString()
          : JSON.stringify(tampered.body),
      );

      await withWebhookServer(async (baseUrl) => {
        const empty = await postWebhook(
          baseUrl,
          provider,
          Buffer.from("{}"),
          { "content-type": "application/json" },
        );
        assert.ok([401, 403].includes(empty.status), JSON.stringify(empty));
        await assertUnchanged(fixture);

        const unsigned =
          provider === PaymentGatewayProvider.BKASH
            ? { ...valid, body: { ...valid.body, Signature: undefined } }
            : provider === PaymentGatewayProvider.NAGAD
              ? { ...valid, headers: { "content-type": "application/json" } }
              : { ...valid, body: { tran_id: checkout.gatewayPaymentId } };
        const unsignedRaw = Buffer.from(
          provider === PaymentGatewayProvider.SSLCOMMERZ
            ? new URLSearchParams(unsigned.body).toString()
            : JSON.stringify(unsigned.body),
        );
        const rejected = await postWebhook(baseUrl, provider, unsignedRaw, unsigned.headers);
        assert.ok([401, 403].includes(rejected.status), JSON.stringify(rejected));
        await assertUnchanged(fixture);

        const altered = await postWebhook(baseUrl, provider, tamperedRaw, tampered.headers);
        assert.ok([401, 403].includes(altered.status));
        await assertUnchanged(fixture);

        const underpaid = await postWebhook(baseUrl, provider, mismatched.raw, mismatched.headers);
        assert.equal(underpaid.status, 400);
        await assertUnchanged(fixture);

        const first = await postWebhook(baseUrl, provider, valid.raw, valid.headers);
        assert.equal(first.status, 200, JSON.stringify(first));
        assert.equal(first.body.duplicate, false);
        const replay = await postWebhook(baseUrl, provider, valid.raw, valid.headers);
        assert.equal(replay.status, 200, JSON.stringify(replay));
        assert.equal(replay.body.duplicate, true);
      });

      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: fixture.invoiceId } });
      assert.equal(invoice.status, InvoiceStatus.PAID);
      assert.ok(invoice.tax_invoice_number);
      assert.equal(
        await prisma.invoice.count({ where: { tax_invoice_number: invoice.tax_invoice_number } }),
        1,
      );
      assert.equal(await prisma.payment.count({ where: { invoice_id: fixture.invoiceId } }), 1);
      assert.equal(
        (await prisma.payment.findFirstOrThrow({ where: { invoice_id: fixture.invoiceId } })).status,
        PaymentStatus.PAID,
      );
      assert.equal(
        (await prisma.paymentIntent.findFirstOrThrow({ where: { invoice_id: fixture.invoiceId } })).status,
        PaymentIntentStatus.VERIFIED,
      );
      assert.equal(
        (await prisma.customerService.findUniqueOrThrow({ where: { id: fixture.serviceId } })).status,
        ServiceLifecycleStatus.ACTIVE,
      );
      assert.equal(
        (await prisma.radiusUser.findUniqueOrThrow({ where: { id: fixture.radiusUserId } })).status,
        "ACTIVE",
      );
      assert.equal(
        (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: fixture.entitlementId } })).state,
        "ACTIVE",
      );
      assert.equal(wake.mock.callCount(), 1);
    } finally {
      wake.mock.restore();
      await cleanupFixtures([fixture]);
      resetPaymentGatewayAdapters();
    }
  });
}
