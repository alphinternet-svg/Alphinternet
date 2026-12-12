import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import {
  InvoiceStatus,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  PaymentStatus,
  Prisma,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { createSessionToken, hashSessionToken } from "../src/modules/auth-session.js";
import { amountInWordsBDT } from "../src/modules/tax-invoice-pdf.service.js";

type InvoicePayload = {
  id: string;
  taxInvoiceNumber: string;
  taxIssuedAt: string | null;
  fiscalYear: string;
  total: number;
  paidAmount: number;
  creditedAmount: number;
  netPayable: number;
  dueAmount: number;
  effectiveStatus: string;
  pppoeUsername: string | null;
  gatewayTransactionId: string | null;
  taxSnapshot: Record<string, unknown> | null;
  creditNotes: Array<{ id: string; creditNoteNumber: string; adjustmentAmount: number }>;
  allocations: Array<{
    amount: number;
    gatewayProvider: string | null;
    gatewayTransactionId: string | null;
    gatewayVerifiedAt: string | null;
  }>;
  lifecycleHistory: Array<{ type: string; status: string | null }>;
};

type InvoiceListPayload = {
  data: InvoicePayload[];
  total: number;
};

type PermissionFixture = {
  id: string;
  created: boolean;
  original: { active: boolean; deletedAt: Date | null };
};

async function ensurePermission(name: string): Promise<PermissionFixture> {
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
    return { id: existing.id, created: false, original: existing };
  }
  const created = await prisma.permission.create({
    data: { name, module: "billing", action: name.endsWith(".update") ? "update" : "read" },
    select: { id: true },
  });
  return { id: created.id, created: true, original: { active: true, deletedAt: null } };
}

test("amount in words supports paisa and four-digit crore groups", () => {
  assert.equal(
    amountInWordsBDT("1234.50"),
    "One Thousand Two Hundred Thirty Four Taka and Fifty Paisa Only",
  );
  assert.equal(
    amountInWordsBDT("12340000000.00"),
    "One Thousand Two Hundred Thirty Four Crore Taka Only",
  );
  assert.equal(amountInWordsBDT("0"), "Zero Taka Only");
});

