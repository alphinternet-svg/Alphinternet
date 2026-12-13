import "dotenv/config";
import ipaddr from "ipaddr.js";
import { z } from "zod";

const oidSchema = z.string().regex(/^\d+(\.\d+){1,127}$/);
const opticalProfileOverrideSchema = z
  .object({
    rxOid: oidSchema.optional(),
    txOid: oidSchema.optional(),
    rxScale: z.number().finite().optional(),
    rxOffset: z.number().finite().optional(),
    txScale: z.number().finite().optional(),
    txOffset: z.number().finite().optional(),
    rxStringPattern: z.string().min(1).optional(),
    txStringPattern: z.string().min(1).optional(),
    stateOid: oidSchema.optional(),
    losValues: z.array(z.number().int()).optional(),
    dyingGaspValues: z.array(z.number().int()).optional(),
    healthyValues: z.array(z.number().int()).optional(),
  })
  .strict();

function isStrongZabbixWebhookSecret(secret: string): boolean {
  const value = secret.trim();
  let bytes: Buffer;
  if (/^[a-f\d]{64,}$/i.test(value) && value.length % 2 === 0) {
    bytes = Buffer.from(value, "hex");
  } else if (/^[A-Za-z0-9_-]{43,}$/.test(value)) {
    bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) return false;
  } else {
    return false;
  }
  return bytes.length >= 32 && new Set(bytes).size >= 12;
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
    REQUIRE_SHARED_REDIS_CACHE: z
      .enum(["true", "false"])
      .default(process.env.NODE_ENV === "production" ? "true" : "false")
      .transform((value) => value === "true"),
    ENABLE_IN_PROCESS_SCHEDULER: z
      .enum(["true", "false"])
      .default(process.env.NODE_ENV === "production" ? "false" : "true")
      .transform((value) => value === "true"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    API_PORT: z.coerce.number().default(4000),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24).default(8),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    AUTH_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:5173,http://127.0.0.1:5173")
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),
    TRUSTED_NETWORKS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    VPN_NETWORKS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    ATTENDANCE_OFFICE_IP_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    TRUSTED_PROXY_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    NETWORK_ACCESS_ENABLED: z
      .enum(["true", "false"])
      .default(process.env.NODE_ENV === "production" ? "true" : "false")
      .transform((value) => value === "true"),
    CUSTOMER_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    RESEND_API_KEY: z.string().default(""),
    RESEND_EMAIL_FROM: z.string().default(""),
    CUSTOMER_INVITATION_BASE_URL: z
      .string()
      .default("http://localhost:5173/customer-auth/activate"),
    CUSTOMER_INVITATION_TTL_HOURS: z
      .string()
      .default("72")
      .transform((value) => {
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed <= 0) return 72;
        return Math.min(168, Math.max(1, Math.round(parsed)));
      }),
    BILLING_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    BILLING_TIME_ZONE: z.string().default("UTC"),
    BILLING_FISCAL_YEAR_START_MONTH: z.coerce.number().int().min(1).max(12).default(7),
    BILLING_LIFECYCLE_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(60_000),
    PAYMENT_RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(60_000),
    PROVISIONING_WORKER_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(30_000),
    RADIUS_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    REDIS_URL: z.string().default(""),
    AAA_CACHE_TTL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
    AAA_CACHE_TIMEOUT_MS: z.coerce.number().int().min(25).max(5000).default(150),
    RADIUS_ACCOUNTING_BATCH_MAX: z.coerce.number().int().min(1).max(5000).default(500),
    IPAM_PREFIX_QUARANTINE_HOURS: z.coerce.number().min(0).max(8760).default(72),
    IPAM_RESERVATION_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
    LEAD_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    COMMUNICATION_LOG_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    TICKET_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    EMPLOYEE_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    INVENTORY_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    ZABBIX_DATA_SOURCE: z.enum(["database", "mock"]).default("database"),
    ZABBIX_URL: z.string().default(""),
    ZABBIX_API_TOKEN: z.string().default(""),
    ZABBIX_API_USERNAME: z.string().default(""),
    ZABBIX_API_PASSWORD: z.string().default(""),
    ZABBIX_WEBHOOK_SOURCE_INSTANCE: z.string().trim().min(1).max(128).default("default"),
    ZABBIX_VERIFY_TLS: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    ZABBIX_WEBHOOK_SECRET: z.string().min(1).default("zabbix-mock-webhook-secret"),
    ZABBIX_WEBHOOK_IP_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    TELEMETRY_MODE: z.enum(["mock", "live"]).default("mock"),
    OPTICAL_POLL_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(0),
    OPTICAL_SNMP_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(1_500),
    OPTICAL_SNMP_RETRIES: z.coerce.number().int().min(0).max(5).default(1),
    OPTICAL_PROFILE_OVERRIDES: z
      .string()
      .default("{}")
      .transform((value, context) => {
        try {
          const parsed = z
            .record(z.string(), opticalProfileOverrideSchema)
            .safeParse(JSON.parse(value));
          if (!parsed.success) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message:
                "OPTICAL_PROFILE_OVERRIDES must be a JSON object of valid profile overrides.",
            });
            return z.NEVER;
          }
          return parsed.data;
        } catch {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "OPTICAL_PROFILE_OVERRIDES must contain valid JSON.",
          });
          return z.NEVER;
        }
      }),
    RADIUS_COA_DATA_SOURCE: z.enum(["mock", "live"]).default("mock"),
    HARDWARE_PROVISIONING_MODE: z.enum(["dry-run", "test", "live"]).default("dry-run"),
    OLT_SSH_MANAGEMENT_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    OLT_SSH_CREDENTIALS_JSON: z.string().default("{}"),
    OLT_SSH_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(10_000),
    OLT_SSH_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(15_000),
    OLT_SSH_MAX_OUTPUT_BYTES: z.coerce.number().int().min(1_024).max(262_144).default(65_536),
    MIKROTIK_COA_HOST: z.string().default(""),
    MIKROTIK_COA_PORT: z.coerce.number().int().min(1).max(65535).default(3799),
    MIKROTIK_COA_SECRET: z.string().default(""),
    NAS_SECRET_ENCRYPTION_KEY: z.string().default(""),
    PAYMENT_GATEWAY_MODE: z.enum(["mock", "sandbox", "live"]).default("mock"),
    PAYMENT_CHECKOUT_CALLBACK_BASE_URL: z
      .string()
      .url()
      .default("http://localhost:5173/payments/return"),
    PAYMENT_WEBHOOK_BASE_URL: z.string().url().default("http://localhost:4000"),
    BKASH_WEBHOOK_IP_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    NAGAD_WEBHOOK_IP_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    SSLCOMMERZ_WEBHOOK_IP_CIDRS: z
      .string()
      .default("")
      .transform((value) =>
        value
          .split(",")
          .map((cidr) => cidr.trim())
          .filter(Boolean),
      ),
    BKASH_BASE_URL: z
      .string()
      .url()
      .default("https://tokenized.sandbox.bka.sh/v2/tokenized-checkout"),
    BKASH_APP_KEY: z.string().default(""),
    BKASH_APP_SECRET: z.string().default(""),
    BKASH_USERNAME: z.string().default(""),
    BKASH_PASSWORD: z.string().default(""),
    BKASH_WEBHOOK_SECRET: z.string().default("bkash-mock-webhook-secret"),
    BKASH_SNS_TOPIC_ARN: z.string().default(""),
    PAYMENT_WEBHOOK_SECRET: z.string().default(""),
    NAGAD_BASE_URL: z
      .string()
      .url()
      .default("https://sandbox-ssl.mynagad.com:10061/remote-payment-gateway-1.0/api/dfs"),
    NAGAD_MERCHANT_ID: z.string().default(""),
    NAGAD_PRIVATE_KEY: z.string().default(""),
    NAGAD_MERCHANT_PRIVATE_KEY: z.string().default(""),
    NAGAD_PG_PUBLIC_KEY: z.string().default(""),
    NAGAD_MERCHANT_IP: z.string().default("127.0.0.1"),
    SSLCOMMERZ_BASE_URL: z.string().url().default("https://sandbox.sslcommerz.com"),
    SSLCOMMERZ_STORE_ID: z.string().default(""),
    SSLCOMMERZ_STORE_PASSWD: z.string().default(""),
    SSLCOMMERZ_STORE_PASSWORD: z.string().default("sslcommerz-mock-store-password"),
  })
  .superRefine((values, context) => {
    for (const cidr of values.ATTENDANCE_OFFICE_IP_CIDRS) {
      try {
        ipaddr.parseCIDR(cidr);
      } catch {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ATTENDANCE_OFFICE_IP_CIDRS"],
          message: `Configure office attendance networks as valid CIDRs: ${cidr}`,
        });
      }
    }
    for (const [setting, cidrs] of Object.entries({
      BKASH_WEBHOOK_IP_CIDRS: values.BKASH_WEBHOOK_IP_CIDRS,
      NAGAD_WEBHOOK_IP_CIDRS: values.NAGAD_WEBHOOK_IP_CIDRS,
      SSLCOMMERZ_WEBHOOK_IP_CIDRS: values.SSLCOMMERZ_WEBHOOK_IP_CIDRS,
      ZABBIX_WEBHOOK_IP_CIDRS: values.ZABBIX_WEBHOOK_IP_CIDRS,
    })) {
      for (const cidr of cidrs) {
        try {
          ipaddr.parseCIDR(cidr);
        } catch {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [setting],
            message: `Configure ${setting} as valid CIDRs: ${cidr}`,
          });
        }
      }
    }
    for (const [setting, value] of Object.entries({
      PAYMENT_CHECKOUT_CALLBACK_BASE_URL: values.PAYMENT_CHECKOUT_CALLBACK_BASE_URL,
      PAYMENT_WEBHOOK_BASE_URL: values.PAYMENT_WEBHOOK_BASE_URL,
      BKASH_BASE_URL: values.BKASH_BASE_URL,
      NAGAD_BASE_URL: values.NAGAD_BASE_URL,
      SSLCOMMERZ_BASE_URL: values.SSLCOMMERZ_BASE_URL,
    })) {
      if (!["http:", "https:"].includes(new URL(value).protocol)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [setting],
          message: `${setting} must use HTTP or HTTPS.`,
        });
      }
    }
    if (values.NODE_ENV === "production" && values.PAYMENT_GATEWAY_MODE === "mock") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PAYMENT_GATEWAY_MODE"],
        message: "Mock payment gateways cannot be enabled in production.",
      });
    }
    if (
      values.NODE_ENV === "production" &&
      values.ZABBIX_WEBHOOK_SECRET === "zabbix-mock-webhook-secret"
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ZABBIX_WEBHOOK_SECRET"],
        message: "Replace the mock Zabbix webhook secret before running in production.",
      });
    }
    if (values.NODE_ENV === "production") {
      if (!isStrongZabbixWebhookSecret(values.ZABBIX_WEBHOOK_SECRET)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ZABBIX_WEBHOOK_SECRET"],
          message:
            "Production Zabbix webhook secrets must be a cryptographically random 32-byte hex or base64url value.",
        });
      }
      if (values.ZABBIX_WEBHOOK_IP_CIDRS.length === 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ZABBIX_WEBHOOK_IP_CIDRS"],
          message: "Configure allowed Zabbix webhook source CIDRs in production.",
        });
      }
      if (!values.ZABBIX_VERIFY_TLS) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ZABBIX_VERIFY_TLS"],
          message: "Zabbix TLS certificate verification cannot be disabled in production.",
        });
      }
      if (values.ZABBIX_URL.trim()) {
        try {
          if (new URL(values.ZABBIX_URL.trim()).protocol !== "https:") {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["ZABBIX_URL"],
              message: "ZABBIX_URL must use HTTPS in production.",
            });
          }
        } catch {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["ZABBIX_URL"],
            message: "ZABBIX_URL must be a valid HTTPS URL in production.",
          });
        }
      }
    }
    if (
      values.NODE_ENV === "production" &&
      values.PAYMENT_GATEWAY_MODE === "live" &&
      values.BKASH_APP_KEY &&
      !values.BKASH_SNS_TOPIC_ARN
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["BKASH_SNS_TOPIC_ARN"],
        message: "Configure the bKash SNS TopicArn before enabling live payments.",
      });
    }
    if (
      values.NODE_ENV === "production" &&
      values.PAYMENT_GATEWAY_MODE === "live" &&
      values.NAGAD_MERCHANT_ID &&
      (!(values.NAGAD_PRIVATE_KEY || values.NAGAD_MERCHANT_PRIVATE_KEY) || !values.NAGAD_PG_PUBLIC_KEY)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["NAGAD_PRIVATE_KEY"],
        message: "Configure both Nagad RSA keys before enabling live payments.",
      });
    }
    if (
      values.NODE_ENV === "production" &&
      values.PAYMENT_GATEWAY_MODE !== "mock" &&
      values.SSLCOMMERZ_STORE_ID &&
      (values.SSLCOMMERZ_STORE_PASSWD || values.SSLCOMMERZ_STORE_PASSWORD) ===
        "sslcommerz-mock-store-password"
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SSLCOMMERZ_STORE_PASSWD"],
        message: "Replace the mock SSLCommerz store password before enabling sandbox or live payments.",
      });
    }
    for (const origin of values.AUTH_ALLOWED_ORIGINS) {
      let valid = false;
      try {
        const parsed = new URL(origin);
        valid = parsed.origin === origin && ["http:", "https:"].includes(parsed.protocol);
      } catch {
        valid = false;
      }
      if (!valid) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["AUTH_ALLOWED_ORIGINS"],
          message: `Configure browser origins as exact HTTP(S) origins: ${origin}`,
        });
      }
    }
    if (values.NODE_ENV === "production" && !values.NETWORK_ACCESS_ENABLED) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["NETWORK_ACCESS_ENABLED"],
        message: "Network access control cannot be disabled in production.",
      });
    }
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: values.BILLING_TIME_ZONE });
    } catch {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["BILLING_TIME_ZONE"],
        message: "Configure BILLING_TIME_ZONE as a valid IANA timezone.",
      });
    }
    if (
      values.NODE_ENV === "production" &&
      values.TRUSTED_NETWORKS.length === 0 &&
      values.VPN_NETWORKS.length === 0
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUSTED_NETWORKS"],
        message: "Configure trusted or VPN CIDRs before running in production.",
      });
    }
    if (values.NODE_ENV === "production" && values.TRUSTED_PROXY_CIDRS.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUSTED_PROXY_CIDRS"],
        message: "Configure reverse proxy CIDRs before running in production.",
      });
    }
    const hasLocalDevelopmentOrigin = values.AUTH_ALLOWED_ORIGINS.some((origin) => {
      try {
        const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, "");
        return ["localhost", "127.0.0.1", "::1"].includes(hostname);
      } catch {
        return false;
      }
    });
    if (values.NODE_ENV === "production" && hasLocalDevelopmentOrigin) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_ALLOWED_ORIGINS"],
        message: "Replace local development origins with explicit production frontend origins.",
      });
    }
  });

