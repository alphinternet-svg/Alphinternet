#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import {
  PaymentGatewayProvider,
  PaymentIntentStatus,
  Prisma,
  type PrismaClient,
} from "@prisma/client";
import dotenv from "dotenv";
import { Redis } from "ioredis";

// The documented command runs from the repository root, while the application
// normally loads .env from backend/. Load that file explicitly without ever
// reading it aloud or including its contents in an error.
dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)), quiet: true });

const QA_CUSTOMER_BUSINESS_ID = "PENNY-TEST-001";
const QA_CUSTOMER_EMAIL = "penny-test-001@alpha-network.invalid";
const QA_TAX_PROFILE_BUSINESS_ID = "PENNY-TEST-TAX-001";
const QA_RADIUS_PROFILE_BUSINESS_ID = "PENNY-TEST-RADIUS-001";
const QA_RADIUS_USER_BUSINESS_ID = "PENNY-TEST-RUSER-001";
const QA_USERNAME = "penny-test-001";
const QA_MARKER = "PENNY-TEST-001";
const QA_PACKAGE = "PENNY-TEST-001 PPPoE QA";
const QA_PERIOD = "PENNY-TEST-001";
const QA_INVOICE_DESCRIPTION = "PENNY-TEST-001 tax-inclusive BDT 10.00 launch verification";
const QA_ADDRESS = "PENNY-TEST-001 isolated QA address";
const QA_USER_AGENT = "AlphaNetwork-LaunchVerifier/PENNY-TEST-001";
const RUN_ID_PATTERN = /^[0-9a-f]{12}$/;
const TAX_NAME_PATTERN = /^PENNY-TEST QA TAX [0-9a-f]{12}$/;
const RADIUS_NAME_PATTERN = /^PENNY-TEST QA RADIUS [0-9a-f]{12}$/;
const CUSTOMER_NAME_PATTERN = /^PENNY-TEST QA CUSTOMER [0-9a-f]{12}$/;
const TAX_PREFIX_PATTERN = /^PENNY[0-9A-F]{8}$/;
const PENNY_AMOUNT = new Prisma.Decimal("10.00");
const PROVIDERS = ["bkash", "nagad", "sslcommerz"] as const;
const GATEWAY_PROVIDER = {
  bkash: PaymentGatewayProvider.BKASH,
  nagad: PaymentGatewayProvider.NAGAD,
  sslcommerz: PaymentGatewayProvider.SSLCOMMERZ,
} as const;

const TRIGGERS = [
  { table: "Invoice", name: "Invoice_issued_tax_immutable" },
  { table: "InvoiceItem", name: "InvoiceItem_issued_tax_immutable" },
  { table: "CreditNote", name: "credit_note_no_update" },
  { table: "CreditNote", name: "credit_note_no_delete" },
] as const;

type ProviderName = (typeof PROVIDERS)[number];
type Mode = "health" | "penny-test";

type CliOptions = {
  mode: Mode;
  provider?: ProviderName;
  taxProfile?: string;
  apiBaseUrl?: string;
  edgeBaseUrl?: string;
  timeoutSeconds: number;
  cleanup: boolean;
  json: boolean;
  help: boolean;
};

type LaunchErrorCode =
  | "usage"
  | "production_live_required"
  | "invalid_base_url"
  | "missing_configuration"
  | "database_configuration_required"
  | "fixture_exists"
  | "fixture_ownership_failed"
  | "tax_profile_not_found"
  | "tax_prefix_conflict"
  | "tax_profile_activation_failed"
  | "invoice_verification_failed"
  | "radius_activation_failed"
  | "radius_suspension_failed"
  | "provisioning_failed"
  | "invalid_checkout_url"
  | "payment_failed"
  | "payment_timeout"
  | "service_reactivation_timeout"
  | "session_verification_failed"
  | "pdf_http_error"
  | "pdf_invalid"
  | "http_request_failed"
  | "postgres_not_primary"
  | "freeradius_relation_missing"
  | "redis_unavailable"
  | "redis_role_unknown"
  | "edge_rate_limit_unverified"
  | "webhook_options_failed"
  | "webhook_rejection_failed"
  | "cleanup_failed"
  | "cleanup_trigger_restore_failed"
  | "configuration_invalid"
  | "operation_failed";

class LaunchError extends Error {
  constructor(
    readonly code: Exclude<LaunchErrorCode, "operation_failed">,
    message: string,
  ) {
    super(message);
    this.name = "LaunchError";
  }
}

function usage(): string {
  return [
    "Usage:",
    "  npx tsx backend/scripts/verify-production-launch.ts --mode health [--api-base-url URL] [--edge-base-url URL] [--json]",
    "  npx tsx backend/scripts/verify-production-launch.ts --mode penny-test --provider bkash|nagad|sslcommerz",
    "    [--tax-profile ID|BUSINESS_ID] [--api-base-url URL] [--timeout-seconds N] [--cleanup] [--json]",
    "",
    "Environment fallbacks: PENNY_TEST_TAX_PROFILE_ID, PENNY_TEST_API_BASE_URL,",
    "PENNY_TEST_EDGE_BASE_URL. Payment timeout defaults to 600 seconds.",
    "All modes require NODE_ENV=production and PAYMENT_GATEWAY_MODE=live.",
  ].join("\n");
}

function takeOptionValue(
  args: string[],
  index: number,
  inlineValue: string | undefined,
  flag: string,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (!inlineValue) throw new LaunchError("usage", `${flag} requires a value.`);
    return { value: inlineValue, nextIndex: index };
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new LaunchError("usage", `${flag} requires a value.`);
  }
  return { value, nextIndex: index + 1 };
}

function parseArgs(args: string[]): CliOptions {
  let mode: Mode | undefined;
  let provider: ProviderName | undefined;
  let taxProfile: string | undefined;
  let apiBaseUrl: string | undefined;
  let edgeBaseUrl: string | undefined;
  let timeoutSeconds = 600;
  let cleanup = false;
  let json = false;
  let help = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new LaunchError("usage", `Unexpected argument: ${argument}`);
    }
    const equals = argument.indexOf("=");
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : argument.slice(equals + 1);

    if (flag === "--json" || flag === "--cleanup") {
      if (inlineValue !== undefined) {
        throw new LaunchError("usage", `${flag} does not accept a value.`);
      }
      if (flag === "--json") json = true;
      else cleanup = true;
      continue;
    }

    if (!["--mode", "--provider", "--tax-profile", "--api-base-url", "--edge-base-url", "--timeout-seconds"].includes(flag)) {
      throw new LaunchError("usage", `Unknown option: ${flag}`);
    }
    const taken = takeOptionValue(args, index, inlineValue, flag);
    index = taken.nextIndex;
    const value = taken.value.trim();

    if (flag === "--mode") {
      if (mode !== undefined) throw new LaunchError("usage", "--mode may only be supplied once.");
      if (value !== "health" && value !== "penny-test") {
        throw new LaunchError("usage", "--mode must be health or penny-test.");
      }
      mode = value;
    } else if (flag === "--provider") {
      if (provider !== undefined) throw new LaunchError("usage", "--provider may only be supplied once.");
      if (!PROVIDERS.includes(value as ProviderName)) {
        throw new LaunchError("usage", "--provider must be bkash, nagad, or sslcommerz.");
      }
      provider = value as ProviderName;
    } else if (flag === "--tax-profile") {
      if (taxProfile !== undefined) throw new LaunchError("usage", "--tax-profile may only be supplied once.");
      taxProfile = value;
    } else if (flag === "--api-base-url") {
      if (apiBaseUrl !== undefined) throw new LaunchError("usage", "--api-base-url may only be supplied once.");
      apiBaseUrl = value;
    } else if (flag === "--edge-base-url") {
      if (edgeBaseUrl !== undefined) throw new LaunchError("usage", "--edge-base-url may only be supplied once.");
      edgeBaseUrl = value;
    } else {
      if (!/^[0-9]+$/.test(value)) {
        throw new LaunchError("usage", "--timeout-seconds must be a positive integer.");
      }
      timeoutSeconds = Number(value);
      if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86_400) {
        throw new LaunchError("usage", "--timeout-seconds must be between 1 and 86400.");
      }
    }
  }

  if (help) {
    return { mode: mode ?? "health", provider, taxProfile, apiBaseUrl, edgeBaseUrl, timeoutSeconds, cleanup, json, help };
  }
  if (!mode) throw new LaunchError("usage", "--mode is required.");
  if (mode === "penny-test" && !provider) {
    throw new LaunchError("usage", "--provider is required in penny-test mode.");
  }
  if (mode === "health" && provider) {
    throw new LaunchError("usage", "--provider is only valid in penny-test mode.");
  }
  if (mode === "health" && cleanup) {
    throw new LaunchError("usage", "--cleanup is only valid in penny-test mode.");
  }
  return { mode, provider, taxProfile, apiBaseUrl, edgeBaseUrl, timeoutSeconds, cleanup, json, help };
}

