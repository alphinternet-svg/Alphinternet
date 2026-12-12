import "dotenv/config";

import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import {
  NetworkAlertProblemState,
  NetworkAlertSource,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  Prisma,
} from "@prisma/client";

import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { BkashGatewayAdapter } from "../src/integrations/payments/bkash.adapter.js";
import {
  registerPaymentGatewayAdapter,
  resetPaymentGatewayAdapters,
} from "../src/integrations/payments/gateway-registry.js";
import { createSessionToken, hashSessionToken } from "../src/modules/auth-session.js";
import { runScheduledLifecycleSweep } from "../src/modules/billing-grace.service.js";
import { API_PERMISSION_CATALOG } from "../src/security/authorization.js";
import { OpticalTelemetryService } from "../src/modules/optical-telemetry.service.js";
import type { OpticalPollResult } from "../src/integrations/snmp/optical-poller.types.js";
import { provisioningWorker, runProvisioningTaskBatch } from "../src/modules/provisioning-worker.js";

const suffix = randomUUID();
const marker = `e2e-prelaunch-${suffix}`;
const allowedOrigin = env.AUTH_ALLOWED_ORIGINS[0] ?? "";
const topicArn = "arn:aws:sns:us-east-1:000000000000:e2e-prelaunch";
const bkashKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const ids = {
  employees: new Set<string>(), technicians: new Set<string>(), employeeSessions: new Set<string>(), customers: new Set<string>(),
  services: new Set<string>(), subscriptions: new Set<string>(), invoices: new Set<string>(),
  payments: new Set<string>(), intents: new Set<string>(), tasks: new Set<string>(),
  profiles: new Set<string>(), radiusUsers: new Set<string>(), entitlements: new Set<string>(),
  pools: new Set<string>(), prefixes: new Set<string>(), pops: new Set<string>(),
  olts: new Set<string>(), onus: new Set<string>(), tickets: new Set<string>(),
  incidents: new Set<string>(), mappings: new Set<string>(), policies: new Set<string>(),
  resellers: new Set<string>(), packages: new Set<string>(), fieldJobs: new Set<string>(),
  requests: new Set<string>(), leads: new Set<string>(), taxProfiles: new Set<string>(),
};
const permissionFixtures: Array<{ id: string; created: boolean; active: boolean; deletedAt: Date | null }> = [];
const permissionIdsByName = new Map<string, string>();
let staffCookie = "";
let limitedCookie = "";
let customerCookie = "";
let foreignCustomerCookie = "";
let server: ReturnType<typeof app.listen> | undefined;
let baseUrl = "";
let pollingMock: ReturnType<typeof test.mock.method> | undefined;
let mainServiceId = "";
let mainCustomerId = "";
let mainSubscriptionId = "";
let mainRadiusUserId = "";
let mainUsername = "";
let mainOnuId = "";
let mainOltId = "";
let mainPopId = "";
let taxProfileId = "";
let fiscalYear = "";
let taxPrefix = "";

async function ensurePermission(name: string) {
  const existingId = permissionIdsByName.get(name);
  if (existingId) return existingId;
  const existing = await prisma.permission.findUnique({ where: { name } });
  if (existing) {
    if (!existing.active || existing.deletedAt) {
      await prisma.permission.update({ where: { id: existing.id }, data: { active: true, deletedAt: null } });
    }
    permissionFixtures.push({ id: existing.id, created: false, active: existing.active, deletedAt: existing.deletedAt });
    permissionIdsByName.set(name, existing.id);
    return existing.id;
  }
  const created = await prisma.permission.create({ data: { name, module: name.split(".")[0]!, action: "update" } });
  permissionFixtures.push({ id: created.id, created: true, active: true, deletedAt: null });
  permissionIdsByName.set(name, created.id);
  return created.id;
}

async function employee(permissionNames: string[], label: string) {
  const record = await prisma.employee.create({
    data: {
      business_id: `SMOKE-EMP-${label}-${suffix}`, full_name: `Smoke ${label} ${suffix}`,
      email: `smoke-${label}-${suffix}@example.invalid`, status: "ACTIVE", access_state: "ACTIVE",
    },
    select: { id: true, business_id: true },
  });
  ids.employees.add(record.id);
  const permissionIds = await Promise.all(permissionNames.map(ensurePermission));
  if (permissionIds.length) {
    await prisma.employeePermission.createMany({ data: permissionIds.map((permission_id) => ({ employee_id: record.id, permission_id })) });
  }
  const token = createSessionToken();
  const session = await prisma.employeeSession.create({
    data: { employee_id: record.id, token_hash: hashSessionToken(token), expires_at: new Date(Date.now() + 3600000), ip_address: "127.0.0.1", user_agent: marker },
    select: { id: true },
  });
  ids.employeeSessions.add(session.id);
  return { ...record, cookie: `alphinternet_session=${encodeURIComponent(token)}` };
}

async function customerSession(customerId: string, label: string) {
  const account = await prisma.customerAccount.create({
    data: { customer_id: customerId, email: `${label}-${suffix}@example.invalid`, password_hash: "smoke-password-hash", email_verified_at: new Date() },
    select: { id: true },
  });
  const token = createSessionToken();
  const session = await prisma.customerSession.create({
    data: { account_id: account.id, token_hash: hashSessionToken(token), expires_at: new Date(Date.now() + 3600000), ip_address: "127.0.0.1", user_agent: marker },
    select: { id: true },
  });
  return `alphinternet_customer_session=${encodeURIComponent(token)}`;
}

async function request(path: string, options: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string>; accept?: string } = {}) {
  const headers: Record<string, string> = { "user-agent": marker, ...options.headers };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.accept) headers.accept = options.accept;
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET", headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(30000),
  });
  return response;
}

async function json(path: string, options: Parameters<typeof request>[1] = {}, expected = 200) {
  const response = await request(path, options);
  const text = await response.text();
  assert.equal(response.status, expected, `${options.method ?? "GET"} ${path}: ${text.slice(0, 1200)}`);
  return JSON.parse(text) as any;
}

async function post(path: string, body: unknown, cookie = staffCookie, expected = 200) {
  return json(path, { method: "POST", cookie, body, headers: { origin: allowedOrigin } }, expected);
}

