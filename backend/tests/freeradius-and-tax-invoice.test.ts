import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Server } from "node:http";
import { after, before, test } from "node:test";

import { InvoiceStatus, Prisma, ServiceLifecycleStatus } from "@prisma/client";

import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { createSessionToken, hashSessionToken } from "../src/modules/auth-session.js";
import { BillingService } from "../src/modules/billing.service.js";
import { PrismaBillingRepository } from "../src/modules/billing.prisma-repository.js";
import { RadiusAaaCacheService } from "../src/modules/radius-aaa-cache.service.js";
import {
  calculateTaxLine,
  fiscalYearFor,
  issueTaxInvoiceWithRetry,
} from "../src/modules/tax-invoice.service.js";

const customerIds: string[] = [];
const subscriptionIds: string[] = [];
const serviceIds: string[] = [];
const prefixIds: string[] = [];
const popIds: string[] = [];
const packageIds: string[] = [];
const profileIds: string[] = [];
const userIds: string[] = [];
const entitlementIds: string[] = [];
const nasIds: string[] = [];
const taxProfileIds: string[] = [];
const employeeIds: string[] = [];
const auditUserAgent = `phase5-freeradius-tax-${randomUUID()}`;

let sharedProfileId = "";
let sharedPackageId = "";
let sharedPopId = "";
let activeFixture: AaaFixture;
let graceFixture: AaaFixture;
let suspendedFixture: AaaFixture;
let terminatedFixture: AaaFixture;
let noPasswordFixture: AaaFixture;
let activeNas: { id: string; identifier: string };
let disabledNasIdentifier = "";
let sessionToken = "";
let permissionFixture: PermissionFixture | null = null;

type AaaFixture = {
  customerId: string;
  serviceId: string;
  userId: string;
  username: string;
  entitlementId: string;
  subscriptionId: string | null;
  prefixId: string | null;
  staticIpv4: string | null;
};

type PermissionFixture = {
  id: string;
  created: boolean;
  original: { active: boolean; deletedAt: Date | null } | null;
};

type RadcheckRow = {
  id: bigint;
  username: string;
  attribute: string;
  op: string;
  value: string;
};

type RadreplyRow = {
  id: bigint;
  username: string;
  attribute: string;
  op: string;
  value: string;
};