function assertProductionLive(): void {
  if (process.env.NODE_ENV !== "production" || process.env.PAYMENT_GATEWAY_MODE !== "live") {
    throw new LaunchError(
      "production_live_required",
      "Refusing to run: NODE_ENV must be production and PAYMENT_GATEWAY_MODE must be live.",
    );
  }
}

function normalizeBaseUrl(value: string, label: string, requireHttps: boolean): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && (requireHttps || url.protocol !== "http:")) {
      throw new Error("protocol");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error("credentials or query");
    }
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new LaunchError(
      "invalid_base_url",
      `${label} must be a valid ${requireHttps ? "HTTPS" : "HTTP or HTTPS"} base URL without credentials, query, or fragment.`,
    );
  }
}

function safeError(error: unknown): { code: string; message: string } {
  if (error instanceof LaunchError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const safeCode = /^P[0-9]{4}$/.test(error.code) ? error.code : "database_error";
    return { code: safeCode, message: `Database operation failed (${safeCode}); sensitive details were suppressed.` };
  }
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return { code: "database_connection_failed", message: "Database connection or configuration failed; sensitive details were suppressed." };
  }
  if (error instanceof Error && error.name === "ZodError") {
    return { code: "configuration_invalid", message: "Application configuration validation failed; sensitive details were suppressed." };
  }
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[a-z][a-z0-9_]*$/.test(error.code)
  ) {
    return { code: error.code, message: "A production safeguard failed; sensitive details were suppressed." };
  }
  if (error instanceof Error && (error.name === "FetchError" || error.name === "TimeoutError" || error.name === "AbortError")) {
    return { code: "http_request_failed", message: "An HTTP request failed or timed out; sensitive details were suppressed." };
  }
  return { code: "operation_failed", message: "Operation failed; sensitive error details were suppressed." };
}

function emitJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function emitCheckout(url: string, json: boolean): void {
  if (json) emitJson({ event: "checkout", url });
  else process.stdout.write(`CHECKOUT_URL: ${url}\n`);
}

async function httpRequest(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new LaunchError("http_request_failed", "HTTP request failed or timed out; no response details were printed.");
  }
}

async function runPostgresHealth(prisma: PrismaClient) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        // This transaction rejects every statement that would write data.
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const started = performance.now();
        const primary = await tx.$queryRaw<Array<{ in_recovery: boolean }>>`
          SELECT pg_is_in_recovery() AS in_recovery
        `;
        const latencyMs = Math.round((performance.now() - started) * 100) / 100;
        if (primary[0]?.in_recovery !== false) {
          throw new LaunchError("postgres_not_primary", "PostgreSQL connection is a replica or could not be verified as the primary.");
        }

        const relations = await tx.$queryRaw<Array<{ name: string; kind: string }>>`
          SELECT c.relname AS name, c.relkind::text AS kind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN ('radcheck', 'radreply', 'radacct')
        `;
        const byName = new Map(relations.map((relation) => [relation.name, relation.kind]));
        const verified: Record<string, string> = {};
        for (const name of ["radcheck", "radreply", "radacct"] as const) {
          const kind = byName.get(name);
          if (!kind) {
            throw new LaunchError("freeradius_relation_missing", `Required FreeRADIUS relation public.${name} is missing.`);
          }
          if (name === "radcheck") await tx.$queryRaw`SELECT * FROM "radcheck" LIMIT 0`;
          else if (name === "radreply") await tx.$queryRaw`SELECT * FROM "radreply" LIMIT 0`;
          else await tx.$queryRaw`SELECT * FROM "radacct" LIMIT 0`;
          verified[name] = kind;
        }
        return { ok: true, primary: true, latencyMs, relations: verified };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5_000, timeout: 20_000 },
    );
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

async function runRedisHealth(redisUrl: string) {
  if (!redisUrl) {
    return { ok: false, error: { code: "redis_unavailable", message: "REDIS_URL is not configured." } };
  }
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 5_000,
    commandTimeout: 5_000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    enableOfflineQueue: false,
  });
  try {
    await redis.connect();
    const started = performance.now();
    const pong = await redis.ping();
    const latencyMs = Math.round((performance.now() - started) * 100) / 100;
    if (pong !== "PONG") throw new LaunchError("redis_unavailable", "Redis did not return PONG.");
    const info = await redis.info("replication");
    const role = info.match(/^role:(.+)$/m)?.[1]?.trim();
    if (role !== "master" && role !== "slave" && role !== "replica") {
      throw new LaunchError("redis_role_unknown", "Redis replication role could not be verified.");
    }
    return { ok: true, latencyMs, role: role === "slave" ? "replica" : role };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  } finally {
    redis.disconnect();
  }
}

const RATE_LIMIT_HEADER_NAMES = [
  "retry-after",
  "x-ratelimit-policy",
  "x-ratelimit-status",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
] as const;

async function runEdgeHealth(edgeBaseUrl: string) {
  const url = new URL("/api/v1/", edgeBaseUrl).toString();
  const init: RequestInit = {
    method: "OPTIONS",
    headers: { accept: "*/*", "user-agent": "AlphaNetwork-LaunchVerifier-ReadOnly/1.0" },
  };
  const observedStatuses = new Set<number>();
  const headersSeen = new Set<string>();

  try {
    const response = await httpRequest(url, init, 5_000);
    observedStatuses.add(response.status);
    for (const name of RATE_LIMIT_HEADER_NAMES) {
      if (response.headers.get(name) && (name !== "retry-after" || response.status === 429)) {
        headersSeen.add(name);
      }
    }
    void response.body?.cancel();
    if (response.status === 429 && !headersSeen.has("retry-after")) {
      throw new LaunchError(
        "edge_rate_limit_unverified",
        "Nginx returned HTTP 429 without Retry-After; no response body was printed.",
      );
    }
    if (headersSeen.size === 0) {
      throw new LaunchError(
        "edge_rate_limit_unverified",
        "Nginx edge rate limiting could not be verified from response headers; no response body was printed.",
      );
    }
    return {
      ok: true,
      observedStatuses: [...observedStatuses].sort((a, b) => a - b),
      rateLimitHeaders: [...headersSeen].sort(),
    };
  } catch (error) {
    return { ok: false, observedStatuses: [...observedStatuses].sort((a, b) => a - b), error: safeError(error) };
  }
}

async function runWebhookHealth(apiBaseUrl: string, provider: ProviderName) {
  const url = new URL(`/api/v1/webhooks/payments/${provider}`, apiBaseUrl).toString();
  try {
    const options = await httpRequest(
      url,
      { method: "OPTIONS", headers: { accept: "*/*", "user-agent": "AlphaNetwork-LaunchVerifier-ReadOnly/1.0" } },
      8_000,
    );
    void options.body?.cancel();
    if (options.status < 200 || options.status >= 300) {
      throw new LaunchError("webhook_options_failed", `${provider} webhook OPTIONS did not succeed.`);
    }
    const post = await httpRequest(
      url,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "user-agent": "AlphaNetwork-LaunchVerifier-ReadOnly/1.0" },
        body: "{}",
      },
      10_000,
    );
    void post.body?.cancel();
    if (post.status !== 401 && post.status !== 403) {
      throw new LaunchError("webhook_rejection_failed", `${provider} unsigned webhook POST was not rejected with 401 or 403.`);
    }
    return { ok: true, optionsStatus: options.status, unsignedPostStatus: post.status };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