async function createForeignCustomer() {
  const record = await prisma.customer.create({ data: { business_id: `SMOKE-FOREIGN-${suffix}`, type: "HOME", name: `Foreign smoke customer ${suffix}` }, select: { id: true } });
  ids.customers.add(record.id);
  const service = await prisma.customerService.create({ data: { customer_id: record.id, service_type: "INTERNET", status: "ACTIVE" }, select: { id: true } });
  ids.services.add(service.id);
  const subscription = await prisma.subscription.create({ data: { customer_id: record.id, package_name: "Foreign Smoke Package", billing_cycle: "MONTHLY", status: "ACTIVE" }, select: { id: true } });
  ids.subscriptions.add(subscription.id);
  await prisma.customerService.update({ where: { id: service.id }, data: { subscription_id: subscription.id } });
  foreignCustomerCookie = await customerSession(record.id, "foreign");
  return { ...record, subscriptionId: subscription.id };
}

async function createInvoice(customerId: string, subscriptionId: string, amount: number, description: string) {
  const payload = await post("/api/v1/billing/invoices", {
    customerId, subscriptionId, taxProfileId, taxPricingMode: "TAX_EXCLUSIVE", period: "2026-11",
    amount, adjustment: 0, dueDate: "2099-12-31T00:00:00.000Z", description,
  }, staffCookie, 201);
  ids.invoices.add(payload.data.id);
  return payload.data;
}

function radiusRows(username: string) {
  return prisma.$queryRaw<Array<Record<string, any>>>(Prisma.sql`
    SELECT p.authorized, p.pool_name AS "poolName", p.rate_limit AS "rateLimit", p.session_timeout AS "sessionTimeout",
      c.attribute AS "checkAttribute", c.value AS "checkValue", r.attribute AS "replyAttribute", r.value AS "replyValue"
    FROM radius_aaa_policy p
    JOIN radcheck c ON c.username = p.username
    LEFT JOIN radreply r ON r.username = p.username
    LEFT JOIN radusergroup g ON g.username = p.username
    WHERE p.username = ${username}
  `);
}

async function assertAuthorizedRadius(expectedPassword: string) {
  const rows = await radiusRows(mainUsername);
  assert.ok(rows.length > 0, "FreeRADIUS policy/check/reply rows should exist");
  assert.ok(rows.every((row) => row.authorized === true));
  assert.ok(rows.every((row) => row.checkAttribute === "Crypt-Password" && row.checkValue === expectedPassword));
  const replies = new Map(rows.map((row) => [row.replyAttribute, row.replyValue]));
  assert.match(String(replies.get("Framed-IPv6-Prefix")), /^2001:db8:/);
  assert.match(String(replies.get("Delegated-IPv6-Prefix")), /^2001:db8:/);
  assert.ok(replies.get("Pool-Name"));
  assert.match(String(replies.get("Mikrotik-Rate-Limit")), /100M/);
  assert.ok(Number(replies.get("Session-Timeout")) > 0);
}