test("tax invoice PDF, RBAC, customer isolation, and immutable credit notes work over HTTP", async () => {
  assert.equal(env.BILLING_DATA_SOURCE, "database");
  assert.equal(env.CUSTOMER_DATA_SOURCE, "database");
  await prisma.$connect();

  const suffix = randomUUID();
  const compactSuffix = suffix.replaceAll("-", "").toUpperCase();
  const marker = `tax-invoice-pdf-${suffix}`;
  const allowedOrigin = env.AUTH_ALLOWED_ORIGINS[0] ?? "";
  const prefix = `TP${compactSuffix.slice(0, 16)}`;
  const profileBusinessId = `TAX-PROFILE-${suffix}`;
  const customerABusinessId = `PDF-CUSTOMER-A-${suffix}`;
  const customerBBusinessId = `PDF-CUSTOMER-B-${suffix}`;
  const usernameA = `pdf-a-${suffix}`;
  const usernameB = `pdf-b-${suffix}`;
  const gatewayTransactionId = `PDF-TRX-${suffix}`;
  const paidAt = new Date("2026-11-20T10:30:00.000Z");
  const verifiedAt = new Date("2026-11-20T10:30:05.000Z");

  const billingReadPermission = await ensurePermission("billing.read");
  const billingUpdatePermission = await ensurePermission("billing.update");
  const permissionFixtures = [billingReadPermission, billingUpdatePermission];
  const employeeIds: string[] = [];
  const employeeSessionIds: string[] = [];
  const customerIds: string[] = [];
  const customerAccountIds: string[] = [];
  const customerSessionIds: string[] = [];
  const addressIds: string[] = [];
  const subscriptionIds: string[] = [];
  const serviceIds: string[] = [];
  const radiusUserIds: string[] = [];
  const entitlementIds: string[] = [];
  const taxProfileIds: string[] = [];
  const invoiceIds: string[] = [];
  const paymentIds: string[] = [];
  const paymentIntentIds: string[] = [];
  const allocationIds: string[] = [];
  const creditNoteIds: string[] = [];

  async function createEmployee(permissionIds: string[]) {
    const employee = await prisma.employee.create({
      data: {
        business_id: `PDF-EMPLOYEE-${randomUUID()}`,
        full_name: `Temporary tax invoice operator ${suffix}`,
        email: `pdf-employee-${randomUUID()}@example.invalid`,
        status: "ACTIVE",
        access_state: "ACTIVE",
        permissions: {
          create: permissionIds.map((permission_id) => ({ permission_id })),
        },
      },
      select: { id: true },
    });
    employeeIds.push(employee.id);
    const token = createSessionToken();
    const session = await prisma.employeeSession.create({
      data: {
        employee_id: employee.id,
        token_hash: hashSessionToken(token),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        ip_address: "127.0.0.1",
        user_agent: marker,
      },
      select: { id: true },
    });
    employeeSessionIds.push(session.id);
    return `alphinternet_session=${encodeURIComponent(token)}`;
  }

  async function createCustomer(businessId: string, username: string, label: string) {
    const customer = await prisma.customer.create({
      data: {
        business_id: businessId,
        type: "HOME",
        name: `Temporary PDF customer ${label} ${suffix}`,
        tin_number: `TIN-${label}-${suffix}`,
        bin_number: `BIN-${label}-${suffix}`,
        email: `pdf-${label}-${suffix}@example.invalid`,
        mobile: `+88017${label === "A" ? "00000001" : "00000002"}`,
        status: "ACTIVE",
      },
      select: { id: true },
    });
    customerIds.push(customer.id);
    const address = await prisma.customerAddress.create({
      data: {
        customer_id: customer.id,
        label: "Service address",
        address_line_1: `${label} Service Road`,
        address_line_2: "Level 3",
        area: "Gulshan",
        city: "Dhaka",
        district: "Dhaka",
        division: "Dhaka",
        postal_code: "1212",
        is_primary: true,
      },
      select: { id: true },
    });
    addressIds.push(address.id);
    const subscription = await prisma.subscription.create({
      data: {
        customer_id: customer.id,
        package_name: `${label} Fiber 100 Mbps`,
        billing_cycle: "MONTHLY",
        status: "ACTIVE",
      },
      select: { id: true },
    });
    subscriptionIds.push(subscription.id);
    const service = await prisma.customerService.create({
      data: {
        customer_id: customer.id,
        subscription_id: subscription.id,
        service_type: "FTTH",
        package_name: `${label} Fiber 100 Mbps`,
        status: ServiceLifecycleStatus.ACTIVE,
      },
      select: { id: true },
    });
    serviceIds.push(service.id);
    const radiusUser = await prisma.radiusUser.create({
      data: {
        business_id: `PDF-RADIUS-USER-${randomUUID()}`,
        customer_id: customer.id,
        username,
        status: "ACTIVE",
      },
      select: { id: true },
    });
    radiusUserIds.push(radiusUser.id);
    const entitlement = await prisma.radiusEntitlement.create({
      data: {
        business_id: `PDF-ENTITLEMENT-${randomUUID()}`,
        customer_id: customer.id,
        customer_service_id: service.id,
        subscription_id: subscription.id,
        radius_user_id: radiusUser.id,
        state: "ACTIVE",
      },
      select: { id: true },
    });
    entitlementIds.push(entitlement.id);
    const account = await prisma.customerAccount.create({
      data: {
        customer_id: customer.id,
        email: `pdf-account-${label}-${suffix}@example.invalid`,
        password_hash: bcrypt.hashSync(`PDF-${label}-${suffix}`, 4),
        email_verified_at: new Date(),
      },
      select: { id: true },
    });
    customerAccountIds.push(account.id);
    const token = createSessionToken();
    const session = await prisma.customerSession.create({
      data: {
        account_id: account.id,
        token_hash: hashSessionToken(token),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        ip_address: "127.0.0.1",
        user_agent: marker,
      },
      select: { id: true },
    });
    customerSessionIds.push(session.id);
    return {
      customerId: customer.id,
      subscriptionId: subscription.id,
      serviceId: service.id,
      cookie: `alphinternet_customer_session=${encodeURIComponent(token)}`,
    };
  }

  const staffCookie = await createEmployee([billingReadPermission.id, billingUpdatePermission.id]);
  const readOnlyCookie = await createEmployee([billingReadPermission.id]);
  const deniedCookie = await createEmployee([]);
  const customerA = await createCustomer(customerABusinessId, usernameA, "A");
  const customerB = await createCustomer(customerBBusinessId, usernameB, "B");

  const taxProfile = await prisma.taxProfile.create({
    data: {
      business_id: profileBusinessId,
      name: `PDF Mushak profile ${suffix}`,
      legal_name: "Alpha Network Telecom Limited",
      registered_address: "Level 8, 41 Kazi Nazrul Islam Avenue, Dhaka 1000, Bangladesh",
      bin_number: `004455667788${suffix.slice(0, 4)}`,
      vat_rate: "15",
      sd_rate: "5",
      levy_rate: "2",
      vat_on_sd: true,
      invoice_prefix: prefix,
      active: true,
    },
    select: { id: true, invoice_prefix: true },
  });
  taxProfileIds.push(taxProfile.id);

  const draft = await prisma.invoice.create({
    data: {
      business_id: `PDF-DRAFT-${suffix}`,
      customer_id: customerB.customerId,
      amount: "50.00",
      total: "50.00",
      status: InvoiceStatus.DUE,
      items: { create: { description: "Unissued draft", amount: "50.00" } },
    },
    select: { id: true },
  });
  invoiceIds.push(draft.id);

  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1/billing`;

    async function request(
      path: string,
      options: {
        method?: string;
        cookie?: string;
        body?: unknown;
        origin?: string;
        accept?: string;
      } = {},
    ): Promise<Response> {
      const headers: Record<string, string> = { "user-agent": marker };
      if (options.cookie) headers.cookie = options.cookie;
      if (options.body !== undefined) headers["content-type"] = "application/json";
      if (options.accept) headers.accept = options.accept;
      if (options.origin) headers.origin = options.origin;
      return fetch(`${baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(20_000),
      });
    }

    async function issueInvoice(input: {
      customerId: string;
      subscriptionId: string;
      amount: number;
      description: string;
    }): Promise<InvoicePayload> {
      const response = await request("/invoices", {
        method: "POST",
        cookie: staffCookie,
        origin: allowedOrigin,
        body: {
          customerId: input.customerId,
          subscriptionId: input.subscriptionId,
          taxProfileId: taxProfile.id,
          taxPricingMode: "TAX_EXCLUSIVE",
          period: "2026-11",
          amount: input.amount,
          adjustment: 0,
          dueDate: "2099-12-31T00:00:00.000Z",
          description: input.description,
        },
      });
      assert.equal(response.status, 201);
      const payload = (await response.json()) as { data: InvoicePayload };
      invoiceIds.push(payload.data.id);
      return payload.data;
    }

    const invoiceA = await issueInvoice({
      customerId: customerA.customerId,
      subscriptionId: customerA.subscriptionId,
      amount: 1000,
      description: "November fiber service",
    });
    const invoiceB = await issueInvoice({
      customerId: customerB.customerId,
      subscriptionId: customerB.subscriptionId,
      amount: 500,
      description: "November customer B service",
    });
    assert.equal(
      invoiceA.taxInvoiceNumber,
      `${taxProfile.invoice_prefix}-${invoiceA.fiscalYear}-000001`,
    );
    assert.equal(
      invoiceB.taxInvoiceNumber,
      `${taxProfile.invoice_prefix}-${invoiceB.fiscalYear}-000002`,
    );
    assert.equal(invoiceA.total, 1227.5);
    assert.equal(invoiceA.pppoeUsername, usernameA);
    assert.equal(invoiceA.effectiveStatus, "UNPAID");
    assert.ok(invoiceA.taxIssuedAt);

    await prisma.invoiceStatusHistory.create({
      data: {
        invoice_id: invoiceA.id,
        status: InvoiceStatus.DUE,
        reason: "Tax invoice issued for the current billing cycle.",
      },
    });
    const payment = await prisma.payment.create({
      data: {
        business_id: `PDF-PAYMENT-${suffix}`,
        customer_id: customerA.customerId,
        invoice_id: invoiceA.id,
        amount: "227.50",
        method: "BKASH",
        reference: `BKASH:${gatewayTransactionId}`,
        status: PaymentStatus.PAID,
        paid_at: paidAt,
      },
      select: { id: true },
    });
    paymentIds.push(payment.id);
    const paymentIntent = await prisma.paymentIntent.create({
      data: {
        business_id: `PDF-PAYMENT-INTENT-${suffix}`,
        customer_id: customerA.customerId,
        customer_service_id: customerA.serviceId,
        invoice_id: invoiceA.id,
        payment_id: payment.id,
        provider: PaymentGatewayProvider.BKASH,
        amount: "227.50",
        gateway_transaction_id: gatewayTransactionId,
        gateway_payment_id: `PDF-GATEWAY-${suffix}`,
        idempotency_key: `pdf-idempotency-${suffix}`,
        status: PaymentIntentStatus.VERIFIED,
        verified_at: verifiedAt,
      },
      select: { id: true },
    });
    paymentIntentIds.push(paymentIntent.id);
    const allocation = await prisma.paymentAllocation.create({
      data: {
        payment_id: payment.id,
        invoice_id: invoiceA.id,
        amount: "227.50",
      },
      select: { id: true },
    });
    allocationIds.push(allocation.id);

    const anonymousPdf = await request(`/invoices/${invoiceA.id}/pdf`, {
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(anonymousPdf.status, 401);
    const deniedPdf = await request(`/invoices/${invoiceA.id}/pdf`, {
      cookie: deniedCookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(deniedPdf.status, 403);

    const staffPdf = await request(`/invoices/${invoiceA.taxInvoiceNumber}/pdf`, {
      cookie: readOnlyCookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(staffPdf.status, 200);
    assert.match(staffPdf.headers.get("content-type") ?? "", /^application\/pdf/);
    assert.equal(
      staffPdf.headers.get("content-disposition"),
      `attachment; filename="${invoiceA.taxInvoiceNumber}.pdf"`,
    );
    assert.equal(staffPdf.headers.get("cache-control"), "private, no-store");
    assert.equal(staffPdf.headers.get("access-control-expose-headers"), "Content-Disposition");
    const staffPdfBuffer = Buffer.from(await staffPdf.arrayBuffer());
    assert.ok(staffPdfBuffer.length > 1000);
    assert.equal(staffPdfBuffer.subarray(0, 5).toString(), "%PDF-");
    assert.equal(staffPdf.headers.get("content-length"), String(staffPdfBuffer.length));

    const ownPdf = await request(`/invoices/${invoiceA.id}/pdf`, {
      cookie: customerA.cookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(ownPdf.status, 200);
    assert.equal(
      Buffer.from(await ownPdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      "%PDF-",
    );
    const foreignPdf = await request(`/invoices/${invoiceA.taxInvoiceNumber}/pdf`, {
      cookie: customerB.cookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(foreignPdf.status, 404);
    const forbiddenOriginPdf = await request(`/invoices/${invoiceA.id}/pdf`, {
      cookie: staffCookie,
      origin: "https://not-allowed.invalid",
      accept: "application/pdf",
    });
    assert.equal(forbiddenOriginPdf.status, 403);
    const missingPdf = await request(`/invoices/${randomUUID()}/pdf`, {
      cookie: staffCookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(missingPdf.status, 404);
    const draftPdf = await request(`/invoices/${draft.id}/pdf`, {
      cookie: staffCookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(draftPdf.status, 409);

    const customerCreditAttempt = await request(`/invoices/${invoiceA.id}/credit-note`, {
      method: "POST",
      cookie: customerA.cookie,
      origin: allowedOrigin,
      body: { reason: "Customer cannot issue a credit note.", adjustmentAmount: 10 },
    });
    assert.equal(customerCreditAttempt.status, 401);
    const readOnlyCreditAttempt = await request(`/invoices/${invoiceA.id}/credit-note`, {
      method: "POST",
      cookie: readOnlyCookie,
      origin: allowedOrigin,
      body: { reason: "Read-only staff cannot issue a credit note.", adjustmentAmount: 10 },
    });
    assert.equal(readOnlyCreditAttempt.status, 403);

    const creditResponse = await request(`/invoices/${invoiceA.id}/credit-note`, {
      method: "POST",
      cookie: staffCookie,
      origin: allowedOrigin,
      body: {
        reason: "Service quality credit approved for the November billing cycle.",
        adjustmentAmount: 100,
      },
    });
    assert.equal(creditResponse.status, 201);
    const creditPayload = (await creditResponse.json()) as {
      data: {
        id: string;
        creditNoteNumber: string;
        originalTaxInvoiceNumber: string;
        adjustmentAmount: number;
      };
    };
    creditNoteIds.push(creditPayload.data.id);
    assert.equal(
      creditPayload.data.creditNoteNumber,
      `CN-${taxProfile.invoice_prefix}-${invoiceA.fiscalYear}-000001`,
    );
    assert.equal(creditPayload.data.originalTaxInvoiceNumber, invoiceA.taxInvoiceNumber);
    assert.equal(creditPayload.data.adjustmentAmount, 100);

    const overCreditResponse = await request(`/invoices/${invoiceA.id}/credit-note`, {
      method: "POST",
      cookie: staffCookie,
      origin: allowedOrigin,
      body: { reason: "Attempted excessive service credit.", adjustmentAmount: 2000 },
    });
    assert.equal(overCreditResponse.status, 409);
    assert.equal(
      ((await overCreditResponse.json()) as { error: string }).error,
      "credit_note_exceeds_invoice",
    );

    const invoiceAfterCreditResponse = await request(`/invoices/${invoiceA.id}`, {
      cookie: readOnlyCookie,
      origin: allowedOrigin,
    });
    assert.equal(invoiceAfterCreditResponse.status, 200);
    const invoiceAfterCredit = (
      (await invoiceAfterCreditResponse.json()) as { data: InvoicePayload }
    ).data;
    assert.equal(invoiceAfterCredit.taxInvoiceNumber, invoiceA.taxInvoiceNumber);
    assert.equal(invoiceAfterCredit.total, 1227.5);
    assert.equal(invoiceAfterCredit.paidAmount, 227.5);
    assert.equal(invoiceAfterCredit.creditedAmount, 100);
    assert.equal(invoiceAfterCredit.netPayable, 1127.5);
    assert.equal(invoiceAfterCredit.dueAmount, 900);
    assert.equal(invoiceAfterCredit.effectiveStatus, "CREDITED");
    assert.equal(invoiceAfterCredit.gatewayTransactionId, gatewayTransactionId);
    assert.equal(invoiceAfterCredit.allocations[0]?.gatewayProvider, "BKASH");
    assert.equal(invoiceAfterCredit.allocations[0]?.gatewayTransactionId, gatewayTransactionId);
    assert.equal(invoiceAfterCredit.allocations[0]?.gatewayVerifiedAt, verifiedAt.toISOString());
    assert.equal(
      invoiceAfterCredit.creditNotes[0]?.creditNoteNumber,
      creditPayload.data.creditNoteNumber,
    );
    assert.ok(
      invoiceAfterCredit.lifecycleHistory.some(
        ({ type, status }) => type === "STATUS" && status === "DUE",
      ),
    );
    const snapshot = invoiceAfterCredit.taxSnapshot as {
      taxProfile: {
        legalName: string;
        registeredAddress: string;
        binNumber: string;
        vatRate: string;
        sdRate: string;
      };
      invoice: {
        buyer: { name: string; tin: string; bin: string; address: string };
        period: string;
        service: { packageName: string; billingCycle: string; descriptions: string[] };
      };
    };
    assert.equal(snapshot.taxProfile.legalName, "Alpha Network Telecom Limited");
    assert.match(snapshot.taxProfile.registeredAddress, /Dhaka/);
    assert.ok(snapshot.taxProfile.binNumber);
    assert.equal(snapshot.taxProfile.vatRate, "15");
    assert.equal(snapshot.taxProfile.sdRate, "5");
    assert.equal(snapshot.invoice.buyer.name, `Temporary PDF customer A ${suffix}`);
    assert.equal(snapshot.invoice.buyer.tin, `TIN-A-${suffix}`);
    assert.equal(snapshot.invoice.buyer.bin, `BIN-A-${suffix}`);
    assert.match(snapshot.invoice.buyer.address, /A Service Road/);
    assert.equal(snapshot.invoice.period, "2026-11");
    assert.equal(snapshot.invoice.service.billingCycle, "MONTHLY");
    assert.ok(snapshot.invoice.service.descriptions.includes("November fiber service"));

    const originalInvoice = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoiceA.id },
      select: {
        tax_invoice_number: true,
        total: true,
        tax_snapshot: true,
        status: true,
      },
    });
    assert.equal(originalInvoice.tax_invoice_number, invoiceA.taxInvoiceNumber);
    assert.equal(originalInvoice.total.toFixed(2), "1227.50");
    assert.equal(originalInvoice.status, InvoiceStatus.DUE);
    assert.deepEqual(originalInvoice.tax_snapshot, invoiceAfterCredit.taxSnapshot);
    await assert.rejects(
      () => prisma.invoice.update({ where: { id: invoiceA.id }, data: { total: "1.00" } }),
      /immutable/i,
    );
    await assert.rejects(
      () => prisma.invoice.update({ where: { id: invoiceA.id }, data: { period: "changed" } }),
      /immutable/i,
    );
    await assert.rejects(
      () =>
        prisma.creditNote.update({
          where: { id: creditPayload.data.id },
          data: { adjustment_amount: "1.00" },
        }),
      /immutable/i,
    );
    await assert.rejects(
      () => prisma.creditNote.delete({ where: { id: creditPayload.data.id } }),
      /immutable/i,
    );

    const creditedPdf = await request(`/invoices/${invoiceA.id}/pdf`, {
      cookie: staffCookie,
      origin: allowedOrigin,
      accept: "application/pdf",
    });
    assert.equal(creditedPdf.status, 200);
    assert.equal(
      Buffer.from(await creditedPdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      "%PDF-",
    );

    const sequenceBeforeNextInvoice = await prisma.fiscalInvoiceSequence.findUniqueOrThrow({
      where: {
        tax_profile_id_fiscal_year: {
          tax_profile_id: taxProfile.id,
          fiscal_year: invoiceA.fiscalYear,
        },
      },
    });
    assert.equal(sequenceBeforeNextInvoice.next_number, 3n);
    assert.equal(sequenceBeforeNextInvoice.credit_note_next_number, 2n);
    const invoiceC = await issueInvoice({
      customerId: customerA.customerId,
      subscriptionId: customerA.subscriptionId,
      amount: 200,
      description: "December prepaid service",
    });
    assert.equal(
      invoiceC.taxInvoiceNumber,
      `${taxProfile.invoice_prefix}-${invoiceA.fiscalYear}-000003`,
    );

    const unpaidResponse = await request(
      `/invoices?${new URLSearchParams({
        status: "UNPAID",
        fiscalYear: invoiceA.fiscalYear,
        limit: "100",
      })}`,
      { cookie: readOnlyCookie, origin: allowedOrigin },
    );
    assert.equal(unpaidResponse.status, 200);
    const unpaidPayload = (await unpaidResponse.json()) as InvoiceListPayload;
    assert.ok(unpaidPayload.data.some(({ id }) => id === invoiceC.id));
    assert.ok(unpaidPayload.data.some(({ id }) => id === invoiceB.id));
    assert.ok(unpaidPayload.data.some(({ id }) => id === invoiceA.id));
    assert.ok(!unpaidPayload.data.some(({ id }) => id === draft.id));

    const creditedResponse = await request(
      `/invoices?${new URLSearchParams({
        status: "CREDITED",
        fiscalYear: invoiceA.fiscalYear,
        limit: "100",
      })}`,
      { cookie: readOnlyCookie, origin: allowedOrigin },
    );
    assert.equal(creditedResponse.status, 200);
    const creditedPayload = (await creditedResponse.json()) as InvoiceListPayload;
    assert.deepEqual(
      creditedPayload.data.map(({ id }) => id),
      [invoiceA.id],
    );

    const pppoeSearchResponse = await request(
      `/invoices?${new URLSearchParams({ search: usernameA, limit: "100" })}`,
      { cookie: readOnlyCookie, origin: allowedOrigin },
    );
    assert.equal(pppoeSearchResponse.status, 200);
    const pppoeSearchPayload = (await pppoeSearchResponse.json()) as InvoiceListPayload;
    assert.deepEqual(
      new Set(pppoeSearchPayload.data.map(({ id }) => id)),
      new Set([invoiceA.id, invoiceC.id]),
    );

    const profileResponse = await request("/tax-profiles", {
      cookie: readOnlyCookie,
      origin: allowedOrigin,
    });
    assert.equal(profileResponse.status, 200);
    const profilePayload = (await profileResponse.json()) as {
      data: Array<{ id: string; legalName: string | null; binNumber: string | null }>;
    };
    assert.ok(
      profilePayload.data.some(
        ({ id, legalName, binNumber }) =>
          id === taxProfile.id &&
          legalName === "Alpha Network Telecom Limited" &&
          Boolean(binNumber),
      ),
    );
    const auxiliaryPrefix = `AP${compactSuffix.slice(0, 16)}`;
    const createProfileResponse = await request("/tax-profiles", {
      method: "POST",
      cookie: staffCookie,
      origin: allowedOrigin,
      body: {
        businessId: `TAX-PROFILE-AUX-${suffix}`,
        name: `Inactive PDF profile ${suffix}`,
        legalName: "Alpha Network Telecom Limited",
        registeredAddress: "41 Kazi Nazrul Islam Avenue, Dhaka 1000, Bangladesh",
        binNumber: `009988776655${suffix.slice(0, 4)}`,
        vatRate: 15,
        sdRate: 5,
        levyRate: 2,
        vatOnSd: true,
        invoicePrefix: auxiliaryPrefix,
        active: false,
      },
    });
    assert.equal(createProfileResponse.status, 201);
    const createdProfile = (await createProfileResponse.json()) as {
      data: { id: string; active: boolean; vatRate: string };
    };
    taxProfileIds.push(createdProfile.data.id);
    assert.equal(createdProfile.data.active, false);
    assert.equal(createdProfile.data.vatRate, "15");

    const sequenceResponse = await request("/fiscal-sequences", {
      cookie: readOnlyCookie,
      origin: allowedOrigin,
    });
    assert.equal(sequenceResponse.status, 200);
    const sequencePayload = (await sequenceResponse.json()) as {
      data: Array<{
        taxProfileId: string;
        nextNumber: string;
        creditNoteNextNumber: string;
      }>;
    };
    const sequence = sequencePayload.data.find(
      ({ taxProfileId }) => taxProfileId === taxProfile.id,
    );
    assert.equal(sequence?.nextNumber, "4");
    assert.equal(sequence?.creditNoteNextNumber, "2");

    const creditAudit = await prisma.auditLog.findFirstOrThrow({
      where: { entity_type: "CreditNote", entity_id: creditPayload.data.id },
      select: { actor_id: true, action: true, module: true, new_value: true },
    });
    assert.equal(creditAudit.actor_id, employeeIds[0]);
    assert.equal(creditAudit.action, "CREATE");
    assert.equal(creditAudit.module, "billing");
    assert.deepEqual(creditAudit.new_value, {
      creditNoteNumber: creditPayload.data.creditNoteNumber,
      originalTaxInvoiceNumber: invoiceA.taxInvoiceNumber,
      adjustmentAmount: "100.00",
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });

    await prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(
        Prisma.sql`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_update"`,
      );
      await transaction.$executeRaw(
        Prisma.sql`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_delete"`,
      );
      await transaction.$executeRaw(
        Prisma.sql`ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_issued_tax_immutable"`,
      );
      await transaction.$executeRaw(
        Prisma.sql`ALTER TABLE "InvoiceItem" DISABLE TRIGGER "InvoiceItem_issued_tax_immutable"`,
      );
      try {
        await transaction.creditNote.deleteMany({ where: { id: { in: creditNoteIds } } });
        await transaction.paymentAllocation.deleteMany({
          where: { id: { in: allocationIds } },
        });
        await transaction.paymentIntent.deleteMany({ where: { id: { in: paymentIntentIds } } });
        await transaction.payment.deleteMany({ where: { id: { in: paymentIds } } });
        await transaction.invoiceStatusHistory.deleteMany({
          where: { invoice_id: { in: invoiceIds } },
        });
        await transaction.invoiceItem.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await transaction.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
        await transaction.fiscalInvoiceSequence.deleteMany({
          where: { tax_profile_id: { in: taxProfileIds } },
        });
        await transaction.taxProfile.deleteMany({ where: { id: { in: taxProfileIds } } });
      } finally {
        await transaction.$executeRaw(
          Prisma.sql`ALTER TABLE "InvoiceItem" ENABLE TRIGGER "InvoiceItem_issued_tax_immutable"`,
        );
        await transaction.$executeRaw(
          Prisma.sql`ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_issued_tax_immutable"`,
        );
        await transaction.$executeRaw(
          Prisma.sql`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_delete"`,
        );
        await transaction.$executeRaw(
          Prisma.sql`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_update"`,
        );
      }
    });

    await prisma.radiusEntitlement.deleteMany({ where: { id: { in: entitlementIds } } });
    await prisma.radiusUser.deleteMany({ where: { id: { in: radiusUserIds } } });
    await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
    await prisma.subscription.deleteMany({ where: { id: { in: subscriptionIds } } });
    await prisma.customerAddress.deleteMany({ where: { id: { in: addressIds } } });
    await prisma.customerSession.deleteMany({ where: { id: { in: customerSessionIds } } });
    await prisma.customerAccount.deleteMany({ where: { id: { in: customerAccountIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.employeeSession.deleteMany({ where: { id: { in: employeeSessionIds } } });
    await prisma.employeePermission.deleteMany({ where: { employee_id: { in: employeeIds } } });
    await prisma.employee.deleteMany({ where: { id: { in: employeeIds } } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { user_agent: marker },
          { actor_id: { in: employeeIds } },
          { entity_id: { in: [...invoiceIds, ...taxProfileIds, ...creditNoteIds] } },
        ],
      },
    });
    for (const permission of permissionFixtures) {
      if (permission.created) {
        await prisma.permission.delete({ where: { id: permission.id } });
      } else {
        await prisma.permission.update({
          where: { id: permission.id },
          data: permission.original,
        });
      }
    }
  }
});