async function runHealth(options: CliOptions): Promise<Record<string, unknown>> {
  const apiValue = options.apiBaseUrl ?? process.env.PENNY_TEST_API_BASE_URL;
  const edgeValue = options.edgeBaseUrl ?? process.env.PENNY_TEST_EDGE_BASE_URL ?? apiValue;
  if (!apiValue) {
    throw new LaunchError("missing_configuration", "Health mode requires --api-base-url or PENNY_TEST_API_BASE_URL.");
  }
  const apiBaseUrl = normalizeBaseUrl(apiValue, "API base URL", false);
  const edgeBaseUrl = normalizeBaseUrl(edgeValue!, "Edge base URL", false);

  const [{ prisma }, { env }] = await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/config/env.js"),
  ]);
  try {
    const [postgres, redis, edge, ...webhookResults] = await Promise.all([
      runPostgresHealth(prisma),
      runRedisHealth(env.REDIS_URL),
      runEdgeHealth(edgeBaseUrl),
      ...PROVIDERS.map((provider) => runWebhookHealth(apiBaseUrl, provider)),
    ]);
    const webhooks = Object.fromEntries(
      PROVIDERS.map((provider, index) => [provider, webhookResults[index]]),
    );
    const ok = postgres.ok && redis.ok && edge.ok && PROVIDERS.every((provider) => webhooks[provider].ok);
    const freeradius = "relations" in postgres
      ? { ok: true, relations: postgres.relations }
      : { ok: false, error: postgres.error };
    return { mode: "health", status: ok ? "ok" : "failed", checks: { postgres, redis, freeradius, nginxEdge: edge, webhooks } };
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

async function loadPennyRuntime() {
  const [
    database,
    config,
    billingRepository,
    billingService,
    taxInvoice,
    paymentGateway,
    provisioning,
    provisioningWorker,
    radius,
    customerSession,
    aaaCache,
    bcrypt,
  ] = await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/config/env.js"),
    import("../src/modules/billing.prisma-repository.js"),
    import("../src/modules/billing.service.js"),
    import("../src/modules/tax-invoice.service.js"),
    import("../src/modules/payment-gateway.service.js"),
    import("../src/modules/provisioning.service.js"),
    import("../src/modules/provisioning-worker.js"),
    import("../src/modules/radius.js"),
    import("../src/modules/customer-auth-session.js"),
    import("../src/modules/radius-aaa-cache.service.js"),
    import("bcryptjs"),
  ]);
  return {
    prisma: database.prisma,
    env: config.env,
    PrismaBillingRepository: billingRepository.PrismaBillingRepository,
    BillingService: billingService.BillingService,
    createTaxProfile: taxInvoice.createTaxProfile,
    fiscalYearFor: taxInvoice.fiscalYearFor,
    initiatePaymentCheckout: paymentGateway.initiatePaymentCheckout,
    ProvisioningService: provisioning.ProvisioningService,
    runProvisioningTaskBatch: provisioningWorker.runProvisioningTaskBatch,
    getRadiusService: radius.getRadiusService,
    createSessionToken: customerSession.createSessionToken,
    hashSessionToken: customerSession.hashSessionToken,
    authenticateCustomerToken: customerSession.authenticateCustomerToken,
    customerSessionCookieName: customerSession.CUSTOMER_SESSION_COOKIE_NAME,
    radiusAaaCache: aaaCache.radiusAaaCache,
    hashPassword: bcrypt.hash,
  };
}

type PennyRuntime = Awaited<ReturnType<typeof loadPennyRuntime>>;

type OwnedFixture = {
  customer: { id: string; name: string } | null;
  taxProfile: { id: string; invoicePrefix: string } | null;
  radiusProfile: { id: string } | null;
  radiusUser: { id: string } | null;
  services: Array<{ id: string }>;
  subscriptions: Array<{ id: string }>;
  accounts: Array<{ id: string }>;
  customerSessions: Array<{ id: string }>;
  addresses: Array<{ id: string }>;
  contacts: Array<{ id: string }>;
  packages: Array<{ id: string }>;
  customerStatusHistory: Array<{ id: string }>;
  invitations: Array<{ id: string }>;
  invoices: Array<{ id: string }>;
  invoiceItems: Array<{ id: string }>;
  payments: Array<{ id: string }>;
  paymentIntents: Array<{ id: string }>;
  allocations: Array<{ id: string }>;
  creditNotes: Array<{ id: string }>;
  invoiceStatusHistory: Array<{ id: string }>;
  suspensionEvents: Array<{ id: string }>;
  reconnectionEvents: Array<{ id: string }>;
  tasks: Array<{ id: string }>;
  lifecycleEvents: Array<{ id: string }>;
  entitlements: Array<{ id: string }>;
  radiusSessions: Array<{ id: string }>;
  accountingRecords: Array<{ id: string }>;
  fiscalSequences: Array<{ id: string }>;
  rawRadacctRows: number;
  auditIds: string[];
};

function customerName(runId: string): string {
  return `PENNY-TEST QA CUSTOMER ${runId}`;
}

function taxProfileName(runId: string): string {
  return `PENNY-TEST QA TAX ${runId}`;
}

function radiusProfileName(runId: string): string {
  return `PENNY-TEST QA RADIUS ${runId}`;
}

function taxPrefix(runId: string): string {
  return `PENNY${runId.slice(-8).toUpperCase()}`;
}

function assertMoney(value: Prisma.Decimal, code: Exclude<LaunchErrorCode, "operation_failed">, message: string): void {
  if (!value.equals(PENNY_AMOUNT)) throw new LaunchError(code, message);
}