export const env = envSchema.parse(process.env);

export type ProductionSafeguardOptions = {
  nodeEnv?: "development" | "test" | "production";
  requireSharedRedisCache?: boolean;
  redisUrl?: string;
  databaseUrl?: string;
  customerDataSource?: "database" | "mock";
  billingDataSource?: "database" | "mock";
  leadDataSource?: "database" | "mock";
  communicationLogDataSource?: "database" | "mock";
  ticketDataSource?: "database" | "mock";
  employeeDataSource?: "database" | "mock";
  inventoryDataSource?: "database" | "mock";
  zabbixDataSource?: "database" | "mock";
  zabbixUrl?: string;
  zabbixVerifyTls?: boolean;
  zabbixWebhookSecret?: string;
  zabbixWebhookIpCidrs?: string[];
  radiusDataSource?: "database" | "mock";
  radiusCoaDataSource?: "mock" | "live";
  hardwareProvisioningMode?: "dry-run" | "test" | "live";
  oltSshManagementCidrs?: string[];
  oltSshCredentialsJson?: string;
  oltSshConnectTimeoutMs?: number;
  oltSshCommandTimeoutMs?: number;
  oltSshMaxOutputBytes?: number;
  telemetryMode?: "mock" | "live";
  mikrotikCoaHost?: string;
  mikrotikCoaSecret?: string;
  nasSecretEncryptionKey?: string;
  paymentGatewayMode?: "mock" | "sandbox" | "live";
  paymentWebhookSecret?: string;
  bkashAppKey?: string;
  bkashAppSecret?: string;
  bkashUsername?: string;
  bkashPassword?: string;
  bkashBaseUrl?: string;
  bkashSnsTopicArn?: string;
  nagadMerchantId?: string;
  nagadPrivateKey?: string;
  nagadPgPublicKey?: string;
  nagadBaseUrl?: string;
  sslcommerzStoreId?: string;
  sslcommerzStorePassword?: string;
  sslcommerzBaseUrl?: string;
  verifyDatabase?: boolean;
};

