import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { Prisma } from "@prisma/client";

import { env } from "../src/config/env.js";
import { app } from "../src/app.js";
import { prisma } from "../src/database/prisma.js";
import { createSessionToken, hashSessionToken } from "../src/modules/auth-session.js";

type JsonResponse = {
  data?: { customer?: { email?: string } };
  error?: string;
  message?: string;
};

async function ensurePermission(name: string, module: string, action: string) {
  const existing = await prisma.permission.findUnique({
    where: { name },
    select: { id: true, active: true, deletedAt: true },
  });
  if (!existing) {
    const created = await prisma.permission.create({
      data: { name, module, action },
      select: { id: true },
    });
    return { id: created.id, created: true, active: true, deletedAt: null };
  }
  if (!existing.active || existing.deletedAt) {
    await prisma.permission.update({
      where: { id: existing.id },
      data: { active: true, deletedAt: null },
    });
  }
  return { ...existing, created: false };
}

function cookiePair(response: Response, name: string): string {
  const header = response.headers.get("set-cookie");
  assert.ok(header, `expected ${name} cookie`);
  assert.match(header, new RegExp(`^${name}=`));
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);
  return header.split(";")[0];
}

function rawCookieToken(cookie: string, name: string): string {
  return decodeURIComponent(cookie.slice(`${name}=`.length));
}