async function reservedParentsExist(prisma: PrismaClient): Promise<boolean> {
  const [customer, taxProfile, radiusProfile, radiusUser, accounting] = await Promise.all([
    prisma.customer.findUnique({ where: { business_id: QA_CUSTOMER_BUSINESS_ID }, select: { id: true } }),
    prisma.taxProfile.findUnique({ where: { business_id: QA_TAX_PROFILE_BUSINESS_ID }, select: { id: true } }),
    prisma.radiusProfile.findUnique({ where: { business_id: QA_RADIUS_PROFILE_BUSINESS_ID }, select: { id: true } }),
    prisma.radiusUser.findUnique({ where: { username: QA_USERNAME }, select: { id: true } }),
    prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM "radacct" WHERE "username" = ${QA_USERNAME}
    `,
  ]);
  return Boolean(customer || taxProfile || radiusProfile || radiusUser || accounting[0]?.count);
}

async function loadOwnedFixture(
  db: Prisma.TransactionClient,
  expectedRunId?: string,
): Promise<OwnedFixture | null> {
  const empty = (): OwnedFixture => ({
    customer: null,
    taxProfile: null,
    radiusProfile: null,
    radiusUser: null,
    services: [],
    subscriptions: [],
    accounts: [],
    customerSessions: [],
    addresses: [],
    contacts: [],
    packages: [],
    customerStatusHistory: [],
    invitations: [],
    invoices: [],
    invoiceItems: [],
    payments: [],
    paymentIntents: [],
    allocations: [],
    creditNotes: [],
    invoiceStatusHistory: [],
    suspensionEvents: [],
    reconnectionEvents: [],
    tasks: [],
    lifecycleEvents: [],
    entitlements: [],
    radiusSessions: [],
    accountingRecords: [],
    fiscalSequences: [],
    rawRadacctRows: 0,
    auditIds: [],
  });

  const customerRow = await db.customer.findUnique({
    where: { business_id: QA_CUSTOMER_BUSINESS_ID },
    select: { id: true, name: true, email: true },
  });
  if (customerRow) {
    if (customerRow.email !== QA_CUSTOMER_EMAIL || !CUSTOMER_NAME_PATTERN.test(customerRow.name)) {
      throw new LaunchError("fixture_ownership_failed", "PENNY-TEST-001 does not match the script ownership markers; nothing was deleted.");
    }
    if (expectedRunId && customerRow.name !== customerName(expectedRunId)) return null;
  }

  const taxRow = await db.taxProfile.findUnique({
    where: { business_id: QA_TAX_PROFILE_BUSINESS_ID },
    select: { id: true, name: true, invoice_prefix: true },
  });
  if (taxRow) {
    if (!TAX_NAME_PATTERN.test(taxRow.name) || !TAX_PREFIX_PATTERN.test(taxRow.invoice_prefix)) {
      throw new LaunchError("fixture_ownership_failed", "The reserved QA tax profile does not match script ownership markers; nothing was deleted.");
    }
    if (expectedRunId && taxRow.name !== taxProfileName(expectedRunId)) {
      if (customerRow?.name === customerName(expectedRunId)) {
        throw new LaunchError("fixture_ownership_failed", "The current QA customer references another run's tax identity; cleanup was refused.");
      }
      return null;
    }
  }

  const radiusProfileRow = await db.radiusProfile.findUnique({
    where: { business_id: QA_RADIUS_PROFILE_BUSINESS_ID },
    select: { id: true, name: true },
  });
  if (radiusProfileRow) {
    if (!RADIUS_NAME_PATTERN.test(radiusProfileRow.name)) {
      throw new LaunchError("fixture_ownership_failed", "The reserved QA RADIUS profile does not match script ownership markers; nothing was deleted.");
    }
    if (expectedRunId && radiusProfileRow.name !== radiusProfileName(expectedRunId)) {
      if (customerRow?.name === customerName(expectedRunId)) {
        throw new LaunchError("fixture_ownership_failed", "The current QA customer references another run's RADIUS identity; cleanup was refused.");
      }
      return null;
    }
  }

  const radiusUserRow = await db.radiusUser.findUnique({
    where: { username: QA_USERNAME },
    select: { id: true, business_id: true, full_name: true, customer_id: true, radius_profile_id: true },
  });
  if (radiusUserRow) {
    if (
      radiusUserRow.business_id !== QA_RADIUS_USER_BUSINESS_ID ||
      !radiusUserRow.full_name ||
      !CUSTOMER_NAME_PATTERN.test(radiusUserRow.full_name) ||
      radiusUserRow.radius_profile_id !== radiusProfileRow?.id ||
      (customerRow ? radiusUserRow.customer_id !== customerRow.id : radiusUserRow.customer_id !== null)
    ) {
      throw new LaunchError("fixture_ownership_failed", "The reserved QA RADIUS user does not match script ownership markers; nothing was deleted.");
    }
    if (expectedRunId && radiusUserRow.full_name !== customerName(expectedRunId)) {
      throw new LaunchError("fixture_ownership_failed", "The reserved QA RADIUS user belongs to another run; cleanup was refused.");
    }
  }

  const rawRadacct = await db.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count FROM "radacct" WHERE "username" = ${QA_USERNAME}
  `;
  const rawRadacctRows = rawRadacct[0]?.count ?? 0;
  if (rawRadacctRows > 0 && !customerRow && !radiusUserRow) {
    throw new LaunchError("fixture_ownership_failed", "Reserved QA accounting rows have no verifiable script-owned parent; cleanup was refused.");
  }

  const fixture = empty();
  fixture.customer = customerRow ? { id: customerRow.id, name: customerRow.name } : null;
  fixture.taxProfile = taxRow ? { id: taxRow.id, invoicePrefix: taxRow.invoice_prefix } : null;
  fixture.radiusProfile = radiusProfileRow ? { id: radiusProfileRow.id } : null;
  fixture.radiusUser = radiusUserRow ? { id: radiusUserRow.id } : null;
  fixture.rawRadacctRows = rawRadacctRows;

  if (!customerRow && !taxRow && !radiusProfileRow && !radiusUserRow && rawRadacctRows === 0) return null;
  if (!customerRow) return fixture;

  const customerId = customerRow.id;
  const services = await db.customerService.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, service_type: true, package_name: true },
  });
  if (services.some((service) => service.customer_id !== customerId || service.service_type !== "INTERNET" || service.package_name !== QA_PACKAGE)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified service; cleanup was refused.");
  }
  fixture.services = services.map(({ id }) => ({ id }));
  const serviceIds = services.map(({ id }) => id);

  const subscriptions = await db.subscription.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, package_name: true },
  });
  if (subscriptions.some((subscription) => subscription.customer_id !== customerId || subscription.package_name !== QA_PACKAGE)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified subscription; cleanup was refused.");
  }
  fixture.subscriptions = subscriptions.map(({ id }) => ({ id }));
  const subscriptionIds = subscriptions.map(({ id }) => id);

  const account = await db.customerAccount.findUnique({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, email: true },
  });
  const emailAccount = await db.customerAccount.findUnique({
    where: { email: QA_CUSTOMER_EMAIL },
    select: { id: true, customer_id: true, email: true },
  });
  if ((account && (account.email !== QA_CUSTOMER_EMAIL || account.customer_id !== customerId)) || (emailAccount && emailAccount.customer_id !== customerId)) {
    throw new LaunchError("fixture_ownership_failed", "The reserved QA customer account is not exclusively owned by this fixture; cleanup was refused.");
  }
  if (account) {
    fixture.accounts = [{ id: account.id }];
    const sessions = await db.customerSession.findMany({ where: { account_id: account.id }, select: { id: true } });
    fixture.customerSessions = sessions.map(({ id }) => ({ id }));
  }

  const addresses = await db.customerAddress.findMany({ where: { customer_id: customerId }, select: { id: true, address_line_1: true } });
  if (addresses.some((address) => address.address_line_1 !== QA_ADDRESS)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified address; cleanup was refused.");
  }
  fixture.addresses = addresses.map(({ id }) => ({ id }));

  const contacts = await db.customerContact.findMany({ where: { customer_id: customerId }, select: { id: true, name: true, email: true } });
  if (contacts.some((contact) => !contact.name.includes(QA_MARKER) && contact.email !== QA_CUSTOMER_EMAIL)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified contact; cleanup was refused.");
  }
  fixture.contacts = contacts.map(({ id }) => ({ id }));

  const packages = await db.customerPackage.findMany({ where: { customer_id: customerId }, select: { id: true, package_name: true } });
  if (packages.some((row) => row.package_name !== QA_PACKAGE)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified package row; cleanup was refused.");
  }
  fixture.packages = packages.map(({ id }) => ({ id }));

  const statusHistory = await db.customerStatusHistory.findMany({ where: { customer_id: customerId }, select: { id: true, reason: true } });
  if (statusHistory.some((row) => !row.reason?.includes(QA_MARKER))) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has unverified status history; cleanup was refused.");
  }
  fixture.customerStatusHistory = statusHistory.map(({ id }) => ({ id }));

  const invitations = await db.customerInvitation.findMany({ where: { customer_id: customerId }, select: { id: true, email: true } });
  if (invitations.some((row) => row.email !== QA_CUSTOMER_EMAIL)) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified invitation; cleanup was refused.");
  }
  fixture.invitations = invitations.map(({ id }) => ({ id }));

  const invoices = await db.invoice.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, subscription_id: true, period: true, amount: true, total: true, tax_profile_id: true, tax_pricing_mode: true, tax_invoice_number: true },
  });
  if (invoices.length > 0 && (!taxRow || invoices.some((invoice) =>
    invoice.customer_id !== customerId ||
    invoice.period !== QA_PERIOD ||
    invoice.tax_profile_id !== taxRow.id ||
    invoice.tax_pricing_mode !== "TAX_INCLUSIVE" ||
    (invoice.subscription_id !== null && !subscriptionIds.includes(invoice.subscription_id)) ||
    !invoice.tax_invoice_number?.startsWith(`${taxRow.invoice_prefix}-`)
  ))) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified invoice; cleanup was refused.");
  }
  for (const invoice of invoices) {
    assertMoney(invoice.amount, "fixture_ownership_failed", "A QA invoice amount is not BDT 10.00; cleanup was refused.");
    assertMoney(invoice.total, "fixture_ownership_failed", "A QA invoice total is not BDT 10.00; cleanup was refused.");
  }
  fixture.invoices = invoices.map(({ id }) => ({ id }));
  const invoiceIds = invoices.map(({ id }) => id);
  const invoiceNumbers = new Map(invoices.map((invoice) => [invoice.id, invoice.tax_invoice_number]));

  const invoiceItems = invoiceIds.length
    ? await db.invoiceItem.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true, invoice_id: true, description: true, amount: true } })
    : [];
  if (invoiceItems.some((item) => !invoiceIds.includes(item.invoice_id) || item.description !== QA_INVOICE_DESCRIPTION)) {
    throw new LaunchError("fixture_ownership_failed", "A QA invoice item is unverified; cleanup was refused.");
  }
  for (const item of invoiceItems) assertMoney(item.amount, "fixture_ownership_failed", "A QA invoice item is not BDT 10.00; cleanup was refused.");
  fixture.invoiceItems = invoiceItems.map(({ id }) => ({ id }));

  const payments = await db.payment.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, invoice_id: true, amount: true },
  });
  if (payments.some((payment) => payment.customer_id !== customerId || !payment.invoice_id || !invoiceIds.includes(payment.invoice_id))) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified payment; cleanup was refused.");
  }
  for (const payment of payments) assertMoney(payment.amount, "fixture_ownership_failed", "A QA payment is not BDT 10.00; cleanup was refused.");
  fixture.payments = payments.map(({ id }) => ({ id }));
  const paymentIds = payments.map(({ id }) => id);

  const intents = await db.paymentIntent.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, customer_service_id: true, invoice_id: true, amount: true, currency: true, idempotency_key: true },
  });
  if (intents.some((intent) =>
    intent.customer_id !== customerId ||
    !serviceIds.includes(intent.customer_service_id) ||
    !intent.invoice_id ||
    !invoiceIds.includes(intent.invoice_id) ||
    intent.currency !== "BDT" ||
    !intent.idempotency_key.startsWith("penny-test:")
  )) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified payment intent; cleanup was refused.");
  }
  for (const intent of intents) assertMoney(intent.amount, "fixture_ownership_failed", "A QA payment intent is not BDT 10.00; cleanup was refused.");
  fixture.paymentIntents = intents.map(({ id }) => ({ id }));

  const allocations = invoiceIds.length
    ? await db.paymentAllocation.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true, invoice_id: true, payment_id: true, amount: true } })
    : [];
  if (allocations.some((allocation) => !invoiceIds.includes(allocation.invoice_id) || !paymentIds.includes(allocation.payment_id))) {
    throw new LaunchError("fixture_ownership_failed", "A QA payment allocation is unverified; cleanup was refused.");
  }
  for (const allocation of allocations) assertMoney(allocation.amount, "fixture_ownership_failed", "A QA allocation is not BDT 10.00; cleanup was refused.");
  fixture.allocations = allocations.map(({ id }) => ({ id }));

  const creditNotes = invoiceIds.length
    ? await db.creditNote.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true, invoice_id: true, original_tax_invoice_number: true } })
    : [];
  if (creditNotes.some((note) => !note.invoice_id || invoiceNumbers.get(note.invoice_id) !== note.original_tax_invoice_number)) {
    throw new LaunchError("fixture_ownership_failed", "A QA credit note is unverified; cleanup was refused.");
  }
  fixture.creditNotes = creditNotes.map(({ id }) => ({ id }));

  const invoiceStatusHistory = invoiceIds.length
    ? await db.invoiceStatusHistory.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true } })
    : [];
  fixture.invoiceStatusHistory = invoiceStatusHistory.map(({ id }) => ({ id }));
  const suspensionEvents = invoiceIds.length
    ? await db.suspensionEvent.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true } })
    : [];
  fixture.suspensionEvents = suspensionEvents.map(({ id }) => ({ id }));
  const reconnectionEvents = invoiceIds.length
    ? await db.reconnectionEvent.findMany({ where: { invoice_id: { in: invoiceIds } }, select: { id: true } })
    : [];
  fixture.reconnectionEvents = reconnectionEvents.map(({ id }) => ({ id }));

  const tasks = await db.provisioningTask.findMany({
    where: { customer_id: customerId },
    select: { id: true, customer_id: true, customer_service_id: true, action: true, idempotency_key: true },
  });
  if (tasks.some((task) =>
    task.customer_id !== customerId ||
    !task.customer_service_id ||
    !serviceIds.includes(task.customer_service_id) ||
    !["ACTIVATE", "SUSPEND", "REACTIVATE_PPPOE_USER"].includes(task.action) ||
    !(task.idempotency_key?.startsWith("penny-test:") || task.idempotency_key?.startsWith(`renewal-reactivate:${task.customer_service_id}:`))
  )) {
    throw new LaunchError("fixture_ownership_failed", "The QA customer has an unverified provisioning task; cleanup was refused.");
  }
  fixture.tasks = tasks.map(({ id }) => ({ id }));

  const lifecycleEvents = serviceIds.length
    ? await db.billingLifecycleEvent.findMany({ where: { service_id: { in: serviceIds } }, select: { id: true, service_id: true } })
    : [];
  if (lifecycleEvents.some((event) => !serviceIds.includes(event.service_id))) {
    throw new LaunchError("fixture_ownership_failed", "A QA lifecycle event is unverified; cleanup was refused.");
  }
  fixture.lifecycleEvents = lifecycleEvents.map(({ id }) => ({ id }));

  const entitlementScopes: Prisma.RadiusEntitlementWhereInput[] = [{ customer_id: customerId }];
  if (radiusProfileRow) entitlementScopes.push({ radius_profile_id: radiusProfileRow.id });
  if (radiusUserRow) entitlementScopes.push({ radius_user_id: radiusUserRow.id });
  const entitlements = await db.radiusEntitlement.findMany({
    where: { OR: entitlementScopes },
    select: { id: true, customer_id: true, customer_service_id: true, subscription_id: true, radius_user_id: true, radius_profile_id: true },
  });
  if (entitlements.some((entitlement) =>
    entitlement.customer_id !== customerId ||
    !entitlement.customer_service_id ||
    !serviceIds.includes(entitlement.customer_service_id) ||
    !entitlement.subscription_id ||
    !subscriptionIds.includes(entitlement.subscription_id) ||
    entitlement.radius_user_id !== radiusUserRow?.id ||
    entitlement.radius_profile_id !== radiusProfileRow?.id
  )) {
    throw new LaunchError("fixture_ownership_failed", "A QA RADIUS entitlement is unverified; cleanup was refused.");
  }
  fixture.entitlements = entitlements.map(({ id }) => ({ id }));

  if (radiusUserRow) {
    const sessions = await db.radiusAccountSession.findMany({ where: { radius_user_id: radiusUserRow.id }, select: { id: true } });
    fixture.radiusSessions = sessions.map(({ id }) => ({ id }));
    const accounting = await db.radiusAccountingRecord.findMany({ where: { radius_user_id: radiusUserRow.id }, select: { id: true } });
    fixture.accountingRecords = accounting.map(({ id }) => ({ id }));
  }

  const fiscalSequences = taxRow
    ? await db.fiscalInvoiceSequence.findMany({ where: { tax_profile_id: taxRow.id }, select: { id: true, tax_profile_id: true, prefix: true } })
    : [];
  if (fiscalSequences.some((sequence) => sequence.tax_profile_id !== taxRow?.id || sequence.prefix !== taxRow?.invoice_prefix)) {
    throw new LaunchError("fixture_ownership_failed", "A QA fiscal sequence is unverified; cleanup was refused.");
  }
  fixture.fiscalSequences = fiscalSequences.map(({ id }) => ({ id }));

  fixture.auditIds = [...new Set([
    customerRow.id,
    ...(taxRow ? [taxRow.id] : []),
    ...(radiusProfileRow ? [radiusProfileRow.id] : []),
    ...(radiusUserRow ? [radiusUserRow.id] : []),
    ...fixture.services.map(({ id }) => id),
    ...fixture.subscriptions.map(({ id }) => id),
    ...fixture.accounts.map(({ id }) => id),
    ...fixture.customerSessions.map(({ id }) => id),
    ...fixture.addresses.map(({ id }) => id),
    ...fixture.contacts.map(({ id }) => id),
    ...fixture.packages.map(({ id }) => id),
    ...fixture.customerStatusHistory.map(({ id }) => id),
    ...fixture.invitations.map(({ id }) => id),
    ...fixture.invoices.map(({ id }) => id),
    ...fixture.invoiceItems.map(({ id }) => id),
    ...fixture.payments.map(({ id }) => id),
    ...fixture.paymentIntents.map(({ id }) => id),
    ...fixture.allocations.map(({ id }) => id),
    ...fixture.creditNotes.map(({ id }) => id),
    ...fixture.invoiceStatusHistory.map(({ id }) => id),
    ...fixture.suspensionEvents.map(({ id }) => id),
    ...fixture.reconnectionEvents.map(({ id }) => id),
    ...fixture.tasks.map(({ id }) => id),
    ...fixture.lifecycleEvents.map(({ id }) => id),
    ...fixture.entitlements.map(({ id }) => id),
    ...fixture.radiusSessions.map(({ id }) => id),
    ...fixture.accountingRecords.map(({ id }) => id),
    ...fixture.fiscalSequences.map(({ id }) => id),
  ])];
  return fixture;
}