export class ProductionSafeguardError extends Error {
  constructor(
    message: string,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProductionSafeguardError";
  }
}

function postgresEndpoint(databaseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch (error) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: DATABASE_URL must be a valid PostgreSQL connection URL.",
      "invalid_database_url",
      { cause: error },
    );
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: DATABASE_URL must use postgres:// or postgresql:// with an explicit host.",
      "invalid_database_url",
    );
  }
  return parsed;
}

function redisEndpoint(redisUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch (error) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: REDIS_URL must be a valid Redis connection URL.",
      "invalid_redis_url",
      { cause: error },
    );
  }
  if (!["redis:", "rediss:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: REDIS_URL must use redis:// or rediss:// with an explicit host.",
      "invalid_redis_url",
    );
  }
  return parsed;
}

function placeholderPaymentCredential(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    !normalized ||
    normalized.includes("sandbox") ||
    normalized.includes("test") ||
    normalized.includes("changeme")
  );
}

function assertLivePaymentConfiguration(options: ProductionSafeguardOptions): void {
  const mode = options.paymentGatewayMode ?? env.PAYMENT_GATEWAY_MODE;
  if (mode !== "live") {
    throw new ProductionSafeguardError(
      "Production safeguard failed: PAYMENT_GATEWAY_MODE=live is required in production.",
      "live_payment_mode_required",
    );
  }

  const configured = (value: string | undefined, fallback: string): string =>
    (value ?? fallback).trim();
  const nagadPrivateKey = configured(
    options.nagadPrivateKey,
    env.NAGAD_PRIVATE_KEY || env.NAGAD_MERCHANT_PRIVATE_KEY,
  );
  const sslcommerzStorePassword = configured(
    options.sslcommerzStorePassword,
    env.SSLCOMMERZ_STORE_PASSWD || env.SSLCOMMERZ_STORE_PASSWORD,
  );
  const credentials: Array<[string, string]> = [
    ["BKASH_APP_KEY", configured(options.bkashAppKey, env.BKASH_APP_KEY)],
    ["BKASH_APP_SECRET", configured(options.bkashAppSecret, env.BKASH_APP_SECRET)],
    ["BKASH_USERNAME", configured(options.bkashUsername, env.BKASH_USERNAME)],
    ["BKASH_PASSWORD", configured(options.bkashPassword, env.BKASH_PASSWORD)],
    ["BKASH_SNS_TOPIC_ARN", configured(options.bkashSnsTopicArn, env.BKASH_SNS_TOPIC_ARN)],
    ["NAGAD_MERCHANT_ID", configured(options.nagadMerchantId, env.NAGAD_MERCHANT_ID)],
    ["NAGAD_PRIVATE_KEY", nagadPrivateKey],
    ["NAGAD_PG_PUBLIC_KEY", configured(options.nagadPgPublicKey, env.NAGAD_PG_PUBLIC_KEY)],
    ["SSLCOMMERZ_STORE_ID", configured(options.sslcommerzStoreId, env.SSLCOMMERZ_STORE_ID)],
    ["SSLCOMMERZ_STORE_PASSWD", sslcommerzStorePassword],
    ["PAYMENT_WEBHOOK_SECRET", configured(options.paymentWebhookSecret, env.PAYMENT_WEBHOOK_SECRET)],
  ];
  const missing = credentials.find(([, value]) => !value);
  if (missing) {
    throw new ProductionSafeguardError(
      `Production safeguard failed: ${missing[0]} is required for live payment gateways.`,
      "live_payment_credentials_required",
    );
  }
  const placeholder = credentials.find(([, value]) => placeholderPaymentCredential(value));
  if (placeholder) {
    throw new ProductionSafeguardError(
      `Production safeguard failed: ${placeholder[0]} contains a sandbox, test, or placeholder value.`,
      "live_payment_credentials_placeholder",
    );
  }

  const endpoints: Array<[string, string]> = [
    ["BKASH_BASE_URL", configured(options.bkashBaseUrl, env.BKASH_BASE_URL)],
    ["NAGAD_BASE_URL", configured(options.nagadBaseUrl, env.NAGAD_BASE_URL)],
    ["SSLCOMMERZ_BASE_URL", configured(options.sslcommerzBaseUrl, env.SSLCOMMERZ_BASE_URL)],
  ];
  for (const [name, value] of endpoints) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ProductionSafeguardError(
        `Production safeguard failed: ${name} must be a valid HTTPS live endpoint.`,
        "live_payment_endpoint_required",
      );
    }
    if (
      url.protocol !== "https:" ||
      url.hostname.includes("sandbox") ||
      /(^|\.)test(\.|$)/i.test(url.hostname)
    ) {
      throw new ProductionSafeguardError(
        `Production safeguard failed: ${name} must use a non-sandbox HTTPS live endpoint.`,
        "live_payment_endpoint_required",
      );
    }
  }
}