async function createAaaFixture(options: {
  serviceStatus: ServiceLifecycleStatus;
  entitlementState: string;
  passwordHash: string | null;
  withSubscription?: boolean;
  withPrefix?: boolean;
}): Promise<AaaFixture> {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: {
      business_id: `P5-AAA-CUSTOMER-${suffix}`,
      type: "HOME",
      name: `Phase 5 AAA ${suffix}`,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  customerIds.push(customer.id);

  const subscription = options.withSubscription
    ? await prisma.subscription.create({
        data: {
          customer_id: customer.id,
          website_package_id: sharedPackageId,
          package_name: "Phase 5 Fiber",
          billing_cycle: "MONTHLY",
          status: "ACTIVE",
        },
        select: { id: true },
      })
    : null;
  if (subscription) subscriptionIds.push(subscription.id);

  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      subscription_id: subscription?.id,
      service_type: "FTTH",
      package_name: "Phase 5 Fiber",
      status: options.serviceStatus,
    },
    select: { id: true },
  });
  serviceIds.push(service.id);

  let prefixId: string | null = null;
  let staticIpv4: string | null = null;
  if (options.withPrefix) {
    const addressSuffix = Number.parseInt(suffix.replaceAll("-", "").slice(0, 4), 16);
    const secondOctet = addressSuffix >> 8;
    const thirdOctet = addressSuffix & 0xff;
    const networkStart = (10n << 24n) | (BigInt(secondOctet) << 16n) | (BigInt(thirdOctet) << 8n);
    const cidr = `10.${secondOctet}.${thirdOctet}.0/24`;
    staticIpv4 = `10.${secondOctet}.${thirdOctet}.10`;
    const prefix = await prisma.ipPrefixBlock.create({
      data: {
        business_id: `P5-PREFIX-${suffix}`,
        pop_id: sharedPopId,
        customer_id: customer.id,
        customer_service_id: service.id,
        family: "IPV4",
        cidr,
        prefix_length: 24,
        network_start_hex: networkStart.toString(16).padStart(32, "0"),
        network_end_hex: (networkStart + 255n).toString(16).padStart(32, "0"),
        role: "STATIC_SUBSCRIBER",
        status: "ALLOCATED",
      },
      select: { id: true },
    });
    prefixIds.push(prefix.id);
    prefixId = prefix.id;
  }

  const user = await prisma.radiusUser.create({
    data: {
      business_id: `P5-AAA-USER-${suffix}`,
      customer_id: customer.id,
      username: `p5-aaa-${suffix}`,
      password_hash: options.passwordHash,
      status: "ACTIVE",
    },
    select: { id: true, username: true },
  });
  userIds.push(user.id);

  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `P5-AAA-ENTITLEMENT-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      subscription_id: subscription?.id,
      radius_user_id: user.id,
      radius_profile_id: sharedProfileId,
      prefix_allocation_id: prefixId,
      framed_ip_address: staticIpv4,
      framed_ipv6_prefix: options.withPrefix ? "2001:db8:1::/64" : null,
      delegated_ipv6_prefix: options.withPrefix ? "2001:db8:1::/64" : null,
      state: options.entitlementState,
    },
    select: { id: true },
  });
  entitlementIds.push(entitlement.id);

  return {
    customerId: customer.id,
    serviceId: service.id,
    userId: user.id,
    username: user.username,
    entitlementId: entitlement.id,
    subscriptionId: subscription?.id ?? null,
    prefixId,
    staticIpv4,
  };
}

async function ensureRadiusUpdatePermission(): Promise<PermissionFixture> {
  const existing = await prisma.permission.findUnique({
    where: { name: "radius.update" },
    select: { id: true, active: true, deletedAt: true },
  });
  if (existing) {
    if (!existing.active || existing.deletedAt) {
      await prisma.permission.update({
        where: { id: existing.id },
        data: { active: true, deletedAt: null },
      });
    }
    return {
      id: existing.id,
      created: false,
      original: { active: existing.active, deletedAt: existing.deletedAt },
    };
  }
  const created = await prisma.permission.create({
    data: { name: "radius.update", module: "radius", action: "update" },
    select: { id: true },
  });
  return { id: created.id, created: true, original: null };
}

before(async () => {
  const suffix = randomUUID();
  const passwordHash = bcrypt.hashSync("phase5-aaa-password", 4);
  const profile = await prisma.radiusProfile.create({
    data: {
      business_id: `P5-AAA-PROFILE-${suffix}`,
      name: `Phase 5 AAA Profile ${suffix}`,
      session_timeout: 3600,
      ip_pool: "p5-dynamic-pool",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  sharedProfileId = profile.id;
  profileIds.push(profile.id);

  const websitePackage = await prisma.websitePackage.create({
    data: {
      business_id: `P5-AAA-PACKAGE-${suffix}`,
      name: `Phase 5 Package ${suffix}`,
      speed: "100M/100M",
      active: true,
    },
    select: { id: true },
  });
  sharedPackageId = websitePackage.id;
  packageIds.push(websitePackage.id);

  const pop = await prisma.pop.create({
    data: {
      business_id: `P5-AAA-POP-${suffix}`,
      name: `Phase 5 POP ${suffix}`,
      status: "OPERATIONAL",
    },
    select: { id: true },
  });
  sharedPopId = pop.id;
  popIds.push(pop.id);

  activeFixture = await createAaaFixture({
    serviceStatus: ServiceLifecycleStatus.ACTIVE,
    entitlementState: "ACTIVE",
    passwordHash,
    withSubscription: true,
    withPrefix: true,
  });
  graceFixture = await createAaaFixture({
    serviceStatus: ServiceLifecycleStatus.GRACE_PERIOD,
    entitlementState: "GRACE_PERIOD",
    passwordHash,
    withSubscription: true,
  });
  await prisma.radiusEntitlement.update({
    where: { id: graceFixture.entitlementId },
    data: { customer_service_id: null },
  });
  suspendedFixture = await createAaaFixture({
    serviceStatus: ServiceLifecycleStatus.SUSPENDED,
    entitlementState: "ACTIVE",
    passwordHash,
  });
  terminatedFixture = await createAaaFixture({
    serviceStatus: ServiceLifecycleStatus.ACTIVE,
    entitlementState: "TERMINATED",
    passwordHash,
  });
  noPasswordFixture = await createAaaFixture({
    serviceStatus: ServiceLifecycleStatus.ACTIVE,
    entitlementState: "ACTIVE",
    passwordHash: null,
  });

  const activeDevice = await prisma.nasDevice.create({
    data: {
      business_id: `P5-NAS-ACTIVE-${suffix}`,
      identifier: `p5-nas-${suffix}`,
      name: `Phase 5 NAS ${suffix}`,
      host: "192.0.2.10",
      vendor: "MikroTik",
      status: "ACTIVE",
      enabled: true,
      secret_reference: "vault://phase5/nas",
    },
    select: { id: true, identifier: true },
  });
  activeNas = activeDevice;
  nasIds.push(activeDevice.id);

  const disabledDevice = await prisma.nasDevice.create({
    data: {
      business_id: `P5-NAS-DISABLED-${suffix}`,
      identifier: `p5-nas-disabled-${suffix}`,
      name: `Phase 5 Disabled NAS ${suffix}`,
      vendor: "MikroTik",
      status: "DISABLED",
      enabled: false,
    },
    select: { id: true, identifier: true },
  });
  disabledNasIdentifier = disabledDevice.identifier;
  nasIds.push(disabledDevice.id);

  permissionFixture = await ensureRadiusUpdatePermission();
  const employee = await prisma.employee.create({
    data: {
      business_id: `P5-RADIUS-EMPLOYEE-${suffix}`,
      full_name: `Phase 5 RADIUS Operator ${suffix}`,
      status: "ACTIVE",
      access_state: "ACTIVE",
      permissions: { create: { permission_id: permissionFixture.id } },
    },
    select: { id: true },
  });
  employeeIds.push(employee.id);

  sessionToken = createSessionToken();
  await prisma.employeeSession.create({
    data: {
      employee_id: employee.id,
      token_hash: hashSessionToken(sessionToken),
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
      ip_address: "127.0.0.1",
      user_agent: auditUserAgent,
    },
  });
});

test("FreeRADIUS SQL views enforce lifecycle state and expose authorized reply attributes", async () => {
  const usernames = [
    activeFixture.username,
    graceFixture.username,
    suspendedFixture.username,
    terminatedFixture.username,
    noPasswordFixture.username,
  ];
  const checks = await prisma.$queryRaw<RadcheckRow[]>(Prisma.sql`
    SELECT "id", "username", "attribute", "op", "value"
    FROM "radcheck"
    WHERE "username" IN (${Prisma.join(usernames)})
    ORDER BY "username", "attribute"
  `);
  assert.ok(checks.length >= 5);
  assert.ok(checks.every((row) => typeof row.id === "bigint"));
  const checksByUsername = new Map<string, RadcheckRow[]>();
  for (const row of checks) {
    const rows = checksByUsername.get(row.username) ?? [];
    rows.push(row);
    checksByUsername.set(row.username, rows);
  }
  const activePasswordHash = await prisma.radiusUser.findUniqueOrThrow({
    where: { id: activeFixture.userId },
    select: { password_hash: true },
  });
  assert.deepEqual(
    checksByUsername
      .get(activeFixture.username)
      ?.map(({ attribute, op, value }) => ({ attribute, op, value })),
    [{ attribute: "Crypt-Password", op: ":=", value: activePasswordHash.password_hash }],
  );
  assert.equal(checksByUsername.get(graceFixture.username)?.[0]?.attribute, "Crypt-Password");
  for (const fixture of [suspendedFixture, terminatedFixture, noPasswordFixture]) {
    assert.deepEqual(
      checksByUsername
        .get(fixture.username)
        ?.map(({ attribute, op, value }) => ({ attribute, op, value })),
      [{ attribute: "Auth-Type", op: ":=", value: "Reject" }],
    );
  }

  const replies = await prisma.$queryRaw<RadreplyRow[]>(Prisma.sql`
    SELECT "id", "username", "attribute", "op", "value"
    FROM "radreply"
    WHERE "username" = ${activeFixture.username}
  `);
  assert.deepEqual(Object.fromEntries(replies.map(({ attribute, value }) => [attribute, value])), {
    "Framed-IP-Address": activeFixture.staticIpv4,
    "Framed-IPv6-Prefix": "2001:db8:1::/64",
    "Delegated-IPv6-Prefix": "2001:db8:1::/64",
    "Pool-Name": "p5-dynamic-pool",
    "Mikrotik-Rate-Limit": "100M/100M",
    "Session-Timeout": "3600",
  });
  assert.ok(replies.every((row) => row.op === ":=" && typeof row.id === "bigint"));

  const groups = await prisma.$queryRaw<
    Array<{ id: bigint; username: string; groupname: string; priority: number }>
  >(Prisma.sql`
    SELECT "id", "username", "groupname", "priority"
    FROM "radusergroup"
    WHERE "username" = ${activeFixture.username}
  `);
  assert.equal(groups.length, 1);
  assert.equal(
    groups[0]?.groupname,
    (await prisma.radiusProfile.findUniqueOrThrow({ where: { id: sharedProfileId } })).name,
  );
  assert.equal(groups[0]?.priority, 1);
  assert.equal(typeof groups[0]?.id, "bigint");

  const nasRows = await prisma.$queryRaw<
    Array<{ nasname: string; shortname: string; type: string; secret: string | null }>
  >(Prisma.sql`
    SELECT "nasname", "shortname", "type", "secret"
    FROM "nas"
    WHERE "nasname" = ${activeNas.identifier}
  `);
  assert.equal(nasRows.length, 1);
  assert.equal(nasRows[0]?.type, "mikrotik");
  assert.equal(nasRows[0]?.secret, null);
  assert.equal(
    await prisma
      .$queryRaw<Array<{ nasname: string }>>(
        Prisma.sql`
      SELECT "nasname" FROM "nas" WHERE "nasname" = ${disabledNasIdentifier}
    `,
      )
      .then((rows) => rows.length),
    0,
  );
});

test("radacct enforces acctuniqueid uniqueness and has reconnect-storm indexes", async () => {
  const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>(Prisma.sql`
    SELECT "indexname", "indexdef"
    FROM "pg_indexes"
    WHERE "schemaname" = current_schema() AND "tablename" = 'radacct'
  `);
  const definitions = new Map(indexes.map(({ indexname, indexdef }) => [indexname, indexdef]));
  assert.match(definitions.get("radacct_acctuniqueid_idx") ?? "", /UNIQUE INDEX.*acctuniqueid/i);
  assert.match(
    definitions.get("radacct_username_acctstarttime_idx") ?? "",
    /username.*acctstarttime/i,
  );
  assert.match(
    definitions.get("radacct_nasipaddress_acctstarttime_idx") ?? "",
    /nasipaddress.*acctstarttime/i,
  );
  assert.match(definitions.get("radacct_acctstoptime_idx") ?? "", /acctstoptime.*IS NULL/i);
  assert.match(
    definitions.get("radacct_callingstationid_idx") ?? "",
    /callingstationid.*acctstarttime/i,
  );

  const acctUniqueId = `p5-radacct-${randomUUID()}`;
  const insert = Prisma.sql`
    INSERT INTO "radacct" (
      "acctsessionid", "acctuniqueid", "username", "nasipaddress", "acctstarttime", "acctupdatetime"
    ) VALUES (
      ${`p5-session-${randomUUID()}`}, ${acctUniqueId}, ${activeFixture.username},
      '192.0.2.10'::inet, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
  `;
  try {
    await prisma.$executeRaw(insert);
    await assert.rejects(() => prisma.$executeRaw(insert), /acctuniqueid.*already exists/i);
    assert.equal(
      await prisma
        .$queryRaw<Array<{ count: bigint }>>(
          Prisma.sql`
        SELECT COUNT(*)::BIGINT AS "count" FROM "radacct" WHERE "acctuniqueid" = ${acctUniqueId}
      `,
        )
        .then((rows) => rows[0]?.count),
      1n,
    );
  } finally {
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM "radacct" WHERE "acctuniqueid" = ${acctUniqueId}`,
    );
  }
});