test("customer portal authenticates and scopes customer data in PostgreSQL", async () => {
  assert.equal(env.CUSTOMER_DATA_SOURCE, "database");
  assert.equal(env.BILLING_DATA_SOURCE, "database");
  assert.equal(env.TICKET_DATA_SOURCE, "database");
  await prisma.$connect();

  const suffix = randomUUID();
  const customerABusinessId = `PORTAL-A-${suffix}`;
  const customerBBusinessId = `PORTAL-B-${suffix}`;
  const employeeBusinessId = `PORTAL-EMP-${suffix}`;
  const customerAEmail = `portal-a-${suffix}@example.invalid`;
  const customerBEmail = `portal-b-${suffix}@example.invalid`;
  const customerUpdatePermission = await ensurePermission(
    "customers.update",
    "customers",
    "update",
  );
  const ticketUpdatePermission = await ensurePermission("tickets.update", "tickets", "update");
  const customerA = await prisma.customer.create({
    data: {
      business_id: customerABusinessId,
      type: "HOME",
      name: `Temporary portal customer A ${suffix}`,
      email: customerAEmail,
      mobile: "+8801700000001",
    },
    select: { id: true },
  });
  const customerB = await prisma.customer.create({
    data: {
      business_id: customerBBusinessId,
      type: "HOME",
      name: `Temporary portal customer B ${suffix}`,
      email: customerBEmail,
      mobile: "+8801700000002",
    },
    select: { id: true },
  });
  const employee = await prisma.employee.create({
    data: {
      business_id: employeeBusinessId,
      full_name: `Temporary customer portal operator ${suffix}`,
      email: `portal-employee-${suffix}@example.invalid`,
      status: "ACTIVE",
      access_state: "ACTIVE",
      permissions: {
        create: [
          { permission_id: customerUpdatePermission.id },
          { permission_id: ticketUpdatePermission.id },
        ],
      },
    },
    select: { id: true },
  });
  const employeeToken = createSessionToken();
  const employeeSession = await prisma.employeeSession.create({
    data: {
      employee_id: employee.id,
      token_hash: hashSessionToken(employeeToken),
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    },
    select: { id: true },
  });

  const serviceA = await prisma.customerService.create({
    data: {
      customer_id: customerA.id,
      service_type: "FIBER",
      package_name: "Temporary portal package A",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const serviceB = await prisma.customerService.create({
    data: {
      customer_id: customerB.id,
      service_type: "FIBER",
      package_name: "Temporary portal package B",
      status: "SUSPENDED",
    },
    select: { id: true },
  });
  const radiusUserA = await prisma.radiusUser.create({
    data: {
      business_id: `RU-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      username: `portal-a-${suffix}`,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const radiusUserB = await prisma.radiusUser.create({
    data: {
      business_id: `RU-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      username: `portal-b-${suffix}`,
      status: "SUSPENDED",
    },
    select: { id: true },
  });
  const entitlementA = await prisma.radiusEntitlement.create({
    data: {
      business_id: `RE-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      customer_service_id: serviceA.id,
      radius_user_id: radiusUserA.id,
      state: "ACTIVE",
      framed_ip_address: "10.44.0.10",
      framed_ipv6_prefix: "2001:db8:44::/64",
      delegated_ipv6_prefix: "2001:db8:44:1::/64",
      effective_until: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
    select: { id: true },
  });
  await prisma.radiusEntitlement.create({
    data: {
      business_id: `RE-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      customer_service_id: serviceB.id,
      radius_user_id: radiusUserB.id,
      state: "SUSPENDED",
      framed_ip_address: "10.44.0.20",
    },
    select: { id: true },
  });
  const radiusSessionA = await prisma.radiusAccountSession.create({
    data: {
      business_id: `RAS-PORTAL-A-${suffix}`,
      session_id: `portal-session-a-${suffix}`,
      radius_user_id: radiusUserA.id,
      state: "STARTED",
      framed_ip: "10.44.0.10",
      started_at: new Date(),
    },
    select: { id: true },
  });
  await prisma.customerPackage.create({
    data: {
      customer_id: customerA.id,
      package_name: "Temporary portal package A",
      speed: "100/50 Mbps",
      billing_cycle: "MONTHLY",
      active: true,
    },
    select: { id: true },
  });
  const onuA = await prisma.onuDevice.create({
    data: {
      business_id: `ONU-PORTAL-A-${suffix}`,
      serial_number: `PORTAL-ONU-${suffix}`,
      customer_id: customerA.id,
      customer_service_id: serviceA.id,
      status: "PROVISIONED",
      provisioning_state: "PROVISIONED",
      optical_status: "HEALTHY",
      last_rx_dbm: -18.5,
      last_tx_dbm: 2.4,
    },
    select: { id: true },
  });
  const invoiceA = await prisma.invoice.create({
    data: {
      business_id: `INV-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      amount: new Prisma.Decimal(1000),
      total: new Prisma.Decimal(1000),
      status: "DUE",
    },
    select: { id: true },
  });
  const invoiceB = await prisma.invoice.create({
    data: {
      business_id: `INV-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      amount: new Prisma.Decimal(2000),
      total: new Prisma.Decimal(2000),
      status: "DUE",
    },
    select: { id: true },
  });
  const paymentIntentA = await prisma.paymentIntent.create({
    data: {
      business_id: `PI-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      customer_service_id: serviceA.id,
      invoice_id: invoiceA.id,
      provider: "BKASH",
      amount: new Prisma.Decimal(750),
      currency: "BDT",
      idempotency_key: `portal-checkout-a-${suffix}`,
      status: "PENDING_GATEWAY",
      raw_webhook_payload: { privateMarker: `private-intent-${suffix}` },
      gateway_challenge: `private-challenge-${suffix}`,
    },
    select: { id: true, business_id: true },
  });
  const paymentIntentB = await prisma.paymentIntent.create({
    data: {
      business_id: `PI-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      customer_service_id: serviceB.id,
      invoice_id: invoiceB.id,
      provider: "NAGAD",
      amount: new Prisma.Decimal(1500),
      currency: "BDT",
      idempotency_key: `portal-checkout-b-${suffix}`,
      status: "PENDING_GATEWAY",
    },
    select: { id: true },
  });
  await prisma.invoiceItem.create({
    data: {
      invoice_id: invoiceA.id,
      description: "Temporary customer-visible monthly plan",
      amount: new Prisma.Decimal(1000),
    },
  });
  const paymentA = await prisma.payment.create({
    data: {
      business_id: `PAY-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      invoice_id: invoiceA.id,
      amount: new Prisma.Decimal(250),
      method: "BANK_TRANSFER",
      reference: `private-reference-${suffix}`,
      status: "PAID",
      paid_at: new Date(),
    },
    select: { id: true },
  });
  const paymentB = await prisma.payment.create({
    data: {
      business_id: `PAY-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      invoice_id: invoiceB.id,
      amount: new Prisma.Decimal(500),
      method: "BANK_TRANSFER",
      reference: `private-reference-b-${suffix}`,
      status: "PAID",
      paid_at: new Date(),
    },
    select: { id: true },
  });
  await prisma.paymentAllocation.create({
    data: {
      payment_id: paymentA.id,
      invoice_id: invoiceA.id,
      amount: new Prisma.Decimal(250),
    },
  });
  await prisma.paymentAllocation.create({
    data: {
      payment_id: paymentB.id,
      invoice_id: invoiceB.id,
      amount: new Prisma.Decimal(500),
    },
  });

  const ticketA = await prisma.ticket.create({
    data: {
      business_id: `TKT-PORTAL-A-${suffix}`,
      customer_id: customerA.id,
      customer_name: `Temporary portal customer A ${suffix}`,
      type: "HOME",
      issue: "Temporary customer-visible ticket title",
      status: "CUSTOMER_CONFIRMATION",
    },
    select: { id: true },
  });
  const ticketB = await prisma.ticket.create({
    data: {
      business_id: `TKT-PORTAL-B-${suffix}`,
      customer_id: customerB.id,
      customer_name: `Temporary portal customer B ${suffix}`,
      type: "HOME",
      issue: "Customer B private support ticket",
      status: "NEW",
    },
    select: { id: true },
  });
  const publicTicketMessage = await prisma.ticketMessage.create({
    data: {
      ticket_id: ticketA.id,
      body: "Customer-visible support update.",
      is_customer_visible: true,
    },
    select: { id: true },
  });
  await prisma.ticketMessage.create({
    data: {
      ticket_id: ticketA.id,
      body: `Internal-only test marker ${suffix}`,
      is_customer_visible: false,
    },
  });
  await prisma.ticketRemark.create({
    data: { ticket_id: ticketA.id, body: `Private employee note ${suffix}` },
  });

  const server = app.listen(0);
  const customerSessionIds: string[] = [];
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const allowedOrigin = env.AUTH_ALLOWED_ORIGINS[0] ?? "";

    const employeeVisibleMessage = await fetch(`${baseUrl}/tickets/${ticketA.id}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: `alphinternet_session=${encodeURIComponent(employeeToken)}`,
      },
      body: JSON.stringify({
        body: "Support staff sent a customer-visible update.",
        customerVisible: true,
      }),
    });
    assert.equal(employeeVisibleMessage.status, 200);
    const employeeVisiblePayload = (await employeeVisibleMessage.json()) as {
      data: { id: string; customerVisible: boolean };
    };
    assert.equal(employeeVisiblePayload.data.customerVisible, true);
    const employeeInternalMessage = await fetch(`${baseUrl}/tickets/${ticketA.id}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: `alphinternet_session=${encodeURIComponent(employeeToken)}`,
      },
      body: JSON.stringify({
        body: `Internal employee message ${suffix}`,
        customerVisible: false,
      }),
    });
    assert.equal(employeeInternalMessage.status, 200);

    const anonymous = await fetch(`${baseUrl}/customer-portal`, {
      headers: { origin: allowedOrigin },
    });
    assert.equal(anonymous.status, 401);
    const anonymousInvitation = await fetch(`${baseUrl}/customer-auth/invitations`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: allowedOrigin },
      body: JSON.stringify({ customerId: customerA.id, identityVerified: true }),
    });
    assert.equal(anonymousInvitation.status, 401);
    const passwordA = `Portal-A-${suffix}-Secure-Password`;
    const passwordB = `Portal-B-${suffix}-Secure-Password`;
    const invitationUnavailable = await fetch(`${baseUrl}/customer-auth/invitations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: `alphinternet_session=${encodeURIComponent(employeeToken)}`,
      },
      body: JSON.stringify({ customerId: customerA.id, identityVerified: true }),
    });
    assert.equal(invitationUnavailable.status, 503);
    const invitationUnavailableBody = (await invitationUnavailable.json()) as JsonResponse;
    assert.equal(invitationUnavailableBody.error, "customer_invitation_delivery_unavailable");
    assert.equal(invitationUnavailableBody.data, undefined);
    assert.equal(
      await prisma.customerInvitation.count({ where: { customer_id: customerA.id } }),
      0,
    );
    await prisma.customerAccount.createMany({
      data: [
        {
          customer_id: customerA.id,
          email: customerAEmail,
          password_hash: await bcrypt.hash(passwordA, env.BCRYPT_ROUNDS),
          email_verified_at: new Date(),
        },
        {
          customer_id: customerB.id,
          email: customerBEmail,
          password_hash: await bcrypt.hash(passwordB, env.BCRYPT_ROUNDS),
          email_verified_at: new Date(),
        },
      ],
    });

    const accountA = await prisma.customerAccount.findUniqueOrThrow({
      where: { customer_id: customerA.id },
      select: { id: true, password_hash: true, email_verified_at: true },
    });
    assert.notEqual(accountA.password_hash, passwordA);
    assert.ok(await bcrypt.compare(passwordA, accountA.password_hash));
    assert.ok(accountA.email_verified_at);

    async function login(email: string, password: string) {
      return fetch(`${baseUrl}/customer-auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: allowedOrigin },
        body: JSON.stringify({ email, password }),
      });
    }
    const badLogin = await login(customerAEmail, "wrong-password");
    assert.equal(badLogin.status, 401);
    assert.equal(((await badLogin.json()) as JsonResponse).error, "invalid_credentials");

    const loginA = await login(customerAEmail, passwordA);
    assert.equal(loginA.status, 200);
    const cookieA = cookiePair(loginA, "alphinternet_customer_session");
    const rawTokenA = rawCookieToken(cookieA, "alphinternet_customer_session");
    const sessionA = await prisma.customerSession.findUniqueOrThrow({
      where: { token_hash: hashSessionToken(rawTokenA) },
      select: { id: true, token_hash: true },
    });
    customerSessionIds.push(sessionA.id);
    assert.notEqual(sessionA.token_hash, rawTokenA);
    const loginB = await login(customerBEmail, passwordB);
    assert.equal(loginB.status, 200);
    const cookieB = cookiePair(loginB, "alphinternet_customer_session");
    const rawTokenB = rawCookieToken(cookieB, "alphinternet_customer_session");
    const sessionB = await prisma.customerSession.findUniqueOrThrow({
      where: { token_hash: hashSessionToken(rawTokenB) },
      select: { id: true },
    });
    customerSessionIds.push(sessionB.id);

    const me = await fetch(`${baseUrl}/customer-auth/me`, {
      headers: { cookie: cookieA, origin: allowedOrigin },
    });
    assert.equal(me.status, 200);
    const meJson = await me.text();
    assert.ok(!meJson.includes("password_hash"));
    assert.ok(!meJson.includes(rawTokenA));
    assert.ok(meJson.includes(customerABusinessId));

    const dashboardAResponse = await fetch(`${baseUrl}/customer-portal`, {
      headers: { cookie: cookieA, origin: allowedOrigin },
    });
    assert.equal(dashboardAResponse.status, 200);
    const dashboardAText = await dashboardAResponse.text();
    const dashboardA = JSON.parse(dashboardAText) as {
      data: {
        customer: { id: string };
        primaryServiceId: string | null;
        services: Array<{
          id: string;
          speed: string | null;
          pppoeUsername: string | null;
          ipv4Addresses: string[];
          ipv6Prefixes: string[];
          connection: { status: string };
          onu: { serialNumber: string; opticalStatus: string } | null;
        }>;
        pendingPaymentIntent: { id: string; provider: string } | null;
        connectionMonitoring: { status: string };
        invoices: Array<{ id: string }>;
        payments: Array<{ id: string; allocations: unknown[] }>;
        tickets: Array<{ id: string; messages: Array<{ id: string }> }>;
      };
    };
    assert.equal(dashboardA.data.customer.id, customerABusinessId);
    assert.equal(dashboardA.data.primaryServiceId, serviceA.id);
    assert.equal(dashboardA.data.services[0]?.speed, "100/50 Mbps");
    assert.equal(dashboardA.data.services[0]?.pppoeUsername, `portal-a-${suffix}`);
    assert.deepEqual(dashboardA.data.services[0]?.ipv4Addresses, ["10.44.0.10"]);
    assert.deepEqual(dashboardA.data.services[0]?.ipv6Prefixes, [
      "2001:db8:44::/64",
      "2001:db8:44:1::/64",
    ]);
    assert.equal(dashboardA.data.services[0]?.connection.status, "ONLINE");
    assert.equal(dashboardA.data.services[0]?.onu?.serialNumber, `PORTAL-ONU-${suffix}`);
    assert.equal(dashboardA.data.services[0]?.onu?.opticalStatus, "HEALTHY");
    assert.equal(dashboardA.data.pendingPaymentIntent?.id, paymentIntentA.id);
    assert.equal(dashboardA.data.pendingPaymentIntent?.provider, "BKASH");
    assert.equal(dashboardA.data.connectionMonitoring.status, "ONLINE");
    assert.ok(!dashboardAText.includes(`private-intent-${suffix}`));
    assert.ok(!dashboardAText.includes(`private-challenge-${suffix}`));
    assert.deepEqual(
      dashboardA.data.services.map(({ id }) => id),
      [serviceA.id],
    );
    assert.deepEqual(
      dashboardA.data.invoices.map(({ id }) => id),
      [invoiceA.id],
    );
    assert.deepEqual(
      dashboardA.data.payments.map(({ id }) => id),
      [paymentA.id],
    );
    assert.equal(dashboardA.data.payments[0]?.allocations.length, 1);
    assert.deepEqual(
      dashboardA.data.tickets.map(({ id }) => id),
      [ticketA.id],
    );
    assert.deepEqual(
      dashboardA.data.tickets[0]?.messages.map(({ id }) => id),
      [publicTicketMessage.id, employeeVisiblePayload.data.id],
    );
    assert.ok(!dashboardAText.includes(customerBBusinessId));
    assert.ok(!dashboardAText.includes("Customer B private support ticket"));
    assert.ok(!dashboardAText.includes(`Internal-only test marker ${suffix}`));
    assert.ok(!dashboardAText.includes(`Private employee note ${suffix}`));
    assert.ok(!dashboardAText.includes(`Internal employee message ${suffix}`));
    assert.ok(!dashboardAText.includes(`private-reference-${suffix}`));
    assert.ok(!dashboardAText.includes("password_hash"));
    const dashboardBResponse = await fetch(`${baseUrl}/customer-portal`, {
      headers: { cookie: cookieB, origin: allowedOrigin },
    });
    assert.equal(dashboardBResponse.status, 200);
    const dashboardB = (await dashboardBResponse.json()) as {
      data: {
        customer: { id: string };
        services: Array<{ id: string }>;
        invoices: Array<{ id: string }>;
        payments: Array<{ id: string }>;
        tickets: Array<{ id: string }>;
      };
    };
    assert.equal(dashboardB.data.customer.id, customerBBusinessId);
    assert.deepEqual(
      dashboardB.data.services.map(({ id }) => id),
      [serviceB.id],
    );
    assert.deepEqual(
      dashboardB.data.invoices.map(({ id }) => id),
      [invoiceB.id],
    );
    assert.deepEqual(
      dashboardB.data.payments.map(({ id }) => id),
      [paymentB.id],
    );
    assert.deepEqual(
      dashboardB.data.tickets.map(({ id }) => id),
      [ticketB.id],
    );

    async function scopedGet(path: string, cookie: string) {
      return fetch(`${baseUrl}${path}`, { headers: { cookie, origin: allowedOrigin } });
    }
    const invoiceListResponse = await scopedGet(
      "/customer-portal/invoices?status=UNPAID&page=1&limit=1",
      cookieA,
    );
    assert.equal(invoiceListResponse.status, 200);
    const invoiceListText = await invoiceListResponse.text();
    const invoiceList = JSON.parse(invoiceListText) as {
      data: Array<{
        id: string;
        sdAmount: string;
        vatAmount: string;
        dueAmount: number;
        allocations: Array<{ reference?: string }>;
      }>;
      total: number;
    };
    assert.equal(invoiceList.total, 1);
    assert.deepEqual(
      invoiceList.data.map(({ id }) => id),
      [invoiceA.id],
    );
    assert.equal(invoiceList.data[0]?.sdAmount, "0.00");
    assert.equal(invoiceList.data[0]?.vatAmount, "0.00");
    assert.equal(invoiceList.data[0]?.dueAmount, 750);
    assert.ok(!invoiceListText.includes(`private-reference-${suffix}`));
    assert.equal(
      (await scopedGet("/customer-portal/invoices?status=INVALID", cookieA)).status,
      400,
    );

    const paymentIntentResponse = await scopedGet(
      `/customer-portal/payment-intents/${paymentIntentA.id}`,
      cookieA,
    );
    assert.equal(paymentIntentResponse.status, 200);
    const paymentIntentText = await paymentIntentResponse.text();
    const paymentIntent = JSON.parse(paymentIntentText) as {
      data: {
        id: string;
        status: string;
        service: { id: string };
        invoice: { id: string } | null;
        steps: { gatewayVerified: boolean; invoicePaid: boolean; pppoEReactivated: boolean };
      };
    };
    assert.equal(paymentIntent.data.id, paymentIntentA.id);
    assert.equal(paymentIntent.data.status, "PENDING_GATEWAY");
    assert.equal(paymentIntent.data.service.id, serviceA.id);
    assert.equal(paymentIntent.data.invoice?.id, invoiceA.id);
    assert.deepEqual(paymentIntent.data.steps, {
      gatewayVerified: false,
      invoicePaid: false,
      pppoEReactivated: true,
    });
    assert.ok(!paymentIntentText.includes("raw_webhook_payload"));
    assert.ok(!paymentIntentText.includes("gateway_challenge"));
    assert.ok(!paymentIntentText.includes("idempotency_key"));
    assert.ok(!paymentIntentText.includes(`private-intent-${suffix}`));
    assert.ok(!paymentIntentText.includes(`private-challenge-${suffix}`));
    assert.equal(
      (await scopedGet(`/customer-portal/payment-intents/${paymentIntentA.business_id}`, cookieA))
        .status,
      200,
    );
    assert.equal(
      (await scopedGet(`/customer-portal/payment-intents/${paymentIntentB.id}`, cookieA)).status,
      404,
    );
    assert.equal(
      (await scopedGet(`/customer-portal/payment-intents/${paymentIntentA.id}`, cookieB)).status,
      404,
    );

    for (const [path, cookie] of [
      [`/customer-portal/invoices/${invoiceB.id}`, cookieA],
      [`/customer-portal/payments/${paymentB.id}`, cookieA],
      [`/customer-portal/tickets/${ticketB.id}`, cookieA],
      [`/customer-portal/services/${serviceB.id}`, cookieA],
      [`/customer-portal/invoices/${invoiceA.id}`, cookieB],
      [`/customer-portal/payments/${paymentA.id}`, cookieB],
      [`/customer-portal/tickets/${ticketA.id}`, cookieB],
      [`/customer-portal/services/${serviceA.id}`, cookieB],
    ]) {
      assert.equal((await scopedGet(path, cookie)).status, 404);
    }
    assert.equal(
      (await scopedGet(`/customer-portal/invoices/${invoiceA.id}`, cookieA)).status,
      200,
    );
    assert.equal(
      (await scopedGet(`/customer-portal/payments/${paymentA.id}`, cookieA)).status,
      200,
    );
    assert.equal((await scopedGet(`/customer-portal/tickets/${ticketA.id}`, cookieA)).status, 200);
    assert.equal(
      (await scopedGet(`/customer-portal/services/${serviceA.id}`, cookieA)).status,
      200,
    );

    const tamperedTicket = await fetch(`${baseUrl}/customer-portal/tickets`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: cookieA,
      },
      body: JSON.stringify({
        subject: "Tampered ownership test",
        message: "This request includes an untrusted customer ID.",
        customerId: customerB.id,
      }),
    });
    assert.equal(tamperedTicket.status, 400);

    const createTicketResponse = await fetch(`${baseUrl}/customer-portal/tickets`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: cookieA,
      },
      body: JSON.stringify({
        subject: "Portal-created support request",
        message: "Please contact me about this temporary test request.",
      }),
    });
    assert.equal(createTicketResponse.status, 201);
    const createdTicketPayload = (await createTicketResponse.json()) as {
      data: { id: string; business_id: string };
    };
    const createdTicket = await prisma.ticket.findUniqueOrThrow({
      where: { id: createdTicketPayload.data.id },
      select: { customer_id: true },
    });
    assert.equal(createdTicket.customer_id, customerA.id);

    const tamperedReply = await fetch(`${baseUrl}/customer-portal/tickets/${ticketB.id}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: cookieA,
      },
      body: JSON.stringify({
        message: "Attempted cross-customer reply.",
        customerId: customerB.id,
      }),
    });
    assert.equal(tamperedReply.status, 400);
    const crossCustomerReply = await fetch(
      `${baseUrl}/customer-portal/tickets/${ticketB.id}/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: allowedOrigin,
          cookie: cookieA,
        },
        body: JSON.stringify({ message: "Attempted cross-customer reply." }),
      },
    );
    assert.equal(crossCustomerReply.status, 404);

    const confirmation = await fetch(
      `${baseUrl}/customer-portal/tickets/${ticketA.id}/confirmations`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: allowedOrigin,
          cookie: cookieA,
        },
        body: JSON.stringify({ outcome: "CONFIRMED" }),
      },
    );
    assert.equal(confirmation.status, 200);
    assert.equal(
      (
        await prisma.ticket.findUniqueOrThrow({
          where: { id: ticketA.id },
          select: { status: true },
        })
      ).status,
      "CLOSED",
    );
    const unauthorizedConfirmation = await fetch(
      `${baseUrl}/customer-portal/tickets/${ticketA.id}/confirmations`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: allowedOrigin,
          cookie: cookieB,
        },
        body: JSON.stringify({ outcome: "CONFIRMED" }),
      },
    );
    assert.equal(unauthorizedConfirmation.status, 404);

    const fakePaidChange = await fetch(`${baseUrl}/customer-portal/invoices/${invoiceA.id}/paid`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: cookieA,
      },
      body: JSON.stringify({ status: "PAID", customerId: customerB.id }),
    });
    assert.equal(fakePaidChange.status, 404);
    assert.equal(
      (
        await prisma.invoice.findUniqueOrThrow({
          where: { id: invoiceA.id },
          select: { status: true },
        })
      ).status,
      "DUE",
    );

    const customerAudit = await prisma.auditLog.findMany({
      where: {
        module: { in: ["customer_auth", "customer_portal", "tickets"] },
        actor_name: customerABusinessId,
      },
      select: { actor_id: true, actor_name: true, entity_type: true, new_value: true },
    });
    assert.ok(customerAudit.some((entry) => entry.entity_type === "CUSTOMER_LOGIN_SUCCESS"));
    assert.ok(
      customerAudit.some((entry) => entry.entity_type === "CUSTOMER_SUPPORT_TICKET_CREATED"),
    );
    assert.ok(
      customerAudit.some(
        (entry) => entry.entity_type === "CUSTOMER_TICKET_RESOLUTION_CONFIRMATION",
      ),
    );
    assert.ok(customerAudit.every((entry) => entry.actor_id === null));
    assert.ok(!JSON.stringify(customerAudit).includes(rawTokenA));
    const invitationAudit = await prisma.auditLog.findFirst({
      where: {
        module: "customer_auth",
        entity_type: "CUSTOMER_INVITATION_CREATED",
        entity_id: customerA.id,
        actor_id: employee.id,
      },
      select: { actor_id: true },
    });
    assert.equal(invitationAudit, null);
    const staffMessageAudit = await prisma.auditLog.findFirst({
      where: {
        module: "tickets",
        entity_type: "CUSTOMER_VISIBLE_TICKET_MESSAGE",
        actor_id: employee.id,
      },
      select: { actor_id: true },
    });
    assert.equal(staffMessageAudit?.actor_id, employee.id);

    const disable = await fetch(`${baseUrl}/customer-auth/accounts/${customerA.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: `alphinternet_session=${encodeURIComponent(employeeToken)}`,
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disable.status, 200);
    assert.ok(
      (
        await prisma.customerSession.findUniqueOrThrow({
          where: { id: sessionA.id },
          select: { revoked_at: true },
        })
      ).revoked_at,
    );
    assert.equal((await login(customerAEmail, passwordA)).status, 401);
    assert.equal((await scopedGet("/customer-auth/me", cookieA)).status, 401);

    const enable = await fetch(`${baseUrl}/customer-auth/accounts/${customerA.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: allowedOrigin,
        cookie: `alphinternet_session=${encodeURIComponent(employeeToken)}`,
      },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enable.status, 200);

    const relogin = await login(customerAEmail, passwordA);
    assert.equal(relogin.status, 200);
    const reloginCookie = cookiePair(relogin, "alphinternet_customer_session");
    const reloginToken = rawCookieToken(reloginCookie, "alphinternet_customer_session");
    const reloginSession = await prisma.customerSession.findUniqueOrThrow({
      where: { token_hash: hashSessionToken(reloginToken) },
      select: { id: true },
    });
    customerSessionIds.push(reloginSession.id);
    const logout = await fetch(`${baseUrl}/customer-auth/logout`, {
      method: "POST",
      headers: { origin: allowedOrigin, cookie: reloginCookie },
    });
    assert.equal(logout.status, 204);
    assert.ok(
      (
        await prisma.customerSession.findUniqueOrThrow({
          where: { id: reloginSession.id },
          select: { revoked_at: true },
        })
      ).revoked_at,
    );
    assert.equal((await scopedGet("/customer-auth/me", reloginCookie)).status, 401);

    const expiryLogin = await login(customerAEmail, passwordA);
    assert.equal(expiryLogin.status, 200);
    const expiryCookie = cookiePair(expiryLogin, "alphinternet_customer_session");
    const expiryToken = rawCookieToken(expiryCookie, "alphinternet_customer_session");
    const expirySession = await prisma.customerSession.findUniqueOrThrow({
      where: { token_hash: hashSessionToken(expiryToken) },
      select: { id: true },
    });
    customerSessionIds.push(expirySession.id);
    await prisma.customerSession.update({
      where: { id: expirySession.id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    assert.equal((await scopedGet("/customer-auth/me", expiryCookie)).status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    const allTickets = [ticketA.id, ticketB.id];
    const createdTickets = await prisma.ticket.findMany({
      where: { customer_id: customerA.id, business_id: { startsWith: "TKT-CUST-" } },
      select: { id: true },
    });
    const ticketIds = [...allTickets, ...createdTickets.map(({ id }) => id)];
    await prisma.customerConfirmation.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticketMessage.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticketRemark.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticket.deleteMany({ where: { id: { in: ticketIds } } });
    await prisma.paymentIntent.deleteMany({
      where: { id: { in: [paymentIntentA.id, paymentIntentB.id] } },
    });
    await prisma.paymentAllocation.deleteMany({
      where: {
        OR: [{ invoice_id: { in: [invoiceA.id, invoiceB.id] } }, { payment_id: paymentA.id }],
      },
    });
    await prisma.payment.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.invoiceItem.deleteMany({
      where: { invoice_id: { in: [invoiceA.id, invoiceB.id] } },
    });
    await prisma.invoice.deleteMany({ where: { id: { in: [invoiceA.id, invoiceB.id] } } });
    await prisma.radiusAccountSession.deleteMany({ where: { id: radiusSessionA.id } });
    await prisma.radiusEntitlement.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.onuDevice.deleteMany({ where: { id: onuA.id } });
    await prisma.customerPackage.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.radiusUser.deleteMany({
      where: { id: { in: [radiusUserA.id, radiusUserB.id] } },
    });
    await prisma.customerService.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.subscription.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.customerSession.deleteMany({
      where: {
        OR: [
          { id: { in: customerSessionIds } },
          { account: { customer_id: customerA.id } },
          { account: { customer_id: customerB.id } },
        ],
      },
    });
    await prisma.customerInvitation.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.customerAccount.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.employeeSession.deleteMany({ where: { id: employeeSession.id } });
    await prisma.employeePermission.deleteMany({ where: { employee_id: employee.id } });
    await prisma.employee.delete({ where: { id: employee.id } });
    await prisma.customer.deleteMany({ where: { id: { in: [customerA.id, customerB.id] } } });
    for (const permission of [customerUpdatePermission, ticketUpdatePermission]) {
      if (permission.created) {
        await prisma.permission.delete({ where: { id: permission.id } });
      } else {
        await prisma.permission.update({
          where: { id: permission.id },
          data: { active: permission.active, deletedAt: permission.deletedAt },
        });
      }
    }
    const [
      remainingCustomers,
      remainingAccounts,
      remainingInvitations,
      remainingSessions,
      remainingInvoices,
      remainingTickets,
      remainingServices,
      remainingEmployee,
      remainingAudit,
    ] = await Promise.all([
      prisma.customer.count({
        where: { business_id: { in: [customerABusinessId, customerBBusinessId] } },
      }),
      prisma.customerAccount.count({
        where: { customer_id: { in: [customerA.id, customerB.id] } },
      }),
      prisma.customerInvitation.count({
        where: { customer_id: { in: [customerA.id, customerB.id] } },
      }),
      prisma.customerSession.count({ where: { id: { in: customerSessionIds } } }),
      prisma.invoice.count({ where: { id: { in: [invoiceA.id, invoiceB.id] } } }),
      prisma.ticket.count({ where: { id: { in: ticketIds } } }),
      prisma.customerService.count({ where: { id: { in: [serviceA.id, serviceB.id] } } }),
      prisma.employee.count({ where: { id: employee.id } }),
      prisma.auditLog.count({
        where: {
          module: { in: ["customer_auth", "customer_portal", "tickets"] },
          OR: [
            { actor_id: employee.id },
            { actor_name: { in: [customerABusinessId, customerBBusinessId] } },
          ],
        },
      }),
    ]);
    assert.deepEqual(
      [
        remainingCustomers,
        remainingAccounts,
        remainingInvitations,
        remainingSessions,
        remainingInvoices,
        remainingTickets,
        remainingServices,
        remainingEmployee,
      ],
      Array(8).fill(0),
    );
    assert.ok(
      remainingAudit > 0,
      "customer portal audit history is retained after fixture cleanup",
    );
  }
});
