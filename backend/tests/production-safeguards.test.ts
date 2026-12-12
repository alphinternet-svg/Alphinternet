import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { assertProductionSafeguards, env, ProductionSafeguardError } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { RadiusAaaCacheService } from "../src/modules/radius-aaa-cache.service.js";

const productionOptions = {
  nodeEnv: "production" as const,
  requireSharedRedisCache: true,
  redisUrl: "rediss://cache.internal:6379",
  databaseUrl: "postgresql://alpha:secret@database.internal:5432/alpha",
  customerDataSource: "database",
  billingDataSource: "database",
  leadDataSource: "database",
  communicationLogDataSource: "database",
  ticketDataSource: "database",
  employeeDataSource: "database",
  inventoryDataSource: "database",
  zabbixDataSource: "database",
  zabbixUrl: "https://monitoring.internal",
  zabbixVerifyTls: true,
  zabbixWebhookSecret: Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1)).toString("base64url"),
  zabbixWebhookIpCidrs: ["10.20.0.0/16"],
  radiusDataSource: "database",
  radiusCoaDataSource: "live",
  hardwareProvisioningMode: "live",
  telemetryMode: "live",
  mikrotikCoaHost: "nas.internal",
  mikrotikCoaSecret: "live-coa-secret",
  oltSshManagementCidrs: ["10.0.0.0/8"],
  verifyDatabase: false,
  paymentGatewayMode: "live" as const,
  paymentWebhookSecret: "live-webhook-secret",
  bkashAppKey: "live-app-key",
  bkashAppSecret: "live-app-secret",
  bkashUsername: "live-username",
  bkashPassword: "live-password",
  bkashBaseUrl: "https://payments.bkash.example.com",
  bkashSnsTopicArn: "arn:aws:sns:us-east-1:123456789012:live-payments",
  nagadMerchantId: "live-merchant-id",
  nagadPrivateKey: "live-nagad-private-key",
  nagadPgPublicKey: "live-nagad-public-key",
  nagadBaseUrl: "https://payments.nagad.example.com",
  sslcommerzStoreId: "live-store-id",
  sslcommerzStorePassword: "live-store-password",
  sslcommerzBaseUrl: "https://payments.sslcommerz.example.com",
};

const liveOltSshOptions = {
  oltSshManagementCidrs: ["10.0.0.0/8"],
  oltSshCredentialsJson: JSON.stringify({
    "vault:olt-production": {
      username: "olt-operations",
      password: "a-real-production-secret",
      hostKeySha256: Buffer.alloc(32, 7).toString("base64"),
    },
  }),
};

function hasSafeguardCode(code: string) {
  return (error: unknown) => error instanceof ProductionSafeguardError && error.code === code;
}

const livePaymentOptions = productionOptions;

test("production safeguards reject non-live payment gateway modes", async () => {
  for (const paymentGatewayMode of ["mock", "sandbox"] as const) {
    await assert.rejects(
      assertProductionSafeguards({ ...productionOptions, paymentGatewayMode }),
      hasSafeguardCode("live_payment_mode_required"),
    );
  }
});

test("production safeguards reject every missing live payment credential", async () => {
  const required = [
    "paymentWebhookSecret",
    "bkashAppKey",
    "bkashAppSecret",
    "bkashUsername",
    "bkashPassword",
    "bkashSnsTopicArn",
    "nagadMerchantId",
    "nagadPrivateKey",
    "nagadPgPublicKey",
    "sslcommerzStoreId",
    "sslcommerzStorePassword",
  ] as const;
  for (const setting of required) {
    await assert.rejects(
      assertProductionSafeguards({ ...livePaymentOptions, [setting]: "" }),
      hasSafeguardCode("live_payment_credentials_required"),
    );
  }
});

test("production safeguards reject sandbox and placeholder live payment credentials", async () => {
  for (const override of [
    { bkashAppKey: "sandbox-app-key" },
    { bkashUsername: "test-user" },
    { nagadMerchantId: "test-merchant" },
    { sslcommerzStorePassword: "changeme" },
    { paymentWebhookSecret: "test-webhook-secret" },
    { bkashAppSecret: "productioncontestkey" },
  ]) {
    await assert.rejects(
      assertProductionSafeguards({ ...livePaymentOptions, ...override }),
      hasSafeguardCode("live_payment_credentials_placeholder"),
    );
  }
});

test("production safeguards reject sandbox live gateway endpoints", async () => {
  for (const override of [
    { bkashBaseUrl: "https://tokenized.sandbox.bka.sh/v2/tokenized-checkout" },
    { nagadBaseUrl: "https://sandbox-ssl.mynagad.com:10061/remote-payment-gateway-1.0/api/dfs" },
    { sslcommerzBaseUrl: "https://sandbox.sslcommerz.com" },
  ]) {
    await assert.rejects(
      assertProductionSafeguards({ ...livePaymentOptions, ...override }),
      hasSafeguardCode("live_payment_endpoint_required"),
    );
  }
});