async function triggerState(tx: Prisma.TransactionClient): Promise<Map<string, string>> {
  const rows = await tx.$queryRaw<Array<{ name: string; enabled: string }>>`
    SELECT tg.tgname AS name, tg.tgenabled::text AS enabled
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('Invoice', 'InvoiceItem', 'CreditNote')
      AND tg.tgname IN (
        'Invoice_issued_tax_immutable',
        'InvoiceItem_issued_tax_immutable',
        'credit_note_no_update',
        'credit_note_no_delete'
      )
      AND NOT tg.tgisinternal
  `;
  return new Map(rows.map((row) => [row.name, row.enabled]));
}

async function verifyTriggersEnabled(tx: Prisma.TransactionClient): Promise<void> {
  const state = await triggerState(tx);
  for (const trigger of TRIGGERS) {
    if (state.get(trigger.name) !== "O") {
      throw new LaunchError("cleanup_trigger_restore_failed", "An invoice immutability trigger could not be verified as restored; the cleanup transaction was rolled back.");
    }
  }
}

async function cleanupOwnedFixture(prisma: PrismaClient, expectedRunId?: string): Promise<number> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '30s'`;
        const fixture = await loadOwnedFixture(tx, expectedRunId);
        if (!fixture) return 0;

        let removed = 0;
        const add = (result: { count: number }): void => { removed += result.count; };
        const deleteIds = async (
          ids: string[],
          operation: (values: string[]) => Promise<{ count: number }>,
        ): Promise<void> => {
          if (ids.length > 0) add(await operation(ids));
        };
        const auditDelete = (): Promise<{ count: number }> => tx.auditLog.deleteMany({
          where: {
            OR: [
              ...(fixture.auditIds.length ? [{ entity_id: { in: fixture.auditIds } }] : []),
              { user_agent: QA_USER_AGENT },
            ],
          },
        });

        const deleteRows = async (): Promise<void> => {
          // Payment intents must release their unique payment link first.
          if (fixture.customer) {
            add(await tx.paymentIntent.deleteMany({ where: { customer_id: fixture.customer.id } }));
          } else {
            await deleteIds(fixture.paymentIntents.map(({ id }) => id), (ids) => tx.paymentIntent.deleteMany({ where: { id: { in: ids } } }));
          }
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.paymentAllocation.deleteMany({ where: { invoice_id: { in: ids } } }));
          await deleteIds(fixture.payments.map(({ id }) => id), (ids) => tx.payment.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.creditNote.deleteMany({ where: { invoice_id: { in: ids } } }));
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.invoiceStatusHistory.deleteMany({ where: { invoice_id: { in: ids } } }));
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.suspensionEvent.deleteMany({ where: { invoice_id: { in: ids } } }));
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.reconnectionEvent.deleteMany({ where: { invoice_id: { in: ids } } }));
          await deleteIds(fixture.invoiceItems.map(({ id }) => id), (ids) => tx.invoiceItem.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.invoices.map(({ id }) => id), (ids) => tx.invoice.deleteMany({ where: { id: { in: ids } } }));

          if (fixture.customer) add(await tx.provisioningTask.deleteMany({ where: { customer_id: fixture.customer.id } }));
          else await deleteIds(fixture.tasks.map(({ id }) => id), (ids) => tx.provisioningTask.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.services.map(({ id }) => id), (ids) => tx.billingLifecycleEvent.deleteMany({ where: { service_id: { in: ids } } }));

          await deleteIds(fixture.accountingRecords.map(({ id }) => id), (ids) => tx.radiusAccountingRecord.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.radiusSessions.map(({ id }) => id), (ids) => tx.radiusAccountSession.deleteMany({ where: { id: { in: ids } } }));
          if (fixture.rawRadacctRows > 0) {
            removed += await tx.$executeRaw`DELETE FROM "radacct" WHERE "username" = ${QA_USERNAME}`;
          }
          await deleteIds(fixture.entitlements.map(({ id }) => id), (ids) => tx.radiusEntitlement.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.radiusUser ? [fixture.radiusUser.id] : [], (ids) => tx.radiusUser.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.radiusProfile ? [fixture.radiusProfile.id] : [], (ids) => tx.radiusProfile.deleteMany({ where: { id: { in: ids } } }));

          if (fixture.customer) add(await tx.customerService.deleteMany({ where: { customer_id: fixture.customer.id } }));
          else await deleteIds(fixture.services.map(({ id }) => id), (ids) => tx.customerService.deleteMany({ where: { id: { in: ids } } }));
          if (fixture.customer) add(await tx.subscription.deleteMany({ where: { customer_id: fixture.customer.id } }));
          else await deleteIds(fixture.subscriptions.map(({ id }) => id), (ids) => tx.subscription.deleteMany({ where: { id: { in: ids } } }));

          await deleteIds(fixture.accounts.map(({ id }) => id), (ids) => tx.customerSession.deleteMany({ where: { account_id: { in: ids } } }));
          await deleteIds(fixture.accounts.map(({ id }) => id), (ids) => tx.customerAccount.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.invitations.map(({ id }) => id), (ids) => tx.customerInvitation.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.contacts.map(({ id }) => id), (ids) => tx.customerContact.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.addresses.map(({ id }) => id), (ids) => tx.customerAddress.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.packages.map(({ id }) => id), (ids) => tx.customerPackage.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.customerStatusHistory.map(({ id }) => id), (ids) => tx.customerStatusHistory.deleteMany({ where: { id: { in: ids } } }));

          await deleteIds(fixture.fiscalSequences.map(({ id }) => id), (ids) => tx.fiscalInvoiceSequence.deleteMany({ where: { id: { in: ids } } }));
          await deleteIds(fixture.taxProfile ? [fixture.taxProfile.id] : [], (ids) => tx.taxProfile.deleteMany({ where: { id: { in: ids } } }));

          // Task-scoped worker audits can be written as a task completes. Sweep
          // once after task deletion and once more immediately before commit.
          add(await auditDelete());
          await deleteIds(fixture.customer ? [fixture.customer.id] : [], (ids) => tx.customer.deleteMany({ where: { id: { in: ids } } }));
          add(await auditDelete());
        };

        if (fixture.invoices.length > 0) {
          const initial = await triggerState(tx);
          if (TRIGGERS.some((trigger) => initial.get(trigger.name) !== "O")) {
            throw new LaunchError("cleanup_failed", "One or more invoice immutability triggers were already disabled; cleanup was refused without changing trigger state.");
          }
          await tx.$executeRaw`ALTER TABLE "Invoice" DISABLE TRIGGER "Invoice_issued_tax_immutable"`;
          await tx.$executeRaw`ALTER TABLE "InvoiceItem" DISABLE TRIGGER "InvoiceItem_issued_tax_immutable"`;
          await tx.$executeRaw`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_update"`;
          await tx.$executeRaw`ALTER TABLE "CreditNote" DISABLE TRIGGER "credit_note_no_delete"`;
          try {
            await deleteRows();
          } finally {
            // Transactional DDL means a failure here also rolls the disable
            // statements back, but explicitly restore and verify before commit.
            await tx.$executeRaw`ALTER TABLE "Invoice" ENABLE TRIGGER "Invoice_issued_tax_immutable"`;
            await tx.$executeRaw`ALTER TABLE "InvoiceItem" ENABLE TRIGGER "InvoiceItem_issued_tax_immutable"`;
            await tx.$executeRaw`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_update"`;
            await tx.$executeRaw`ALTER TABLE "CreditNote" ENABLE TRIGGER "credit_note_no_delete"`;
            await verifyTriggersEnabled(tx);
          }
        } else {
          await deleteRows();
        }

        const [customer, taxProfile, radiusProfile, radiusUser] = await Promise.all([
          tx.customer.findUnique({ where: { business_id: QA_CUSTOMER_BUSINESS_ID }, select: { id: true } }),
          tx.taxProfile.findUnique({ where: { business_id: QA_TAX_PROFILE_BUSINESS_ID }, select: { id: true } }),
          tx.radiusProfile.findUnique({ where: { business_id: QA_RADIUS_PROFILE_BUSINESS_ID }, select: { id: true } }),
          tx.radiusUser.findUnique({ where: { username: QA_USERNAME }, select: { id: true } }),
        ]);
        const remainingRadacct = await tx.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count FROM "radacct" WHERE "username" = ${QA_USERNAME}
        `;
        if (customer || taxProfile || radiusProfile || radiusUser || (remainingRadacct[0]?.count ?? 0) !== 0) {
          throw new LaunchError("cleanup_failed", "QA fixture verification found remaining owned rows; the cleanup transaction was rolled back.");
        }
        return removed;
      },
      { maxWait: 5_000, timeout: 60_000 },
    );
  } catch (error) {
    if (error instanceof LaunchError && error.code === "cleanup_trigger_restore_failed") throw error;
    throw new LaunchError("cleanup_failed", "QA cleanup failed or was refused; the transaction was rolled back and sensitive details were suppressed.");
  }
}

async function verifyRadiusState(
  prisma: PrismaClient,
  expected: "active" | "reject",
): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ attribute: string; op: string; value: string }>>`
    SELECT "attribute", "op", "value"
    FROM "radcheck"
    WHERE "username" = ${QA_USERNAME}
  `;
  const reject = rows.some((row) => row.attribute === "Auth-Type" && row.op === ":=" && row.value === "Reject");
  const password = rows.some((row) => row.attribute === "Crypt-Password" && row.op === ":=" && Boolean(row.value));
  if (expected === "active" && (!password || reject)) {
    throw new LaunchError("radius_activation_failed", "The QA PPPoE identity was not authorized in radcheck.");
  }
  if (expected === "reject" && (!reject || password)) {
    throw new LaunchError("radius_suspension_failed", "The suspended QA identity did not produce exactly Auth-Type := Reject in radcheck.");
  }
  if (expected === "active") {
    const replies = await prisma.$queryRaw<Array<{ attribute: string; value: string }>>`
      SELECT "attribute", "value" FROM "radreply" WHERE "username" = ${QA_USERNAME}
    `;
    if (!replies.some((row) => row.attribute === "Mikrotik-Rate-Limit" && row.value === "10M/10M")) {
      throw new LaunchError("radius_activation_failed", "The active QA identity did not expose the expected radreply rate limit.");
    }
  }
}

async function runScopedTask(runtime: PennyRuntime, taskId: string): Promise<void> {
  const task = await runtime.prisma.provisioningTask.findUnique({
    where: { id: taskId },
    select: { business_id: true },
  });
  if (!task) {
    throw new LaunchError("provisioning_failed", "The scoped QA provisioning task no longer exists.");
  }
  const result = await runtime.runProvisioningTaskBatch({ taskIds: [taskId] });
  // The worker reports business_id values, while taskIds accepts database IDs.
  if (result.completed.includes(task.business_id)) return;

  const deadline = Date.now() + 35_000;
  while (Date.now() <= deadline) {
    const current = await runtime.prisma.provisioningTask.findUnique({
      where: { id: taskId },
      select: { status: true },
    });
    if (current?.status === "COMPLETED") return;
    if (current?.status === "FAILED" || current?.status === "BLOCKED") {
      throw new LaunchError("provisioning_failed", "The scoped QA provisioning task failed or was blocked.");
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new LaunchError("provisioning_failed", "The QA provisioning task did not complete; no unscoped worker was started.");
}

function validateCheckoutUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("unsafe");
    return url.toString();
  } catch {
    throw new LaunchError("invalid_checkout_url", "The payment adapter returned an invalid or non-HTTPS checkout URL; it was not printed.");
  }
}

async function fetchQaInvoicePdf(
  runtime: PennyRuntime,
  apiBaseUrl: string,
  invoiceId: string,
  customerId: string,
): Promise<number> {
  const token = runtime.createSessionToken();
  const tokenHash = runtime.hashSessionToken(token);
  const session = await runtime.prisma.customerSession.create({
    data: {
      account: { connect: { customer_id: customerId } },
      token_hash: tokenHash,
      expires_at: new Date(Date.now() + 15 * 60_000),
      user_agent: QA_USER_AGENT,
    },
    select: { id: true },
  });
  try {
    const authenticated = await runtime.authenticateCustomerToken(token);
    if (!authenticated || authenticated.customerId !== customerId) {
      throw new LaunchError("session_verification_failed", "The newly created QA customer session could not be authenticated.");
    }
    const url = new URL(`/api/v1/billing/invoices/${encodeURIComponent(invoiceId)}/pdf`, apiBaseUrl).toString();
    const response = await httpRequest(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/pdf",
          cookie: `${runtime.customerSessionCookieName}=${encodeURIComponent(token)}`,
          "user-agent": QA_USER_AGENT,
        },
      },
      30_000,
    );
    if (response.status !== 200) {
      void response.body?.cancel();
      throw new LaunchError("pdf_http_error", `QA invoice PDF request returned HTTP ${response.status}.`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length <= 5 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new LaunchError("pdf_invalid", "QA invoice PDF response did not begin with %PDF-.");
    }
    return bytes.length;
  } finally {
    await runtime.prisma.customerSession.updateMany({
      where: { id: session.id, token_hash: tokenHash },
      data: { revoked_at: new Date() },
    }).catch(() => undefined);
  }
}

type FixtureState = { customerCreated: boolean };

async function executePennyTest(
  runtime: PennyRuntime,
  options: CliOptions & { provider: ProviderName; taxProfile: string; apiBaseUrl: string },
  runId: string,
  fixtureState: FixtureState,
) {
  if (runtime.env.NODE_ENV !== "production" || runtime.env.PAYMENT_GATEWAY_MODE !== "live") {
    throw new LaunchError("production_live_required", "Loaded application configuration is not production/live.");
  }
  if (runtime.env.BILLING_DATA_SOURCE !== "database" || runtime.env.RADIUS_DATA_SOURCE !== "database" || runtime.env.CUSTOMER_DATA_SOURCE !== "database") {
    throw new LaunchError("database_configuration_required", "Billing, RADIUS, and customer data sources must all use the production database.");
  }

  const source = await runtime.prisma.taxProfile.findFirst({
    where: { OR: [{ id: options.taxProfile }, { business_id: options.taxProfile }], active: true },
    select: {
      id: true,
      business_id: true,
      legal_name: true,
      registered_address: true,
      bin_number: true,
      vat_rate: true,
      sd_rate: true,
      levy_rate: true,
      vat_on_sd: true,
      invoice_prefix: true,
      active: true,
    },
  });
  if (!source || !source.active || !source.legal_name || !source.registered_address || !source.bin_number) {
    throw new LaunchError("tax_profile_not_found", "The selected active production Mushak tax profile was not found or is incomplete.");
  }

  const fiscalYear = runtime.fiscalYearFor(new Date());
  const prefix = taxPrefix(runId);
  const [prefixProfile, prefixSequence] = await Promise.all([
    runtime.prisma.taxProfile.findFirst({ where: { invoice_prefix: prefix }, select: { id: true } }),
    runtime.prisma.fiscalInvoiceSequence.findFirst({ where: { prefix, fiscal_year: fiscalYear }, select: { id: true } }),
  ]);
  if (prefixProfile || prefixSequence) {
    throw new LaunchError("tax_prefix_conflict", "The generated QA fiscal prefix is already in use; no fixture was created.");
  }

  const customer = await runtime.prisma.customer.create({
    data: {
      business_id: QA_CUSTOMER_BUSINESS_ID,
      name: customerName(runId),
      email: QA_CUSTOMER_EMAIL,
      type: "HOME",
      status: "ACTIVE",
      billing_status: "CURRENT",
    },
    select: { id: true },
  });
  fixtureState.customerCreated = true;
  await runtime.prisma.customerAddress.create({
    data: {
      customer_id: customer.id,
      label: QA_MARKER,
      address_line_1: QA_ADDRESS,
      city: "Dhaka",
      area: "QA",
      district: "Dhaka",
      division: "Dhaka",
      postal_code: "1200",
      is_primary: true,
    },
  });
  await runtime.prisma.customerAccount.create({
    data: {
      customer_id: customer.id,
      email: QA_CUSTOMER_EMAIL,
      password_hash: await runtime.hashPassword(randomBytes(32).toString("base64url"), 10),
      is_active: true,
      email_verified_at: new Date(),
    },
  });

  // createTaxProfile(active: true) deactivates every active production profile.
  // Create inactive, then activate only this exact QA row.
  const qaTaxProfile = await runtime.createTaxProfile({
    businessId: QA_TAX_PROFILE_BUSINESS_ID,
    name: taxProfileName(runId),
    legalName: source.legal_name,
    registeredAddress: source.registered_address,
    binNumber: source.bin_number,
    vatRate: source.vat_rate,
    sdRate: source.sd_rate,
    levyRate: source.levy_rate,
    vatOnSd: source.vat_on_sd,
    invoicePrefix: prefix,
    active: false,
  });
  const activated = await runtime.prisma.taxProfile.updateMany({
    where: { id: qaTaxProfile.id, business_id: QA_TAX_PROFILE_BUSINESS_ID, active: false },
    data: { active: true },
  });
  if (activated.count !== 1) {
    throw new LaunchError("tax_profile_activation_failed", "Only the isolated QA tax profile could not be activated.");
  }

  const billing = new runtime.BillingService(new runtime.PrismaBillingRepository());
  const subscription = await billing.createSubscription({
    customerId: customer.id,
    packageName: QA_PACKAGE,
    billingCycle: "MONTHLY",
    status: "ACTIVE",
    gracePeriodDays: 0,
  });
  const service = await runtime.prisma.customerService.create({
    data: {
      customer_id: customer.id,
      subscription_id: subscription.id,
      service_type: "INTERNET",
      package_name: QA_PACKAGE,
      status: "PENDING_ACTIVATION",
    },
    select: { id: true },
  });

  const invoice = await billing.createInvoice({
    customerId: customer.id,
    subscriptionId: subscription.id,
    period: QA_PERIOD,
    amount: 10,
    taxProfileId: qaTaxProfile.id,
    taxPricingMode: "TAX_INCLUSIVE",
    status: "DUE",
    description: QA_INVOICE_DESCRIPTION,
  });
  const issued = await runtime.prisma.invoice.findUnique({
    where: { id: invoice.id },
    select: { total: true, amount: true, tax_issued_at: true, tax_invoice_number: true, tax_pricing_mode: true, tax_snapshot: true },
  });
  const snapshot = issued?.tax_snapshot as { pricingMode?: string } | null;
  if (
    !issued ||
    !issued.tax_issued_at ||
    !issued.tax_invoice_number?.startsWith(`${prefix}-${fiscalYear}-`) ||
    issued.tax_pricing_mode !== "TAX_INCLUSIVE" ||
    snapshot?.pricingMode !== "TAX_INCLUSIVE"
  ) {
    throw new LaunchError("invoice_verification_failed", "The QA Mushak invoice was not issued with the isolated fiscal prefix and inclusive pricing.");
  }
  assertMoney(issued.amount, "invoice_verification_failed", "The QA invoice amount was not exactly BDT 10.00.");
  assertMoney(issued.total, "invoice_verification_failed", "The QA invoice total was not exactly BDT 10.00.");

  const radius = runtime.getRadiusService();
  const qaRadiusProfile = await radius.createProfile({
    businessId: QA_RADIUS_PROFILE_BUSINESS_ID,
    name: radiusProfileName(runId),
    serviceClass: "PPPOE",
    bandwidthProfile: "10M/10M",
    sessionTimeout: 3_600,
    ipPool: "penny-test-qa-pool",
    status: "ACTIVE",
  });
  const qaRadiusUser = await radius.createUser({
    businessId: QA_RADIUS_USER_BUSINESS_ID,
    customerId: customer.id,
    username: QA_USERNAME,
    fullName: customerName(runId),
    password: randomBytes(32).toString("base64url"),
    radiusProfileId: qaRadiusProfile.id,
    status: "ACTIVE",
  });

  const provisioning = new runtime.ProvisioningService();
  const activation = await provisioning.activateService({
    customerServiceId: service.id,
    subscriptionId: subscription.id,
    radiusProfileId: qaRadiusProfile.id,
    username: qaRadiusUser.username,
    idempotencyKey: `penny-test:${runId}:activate`,
  });
  await runScopedTask(runtime, activation.task.id);
  await verifyRadiusState(runtime.prisma, "active");

  const suspensionKey = `penny-test:${runId}:suspend`;
  await provisioning.suspendService({
    customerId: customer.id,
    customerServiceId: service.id,
    reason: `${QA_MARKER} launch verification suspension`,
    idempotencyKey: suspensionKey,
  });
  const suspensionTask = await runtime.prisma.provisioningTask.findUnique({
    where: { idempotency_key: suspensionKey },
    select: { id: true, customer_id: true, customer_service_id: true, action: true },
  });
  if (
    !suspensionTask ||
    suspensionTask.customer_id !== customer.id ||
    suspensionTask.customer_service_id !== service.id ||
    suspensionTask.action !== "SUSPEND"
  ) {
    throw new LaunchError("provisioning_failed", "The QA suspension task could not be scoped to the selected service.");
  }
  await runScopedTask(runtime, suspensionTask.id);
  await verifyRadiusState(runtime.prisma, "reject");

  const checkout = await runtime.initiatePaymentCheckout({
    provider: GATEWAY_PROVIDER[options.provider],
    invoiceId: invoice.id,
    customerServiceId: service.id,
    customerId: customer.id,
    durationDays: 30,
    idempotencyKey: `penny-test:${runId}:${options.provider}:checkout`,
  });
  if (!checkout.redirectUrl) {
    throw new LaunchError("invalid_checkout_url", "The payment adapter did not return a checkout URL; nothing was printed.");
  }
  const checkoutUrl = validateCheckoutUrl(checkout.redirectUrl);
  emitCheckout(checkoutUrl, options.json);

  const timeoutMs = options.timeoutSeconds * 1_000;
  const pollStarted = Date.now();
  let verifiedAt: Date | null = null;
  while (Date.now() - pollStarted < timeoutMs) {
    const intent = await runtime.prisma.paymentIntent.findFirst({
      where: { id: checkout.id, customer_id: customer.id, customer_service_id: service.id, invoice_id: invoice.id },
      select: { status: true, verified_at: true, amount: true, currency: true },
    });
    if (!intent) throw new LaunchError("payment_failed", "The QA payment intent disappeared before verification.");
    assertMoney(intent.amount, "payment_failed", "The QA payment intent amount changed from BDT 10.00.");
    if (intent.currency !== "BDT") throw new LaunchError("payment_failed", "The QA payment intent currency is not BDT.");
    if (intent.status === PaymentIntentStatus.VERIFIED) {
      verifiedAt = intent.verified_at ?? new Date();
      break;
    }
    if (intent.status === PaymentIntentStatus.FAILED || intent.status === PaymentIntentStatus.EXPIRED || intent.status === PaymentIntentStatus.REFUNDED) {
      throw new LaunchError("payment_failed", `The QA payment intent ended in ${intent.status}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, timeoutMs - (Date.now() - pollStarted))));
  }
  if (!verifiedAt) {
    throw new LaunchError("payment_timeout", `Payment was not verified within ${options.timeoutSeconds} seconds.`);
  }

  const reactivationDeadline = verifiedAt.getTime() + 30_000;
  let reactivationMs: number | null = null;
  let radiusReactivationMs: number | null = null;
  while (Date.now() <= reactivationDeadline) {
    const renewed = await runtime.prisma.customerService.findFirst({
      where: { id: service.id, customer_id: customer.id },
      select: { status: true, deletedAt: true },
    });
    if (renewed?.status === "ACTIVE" && !renewed.deletedAt && reactivationMs === null) {
      reactivationMs = Date.now() - verifiedAt.getTime();
    }
    if (reactivationMs !== null && radiusReactivationMs === null) {
      try {
        await verifyRadiusState(runtime.prisma, "active");
        radiusReactivationMs = Date.now() - verifiedAt.getTime();
      } catch (error) {
        if (!(error instanceof LaunchError) || error.code !== "radius_activation_failed") throw error;
      }
    }
    if (reactivationMs !== null && radiusReactivationMs !== null) break;
    if (Date.now() < reactivationDeadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, reactivationDeadline - Date.now())));
    }
  }
  if (reactivationMs === null) {
    throw new LaunchError("service_reactivation_timeout", "CustomerService was not ACTIVE within 30 seconds after payment verification.");
  }
  if (radiusReactivationMs === null) {
    throw new LaunchError("radius_activation_failed", "RADIUS authorization was not restored within 30 seconds after payment verification.");
  }

  const pdfBytes = await fetchQaInvoicePdf(runtime, options.apiBaseUrl, invoice.id, customer.id);
  return {
    mode: "penny-test",
    status: "ok",
    provider: options.provider,
    customerBusinessId: QA_CUSTOMER_BUSINESS_ID,
    sourceTaxProfileBusinessId: source.business_id,
    invoiceId: invoice.id,
    taxInvoiceNumber: issued.tax_invoice_number,
    invoiceTotal: issued.total.toFixed(2),
    currency: "BDT",
    paymentStatus: "VERIFIED",
    serviceReactivationMs: reactivationMs,
    radiusReactivationMs,
    pdfVerified: true,
    pdfBytes,
  };
}