test("AAA memory fallback serves warm reads under 5 ms and tracks lifecycle and package refreshes", async () => {
  const cache = new RadiusAaaCacheService({ redisUrl: "", ttlSeconds: 60, timeoutMs: 50 });
  try {
    assert.equal(cache.backend, "memory");
    const initial = await cache.refresh(activeFixture.username);
    assert.equal(initial?.status, "ACTIVE");
    assert.equal(initial?.authorized, true);
    assert.equal(initial?.serviceId, activeFixture.serviceId);
    assert.equal(initial?.popId, sharedPopId);
    assert.equal(initial?.framedIpAddress, activeFixture.staticIpv4);
    assert.equal(initial?.staticIpv4, activeFixture.staticIpv4);
    assert.equal(initial?.delegatedIpv6Prefix, "2001:db8:1::/64");
    assert.equal(initial?.rateLimit, "100M/100M");
    assert.equal(initial?.poolName, "p5-dynamic-pool");
    assert.match(initial?.secretReference ?? "", /^RadiusUser:/);

    const timings: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const startedAt = performance.now();
      assert.equal((await cache.get(activeFixture.username))?.authorized, true);
      timings.push(performance.now() - startedAt);
    }
    timings.sort((left, right) => left - right);
    assert.ok(
      (timings[49] ?? Number.POSITIVE_INFINITY) < 5,
      "median warm AAA cache read must be below 5 ms",
    );

    await prisma.radiusUser.update({
      where: { id: activeFixture.userId },
      data: { customer_id: null },
    });
    await prisma.websitePackage.update({
      where: { id: sharedPackageId },
      data: { speed: "200M/200M" },
    });
    assert.equal((await cache.get(activeFixture.username))?.rateLimit, "100M/100M");
    await cache.refreshForCustomer(activeFixture.customerId);
    assert.equal((await cache.get(activeFixture.username))?.rateLimit, "200M/200M");

    await prisma.customerService.update({
      where: { id: activeFixture.serviceId },
      data: { status: ServiceLifecycleStatus.SUSPENDED },
    });
    assert.equal((await cache.get(activeFixture.username))?.status, "ACTIVE");
    await cache.invalidateForService(activeFixture.serviceId);
    const suspended = await cache.get(activeFixture.username);
    assert.equal(suspended?.status, "SUSPENDED");
    assert.equal(suspended?.authorized, false);

    await prisma.customerService.update({
      where: { id: activeFixture.serviceId },
      data: { status: ServiceLifecycleStatus.ACTIVE },
    });
    await cache.refreshForService(activeFixture.serviceId);
    assert.equal((await cache.get(activeFixture.username))?.status, "ACTIVE");

    assert.equal((await cache.refresh(graceFixture.username))?.status, "GRACE_PERIOD");
    await prisma.customerService.update({
      where: { id: graceFixture.serviceId },
      data: { status: ServiceLifecycleStatus.SUSPENDED },
    });
    await cache.invalidateForService(graceFixture.serviceId);
    assert.equal((await cache.get(graceFixture.username))?.status, "SUSPENDED");
  } finally {
    await prisma.radiusUser.updateMany({
      where: { id: activeFixture.userId },
      data: { customer_id: activeFixture.customerId },
    });
    await prisma.customerService.updateMany({
      where: { id: activeFixture.serviceId },
      data: { status: ServiceLifecycleStatus.ACTIVE },
    });
    await prisma.customerService.updateMany({
      where: { id: graceFixture.serviceId },
      data: { status: ServiceLifecycleStatus.GRACE_PERIOD },
    });
    await prisma.websitePackage.updateMany({
      where: { id: sharedPackageId },
      data: { speed: "100M/100M" },
    });
    await cache.disconnect();
  }
});