test("production safeguards accept complete live payment configuration", async () => {
  await assert.doesNotReject(assertProductionSafeguards(livePaymentOptions));
});

test("production safeguards reject a missing shared Redis URL", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, redisUrl: "   " }),
    hasSafeguardCode("shared_redis_required"),
  );
});

test("production safeguards reject mock RADIUS authentication and accounting", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, radiusDataSource: "mock" }),
    hasSafeguardCode("database_radius_required"),
  );
});

test("production safeguards reject mock-backed business data sources", async () => {
  const cases = [
    ["CUSTOMER_DATA_SOURCE", { customerDataSource: "mock" as const }],
    ["BILLING_DATA_SOURCE", { billingDataSource: "mock" as const }],
    ["LEAD_DATA_SOURCE", { leadDataSource: "mock" as const }],
    ["COMMUNICATION_LOG_DATA_SOURCE", { communicationLogDataSource: "mock" as const }],
    ["TICKET_DATA_SOURCE", { ticketDataSource: "mock" as const }],
    ["EMPLOYEE_DATA_SOURCE", { employeeDataSource: "mock" as const }],
    ["INVENTORY_DATA_SOURCE", { inventoryDataSource: "mock" as const }],
    ["ZABBIX_DATA_SOURCE", { zabbixDataSource: "mock" as const }],
  ] as const;
  for (const [setting, override] of cases) {
    await assert.rejects(
      assertProductionSafeguards({ ...productionOptions, ...override }),
      (error: unknown) =>
        error instanceof ProductionSafeguardError &&
        error.code === "database_data_source_required" &&
        error.message.includes(setting),
    );
  }
});

test("production safeguards reject mock RADIUS CoA commands", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, radiusCoaDataSource: "mock" }),
    hasSafeguardCode("live_radius_coa_required"),
  );
});

test("production safeguards reject mock optical telemetry", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, telemetryMode: "mock" }),
    hasSafeguardCode("live_telemetry_required"),
  );
});

test("production safeguards require a strong Zabbix webhook secret and source CIDRs", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, zabbixWebhookSecret: "weak-secret" }),
    hasSafeguardCode("strong_zabbix_webhook_secret_required"),
  );
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, zabbixWebhookIpCidrs: [] }),
    hasSafeguardCode("zabbix_webhook_sources_required"),
  );
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, zabbixWebhookIpCidrs: ["not-a-cidr"] }),
    hasSafeguardCode("invalid_zabbix_webhook_source_cidr"),
  );
  await assert.doesNotReject(assertProductionSafeguards(productionOptions));
});

test("production safeguards require HTTPS and certificate verification for Zabbix", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, zabbixUrl: "http://monitoring.internal" }),
    hasSafeguardCode("zabbix_https_required"),
  );
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, zabbixVerifyTls: false }),
    hasSafeguardCode("zabbix_tls_verification_required"),
  );
});

test("production safeguards accept an explicitly configured HA Redis endpoint", async () => {
  await assert.doesNotReject(assertProductionSafeguards(productionOptions));
});

test("production safeguards reject malformed Redis URLs", async () => {
  await assert.rejects(
    assertProductionSafeguards({ ...productionOptions, redisUrl: "https://cache.internal" }),
    hasSafeguardCode("invalid_redis_url"),
  );
});

test("test mode bypasses production safeguards without external services", async () => {
  await assert.doesNotReject(
    assertProductionSafeguards({
      nodeEnv: "test",
      requireSharedRedisCache: true,
      redisUrl: "",
      databaseUrl: "not-a-database-url",
      radiusCoaDataSource: "live",
      hardwareProvisioningMode: "dry-run",
      verifyDatabase: false,
    }),
  );
});

test("test mode retains the in-memory AAA cache fallback", async () => {
  const cache = new RadiusAaaCacheService({
    redisUrl: "",
    requireSharedRedisCache: false,
    ttlSeconds: 60,
    timeoutMs: 25,
  });
  try {
    assert.equal(cache.backend, "memory");
  } finally {
    await cache.disconnect();
  }
});

test("shared AAA cache construction fails fast without Redis", () => {
  assert.throws(
    () =>
      new RadiusAaaCacheService({
        redisUrl: "",
        requireSharedRedisCache: true,
      }),
    hasSafeguardCode("shared_redis_required"),
  );
});

test("shared AAA cache refuses to fall back to memory when Redis is unreachable", async () => {
  const cache = new RadiusAaaCacheService({
    redisUrl: "redis://127.0.0.1:1",
    requireSharedRedisCache: true,
    timeoutMs: 25,
  });
  try {
    await assert.rejects(cache.get("unused-user"), hasSafeguardCode("shared_redis_unavailable"));
    assert.equal(cache.backend, "unavailable");
  } finally {
    await cache.disconnect();
  }
});