async function runPennyTest(options: CliOptions): Promise<Record<string, unknown>> {
  const taxProfile = options.taxProfile ?? process.env.PENNY_TEST_TAX_PROFILE_ID;
  const apiValue = options.apiBaseUrl ?? process.env.PENNY_TEST_API_BASE_URL;
  if (!taxProfile) {
    throw new LaunchError("missing_configuration", "Penny mode requires --tax-profile or PENNY_TEST_TAX_PROFILE_ID.");
  }
  if (!apiValue) {
    throw new LaunchError("missing_configuration", "Penny mode requires --api-base-url or PENNY_TEST_API_BASE_URL.");
  }
  const apiBaseUrl = normalizeBaseUrl(apiValue, "API base URL", true);
  const runtime = await loadPennyRuntime();
  const runId = randomBytes(6).toString("hex");
  const fixtureState: FixtureState = { customerCreated: false };
  let result: Record<string, unknown> | undefined;
  let testFailure: unknown;
  let cleanupFailure: unknown;
  let removedRecords = 0;

  try {
    if (options.cleanup) {
      removedRecords += await cleanupOwnedFixture(runtime.prisma);
    } else if (await reservedParentsExist(runtime.prisma)) {
      throw new LaunchError("fixture_exists", "PENNY-TEST-001 or a reserved QA identity already exists; use --cleanup only after verifying script ownership.");
    }
    result = await executePennyTest(
      runtime,
      { ...options, provider: options.provider!, taxProfile, apiBaseUrl },
      runId,
      fixtureState,
    );
  } catch (error) {
    testFailure = error;
  } finally {
    if (options.cleanup) {
      try {
        removedRecords += await cleanupOwnedFixture(runtime.prisma, runId);
      } catch (error) {
        cleanupFailure = error;
      }
    }
    await runtime.radiusAaaCache.disconnect().catch(() => undefined);
    await runtime.prisma.$disconnect().catch(() => undefined);
  }

  if (cleanupFailure) {
    throw new LaunchError(
      "cleanup_failed",
      testFailure
        ? "Penny verification failed and QA cleanup also failed; inspect the reserved QA identities before retrying. No sensitive details were printed."
        : "Penny verification completed but QA cleanup failed; inspect the reserved QA identities before retrying. No sensitive details were printed.",
    );
  }
  if (testFailure) {
    if (!options.cleanup && fixtureState.customerCreated && testFailure instanceof LaunchError) {
      throw new LaunchError(testFailure.code, `${testFailure.message} The QA fixture was retained; rerun with --cleanup to remove verified script-owned rows.`);
    }
    throw testFailure;
  }
  return {
    ...result!,
    cleanup: options.cleanup ? "completed" : "not_requested",
    ...(options.cleanup ? { cleanupRemovedRecords: removedRecords } : {}),
  };
}

