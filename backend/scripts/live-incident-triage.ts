#!/usr/bin/env node

import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import { Redis } from "ioredis";
import ipaddr from "ipaddr.js";

dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), quiet: true });

export type TriageSeverity = "HEALTHY" | "DEGRADED" | "CRITICAL";

export type TriageCheck = {
  id: string;
  name: string;
  severity: TriageSeverity;
  summary: string;
  details: Record<string, unknown>;
};

export type TriageReport = {
  schemaVersion: 1;
  generatedAt: string;
  overall: TriageSeverity;
  checks: TriageCheck[];
};

type CheckResult = Omit<TriageCheck, "id" | "name">;

const prisma = new PrismaClient();
const EXPECTED_TRIGGERS = [
  { table: "Invoice", name: "Invoice_issued_tax_immutable" },
  { table: "InvoiceItem", name: "InvoiceItem_issued_tax_immutable" },
  { table: "CreditNote", name: "credit_note_no_update" },
  { table: "CreditNote", name: "credit_note_no_delete" },
] as const;
const STALE_LEASE_MS = 5 * 60 * 1000;
const MAX_ZABBIX_EVENT_AGE_MS = 24 * 60 * 60 * 1000;

function severityRank(severity: TriageSeverity): number {
  return severity === "CRITICAL" ? 2 : severity === "DEGRADED" ? 1 : 0;
}

export function classifySeverity(checks: readonly Pick<TriageCheck, "severity">[]): TriageSeverity {
  return checks.reduce<TriageSeverity>(
    (worst, check) => severityRank(check.severity) > severityRank(worst) ? check.severity : worst,
    "HEALTHY",
  );
}

export function classifyThreshold(
  value: number,
  degradedAt: number,
  criticalAt: number,
): TriageSeverity {
  if (value >= criticalAt) return "CRITICAL";
  return value >= degradedAt ? "DEGRADED" : "HEALTHY";
}

export function createTriageReport(
  checks: TriageCheck[],
  generatedAt = new Date(),
): TriageReport {
  return {
    schemaVersion: 1,
    generatedAt: generatedAt.toISOString(),
    overall: classifySeverity(checks),
    checks,
  };
}

export function renderTriageReport(report: TriageReport, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines = [
    `Alpha Network live incident triage: ${report.overall}`,
    `Generated: ${report.generatedAt}`,
    "",
    ...report.checks.flatMap((check) => [
      `[${check.severity}] ${check.name}: ${check.summary}`,
      `  ${JSON.stringify(check.details)}`,
    ]),
  ];
  return lines.join("\n");
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error ? error.name : "UnknownError";
}

async function runCheck(
  id: string,
  name: string,
  probe: () => Promise<CheckResult>,
): Promise<TriageCheck> {
  try {
    return { id, name, ...(await probe()) };
  } catch (error) {
    return {
      id,
      name,
      severity: "CRITICAL",
      summary: "Diagnostic probe failed; inspect service connectivity and schema.",
      details: { errorCode: errorCode(error) },
    };
  }
}