export async function assertProductionSafeguards(
  options: ProductionSafeguardOptions = {},
): Promise<void> {
  const configuredNodeEnv = env.NODE_ENV;
  const nodeEnv = options.nodeEnv ?? configuredNodeEnv;
  if (nodeEnv === "test" && configuredNodeEnv !== "production") return;

  const requireSharedRedisCache =
    configuredNodeEnv === "production" ||
    env.REQUIRE_SHARED_REDIS_CACHE ||
    (options.requireSharedRedisCache ?? false);
  const strictRuntime =
    configuredNodeEnv === "production" || nodeEnv === "production" || requireSharedRedisCache;
  if (configuredNodeEnv === "production" || nodeEnv === "production") {
    assertLivePaymentConfiguration(options);
  }
  const redisUrl = (options.redisUrl ?? env.REDIS_URL).trim();
  const databaseUrl = (options.databaseUrl ?? env.DATABASE_URL).trim();
  const dataSources: Array<[string, "database" | "mock"]> = [
    ["CUSTOMER_DATA_SOURCE", options.customerDataSource ?? env.CUSTOMER_DATA_SOURCE],
    ["BILLING_DATA_SOURCE", options.billingDataSource ?? env.BILLING_DATA_SOURCE],
    ["LEAD_DATA_SOURCE", options.leadDataSource ?? env.LEAD_DATA_SOURCE],
    [
      "COMMUNICATION_LOG_DATA_SOURCE",
      options.communicationLogDataSource ?? env.COMMUNICATION_LOG_DATA_SOURCE,
    ],
    ["TICKET_DATA_SOURCE", options.ticketDataSource ?? env.TICKET_DATA_SOURCE],
    ["EMPLOYEE_DATA_SOURCE", options.employeeDataSource ?? env.EMPLOYEE_DATA_SOURCE],
    ["INVENTORY_DATA_SOURCE", options.inventoryDataSource ?? env.INVENTORY_DATA_SOURCE],
    ["ZABBIX_DATA_SOURCE", options.zabbixDataSource ?? env.ZABBIX_DATA_SOURCE],
  ];
  const radiusDataSource = options.radiusDataSource ?? env.RADIUS_DATA_SOURCE;
  const radiusCoaDataSource = options.radiusCoaDataSource ?? env.RADIUS_COA_DATA_SOURCE;
  const hardwareProvisioningMode =
    options.hardwareProvisioningMode ?? env.HARDWARE_PROVISIONING_MODE;
  const telemetryMode = options.telemetryMode ?? env.TELEMETRY_MODE;
  const mikrotikCoaHost = (options.mikrotikCoaHost ?? env.MIKROTIK_COA_HOST).trim();
  const mikrotikCoaSecret = (options.mikrotikCoaSecret ?? env.MIKROTIK_COA_SECRET).trim();
  const nasSecretEncryptionKey = (
    options.nasSecretEncryptionKey ?? env.NAS_SECRET_ENCRYPTION_KEY
  ).trim();
  const oltSshManagementCidrs = options.oltSshManagementCidrs ?? env.OLT_SSH_MANAGEMENT_CIDRS;
  const oltSshCredentialsJson = options.oltSshCredentialsJson ?? env.OLT_SSH_CREDENTIALS_JSON;

  if (nodeEnv === "production") {
    const zabbixWebhookSecret = options.zabbixWebhookSecret ?? env.ZABBIX_WEBHOOK_SECRET;
    if (!isStrongZabbixWebhookSecret(zabbixWebhookSecret)) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: ZABBIX_WEBHOOK_SECRET must be a cryptographically random 32-byte hex or base64url value.",
        "strong_zabbix_webhook_secret_required",
      );
    }
    const zabbixWebhookIpCidrs = options.zabbixWebhookIpCidrs ?? env.ZABBIX_WEBHOOK_IP_CIDRS;
    if (zabbixWebhookIpCidrs.length === 0) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: ZABBIX_WEBHOOK_IP_CIDRS must restrict production webhook sources.",
        "zabbix_webhook_sources_required",
      );
    }
    for (const cidr of zabbixWebhookIpCidrs) {
      try {
        ipaddr.parseCIDR(cidr);
      } catch (error) {
        throw new ProductionSafeguardError(
          "Production safeguard failed: ZABBIX_WEBHOOK_IP_CIDRS contains an invalid CIDR.",
          "invalid_zabbix_webhook_source_cidr",
          { cause: error },
        );
      }
    }
    if (!(options.zabbixVerifyTls ?? env.ZABBIX_VERIFY_TLS)) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: ZABBIX_VERIFY_TLS must remain enabled.",
        "zabbix_tls_verification_required",
      );
    }
    const zabbixUrl = (options.zabbixUrl ?? env.ZABBIX_URL).trim();
    if (zabbixUrl) {
      let endpoint: URL;
      try {
        endpoint = new URL(zabbixUrl);
      } catch (error) {
        throw new ProductionSafeguardError(
          "Production safeguard failed: ZABBIX_URL must be a valid HTTPS endpoint.",
          "zabbix_https_required",
          { cause: error },
        );
      }
      if (endpoint.protocol !== "https:") {
        throw new ProductionSafeguardError(
          "Production safeguard failed: ZABBIX_URL must use HTTPS.",
          "zabbix_https_required",
        );
      }
    }
  }

  if (strictRuntime && !redisUrl) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: REDIS_URL is required when NODE_ENV=production or REQUIRE_SHARED_REDIS_CACHE=true; per-process in-memory AAA caching is unsafe for clustered deployments.",
      "shared_redis_required",
    );
  }
  if (!databaseUrl) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: DATABASE_URL is required.",
      "database_url_required",
    );
  }
  postgresEndpoint(databaseUrl);
  if (redisUrl) redisEndpoint(redisUrl);

  if (nodeEnv === "production") {
    for (const [setting, source] of dataSources) {
      if (source !== "database") {
        throw new ProductionSafeguardError(
          "Production safeguard failed: " +
            setting +
            "=" +
            source +
            " is unsafe in production; use database.",
          "database_data_source_required",
        );
      }
    }
    if (radiusCoaDataSource !== "live") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: RADIUS_COA_DATA_SOURCE=mock is unsafe in production; use live NAS commands.",
        "live_radius_coa_required",
      );
    }
  }

  if (strictRuntime) {
    if (radiusDataSource !== "database") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: RADIUS_DATA_SOURCE=mock is unsafe for authentication and accounting; use the PostgreSQL FreeRADIUS views.",
        "database_radius_required",
      );
    }
    if (telemetryMode !== "live") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: TELEMETRY_MODE=mock is unsafe for NOC outage decisions; use live SNMP telemetry.",
        "live_telemetry_required",
      );
    }
    if (radiusCoaDataSource === "live" && hardwareProvisioningMode !== "live") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: RADIUS_COA_DATA_SOURCE=live requires HARDWARE_PROVISIONING_MODE=live so live UDP traffic cannot bypass the hardware safety mode.",
        "coa_live_requires_hardware_live",
      );
    }
    if (hardwareProvisioningMode === "live" && radiusCoaDataSource !== "live") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: HARDWARE_PROVISIONING_MODE=live requires RADIUS_COA_DATA_SOURCE=live.",
        "hardware_live_requires_coa_live",
      );
    }
    if (hardwareProvisioningMode === "test") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: HARDWARE_PROVISIONING_MODE=test cannot be used in production.",
        "hardware_test_mode_forbidden",
      );
    }
    if (hardwareProvisioningMode === "live") {
      try {
        const { validateOltManagementCidrs } = await import(
          "../integrations/olt/olt-ssh.transport.js"
        );
        validateOltManagementCidrs(oltSshManagementCidrs);
      } catch (error) {
        throw new ProductionSafeguardError(
          "Production safeguard failed: live OLT provisioning requires valid OLT_SSH_MANAGEMENT_CIDRS.",
          "olt_management_networks_required",
          { cause: error },
        );
      }
    }
    if (radiusCoaDataSource === "live" && radiusDataSource !== "database") {
      throw new ProductionSafeguardError(
        "Production safeguard failed: live NAS provisioning requires RADIUS_DATA_SOURCE=database.",
        "database_radius_required",
      );
    }
    if (
      radiusCoaDataSource === "live" &&
      (!mikrotikCoaHost || (!mikrotikCoaSecret && !nasSecretEncryptionKey))
    ) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: live MikroTik CoA requires MIKROTIK_COA_HOST and a NAS_SECRET_ENCRYPTION_KEY (or legacy MIKROTIK_COA_SECRET master key).",
        "mikrotik_coa_credentials_required",
      );
    }
  }
  if (!strictRuntime || options.verifyDatabase === false) return;

  const { prisma } = await import("../database/prisma.js");
  let state: Array<{ in_recovery: boolean; read_only: boolean }>;
  try {
    state = await prisma.$queryRaw<Array<{ in_recovery: boolean; read_only: boolean }>>`
      SELECT
        pg_is_in_recovery() AS "in_recovery",
        current_setting('transaction_read_only')::boolean AS "read_only"
    `;
  } catch (error) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: unable to verify the PostgreSQL primary endpoint.",
      "database_unreachable",
      { cause: error },
    );
  }
  if (!state[0] || state[0].in_recovery || state[0].read_only) {
    throw new ProductionSafeguardError(
      "Production safeguard failed: DATABASE_URL must target a writable PostgreSQL primary; read replicas are unsafe for fail-closed AAA and transactional workers.",
      "database_primary_required",
    );
  }

  if (hardwareProvisioningMode === "live") {
    let activeOltModes: Array<{ driver_mode: string | null }>;
    try {
      activeOltModes = await prisma.oltDevice.findMany({
        where: { status: "ACTIVE" },
        select: { driver_mode: true },
      });
    } catch (error) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: unable to verify active OLT provisioning modes.",
        "olt_configuration_unverified",
        { cause: error },
      );
    }
    const hasLiveOlt = activeOltModes.some(
      ({ driver_mode }) => driver_mode?.trim().toLowerCase() === "live",
    );
    const hasNonLiveOlt = activeOltModes.some(
      ({ driver_mode }) => driver_mode?.trim().toLowerCase() !== "live",
    );
    if (hasLiveOlt && hasNonLiveOlt) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: active OLTs cannot mix live and dry-run provisioning modes.",
        "mixed_olt_provisioning_modes",
      );
    }
    let liveOlts: Array<{
      name: string;
      vendor: string | null;
      ip_address: string | null;
      management_ip: string | null;
      ssh_port: number | null;
      credential_ref: string | null;
    }>;
    try {
      liveOlts = await prisma.oltDevice.findMany({
        where: { driver_mode: { equals: "live", mode: "insensitive" } },
        select: {
          name: true,
          vendor: true,
          ip_address: true,
          management_ip: true,
          ssh_port: true,
          credential_ref: true,
        },
      });
    } catch (error) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: unable to verify live OLT credential references.",
        "olt_configuration_unverified",
        { cause: error },
      );
    }
    const missingConfiguration = liveOlts.find(
      (olt) =>
        (!olt.management_ip?.trim() && !olt.ip_address?.trim()) || !olt.credential_ref?.trim(),
    );
    if (missingConfiguration) {
      throw new ProductionSafeguardError(
        `Production safeguard failed: live OLT ${missingConfiguration.name} requires a management IP and credential_ref.`,
        "olt_credentials_required",
      );
    }
    try {
      const { assertOltManagementHost, resolveOltSshCredentials } = await import(
        "../integrations/olt/olt-ssh.transport.js"
      );
      for (const olt of liveOlts) {
        const vendor = olt.vendor?.trim().toUpperCase();
        if (!["HUAWEI", "MA5608T", "MA5800", "VSOL", "BDCOM", "ZTE"].includes(vendor ?? "")) {
          throw new Error("Unsupported live OLT vendor.");
        }
        const host = olt.management_ip?.trim() || olt.ip_address?.trim()!;
        const port = olt.ssh_port ?? 22;
        if (!Number.isInteger(port) || port < 1 || port > 65_535) {
          throw new Error("Invalid OLT SSH port.");
        }
        assertOltManagementHost(host, oltSshManagementCidrs);
        resolveOltSshCredentials(olt.credential_ref!.trim(), {
          credentialsJson: oltSshCredentialsJson,
        });
      }
    } catch (error) {
      throw new ProductionSafeguardError(
        "Production safeguard failed: a live OLT has invalid SSH network, vendor, port, or credential configuration.",
        "olt_ssh_configuration_invalid",
        { cause: error },
      );
    }
  }
}