async function main(): Promise<void> {
  let json = false;
  try {
    const options = parseArgs(process.argv.slice(2));
    json = options.json;
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return;
    }
    assertProductionLive();
    const { assertProductionSafeguards } = await import("../src/config/env.js");
    await assertProductionSafeguards();
    const result = options.mode === "health" ? await runHealth(options) : await runPennyTest(options);
    if (json) emitJson(result);
    else if (options.mode === "health") {
      const status = result.status === "ok" ? "OK" : "FAILED";
      process.stdout.write(`HEALTH ${status}\n`);
      for (const [name, value] of Object.entries(result.checks as Record<string, { ok: boolean }>)) {
        process.stdout.write(`${name}: ${value.ok ? "OK" : "FAILED"}\n`);
      }
    } else {
      process.stdout.write(`PENNY TEST OK: ${result.taxInvoiceNumber} BDT ${result.invoiceTotal}; payment VERIFIED; service ACTIVE; RADIUS restored; PDF verified.\n`);
      process.stdout.write(`Cleanup: ${String(result.cleanup)}\n`);
    }
    if (result.status !== "ok") process.exitCode = 1;
  } catch (error) {
    const failure = safeError(error);
    if (json) emitJson({ status: "failed", error: failure });
    else process.stderr.write(`ERROR [${failure.code}]: ${failure.message}\n`);
    process.exitCode = 1;
  }
}

void main();