async function checkPostgres(): Promise<CheckResult> {
  const started = performance.now();
  await prisma.$queryRaw<[{ ok: number }]>`SELECT 1 AS ok`;
  const latencyMs = Math.round(performance.now() - started);
  const [activity, longQueries, triggers, connectionLimit] = await Promise.all([
    prisma.$queryRaw<Array<{ state: string | null; count: bigint }>>`
      SELECT state, COUNT(*)::bigint AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
      GROUP BY state
    `,
    prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'active'
        AND query_start < now() - interval '5 seconds'
        AND pid <> pg_backend_pid()
    `,
    prisma.$queryRaw<Array<{ table_name: string; trigger_name: string; enabled: boolean }>>`
      SELECT expected.table_name, expected.trigger_name,
             COALESCE(trigger_row.tgenabled IN ('O', 'A'), false) AS enabled
      FROM (VALUES
        ('Invoice', 'Invoice_issued_tax_immutable'),
        ('InvoiceItem', 'InvoiceItem_issued_tax_immutable'),
        ('CreditNote', 'credit_note_no_update'),
        ('CreditNote', 'credit_note_no_delete')
      ) AS expected(table_name, trigger_name)
      LEFT JOIN pg_class relation
        ON relation.relname = expected.table_name
      LEFT JOIN pg_namespace namespace
        ON namespace.oid = relation.relnamespace
       AND namespace.nspname = current_schema()
      LEFT JOIN pg_trigger trigger_row
        ON trigger_row.tgrelid = relation.oid
       AND trigger_row.tgname = expected.trigger_name
       AND NOT trigger_row.tgisinternal
       AND namespace.oid IS NOT NULL
    `,
    prisma.$queryRaw<[{ setting: string }]>`
      SELECT setting FROM pg_settings WHERE name = 'max_connections'
    `,
  ]);
  const counts = Object.fromEntries(activity.map(({ state, count }) => [state ?? "unknown", Number(count)]));
  const active = counts.active ?? 0;
  const idleInTransaction =
    (counts["idle in transaction"] ?? 0) + (counts["idle in transaction (aborted)"] ?? 0);
  const totalConnections = Object.values(counts).reduce((total, count) => total + count, 0);
  const maxConnections = Number(connectionLimit[0]?.setting ?? 0);
  const connectionUtilization = maxConnections > 0 ? totalConnections / maxConnections : null;
  const longRunning = Number(longQueries[0]?.count ?? 0);
  const disabledTriggers = triggers
    .filter((trigger) => !trigger.enabled)
    .map(({ table_name, trigger_name }) => `${table_name}.${trigger_name}`);
  const severity: TriageSeverity =
    disabledTriggers.length > 0 ||
    longRunning > 0 ||
    latencyMs >= 5000 ||
    idleInTransaction >= 5 ||
    (connectionUtilization !== null && connectionUtilization >= 0.98)
      ? "CRITICAL"
      : latencyMs >= 1000 ||
        idleInTransaction > 0 ||
        (connectionUtilization !== null && connectionUtilization >= 0.9)
        ? "DEGRADED"
        : "HEALTHY";
  return {
    severity,
    summary: disabledTriggers.length
      ? "One or more tax immutability triggers are missing or disabled."
      : `${latencyMs} ms query latency; ${longRunning} query/queries running over 5 seconds.`,
    details: {
      queryLatencyMs: latencyMs,
      activeConnections: active,
      idleInTransactionConnections: idleInTransaction,
      totalConnections,
      maxConnections,
      connectionUtilization,
      longRunningQueriesOver5s: longRunning,
      triggersEnabled: triggers.filter((trigger) => trigger.enabled).length,
      expectedTriggers: EXPECTED_TRIGGERS.length,
      disabledOrMissingTriggers: disabledTriggers,
    },
  };
}

function parseRedisInfo(info: string): Record<string, string> {
  return Object.fromEntries(
    info.split(/\r?\n/)
      .filter((line) => line && !line.startsWith("#") && line.includes(":"))
      .map((line) => {
        const separator = line.indexOf(":");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
}

async function checkRedis(): Promise<CheckResult> {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    return {
      severity: "CRITICAL",
      summary: "REDIS_URL is not configured.",
      details: { connected: false },
    };
  }
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: 3000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  try {
    await client.connect();
    const [ping, memoryText, statsText] = await Promise.all([
      client.ping(),
      client.info("memory"),
      client.info("stats"),
    ]);
    const memory = parseRedisInfo(memoryText);
    const stats = parseRedisInfo(statsText);
    const usedMemory = Number(memory.used_memory ?? 0);
    const maxMemory = Number(memory.maxmemory ?? 0);
    const evictedKeys = Number(stats.evicted_keys ?? 0);
    const memoryRatio = maxMemory > 0 ? usedMemory / maxMemory : null;
    const severity = classifySeverity([
      { severity: memoryRatio === null ? "HEALTHY" : classifyThreshold(memoryRatio, 0.9, 0.98) },
      { severity: classifyThreshold(evictedKeys, 1, 1000) },
    ]);
    return {
      severity,
      summary: `Redis ${ping}; ${evictedKeys} evicted key(s).`,
      details: {
        connected: true,
        usedMemoryBytes: usedMemory,
        maxMemoryBytes: maxMemory,
        memoryUtilization: memoryRatio,
        evictedKeys,
      },
    };
  } finally {
    client.disconnect();
  }
}

async function checkProvisioningQueue(): Promise<CheckResult> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_LEASE_MS);
  const [pending, staleRunning, failed, blocked] = await Promise.all([
    prisma.provisioningTask.count({ where: { status: "PENDING" } }),
    prisma.provisioningTask.count({
      where: {
        status: "RUNNING",
        OR: [
          { lease_heartbeat_at: { lt: staleBefore } },
          { locked_until: { lt: now } },
          { lease_heartbeat_at: null, locked_until: null },
        ],
      },
    }),
    prisma.provisioningTask.count({ where: { status: "FAILED" } }),
    prisma.provisioningTask.count({ where: { status: "BLOCKED" } }),
  ]);
  const severity: TriageSeverity =
    staleRunning > 0 || failed >= 10 || pending >= 100
      ? "CRITICAL"
      : failed > 0 || blocked > 0 || pending > 0
        ? "DEGRADED"
        : "HEALTHY";
  return {
    severity,
    summary: `${pending} pending, ${staleRunning} stale-running, ${failed} failed, ${blocked} blocked task(s).`,
    details: { pending, staleRunning, failed, blocked, staleLeaseMinutes: STALE_LEASE_MS / 60000 },
  };
}

function hasConfiguredNasSecret(device: {
  shared_secret_encrypted: string | null;
  secret_reference: string | null;
}): boolean {
  const encrypted = device.shared_secret_encrypted?.trim();
  if (encrypted) {
    const [version, iv, tag, ciphertext, ...extra] = encrypted.split(".");
    const encryptionKeyConfigured =
      process.env.NODE_ENV !== "production" ||
      Boolean(process.env.NAS_SECRET_ENCRYPTION_KEY?.trim() || process.env.MIKROTIK_COA_SECRET?.trim());
    return Boolean(
      version === "v1" &&
      iv && /^[0-9a-f]{24}$/i.test(iv) &&
      tag && /^[0-9a-f]{32}$/i.test(tag) &&
      ciphertext && /^(?:[0-9a-f]{2})+$/i.test(ciphertext) &&
      extra.length === 0 &&
      encryptionKeyConfigured,
    );
  }
  const reference = device.secret_reference?.trim();
  if (!reference) return false;
  if (reference.startsWith("env:")) {
    const variable = reference.slice(4);
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) && Boolean(process.env[variable]?.trim());
  }
  return false;
}

function validManagementAddress(host: string | null, cidrs: string[]): boolean {
  if (!host || cidrs.length === 0) return false;
  try {
    const address = ipaddr.parse(host);
    if (address.kind() !== "ipv4") return false;
    return cidrs.some((cidr) => {
      const [range, prefix] = ipaddr.parseCIDR(cidr);
      return range.kind() === "ipv4" && address.match(range, prefix);
    });
  } catch {
    return false;
  }
}

async function checkRadiusAndNas(): Promise<CheckResult> {
  const [views, sessions, devices] = await Promise.all([
    prisma.$queryRaw<Array<{ name: string; queryable: boolean }>>`
      SELECT 'radcheck' AS name, EXISTS(SELECT 1 FROM "radcheck" LIMIT 1) AS queryable
      UNION ALL
      SELECT 'radreply' AS name, EXISTS(SELECT 1 FROM "radreply" LIMIT 1) AS queryable
    `,
    prisma.$queryRaw<[{ count: bigint }]>`
      SELECT COUNT(*)::bigint AS count FROM "radacct" WHERE "acctstoptime" IS NULL
    `,
    prisma.nasDevice.findMany({
      where: { enabled: true, status: "ACTIVE" },
      select: { host: true, shared_secret_encrypted: true, secret_reference: true },
    }),
  ]);
  const cidrs = (process.env.OLT_SSH_MANAGEMENT_CIDRS ?? "")
    .split(",")
    .map((cidr) => cidr.trim())
    .filter(Boolean);
  const invalidHosts = devices.filter((device) => !validManagementAddress(device.host, cidrs)).length;
  const missingSecrets = devices.filter((device) => !hasConfiguredNasSecret(device)).length;
  const viewsAvailable = views.length === 2 && views.every((view) => view.queryable);
  const severity: TriageSeverity =
    !viewsAvailable || invalidHosts > 0 || missingSecrets > 0 ? "CRITICAL" : "HEALTHY";
  return {
    severity,
    summary: `${viewsAvailable ? "RADIUS SQL views available" : "RADIUS SQL views missing"}; ${invalidHosts} active NAS host(s) outside the configured management network; ${missingSecrets} missing secret(s).`,
    details: {
      radcheckQueryable: views.some((view) => view.name === "radcheck" && view.queryable),
      radreplyQueryable: views.some((view) => view.name === "radreply" && view.queryable),
      activeRadiusSessions: Number(sessions[0]?.count ?? 0),
      activeNasDevices: devices.length,
      nasHostsOutsideManagementCidrs: invalidHosts,
      nasDevicesMissingConfiguredSecret: missingSecrets,
      managementCidrsConfigured: cidrs.length > 0,
    },
  };
}

async function checkBillingAndPayments(): Promise<CheckResult> {
  const pendingIntents = await prisma.paymentIntent.count({
    where: { status: { in: ["NEEDS_RECONCILIATION", "REFUND_PENDING"] } },
  });
  const duplicateAllocations = await prisma.$queryRaw<[{ count: bigint }]>`
    SELECT COUNT(*)::bigint AS count
    FROM (
      SELECT payment."id"
      FROM "Payment" payment
      WHERE EXISTS (
        SELECT 1 FROM "ResellerWalletTransaction" wallet
        WHERE wallet."reference_type" = 'PAYMENT'
          AND wallet."reference_id" = payment."id"
      )
        AND (
          payment."invoice_id" IS NOT NULL
          OR EXISTS (SELECT 1 FROM "PaymentAllocation" allocation WHERE allocation."payment_id" = payment."id")
          OR EXISTS (
            SELECT 1 FROM "PaymentIntent" intent
            WHERE intent."payment_id" = payment."id" AND intent."invoice_id" IS NOT NULL
          )
        )
      UNION
      SELECT allocation."payment_id"
      FROM "PaymentAllocation" allocation
      JOIN "ResellerWalletTransaction" wallet
        ON wallet."reference_type" = 'PAYMENT'
       AND wallet."reference_id" = allocation."payment_id"
    ) duplicate_payments
  `;
  const sequences = await prisma.$queryRaw<Array<{
    prefix: string;
    fiscal_year: string;
    next_number: bigint;
    invoice_count: bigint;
    first_number: bigint | null;
    last_number: bigint | null;
    distinct_numbers: bigint;
    valid_prefix: boolean;
  }>>`
    SELECT sequence."prefix", sequence."fiscal_year", sequence."next_number",
           COUNT(invoice."id")::bigint AS invoice_count,
           MIN(substring(invoice."tax_invoice_number" from '([0-9]+)$')::bigint) AS first_number,
           MAX(substring(invoice."tax_invoice_number" from '([0-9]+)$')::bigint) AS last_number,
           COUNT(DISTINCT substring(invoice."tax_invoice_number" from '([0-9]+)$'))::bigint AS distinct_numbers,
           COALESCE(BOOL_AND(left(invoice."tax_invoice_number",
             length(sequence."prefix" || '-' || sequence."fiscal_year" || '-')) =
             sequence."prefix" || '-' || sequence."fiscal_year" || '-')
             FILTER (WHERE invoice."tax_invoice_number" IS NOT NULL), true) AS valid_prefix
    FROM "FiscalInvoiceSequence" sequence
    LEFT JOIN "Invoice" invoice
      ON invoice."tax_profile_id" = sequence."tax_profile_id"
     AND invoice."fiscal_year" = sequence."fiscal_year"
     AND invoice."tax_invoice_number" IS NOT NULL
    GROUP BY sequence."id", sequence."prefix", sequence."fiscal_year", sequence."next_number"
  `;
  const sequenceGaps: string[] = [];
  for (const sequence of sequences) {
    const expectedCount = Number(sequence.next_number) - 1;
    const continuous =
      Number(sequence.invoice_count) === expectedCount &&
      Number(sequence.distinct_numbers) === expectedCount &&
      (expectedCount === 0
        ? sequence.first_number === null && sequence.last_number === null
        : Number(sequence.first_number) === 1 && Number(sequence.last_number) === expectedCount) &&
      sequence.valid_prefix;
    if (!continuous) sequenceGaps.push(`${sequence.prefix}-${sequence.fiscal_year}`);
  }
  const providerActivity = await prisma.$queryRaw<Array<{ provider: string; last_webhook_payload_at: Date | null }>>`
    SELECT "provider"::text AS provider, MAX("updated_at") AS last_webhook_payload_at
    FROM "PaymentIntent"
    WHERE "raw_webhook_payload" IS NOT NULL
    GROUP BY "provider"
    ORDER BY "provider"
  `;
  const duplicateCount = Number(duplicateAllocations[0]?.count ?? 0);
  const severity: TriageSeverity =
    duplicateCount > 0 || sequenceGaps.length > 0 || pendingIntents > 0
      ? "CRITICAL"
      : "HEALTHY";
  return {
    severity,
    summary: `${pendingIntents} payment intent(s) need reconciliation/refund; ${duplicateCount} cross-allocated payment(s); ${sequenceGaps.length} invoice sequence gap(s).`,
    details: {
      needsReconciliationOrRefundPending: pendingIntents,
      duplicateInvoiceAndWalletAllocations: duplicateCount,
      invoiceSequenceGaps: sequenceGaps,
      paymentProviderWebhookPayloadRecency: providerActivity.map(({ provider, last_webhook_payload_at }) => ({
        provider,
        lastWebhookPayloadUpdatedAt: last_webhook_payload_at?.toISOString() ?? null,
      })),
    },
  };
}

async function checkNoc(): Promise<CheckResult> {
  const now = Date.now();
  const [criticalIncidents, unacknowledgedLos, latestZabbix, paymentProviderActivity] = await Promise.all([
    prisma.incident.count({
      where: {
        severity: { in: ["CRITICAL", "DISASTER"] },
        status: { notIn: ["RESOLVED", "CLOSED"] },
      },
    }),
    prisma.$queryRaw<[{ count: bigint }]>`
      SELECT COUNT(*)::bigint AS count
      FROM "NetworkAlertEvent" event
      LEFT JOIN "Incident" incident ON incident."id" = event."incident_id"
      WHERE event."source" = 'SNMP_OPTICAL'
        AND event."problem_state" = 'PROBLEM'
        AND (event."trigger_key" ILIKE '%LOS%' OR event."trigger_key" ILIKE '%-32%')
        AND (event."incident_id" IS NULL OR incident."acknowledged_at" IS NULL)
    `,
    prisma.networkAlertEvent.aggregate({
      where: { source: "ZABBIX" },
      _max: { processed_at: true },
    }),
    prisma.$queryRaw<Array<{ provider: string; last_webhook_payload_at: Date | null }>>`
      SELECT "provider"::text AS provider, MAX("updated_at") AS last_webhook_payload_at
      FROM "PaymentIntent"
      WHERE "raw_webhook_payload" IS NOT NULL
      GROUP BY "provider"
      ORDER BY "provider"
    `,
  ]);
  const zabbixAt = latestZabbix._max.processed_at;
  const zabbixAgeMinutes = zabbixAt ? Math.floor((now - zabbixAt.getTime()) / 60000) : null;
  const zabbixTimestampInFuture = Boolean(zabbixAt && zabbixAt.getTime() > now + 5 * 60 * 1000);
  const oldZabbix =
    zabbixAgeMinutes === null ||
    zabbixAgeMinutes * 60000 > MAX_ZABBIX_EVENT_AGE_MS ||
    zabbixTimestampInFuture;
  const opticalCount = Number(unacknowledgedLos[0]?.count ?? 0);
  const severity: TriageSeverity =
    criticalIncidents > 0 || opticalCount > 0
      ? "CRITICAL"
      : oldZabbix
        ? "DEGRADED"
        : "HEALTHY";
  return {
    severity,
    summary: `${criticalIncidents} active critical/disaster incident(s); ${opticalCount} unacknowledged LOS optical alert(s); Zabbix event age ${zabbixAgeMinutes ?? "unknown"} minute(s).`,
    details: {
      activeCriticalOrDisasterIncidents: criticalIncidents,
      unacknowledgedLosOrMinus32DbmAlerts: opticalCount,
      latestZabbixWebhookEventAt: zabbixAt?.toISOString() ?? null,
      zabbixWebhookEventAgeMinutes: zabbixAgeMinutes,
      zabbixTimestampInFuture,
      zabbixRecencyNote: "This is the most recently ingested alert event, not a webhook heartbeat.",
      paymentProviderWebhookPayloadRecency: paymentProviderActivity.map(({ provider, last_webhook_payload_at }) => ({
        provider,
        lastWebhookPayloadUpdatedAt: last_webhook_payload_at?.toISOString() ?? null,
      })),
    },
  };
}

async function runDiagnostics(): Promise<TriageReport> {
  const checks = await Promise.all([
    runCheck("postgres", "PostgreSQL and immutability", checkPostgres),
    runCheck("redis", "Redis", checkRedis),
    runCheck("provisioning", "Provisioning queue", checkProvisioningQueue),
    runCheck("radius_nas", "FreeRADIUS and NAS readiness", checkRadiusAndNas),
    runCheck("billing_payments", "Billing and payment integrity", checkBillingAndPayments),
    runCheck("noc", "NOC incidents and webhook recency", checkNoc),
  ]);
  return createTriageReport(checks);
}

function isMainModule(): boolean {
  const entrypoint = process.argv[1];
  return Boolean(entrypoint && fileURLToPath(import.meta.url) === resolve(entrypoint));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((argument) => !["--json", "--help"].includes(argument))) {
    console.error("Usage: npx tsx backend/scripts/live-incident-triage.ts [--json]");
    process.exitCode = 64;
    return;
  }
  if (args.includes("--help")) {
    console.log("Usage: npx tsx backend/scripts/live-incident-triage.ts [--json]");
    return;
  }
  try {
    const report = await runDiagnostics();
    console.log(renderTriageReport(report, args.includes("--json")));
    process.exitCode = report.overall === "CRITICAL" ? 2 : report.overall === "DEGRADED" ? 1 : 0;
  } finally {
    await prisma.$disconnect();
  }
}

if (isMainModule()) {
  void main().catch((error: unknown) => {
    console.error(`Incident triage failed: ${errorCode(error)}`);
    process.exitCode = 2;
  });
}