test("authenticated accounting batches ingest, update sessions, and replay idempotently", async () => {
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/radius/accounting/batch`;
  const origin = env.AUTH_ALLOWED_ORIGINS[0] ?? "http://127.0.0.1:5173";
  const sessionId = `p5-session-${randomUUID()}`;
  const records = [
    {
      acctUniqueId: `p5-start-${randomUUID()}`,
      sessionId,
      radiusUserId: activeFixture.userId,
      nasDeviceId: activeNas.id,
      recordType: "START",
      startTime: "2026-11-28T10:00:00.000Z",
      framedIp: activeFixture.staticIpv4,
    },
    {
      acctUniqueId: `p5-interim-${randomUUID()}`,
      sessionId,
      radiusUserId: activeFixture.userId,
      nasDeviceId: activeNas.id,
      recordType: "INTERIM_UPDATE",
      bytesIn: 1024,
      bytesOut: 2048,
    },
    {
      acctUniqueId: `p5-stop-${randomUUID()}`,
      sessionId,
      radiusUserId: activeFixture.userId,
      nasDeviceId: activeNas.id,
      recordType: "STOP",
      stopTime: "2026-11-28T11:00:00.000Z",
      durationSeconds: 3600,
      terminateCause: "User-Request",
    },
  ];

  try {
    const anonymous = await fetch(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "user-agent": auditUserAgent },
      body: JSON.stringify({ records }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(anonymous.status, 401);

    const headers = {
      "content-type": "application/json",
      origin,
      cookie: `${"alphinternet_session"}=${encodeURIComponent(sessionToken)}`,
      "user-agent": auditUserAgent,
    };
    const first = await fetch(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ records }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(first.status, 200);
    assert.deepEqual((await first.json()).data, { created: 3, duplicates: 0 });

    const replay = await fetch(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ records }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual((await replay.json()).data, { created: 0, duplicates: 3 });

    assert.equal(
      await prisma.radiusAccountingRecord.count({
        where: { radius_user_id: activeFixture.userId },
      }),
      3,
    );
    const session = await prisma.radiusAccountSession.findUniqueOrThrow({
      where: { session_id: sessionId },
    });
    assert.equal(session.state, "STOPPED");
    assert.equal(session.duration_seconds, 3600);
    assert.ok(session.stopped_at);

    const invalid = await fetch(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ records: [] }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(invalid.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
});

test("tax calculations apply VAT on SD, levy, inclusive reversal, and ROUND_HALF_UP", () => {
  const exclusive = calculateTaxLine({
    amount: "1000.00",
    vatRate: "15",
    sdRate: "5",
    levyRate: "2",
    vatOnSd: true,
    pricingMode: "TAX_EXCLUSIVE",
  });
  assert.equal(exclusive.taxableAmount.toFixed(2), "1000.00");
  assert.equal(exclusive.sdAmount.toFixed(2), "50.00");
  assert.equal(exclusive.vatAmount.toFixed(2), "157.50");
  assert.equal(exclusive.levyAmount.toFixed(2), "20.00");
  assert.equal(exclusive.taxAmount.toFixed(2), "227.50");
  assert.equal(exclusive.total.toFixed(2), "1227.50");

  const withoutVatOnSd = calculateTaxLine({
    amount: "1000.00",
    vatRate: "15",
    sdRate: "5",
    levyRate: "2",
    vatOnSd: false,
    pricingMode: "TAX_EXCLUSIVE",
  });
  assert.equal(withoutVatOnSd.vatAmount.toFixed(2), "150.00");
  assert.equal(withoutVatOnSd.total.toFixed(2), "1220.00");

  const inclusive = calculateTaxLine({
    amount: "1227.50",
    vatRate: "15",
    sdRate: "5",
    levyRate: "2",
    vatOnSd: true,
    pricingMode: "TAX_INCLUSIVE",
  });
  assert.equal(inclusive.taxableAmount.toFixed(2), "1000.00");
  assert.equal(inclusive.sdAmount.toFixed(2), "50.00");
  assert.equal(inclusive.vatAmount.toFixed(2), "157.50");
  assert.equal(inclusive.levyAmount.toFixed(2), "20.00");
  assert.equal(inclusive.total.toFixed(2), "1227.50");
  assert.equal(inclusive.snapshot.inclusiveRoundingAdjustment, "0.00");

  const halfUp = calculateTaxLine({
    amount: "0.05",
    vatRate: "10",
    sdRate: "0",
    levyRate: "0",
    vatOnSd: false,
    pricingMode: "TAX_EXCLUSIVE",
  });
  assert.equal(halfUp.vatAmount.toFixed(2), "0.01");
  assert.equal(halfUp.total.toFixed(2), "0.06");
  assert.equal(halfUp.snapshot.roundingMode, "ROUND_HALF_UP");
});

test("fiscal year boundaries follow the configured start month", () => {
  assert.equal(fiscalYearFor(new Date("2026-06-30T23:59:59.000Z"), 7), "2025-26");
  assert.equal(fiscalYearFor(new Date("2026-07-01T00:00:00.000Z"), 7), "2026-27");
  assert.equal(fiscalYearFor(new Date("2026-12-31T00:00:00.000Z"), 1), "2026");
});

test("ten concurrent tax invoice issuances are gapless, idempotent, and immutable", async () => {
  const suffix = randomUUID();
  const taxProfile = await prisma.taxProfile.create({
    data: {
      business_id: `P5-TAX-PROFILE-${suffix}`,
      name: `Phase 5 Tax Profile ${suffix}`,
      vat_rate: "15",
      sd_rate: "5",
      levy_rate: "2",
      vat_on_sd: true,
      invoice_prefix: `P5${suffix.slice(0, 6).toUpperCase()}`,
      active: true,
    },
    select: { id: true, invoice_prefix: true },
  });
  taxProfileIds.push(taxProfile.id);
  const customer = await prisma.customer.create({
    data: {
      business_id: `P5-TAX-CUSTOMER-${suffix}`,
      type: "HOME",
      name: `Phase 5 Tax Customer ${suffix}`,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  customerIds.push(customer.id);
  const referenceDate = new Date("2026-11-28T12:00:00.000Z");
  const fiscalYear = fiscalYearFor(referenceDate);

  const drafts = await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      prisma.invoice.create({
        data: {
          business_id: `P5-TAX-INVOICE-${suffix}-${index}`,
          customer_id: customer.id,
          amount: "1000.00",
          total: "1000.00",
          status: InvoiceStatus.DUE,
          tax_profile_id: taxProfile.id,
          tax_pricing_mode: "TAX_EXCLUSIVE",
          items: {
            create: {
              description: `Concurrent line ${index + 1}`,
              amount: "1000.00",
            },
          },
        },
        select: { id: true },
      }),
    ),
  );

  const issued = await Promise.all(
    drafts.map(({ id }) =>
      issueTaxInvoiceWithRetry(id, { taxProfileId: taxProfile.id, referenceDate }),
    ),
  );
  const numbers = issued
    .map(({ tax_invoice_number }) => tax_invoice_number)
    .sort((left, right) => Number(left!.slice(-6)) - Number(right!.slice(-6)));
  assert.deepEqual(
    numbers,
    Array.from(
      { length: 10 },
      (_, index) =>
        `${taxProfile.invoice_prefix}-${fiscalYear}-${String(index + 1).padStart(6, "0")}`,
    ),
  );
  for (const invoice of issued) {
    assert.equal(invoice.taxable_amount.toFixed(2), "1000.00");
    assert.equal(invoice.sd_amount.toFixed(2), "50.00");
    assert.equal(invoice.vat_amount.toFixed(2), "157.50");
    assert.equal(invoice.levy_amount.toFixed(2), "20.00");
    assert.equal(invoice.tax_amount.toFixed(2), "227.50");
    assert.equal(invoice.total.toFixed(2), "1227.50");
    assert.equal(invoice.fiscal_year, fiscalYear);
    assert.ok(invoice.tax_issued_at);
    assert.ok(invoice.tax_snapshot && typeof invoice.tax_snapshot === "object");
    assert.ok(invoice.buyer_name);
    assert.equal(invoice.billing_period_snapshot, invoice.period);
    assert.ok(invoice.service_snapshot && typeof invoice.service_snapshot === "object");
    assert.ok(invoice.items[0]?.tax_snapshot && typeof invoice.items[0].tax_snapshot === "object");
  }

  const sequence = await prisma.fiscalInvoiceSequence.findUniqueOrThrow({
    where: {
      tax_profile_id_fiscal_year: { tax_profile_id: taxProfile.id, fiscal_year: fiscalYear },
    },
  });
  assert.equal(sequence.next_number, 11n);

  const replayed = await issueTaxInvoiceWithRetry(drafts[0]!.id, {
    taxProfileId: taxProfile.id,
    referenceDate,
  });
  assert.equal(
    replayed.tax_invoice_number,
    issued.find(({ id }) => id === drafts[0]!.id)?.tax_invoice_number,
  );
  assert.equal(
    (
      await prisma.fiscalInvoiceSequence.findUniqueOrThrow({
        where: {
          tax_profile_id_fiscal_year: { tax_profile_id: taxProfile.id, fiscal_year: fiscalYear },
        },
      })
    ).next_number,
    11n,
  );

  await assert.rejects(
    () => prisma.invoice.update({ where: { id: drafts[0]!.id }, data: { amount: "1.00" } }),
    /Issued tax invoice financial fields are immutable/i,
  );
  await assert.rejects(
    () =>
      prisma.invoice.update({
        where: { id: drafts[0]!.id },
        data: { buyer_name: "Mutated buyer" },
      }),
    /Issued tax invoice financial fields are immutable/i,
  );
  await assert.rejects(
    () => prisma.invoice.delete({ where: { id: drafts[0]!.id } }),
    /Issued tax invoices cannot be deleted/i,
  );
  await assert.rejects(
    () =>
      prisma.invoiceItem.update({
        where: { id: issued[0]!.items[0]!.id },
        data: { description: "Changed" },
      }),
    /Issued tax invoice line items are immutable/i,
  );

  const repositoryInvoice = await new BillingService(new PrismaBillingRepository()).createInvoice({
    customerId: customer.id,
    amount: 100,
    taxProfileId: taxProfile.id,
    taxPricingMode: "TAX_EXCLUSIVE",
    description: "Repository tax integration",
  });
  assert.equal(repositoryInvoice.taxableAmount, "100.00");
  assert.equal(repositoryInvoice.sdAmount, "5.00");
  assert.equal(repositoryInvoice.vatAmount, "15.75");
  assert.equal(repositoryInvoice.levyAmount, "2.00");
  assert.equal(repositoryInvoice.taxAmount, "22.75");
  assert.equal(repositoryInvoice.total, 122.75);
  assert.ok(repositoryInvoice.fiscalYear);
  const precedingInRepositoryFiscalYear = issued.filter(
    ({ fiscal_year }) => fiscal_year === repositoryInvoice.fiscalYear,
  ).length;
  assert.equal(
    repositoryInvoice.taxInvoiceNumber,
    `${taxProfile.invoice_prefix}-${repositoryInvoice.fiscalYear}-${String(precedingInRepositoryFiscalYear + 1).padStart(6, "0")}`,
  );
  assert.equal(repositoryInvoice.taxPricingMode, "TAX_EXCLUSIVE");
  assert.ok(repositoryInvoice.taxIssuedAt);
  assert.ok(repositoryInvoice.taxSnapshot);
});

after(async () => {
  if (taxProfileIds.length > 0) {
    await prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw(Prisma.sql`
        ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_issued_tax_immutable"
      `);
      await transaction.$executeRaw(Prisma.sql`
        ALTER TABLE "InvoiceItem" DISABLE TRIGGER "InvoiceItem_issued_tax_immutable"
      `);
      try {
        const invoices = await transaction.invoice.findMany({
          where: { tax_profile_id: { in: taxProfileIds } },
          select: { id: true },
        });
        await transaction.invoiceStatusHistory.deleteMany({
          where: { invoice_id: { in: invoices.map(({ id }) => id) } },
        });
        await transaction.invoiceItem.deleteMany({
          where: { invoice_id: { in: invoices.map(({ id }) => id) } },
        });
        await transaction.invoice.deleteMany({ where: { tax_profile_id: { in: taxProfileIds } } });
        await transaction.fiscalInvoiceSequence.deleteMany({
          where: { tax_profile_id: { in: taxProfileIds } },
        });
        await transaction.taxProfile.deleteMany({ where: { id: { in: taxProfileIds } } });
      } finally {
        await transaction.$executeRaw(Prisma.sql`
          ALTER TABLE "InvoiceItem" ENABLE TRIGGER "InvoiceItem_issued_tax_immutable"
        `);
        await transaction.$executeRaw(Prisma.sql`
          ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_issued_tax_immutable"
        `);
      }
    });
  }

  await prisma.radiusAccountingRecord.deleteMany({ where: { radius_user_id: { in: userIds } } });
  await prisma.radiusAccountSession.deleteMany({ where: { radius_user_id: { in: userIds } } });
  await prisma.radiusEntitlement.deleteMany({ where: { id: { in: entitlementIds } } });
  await prisma.ipPrefixBlock.deleteMany({ where: { id: { in: prefixIds } } });
  await prisma.radiusUser.deleteMany({ where: { id: { in: userIds } } });
  await prisma.nasDevice.deleteMany({ where: { id: { in: nasIds } } });
  await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
  await prisma.subscription.deleteMany({ where: { id: { in: subscriptionIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  await prisma.websitePackage.deleteMany({ where: { id: { in: packageIds } } });
  await prisma.radiusProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.pop.deleteMany({ where: { id: { in: popIds } } });
  await prisma.employeeSession.deleteMany({ where: { user_agent: auditUserAgent } });
  await prisma.employeePermission.deleteMany({ where: { employee_id: { in: employeeIds } } });
  await prisma.employee.deleteMany({ where: { id: { in: employeeIds } } });
  await prisma.auditLog.deleteMany({ where: { user_agent: auditUserAgent } });
  if (permissionFixture?.created) {
    await prisma.permission.delete({ where: { id: permissionFixture.id } });
  } else if (permissionFixture?.original) {
    await prisma.permission.update({
      where: { id: permissionFixture.id },
      data: permissionFixture.original,
    });
  }
});