test("live MikroTik CoA requires a host and per-device secret encryption key", async () => {
  await assert.rejects(
    assertProductionSafeguards({
      ...productionOptions,
      ...liveOltSshOptions,
      radiusDataSource: "database",
      radiusCoaDataSource: "live",
      hardwareProvisioningMode: "live",
      mikrotikCoaHost: "",
      mikrotikCoaSecret: "",
      nasSecretEncryptionKey: "",
    }),
    hasSafeguardCode("mikrotik_coa_credentials_required"),
  );
  await assertProductionSafeguards({
    ...productionOptions,
    ...liveOltSshOptions,
    radiusDataSource: "database",
    radiusCoaDataSource: "live",
    hardwareProvisioningMode: "live",
    mikrotikCoaHost: "nas.internal",
    mikrotikCoaSecret: "",
    nasSecretEncryptionKey: "test-encryption-key",
  });
});

test("live CoA cannot bypass dry-run hardware mode", async () => {
  await assert.rejects(
    assertProductionSafeguards({
      ...productionOptions,
      radiusDataSource: "database",
      radiusCoaDataSource: "live",
      hardwareProvisioningMode: "dry-run",
      mikrotikCoaHost: "nas.internal",
      mikrotikCoaSecret: "secret",
    }),
    hasSafeguardCode("coa_live_requires_hardware_live"),
  );
});

test("configured live MikroTik CoA passes environment safeguards", async () => {
  await assert.doesNotReject(
    assertProductionSafeguards({
      ...productionOptions,
      ...liveOltSshOptions,
      radiusDataSource: "database",
      radiusCoaDataSource: "live",
      hardwareProvisioningMode: "live",
      mikrotikCoaHost: "nas.internal",
      mikrotikCoaSecret: "secret",
    }),
  );
});

test("live hardware mode requires approved OLT management networks", async () => {
  await assert.rejects(
    assertProductionSafeguards({
      ...productionOptions,
      oltSshManagementCidrs: [],
      radiusDataSource: "database",
      radiusCoaDataSource: "live",
      hardwareProvisioningMode: "live",
      mikrotikCoaHost: "nas.internal",
      mikrotikCoaSecret: "secret",
    }),
    hasSafeguardCode("olt_management_networks_required"),
  );
});

test("production safeguards verify the configured PostgreSQL endpoint is writable", async () => {
  await assert.doesNotReject(
    assertProductionSafeguards({
      ...productionOptions,
      databaseUrl: env.DATABASE_URL,
      verifyDatabase: true,
    }),
  );
});

test("live OLT rows require management and credential references", async () => {
  const suffix = randomUUID();
  const olt = await prisma.oltDevice.create({
    data: {
      business_id: `OLT-SAFEGUARD-${suffix}`,
      name: `OLT Safeguard ${suffix}`,
      driver_mode: "live",
    },
    select: { id: true },
  });
  try {
    await assert.rejects(
      assertProductionSafeguards({
        ...productionOptions,
        ...liveOltSshOptions,
        databaseUrl: env.DATABASE_URL,
        verifyDatabase: true,
        radiusDataSource: "database",
        radiusCoaDataSource: "live",
        hardwareProvisioningMode: "live",
        mikrotikCoaHost: "nas.internal",
        mikrotikCoaSecret: "secret",
      }),
      hasSafeguardCode("olt_credentials_required"),
    );
  } finally {
    await prisma.oltDevice.delete({ where: { id: olt.id } });
  }
});

test("configured live OLT rows pass SSH environment safeguards", async () => {
  const suffix = randomUUID();
  const olt = await prisma.oltDevice.create({
    data: {
      business_id: `OLT-SAFEGUARD-LIVE-${suffix}`,
      name: `OLT Safeguard Live ${suffix}`,
      vendor: "HUAWEI",
      management_ip: "10.0.0.10",
      credential_ref: "vault:olt-production",
      driver_mode: "live",
    },
    select: { id: true },
  });
  try {
    const configured = {
      ...productionOptions,
      ...liveOltSshOptions,
      databaseUrl: env.DATABASE_URL,
      verifyDatabase: true,
      radiusDataSource: "database" as const,
      radiusCoaDataSource: "live" as const,
      hardwareProvisioningMode: "live" as const,
      mikrotikCoaHost: "nas.internal",
      mikrotikCoaSecret: "secret",
    };
    await assert.doesNotReject(assertProductionSafeguards(configured));
    for (const override of [
      { oltSshManagementCidrs: ["192.168.0.0/16"] },
      { oltSshCredentialsJson: "{}" },
      {
        oltSshCredentialsJson: JSON.stringify({
          "vault:olt-production": {
            username: "olt-operations",
            password: "a-real-production-secret",
            hostKeySha256: "invalid-host-key",
          },
        }),
      },
    ]) {
      await assert.rejects(
        assertProductionSafeguards({ ...configured, ...override }),
        hasSafeguardCode("olt_ssh_configuration_invalid"),
      );
    }
  } finally {
    await prisma.oltDevice.delete({ where: { id: olt.id } });
  }
});