function snsWebhook(checkout: { gatewayPaymentId: string; businessId: string }, amount: string) {
  const envelope: Record<string, string> = {
    Type: "Notification", MessageId: randomUUID(), TopicArn: topicArn, Timestamp: new Date().toISOString(),
    SignatureVersion: "1", SigningCertURL: "https://sns.us-east-1.amazonaws.com/e2e-prelaunch.pem",
    Message: JSON.stringify({ paymentId: checkout.gatewayPaymentId, merchantInvoiceNumber: checkout.businessId,
      trxID: `SMOKE-TRX-${suffix}`, transactionStatus: "Completed", amount, currency: "BDT" }),
  };
  const canonical = ["Message", "MessageId", "Subject", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
    .filter((field) => envelope[field] !== undefined).map((field) => `${field}\n${envelope[field]}\n`).join("");
  envelope.Signature = createSign("RSA-SHA1").update(canonical).sign(bkashKeys.privateKey, "base64");
  return { init: { method: "POST", headers: { "content-type": "application/json", "x-amz-sns-message-type": "Notification" }, body: JSON.stringify(envelope) } };
}

test("pre-launch end-to-end smoke", async (t) => {
  await prisma.$connect();
  assert.equal(env.BILLING_DATA_SOURCE, "database");
  assert.ok(allowedOrigin, "AUTH_ALLOWED_ORIGINS must contain a test origin");
  try {
    const admin = await employee(API_PERMISSION_CATALOG as unknown as string[], "admin");
    staffCookie = admin.cookie;
    const limited = await employee(["customers.read", "employees.read", "employees.update", "tickets.read", "field_jobs.create", "field_jobs.assign", "radius.update"], "limited");
    limitedCookie = limited.cookie;

    const pop = await prisma.pop.create({ data: { business_id: `SMOKE-POP-${suffix}`, name: `Smoke POP ${suffix}`, area: "Test Area" }, select: { id: true } });
    ids.pops.add(pop.id); mainPopId = pop.id;
    const technician = await prisma.technician.create({ data: { name: `Smoke Technician ${suffix}`, skill: "FTTH", status: "ACTIVE" }, select: { id: true } });
    ids.technicians.add(technician.id);

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    baseUrl = `http://127.0.0.1:${address.port}`;

    await t.test("1 connection, IPAM, RADIUS, FTTH and scoped provisioning", async () => {
      const created = await post("/api/v1/connection-requests/", {
        name: `Smoke Subscriber ${suffix}`, mobile: `+88017${randomUUID().replaceAll("-", "").replace(/[a-f]/gi, "7").slice(0, 9)}`,
        email: `lead-${suffix}@example.invalid`, customerType: "HOME", area: "Test Area",
        address: "1 Smoke Road", packageName: "Smoke Fiber 100 Mbps", preferredInstallationAt: new Date(Date.now() + 86400000).toISOString(),
      }, "", 201);
      ids.requests.add(created.id ?? created.data.id);
      const requestId = created.id ?? created.data.id;
      const preferredInstallationAt = new Date(Date.now() + 86400000).toISOString();
      for (const workflowStatus of ["UNDER_REVIEW", "APPROVED", "SCHEDULED", "INSTALLING", "COMPLETED"]) {
        const changed = await json(`/api/v1/connection-requests/${requestId}`, {
          method: "PATCH", cookie: staffCookie, headers: { origin: allowedOrigin },
          body: { workflowStatus, assignedPopId: pop.id, assignedTechnicianId: technician.id, preferredInstallationAt },
        });
        assert.equal(changed.workflowStatus ?? changed.workflow_status ?? changed.data.workflowStatus ?? changed.data.workflow_status, workflowStatus);
      }
      const connection = await prisma.connectionRequest.findUniqueOrThrow({ where: { id: requestId }, include: { lead: true, customer_service: true } });
      ids.leads.add(connection.lead.id);
      assert.equal(connection.lead.status, "WON");
      assert.equal(connection.workflow_status, "COMPLETED");
      mainCustomerId = connection.lead.customer_id!;
      mainServiceId = connection.customer_service_id!;
      assert.ok(mainCustomerId && mainServiceId);
      ids.customers.add(mainCustomerId); ids.services.add(mainServiceId);
      mainSubscriptionId = (await prisma.subscription.create({ data: {
        customer_id: mainCustomerId, package_name: "Smoke Fiber 100 Mbps", billing_cycle: "MONTHLY", status: "ACTIVE",
        start_date: new Date(), expire_date: new Date(Date.now() + 30 * 86400000), grace_period_days: 3,
      }, select: { id: true } })).id;
      ids.subscriptions.add(mainSubscriptionId);
      await prisma.customerService.update({ where: { id: mainServiceId }, data: { subscription_id: mainSubscriptionId, status: "ACTIVE", package_name: "Smoke Fiber 100 Mbps" } });
      customerCookie = await customerSession(mainCustomerId, "main");

      const pool = await post("/api/v1/ipam/pools", { name: `smoke-ipv4-${suffix.replaceAll("-", "")}`, family: "IPV4", cidr: "198.51.100.0/28", description: marker }, staffCookie, 201);
      ids.pools.add(pool.data.id);
      const allocation = await post(`/api/v1/ipam/pools/${pool.data.id}/allocate`, { customerId: mainCustomerId, customerServiceId: mainServiceId, address: "198.51.100.10", reason: marker }, staffCookie, 201);
      assert.equal(allocation.data.address, "198.51.100.10");
      assert.equal((await prisma.ipAddress.findUniqueOrThrow({ where: { id: allocation.data.id } })).customer_service_id, mainServiceId);

      const root = await post("/api/v1/ipam/prefixes", { cidr: "2001:db8::/32", family: "IPV6", role: "ROOT_RIR_BLOCK", notes: marker }, staffCookie, 201);
      ids.prefixes.add(root.data.id);
      const dynamic = await post("/api/v1/ipam/prefixes", { parentPrefixId: root.data.id, cidr: "2001:db8:1::/48", family: "IPV6", role: "DYNAMIC_POOL", notes: marker }, staffCookie, 201);
      ids.prefixes.add(dynamic.data.id);

      const radiusProfile = await post("/api/v1/radius/profiles", { businessId: `SMOKE-RPROFILE-${suffix}`, name: `Smoke RADIUS ${suffix}`, bandwidthProfile: "100M/100M", sessionTimeout: 3600, status: "ACTIVE" }, staffCookie, 201);
      ids.profiles.add(radiusProfile.id);
      mainUsername = `smoke-${suffix}`;
      const password = `Smoke-Password-${suffix}`;
      const radiusUser = await post("/api/v1/radius/users", { businessId: `SMOKE-RUSER-${suffix}`, customerId: mainCustomerId, username: mainUsername, password, radiusProfileId: radiusProfile.id, status: "ACTIVE" }, staffCookie, 201);
      ids.radiusUsers.add(radiusUser.id); mainRadiusUserId = radiusUser.id;
      const entitlement = await post("/api/v1/radius/entitlements", { businessId: `SMOKE-ENT-${suffix}`, customerId: mainCustomerId, customerServiceId: mainServiceId, subscriptionId: mainSubscriptionId, radiusUserId: radiusUser.id, radiusProfileId: radiusProfile.id, state: "ACTIVE" }, staffCookie, 201);
      ids.entitlements.add(entitlement.id);
      const delegated = await post(`/api/v1/ipam/prefixes/${dynamic.data.id}/delegate`, { targetPrefixLength: 64, customerId: mainCustomerId, customerServiceId: mainServiceId, role: "PD_DELEGATION", notes: marker }, staffCookie, 201);
      ids.prefixes.add(delegated.data.id);
      const updatedEntitlement = await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: entitlement.id } });
      assert.equal(updatedEntitlement.prefix_allocation_id, delegated.data.id);
      assert.equal(updatedEntitlement.delegated_ipv6_prefix, delegated.data.cidr);
      assert.ok(updatedEntitlement.radius_pool_name);

      const olt = await post("/api/v1/ftth/olts", { name: `Smoke OLT ${suffix}`, popId: pop.id, managementIp: "192.0.2.55", snmpCommunity: "smoke", driverMode: "dry-run", vendor: "HUAWEI", portCount: 0 }, staffCookie, 201);
      ids.olts.add(olt.data.id); mainOltId = olt.data.id;
      assert.equal(olt.data.driver_mode ?? olt.data.driverMode, "dry-run");
      const pon = await post("/api/v1/ftth/pon-ports", { oltId: olt.data.id, name: "PON 1", portIndex: 1, snmpIfIndex: 101 }, staffCookie, 201);
      const onu = await post("/api/v1/ftth/onus", { serialNumber: `SMOKE-${suffix}`, vendor: "HUAWEI", notes: marker }, staffCookie, 201);
      ids.onus.add(onu.data.id); mainOnuId = onu.data.id;
      await post(`/api/v1/ftth/onus/${onu.data.id}/assign`, { customerId: mainCustomerId, customerServiceId: mainServiceId, oltId: olt.data.id, ponPortId: pon.data.id, ponBoard: 1, onuIndex: 1, snmpIfIndex: 1001, lineProfile: "SMOKE-LINE", serviceProfile: "SMOKE-SERVICE", vlanId: 100, reason: marker }, staffCookie, 200);
      const activation = await post("/api/v1/provisioning/activate", { customerServiceId: mainServiceId, subscriptionId: mainSubscriptionId, radiusProfileId: radiusProfile.id, username: mainUsername, idempotencyKey: `smoke-activate-${suffix}` }, staffCookie, 200);
      ids.tasks.add(activation.data.task.id);
      const taskIds = await prisma.provisioningTask.findMany({ where: { customer_service_id: mainServiceId }, select: { id: true } });
      taskIds.forEach((task) => ids.tasks.add(task.id));
      const batch = await runProvisioningTaskBatch({ taskIds: taskIds.map((task) => task.id) });
      assert.deepEqual(batch.failed, []);
      const provisioned = await prisma.onuDevice.findUniqueOrThrow({ where: { id: onu.data.id } });
      assert.equal(provisioned.provisioning_state, "PROVISIONED");
      assert.equal(provisioned.status, "PROVISIONED");
      const passwordHash = (await prisma.radiusUser.findUniqueOrThrow({ where: { id: radiusUser.id } })).password_hash;
      assert.ok(passwordHash);
      await assertAuthorizedRadius(passwordHash);
      const groups = await prisma.$queryRaw<Array<{ username: string; groupname: string; priority: number }>>(Prisma.sql`SELECT username, groupname, priority FROM radusergroup WHERE username = ${mainUsername}`);
      assert.equal(groups[0]?.groupname, radiusProfile.name);
      assert.equal(groups[0]?.priority, 1);
      assert.equal(await prisma.ipAddress.count({ where: { pool_id: pool.data.id, customer_service_id: mainServiceId, address: "198.51.100.10" } }), 1);
    });

    await t.test("2 Mushak payment, grace suspension and reactivation", async () => {
      taxProfileId = (await prisma.taxProfile.create({ data: {
        business_id: `SMOKE-TAX-${suffix}`, name: `Smoke Mushak ${suffix}`, legal_name: "Smoke Telecom Limited",
        registered_address: "1 Test Avenue, Dhaka 1000, Bangladesh", bin_number: `009988776655${suffix.replaceAll("-", "").slice(0, 4)}`,
        vat_rate: "15", sd_rate: "5", levy_rate: "2", vat_on_sd: true, invoice_prefix: `SM${suffix.replaceAll("-", "").slice(0, 12).toUpperCase()}`, active: true,
      }, select: { id: true, invoice_prefix: true } })).id;
      ids.taxProfiles.add(taxProfileId);
      const profile = await prisma.taxProfile.findUniqueOrThrow({ where: { id: taxProfileId } });
      taxPrefix = profile.invoice_prefix;
      const invoice = await createInvoice(mainCustomerId, mainSubscriptionId, 1000, "November fiber service");
      fiscalYear = invoice.fiscalYear;
      assert.equal(invoice.taxInvoiceNumber, `${taxPrefix}-${fiscalYear}-000001`);
      assert.equal(invoice.total, 1227.5);
      assert.equal(invoice.dueAmount, 1227.5);
      const expiry = new Date(Date.now() - 86400000);
      await prisma.subscription.update({ where: { id: mainSubscriptionId }, data: { expire_date: expiry, original_expire_date: expiry } });
      await prisma.customerService.update({ where: { id: mainServiceId }, data: { original_expiry_at: expiry, effective_cutoff_at: null } });
      const graceReference = new Date(expiry.getTime() + 86400000);
      const grace = await runScheduledLifecycleSweep(graceReference, [mainServiceId]);
      assert.deepEqual(grace.graceEntered, [mainServiceId]);
      assert.equal((await prisma.customerService.findUniqueOrThrow({ where: { id: mainServiceId } })).status, "GRACE_PERIOD");
      const cutoff = (await prisma.customerService.findUniqueOrThrow({ where: { id: mainServiceId } })).effective_cutoff_at!;
      const suspended = await runScheduledLifecycleSweep(new Date(cutoff.getTime() + 1000), [mainServiceId]);
      assert.deepEqual(suspended.suspended, [mainServiceId]);
      assert.equal((await prisma.customerService.findUniqueOrThrow({ where: { id: mainServiceId } })).status, "SUSPENDED");
      const rejected = await radiusRows(mainUsername);
      assert.ok(rejected.some((row) => row.checkAttribute === "Auth-Type" && row.checkValue === "Reject"));

      resetPaymentGatewayAdapters();
      registerPaymentGatewayAdapter(new BkashGatewayAdapter({ mode: "mock", snsTopicArn: topicArn, snsPublicKey: bkashKeys.publicKey }));
      const checkout = await json("/api/v1/payments/checkout/initiate", { method: "POST", cookie: customerCookie, headers: { origin: allowedOrigin, "Idempotency-Key": `smoke-checkout-${suffix}` }, body: { provider: "BKASH", invoiceId: invoice.id, customerServiceId: mainServiceId } }, 201);
      ids.intents.add(checkout.data.id);
      assert.equal(checkout.data.amount, "1227.50");
      pollingMock = test.mock.method(provisioningWorker, "triggerImmediatePoll", async () => undefined);
      try {
        const webhook = snsWebhook(checkout.data, "1227.50");
        const first = await fetch(`${baseUrl}/api/v1/webhooks/payments/bkash`, webhook.init);
        const firstBody = await first.json() as any;
        assert.equal(first.status, 200, JSON.stringify(firstBody));
        assert.equal(firstBody.duplicate, false);
        const replay = await fetch(`${baseUrl}/api/v1/webhooks/payments/bkash`, webhook.init);
        const replayBody = await replay.json() as any;
        assert.equal(replay.status, 200, JSON.stringify(replayBody));
        assert.equal(replayBody.duplicate, true);
      } finally {
        pollingMock.mock.restore(); pollingMock = undefined;
      }
      const paid = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(paid.status, "PAID");
      assert.equal(await prisma.payment.count({ where: { invoice_id: invoice.id } }), 1);
      assert.equal(await prisma.paymentAllocation.count({ where: { invoice_id: invoice.id } }), 1);
      assert.equal((await prisma.customerService.findUniqueOrThrow({ where: { id: mainServiceId } })).status, "ACTIVE");
      assert.equal((await prisma.radiusUser.findUniqueOrThrow({ where: { id: mainRadiusUserId } })).status, "ACTIVE");
      const reactivationTasks = await prisma.provisioningTask.findMany({ where: { customer_service_id: mainServiceId, action: "REACTIVATE_PPPOE_USER", status: "PENDING" }, select: { id: true } });
      assert.equal(reactivationTasks.length, 1);
      reactivationTasks.forEach((task) => ids.tasks.add(task.id));
      const reactivationBatch = await runProvisioningTaskBatch({ taskIds: reactivationTasks.map((task) => task.id) });
      assert.deepEqual(reactivationBatch.failed, []);
      await assertAuthorizedRadius((await prisma.radiusUser.findUniqueOrThrow({ where: { id: mainRadiusUserId } })).password_hash!);
      const pdf = await request(`/api/v1/billing/invoices/${invoice.id}/pdf`, { cookie: staffCookie, headers: { origin: allowedOrigin }, accept: "application/pdf" });
      assert.equal(pdf.status, 200);
      assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    });

    await t.test("3 tax immutability, credit continuity and gapless numbering", async () => {
      const first = await prisma.invoice.findFirstOrThrow({ where: { tax_profile_id: taxProfileId }, orderBy: { createdAt: "asc" } });
      const patch = await json(`/api/v1/billing/invoices/${first.id}`, { method: "PATCH", cookie: staffCookie, headers: { origin: allowedOrigin }, body: { amount: 999 } }, 409);
      assert.equal(patch.error, "issued_tax_invoice_immutable");
      const creditNumbers: string[] = [];
      for (const adjustmentAmount of [10, 20]) {
        const credit = await post(`/api/v1/billing/invoices/${first.id}/credit-note`, { reason: `Approved smoke service credit ${adjustmentAmount}`, adjustmentAmount }, staffCookie, 201);
        creditNumbers.push(credit.data.creditNoteNumber);
      }
      assert.deepEqual(creditNumbers, [
        `CN-${taxPrefix}-${fiscalYear}-000001`,
        `CN-${taxPrefix}-${fiscalYear}-000002`,
      ]);
      const credit = await prisma.creditNote.findFirstOrThrow({ where: { invoice_id: first.id }, orderBy: { created_at: "asc" } });
      await assert.rejects(prisma.creditNote.update({ where: { id: credit.id }, data: { reason: "mutated" } }), /immutable/i);
      await assert.rejects(prisma.creditNote.delete({ where: { id: credit.id } }), /immutable/i);
      const item = await prisma.invoiceItem.findFirstOrThrow({ where: { invoice_id: first.id } });
      await assert.rejects(prisma.invoiceItem.update({ where: { id: item.id }, data: { amount: "1" } }), /immutable/i);
      const foreign = await createForeignCustomer();
      const second = await createInvoice(foreign.id, foreign.subscriptionId, 500, "Second issued smoke invoice");
      assert.equal(second.taxInvoiceNumber, `${taxPrefix}-${fiscalYear}-000002`);
      const third = await createInvoice(mainCustomerId, mainSubscriptionId, 300, "Gapless follow-up invoice");
      assert.equal(third.taxInvoiceNumber, `${taxPrefix}-${fiscalYear}-000003`);
      assert.equal((await prisma.invoice.count({ where: { tax_profile_id: taxProfileId } })), 3);
    });

    await t.test("4 reseller wallet routes and idempotency", async () => {
      const profile = await prisma.customer.create({ data: { business_id: `SMOKE-RESELLER-PROFILE-${suffix}`, name: "Smoke Reseller Profile", type: "RESELLER" }, select: { id: true } });
      ids.customers.add(profile.id);
      const parent = await prisma.reseller.create({ data: { business_id: `SMOKE-RESELLER-${suffix}`, name: "Smoke Parent Reseller", code: `SP-${suffix}`, tier: "MASTER_DISTRIBUTOR", customer_id: profile.id, credit_limit: 0 }, select: { id: true } });
      ids.resellers.add(parent.id);
      const child = await prisma.reseller.create({ data: { business_id: `SMOKE-CHILD-${suffix}`, name: "Smoke Child Reseller", code: `SC-${suffix}`, tier: "ZONAL_RESELLER", parent_reseller_id: parent.id, credit_limit: 0 }, select: { id: true } });
      ids.resellers.add(child.id);
      const subClient = await prisma.customer.create({ data: { business_id: `SMOKE-SUBCLIENT-${suffix}`, name: "Smoke Sub-client", type: "HOME", parent_client_id: profile.id, reseller_id: parent.id }, select: { id: true } });
      ids.customers.add(subClient.id);
      const service = await prisma.customerService.create({ data: { customer_id: subClient.id, reseller_id: parent.id, service_type: "INTERNET", status: "SUSPENDED" }, select: { id: true } });
      ids.services.add(service.id);
      const pkg = await prisma.websitePackage.create({ data: { business_id: `SMOKE-PACKAGE-${suffix}`, name: `Smoke Reseller Package ${suffix}`, features: [], active: true }, select: { id: true } });
      ids.packages.add(pkg.id);
      await prisma.resellerPackageRate.create({ data: { reseller_id: parent.id, package_id: pkg.id, wholesale_price: 50, retail_price: 70 } });
      const topupBody = { amount: 250, idempotencyKey: `smoke-topup-${suffix}`, referenceType: "ADMIN_ADJUSTMENT", referenceId: suffix, notes: marker };
      const topup = await post(`/api/v1/resellers/${parent.id}/wallet/topups`, topupBody, staffCookie, 201);
      assert.equal(topup.data.alreadyProcessed, false);
      const duplicateTopup = await post(`/api/v1/resellers/${parent.id}/wallet/topups`, topupBody, staffCookie, 200);
      assert.equal(duplicateTopup.data.alreadyProcessed, true);
      const transferBody = { toResellerId: child.id, amount: 50, idempotencyKey: `smoke-transfer-${suffix}` };
      await post(`/api/v1/resellers/${parent.id}/transfers`, transferBody, staffCookie, 201);
      const duplicateTransfer = await post(`/api/v1/resellers/${parent.id}/transfers`, transferBody, staffCookie, 200);
      assert.equal(duplicateTransfer.data.alreadyProcessed, true);
      const balance = async (resellerId: string) => (await prisma.resellerWallet.findUniqueOrThrow({ where: { reseller_id: resellerId } })).available_balance.toFixed(2);
      assert.equal(await balance(parent.id), "200.00"); assert.equal(await balance(child.id), "50.00");
      const insufficient = await post(`/api/v1/resellers/${parent.id}/transfers`, { toResellerId: child.id, amount: 500, idempotencyKey: `smoke-insufficient-${suffix}` }, staffCookie, 409);
      assert.equal(insufficient.error, "insufficient_funds");
      const renewBody = { packageId: pkg.id, durationDays: 30, idempotencyKey: `smoke-renew-${suffix}` };
      const renewal = await post(`/api/v1/resellers/${parent.id}/sub-clients/${subClient.id}/services/${service.id}/renew`, renewBody, staffCookie, 201);
      assert.equal(renewal.data.alreadyProcessed, false);
      if (renewal.data.provisioningTaskId) ids.tasks.add(renewal.data.provisioningTaskId);
      const duplicateRenewal = await post(`/api/v1/resellers/${parent.id}/sub-clients/${subClient.id}/services/${service.id}/renew`, renewBody, staffCookie, 200);
      assert.equal(duplicateRenewal.data.alreadyProcessed, true);
      assert.equal(await balance(parent.id), "150.00");
      for (const key of [topupBody.idempotencyKey, `${transferBody.idempotencyKey}:debit`, `${transferBody.idempotencyKey}:credit`, `subservice:${service.id}:${renewBody.idempotencyKey}`]) {
        assert.equal(await prisma.resellerWalletTransaction.count({ where: { idempotency_key: key } }), 1);
      }
      assert.equal((await prisma.customerService.findUniqueOrThrow({ where: { id: service.id } })).status, "ACTIVE");
    });

    await t.test("5 optical tickets and authenticated Zabbix correlation", async () => {
      for (const priority of ["HIGH", "CRITICAL"] as const) {
        const policy = await prisma.slaPolicy.create({ data: { name: `Smoke SLA ${priority} ${suffix}`, priority, response_time: "15m", resolution_time: "2h", active: true }, select: { id: true } });
        ids.policies.add(policy.id);
      }
      const onu = await prisma.onuDevice.findUniqueOrThrow({ where: { id: mainOnuId } });
      const pon = await prisma.ponPort.findUniqueOrThrow({ where: { id: onu.pon_port_id! } });
      const target = { oltId: mainOltId, onuId: mainOnuId, vendor: onu.vendor, ipAddress: "192.0.2.55", snmpCommunity: "smoke", serialNumber: onu.serial_number, ponBoard: 1, ponPortIndex: pon.port_index, ponIfIndex: pon.snmp_if_index, onuIndex: onu.onu_index, onuIfIndex: onu.snmp_if_index };
      const telemetry = new OpticalTelemetryService({ poll: async () => [] }, "mock");
      let minute = 0;
      const sample = (overrides: Partial<OpticalPollResult>): OpticalPollResult => ({ target, reachable: true, rxPowerDbm: -25, txPowerDbm: 2.5, oltRxPowerDbm: -28, temperatureC: 40, voltageV: 3.3, los: false, dyingGasp: false, polledAt: new Date(Date.UTC(2026, 10, 29, 0, minute++)), ...overrides });
      assert.equal((await telemetry.persistReadings([sample({ rxPowerDbm: -28.5 })])).alertsCreated, 1);
      assert.equal((await telemetry.persistReadings([sample({ rxPowerDbm: -33.2, los: false })])).alertsCreated, 1);
      assert.equal((await telemetry.persistReadings([sample({ rxPowerDbm: -33.2, los: true, dyingGasp: true })])).alertsCreated, 1);
      const alerts = await prisma.networkAlertEvent.findMany({ where: { onu_id: mainOnuId, source: NetworkAlertSource.SNMP_OPTICAL, problem_state: NetworkAlertProblemState.PROBLEM }, include: { ticket: true } });
      assert.equal(alerts.length, 3);
      alerts.forEach((alert) => { assert.ok(alert.ticket); ids.tickets.add(alert.ticket.id); });
      assert.ok(alerts.some((alert) => alert.trigger_key === "optical_rx_attenuation" && alert.ticket?.priority === "HIGH"));
      assert.ok(alerts.some((alert) => alert.trigger_key === "optical_los" && alert.ticket?.priority === "CRITICAL"));
      assert.ok(alerts.some((alert) => alert.trigger_key === "optical_dying_gasp" && alert.ticket?.issue_type === "POWER_ISSUE"));
      assert.ok((await telemetry.persistReadings([sample({ rxPowerDbm: -25 })])).recoveries > 0);
      for (const alert of alerts) assert.notEqual((await prisma.ticket.findUniqueOrThrow({ where: { id: alert.ticket_id! } })).status, "CLOSED");

      const mapping = await prisma.zabbixHostMapping.create({ data: { zabbix_host_id: `smoke-host-${suffix}`, zabbix_host_name: "Smoke OLT", pop_id: mainPopId, device_type: "OLT" }, select: { id: true } });
      ids.mappings.add(mapping.id);
      const child = await prisma.ticket.create({ data: { business_id: `SMOKE-CHILD-TICKET-${suffix}`, customer_id: mainCustomerId, customer_name: "Smoke Subscriber", type: "HOME", category: "NETWORK", issue_type: "INTERNET_DOWN", issue: "Customer unavailable", priority: "HIGH", status: "OPEN", assignments: { create: { pop_id: mainPopId, status: "ACTIVE", reason: marker } } }, select: { id: true } });
      ids.tickets.add(child.id);
      const zabbix = (eventId: string, eventValue = "1") => ({ event_id: eventId, event_value: eventValue, severity: "DISASTER", host_id: mapping.zabbix_host_id, host_name: "Smoke OLT", host_ip: "192.0.2.55", trigger_key: "net.olt.unreachable", trigger_name: "OLT unreachable" });
      const sendZabbix = async (payload: unknown, secret = env.ZABBIX_WEBHOOK_SECRET) => {
        const response = await fetch(`${baseUrl}/api/v1/webhooks/zabbix`, { method: "POST", headers: { "content-type": "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(payload) });
        return { status: response.status, body: await response.json() as any };
      };
      assert.equal((await sendZabbix(zabbix("unauthorized"), "")).status, 401);
      const disaster = await sendZabbix(zabbix(suffix));
      assert.equal(disaster.status, 200, JSON.stringify(disaster.body));
      assert.equal(disaster.body.duplicate, false);
      ids.incidents.add(disaster.body.incidentId); ids.tickets.add(disaster.body.ticketId);
      assert.ok(disaster.body.linkedCustomerTickets >= 1);
      assert.equal((await prisma.ticket.findUniqueOrThrow({ where: { id: child.id } })).master_ticket_id, disaster.body.ticketId);
      const resolution = await sendZabbix(zabbix(suffix, "0"));
      assert.equal(resolution.status, 200, JSON.stringify(resolution.body));
      assert.equal((await prisma.incident.findUniqueOrThrow({ where: { id: disaster.body.incidentId } })).status, "RESOLVED_PENDING_VERIFICATION");
      assert.equal((await prisma.ticket.findUniqueOrThrow({ where: { id: child.id } })).status, "OPEN");
      assert.equal((await prisma.ticket.findUniqueOrThrow({ where: { id: disaster.body.ticketId } })).status, "OPEN");
    });

    await t.test("6 RBAC, portal isolation and protected workflow boundaries", async () => {
      assert.equal((await request("/api/v1/customers", { headers: { origin: allowedOrigin } })).status, 401);
      assert.equal((await request("/api/v1/resellers", { cookie: limitedCookie, headers: { origin: allowedOrigin } })).status, 403);
      assert.equal((await request("/api/v1/customer-portal", { headers: { origin: allowedOrigin } })).status, 401);
      const foreign = await prisma.customer.findFirstOrThrow({ where: { business_id: `SMOKE-FOREIGN-${suffix}` } });
      const foreignInvoice = await prisma.invoice.findFirstOrThrow({ where: { customer_id: foreign.id } });
      assert.equal((await request(`/api/v1/customer-portal/invoices/${foreignInvoice.id}`, { cookie: customerCookie, headers: { origin: allowedOrigin } })).status, 404);
      assert.equal((await request(`/api/v1/billing/invoices/${foreignInvoice.id}/pdf`, { cookie: customerCookie, headers: { origin: allowedOrigin }, accept: "application/pdf" })).status, 404);
      const ownIntent = await prisma.paymentIntent.findFirstOrThrow({ where: { customer_id: mainCustomerId } });
      assert.equal((await request(`/api/v1/customer-portal/payment-intents/${ownIntent.id}`, { cookie: customerCookie, headers: { origin: allowedOrigin } })).status, 200);
      const foreignIntent = await prisma.paymentIntent.create({ data: { business_id: `SMOKE-FOREIGN-INTENT-${suffix}`, customer_id: foreign.id, customer_service_id: (await prisma.customerService.findFirstOrThrow({ where: { customer_id: foreign.id } })).id, invoice_id: foreignInvoice.id, provider: PaymentGatewayProvider.BKASH, amount: "500", idempotency_key: `smoke-foreign-intent-${suffix}`, status: PaymentIntentStatus.INITIATED }, select: { id: true } });
      ids.intents.add(foreignIntent.id);
      assert.equal((await request(`/api/v1/customer-portal/payment-intents/${foreignIntent.id}`, { cookie: customerCookie, headers: { origin: allowedOrigin } })).status, 404);
      const crossCheckout = await json("/api/v1/payments/checkout/initiate", { method: "POST", cookie: customerCookie, headers: { origin: allowedOrigin, "Idempotency-Key": `smoke-cross-checkout-${suffix}` }, body: { provider: "BKASH", invoiceId: foreignInvoice.id, customerServiceId: mainServiceId } }, 403);
      assert.equal(crossCheckout.error, "invoice_customer_mismatch");

      const adminRecord = await prisma.employee.findFirstOrThrow({ where: { business_id: `SMOKE-EMP-admin-${suffix}` } });
      const protectedPatch = await request(`/api/v1/employees/${adminRecord.id}`, { method: "PATCH", cookie: staffCookie, headers: { origin: allowedOrigin }, body: { status: "TERMINATED" } });
      assert.equal(protectedPatch.status, 400);
      assert.equal((await prisma.employee.findUniqueOrThrow({ where: { id: adminRecord.id } })).status, "ACTIVE");
      const crossEntitlement = await post("/api/v1/radius/entitlements", { businessId: `SMOKE-CROSS-ENT-${suffix}`, customerId: foreign.id, customerServiceId: mainServiceId, subscriptionId: mainSubscriptionId, radiusUserId: mainRadiusUserId, state: "ACTIVE" }, staffCookie, 400);
      assert.equal(crossEntitlement.message, "Customer service does not belong to this customer.");

      const ticket = await prisma.ticket.create({ data: { business_id: `SMOKE-FIELD-TICKET-${suffix}`, customer_id: mainCustomerId, customer_name: "Smoke Subscriber", type: "HOME", category: "NETWORK", issue_type: "PHYSICAL_LINE", issue: "Unassigned physical smoke ticket", priority: "MEDIUM", status: "OPEN" }, select: { id: true } });
      ids.tickets.add(ticket.id);
      const createdJob = await post(`/api/v1/tickets/${ticket.id}/field-jobs`, { notes: marker }, staffCookie, 201);
      const jobId = createdJob.data.fieldJobs?.[0]?.id ?? createdJob.data.field_jobs?.[0]?.id ?? createdJob.data.fieldJobs?.at(-1)?.id;
      assert.ok(jobId, JSON.stringify(createdJob));
      ids.fieldJobs.add(jobId);
      const deniedJob = await json(`/api/v1/field-jobs/${jobId}`, { method: "PATCH", cookie: limitedCookie, headers: { origin: allowedOrigin }, body: { action: "assign", engineerId: adminRecord.business_id, reason: marker } }, 403);
      assert.equal(deniedJob.error, "field_job_scope_forbidden");
      const deniedCreate = await post(`/api/v1/tickets/${ticket.id}/field-jobs`, { notes: marker }, limitedCookie, 403);
      assert.match(deniedCreate.error, /authorized scope/);
    });
  } finally {
    if (pollingMock) pollingMock.mock.restore();
    resetPaymentGatewayAdapters();
    if (server) await new Promise<void>((resolve, reject) => { server!.close((error) => error ? reject(error) : resolve()); server!.closeAllConnections(); });

    const customerIds = [...ids.customers].filter((id): id is string => Boolean(id));
    const serviceIds = [...ids.services].filter((id): id is string => Boolean(id));
    const invoiceIds = [...ids.invoices].filter((id): id is string => Boolean(id));
    const taskIds = [...ids.tasks].filter((id): id is string => Boolean(id));
    const ticketIds = new Set(ids.tickets);
    for (const ticket of await prisma.ticket.findMany({ where: { OR: [{ customer_id: { in: customerIds } }, { master_ticket_id: { in: [...ids.tickets] } }] }, select: { id: true } })) ticketIds.add(ticket.id);
    const allTicketIds = [...ticketIds];
    const employeeIds = [...ids.employees];
    const auditEntityIds = [...customerIds, ...serviceIds, ...invoiceIds, ...taskIds, ...allTicketIds, ...ids.incidents, ...ids.profiles, ...ids.radiusUsers, ...ids.entitlements, ...ids.pools, ...ids.prefixes, ...ids.olts, ...ids.onus, ...ids.resellers, ...ids.packages, ...ids.fieldJobs, ...ids.requests, ...ids.leads, ...employeeIds];

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_update"`);
      await tx.$executeRaw(Prisma.sql`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_delete"`);
      await tx.$executeRaw(Prisma.sql`ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_issued_tax_immutable"`);
      await tx.$executeRaw(Prisma.sql`ALTER TABLE "InvoiceItem" DISABLE TRIGGER "InvoiceItem_issued_tax_immutable"`);
      try {
        await tx.paymentAllocation.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await tx.payment.deleteMany({ where: { OR: [{ invoice_id: { in: invoiceIds } }, { customer_id: { in: customerIds } }] } });
        await tx.paymentIntent.deleteMany({ where: { OR: [{ id: { in: [...ids.intents] } }, { customer_id: { in: customerIds } }] } });
        await tx.reconnectionEvent.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await tx.invoiceStatusHistory.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await tx.creditNote.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await tx.invoiceItem.deleteMany({ where: { invoice_id: { in: invoiceIds } } });
        await tx.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
        await tx.fiscalInvoiceSequence.deleteMany({ where: { tax_profile_id: { in: [...ids.taxProfiles] } } });
        await tx.taxProfile.deleteMany({ where: { id: { in: [...ids.taxProfiles] } } });
      } finally {
        await tx.$executeRaw(Prisma.sql`ALTER TABLE "InvoiceItem" ENABLE TRIGGER "InvoiceItem_issued_tax_immutable"`);
        await tx.$executeRaw(Prisma.sql`ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_issued_tax_immutable"`);
        await tx.$executeRaw(Prisma.sql`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_delete"`);
        await tx.$executeRaw(Prisma.sql`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_update"`);
      }
    });

    await prisma.fieldJob.deleteMany({ where: { id: { in: [...ids.fieldJobs] } } });
    await prisma.ticketRemark.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.ticketEscalation.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.customerConfirmation.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.ticketMessage.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.ticketAssignment.deleteMany({ where: { ticket_id: { in: allTicketIds } } });
    await prisma.ticket.deleteMany({ where: { id: { in: allTicketIds } } });
    await prisma.incident.deleteMany({ where: { id: { in: [...ids.incidents] } } });
    await prisma.zabbixHostMapping.deleteMany({ where: { id: { in: [...ids.mappings] } } });
    await prisma.networkAlertEvent.deleteMany({ where: { onu_id: { in: [...ids.onus] } } });
    await prisma.opticalTelemetryReading.deleteMany({ where: { onu_id: { in: [...ids.onus] } } });
    await prisma.billingLifecycleEvent.deleteMany({ where: { service_id: { in: serviceIds } } });
    await prisma.provisioningTask.deleteMany({ where: { id: { in: taskIds } } });
    await prisma.onuDevice.deleteMany({ where: { id: { in: [...ids.onus] } } });
    await prisma.ponPort.deleteMany({ where: { olt_id: { in: [...ids.olts] } } });
    await prisma.oltDevice.deleteMany({ where: { id: { in: [...ids.olts] } } });
    await prisma.ipAssignmentHistory.deleteMany({ where: { pool_id: { in: [...ids.pools] } } });
    await prisma.ipAddress.deleteMany({ where: { pool_id: { in: [...ids.pools] } } });
    await prisma.ipPool.deleteMany({ where: { id: { in: [...ids.pools] } } });
    await prisma.ipPrefixBlock.deleteMany({ where: { id: { in: [...ids.prefixes] } } });
    await prisma.radiusEntitlement.deleteMany({ where: { id: { in: [...ids.entitlements] } } });
    await prisma.radiusUser.deleteMany({ where: { id: { in: [...ids.radiusUsers] } } });
    await prisma.radiusProfile.deleteMany({ where: { id: { in: [...ids.profiles] } } });
    await prisma.subscription.deleteMany({ where: { id: { in: [...ids.subscriptions] } } });
    await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
    await prisma.connectionRequest.deleteMany({ where: { id: { in: [...ids.requests] } } });
    await prisma.technician.deleteMany({ where: { id: { in: [...ids.technicians] } } });
    await prisma.leadStatusHistory.deleteMany({ where: { lead_id: { in: [...ids.leads] } } });
    await prisma.lead.deleteMany({ where: { id: { in: [...ids.leads] } } });
    await prisma.reseller.deleteMany({ where: { id: { in: [...ids.resellers] } } });
    await prisma.websitePackage.deleteMany({ where: { id: { in: [...ids.packages] } } });
    await prisma.pop.deleteMany({ where: { id: { in: [...ids.pops] } } });
    await prisma.slaPolicy.deleteMany({ where: { id: { in: [...ids.policies] } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ entity_id: { in: auditEntityIds } }, { actor_id: { in: employeeIds } }, { reason: marker }, { user_agent: marker }] } });
    await prisma.customerSession.deleteMany({ where: { user_agent: marker } });
    await prisma.customerAccount.deleteMany({ where: { customer_id: { in: customerIds } } });
    await prisma.customerAddress.deleteMany({ where: { customer_id: { in: customerIds } } });
    await prisma.customerContact.deleteMany({ where: { customer_id: { in: customerIds } } });
    await prisma.customerStatusHistory.deleteMany({ where: { customer_id: { in: customerIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.employeeSession.deleteMany({ where: { user_agent: marker } });
    await prisma.employeePermission.deleteMany({ where: { employee_id: { in: employeeIds } } });
    await prisma.employee.deleteMany({ where: { id: { in: employeeIds } } });
    for (const permission of permissionFixtures) {
      if (permission.created) await prisma.permission.deleteMany({ where: { id: permission.id, employees: { none: {} } } });
      else await prisma.permission.updateMany({ where: { id: permission.id }, data: { active: permission.active, deletedAt: permission.deletedAt } });
    }
    assert.equal(await prisma.employeeSession.count({ where: { user_agent: marker } }), 0);
    assert.equal(await prisma.customerSession.count({ where: { user_agent: marker } }), 0);
    assert.equal(await prisma.customer.count({ where: { business_id: { contains: suffix } } }), 0);
    await prisma.$disconnect();
  }
});
