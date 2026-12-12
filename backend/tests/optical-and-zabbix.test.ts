import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { after, test } from "node:test";

import { NetworkAlertProblemState, NetworkAlertSource } from "@prisma/client";

import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { createOpticalPoller } from "../src/integrations/snmp/optical-poller.js";
import type {
  OpticalPoller,
  OpticalPollResult,
  OpticalPollTarget,
} from "../src/integrations/snmp/optical-poller.types.js";
import { LiveSnmpOpticalPoller } from "../src/integrations/snmp/live-snmp-optical-poller.js";
import {
  decodeSnmpGetResponse,
  encodeSnmpGetRequest,
  type SnmpTarget,
  type SnmpValue,
} from "../src/integrations/snmp/snmp-v2c-client.js";
import {
  classifyOpticalSignal,
  OPTICAL_CRITICAL_THRESHOLD_DBM,
  OPTICAL_RECOVERY_THRESHOLD_DBM,
  OPTICAL_WARNING_THRESHOLD_DBM,
} from "../src/integrations/snmp/optical-thresholds.js";
import { OpticalTelemetryService } from "../src/modules/optical-telemetry.service.js";
import { zabbixWebhookRouter } from "../src/modules/zabbix-webhooks.js";

const suffix = randomUUID();
const popIds: string[] = [];
const oltIds: string[] = [];
const ponPortIds: string[] = [];
const onuIds: string[] = [];
const customerIds: string[] = [];
const serviceIds: string[] = [];
const ticketIds: string[] = [];
const incidentIds: string[] = [];
const eventIds: string[] = [];
const policyIds: string[] = [];
const mappingIds: string[] = [];

after(async () => {
  try {
    await prisma.networkAlertEvent.deleteMany({
      where: { OR: [{ id: { in: eventIds } }, { onu_id: { in: onuIds } }] },
    });
    await prisma.opticalTelemetryReading.deleteMany({ where: { onu_id: { in: onuIds } } });
    await prisma.ticketMessage.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.ticketAssignment.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await prisma.auditLog.deleteMany({
      where: { entity_id: { in: [...ticketIds, ...incidentIds, ...eventIds] } },
    });
    await prisma.ticket.deleteMany({ where: { id: { in: ticketIds } } });
    await prisma.incident.deleteMany({ where: { id: { in: incidentIds } } });
    await prisma.zabbixHostMapping.deleteMany({ where: { id: { in: mappingIds } } });
    await prisma.onuDevice.deleteMany({ where: { id: { in: onuIds } } });
    await prisma.ponPort.deleteMany({ where: { id: { in: ponPortIds } } });
    await prisma.oltDevice.deleteMany({ where: { id: { in: oltIds } } });
    await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.pop.deleteMany({ where: { id: { in: popIds } } });
    await prisma.slaPolicy.deleteMany({ where: { id: { in: policyIds } } });
  } finally {
    await prisma.$disconnect();
  }
});

async function createPolicy(priority: "HIGH" | "CRITICAL") {
  const policy = await prisma.slaPolicy.create({
    data: {
      name: `Optical/Zabbix ${priority} ${suffix}`,
      priority,
      response_time: "15m",
      resolution_time: "2h",
      active: true,
    },
  });
  policyIds.push(policy.id);
  return policy;
}

async function createNetworkFixture(label: string) {
  const pop = await prisma.pop.create({
    data: {
      business_id: `POP-${label}-${suffix}`,
      name: `${label} POP ${suffix}`,
      area: "Test Area",
    },
  });
  popIds.push(pop.id);
  const olt = await prisma.oltDevice.create({
    data: {
      business_id: `OLT-${label}-${suffix}`,
      name: `${label} OLT ${suffix}`,
      pop_id: pop.id,
      ip_address: "192.0.2.10",
      management_ip: "192.0.2.10",
      snmp_community: "test-community",
      vendor: "HUAWEI",
      model: "MA5608T",
      driver_mode: "dry-run",
      status: "ACTIVE",
    },
  });
  oltIds.push(olt.id);
  const ponPort = await prisma.ponPort.create({
    data: {
      olt_id: olt.id,
      name: "PON 1",
      port_index: 1,
      snmp_if_index: 101,
      status: "ACTIVE",
    },
  });
  ponPortIds.push(ponPort.id);
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-${label}-${suffix}`,
      name: `${label} Customer`,
      type: "HOME",
      status: "ACTIVE",
    },
  });
  customerIds.push(customer.id);
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH",
      status: "ACTIVE",
    },
  });
  serviceIds.push(service.id);
  const onu = await prisma.onuDevice.create({
    data: {
      business_id: `ONU-${label}-${suffix}`,
      serial_number: `SN-${label}-${suffix}`,
      status: "PROVISIONED",
      olt_id: olt.id,
      pon_port_id: ponPort.id,
      pon_board: 1,
      onu_index: 1,
      snmp_if_index: 1001,
      customer_id: customer.id,
      customer_service_id: service.id,
    },
  });
  onuIds.push(onu.id);
  const target: OpticalPollTarget = {
    oltId: olt.id,
    onuId: onu.id,
    vendor: olt.vendor,
    ipAddress: olt.management_ip,
    snmpCommunity: olt.snmp_community,
    snmpProfile: olt.snmp_profile,
    oltModel: olt.model,
    serialNumber: onu.serial_number,
    ponBoard: 1,
    ponPortIndex: 1,
    ponIfIndex: ponPort.snmp_if_index,
    onuIndex: 1,
    onuIfIndex: onu.snmp_if_index,
  };
  return { pop, olt, ponPort, customer, service, onu, target };
}

function sample(
  target: OpticalPollTarget,
  minute: number,
  overrides: Partial<OpticalPollResult> = {},
): OpticalPollResult {
  return {
    target,
    reachable: true,
    rxPowerDbm: -20,
    txPowerDbm: 2.5,
    oltRxPowerDbm: -28,
    temperatureC: 40,
    voltageV: 3.3,
    los: false,
    dyingGasp: false,
    polledAt: new Date(Date.UTC(2026, 10, 27, 0, minute)),
    ...overrides,
  };
}

function fakeSnmpClient(values: Map<string, SnmpValue>, requested: string[]) {
  return {
    get: async (_target: SnmpTarget, _community: string, oids: string[]) => {
      requested.push(...oids);
      return new Map(oids.map((oid) => [oid, values.get(oid) ?? null]));
    },
  };
}

function captureRawBody(request: express.Request, _response: express.Response, buffer: Buffer) {
  request.rawBody = Buffer.from(buffer);
}

async function withWebhookServer(callback: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json({ verify: captureRawBody }));
  app.use("/api/v1/webhooks/zabbix", zabbixWebhookRouter);
  const server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await callback(`http://127.0.0.1:${address.port}/api/v1/webhooks/zabbix`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }
}

async function postWebhook(
  baseUrl: string,
  payload: unknown,
  options: { bearer?: string; signature?: string; rawBody?: string } = {},
) {
  const rawBody = options.rawBody ?? JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  if (options.signature) headers["x-zabbix-signature"] = options.signature;
  const response = await fetch(baseUrl, { method: "POST", headers, body: rawBody });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

test("SNMP v2c codec encodes GET requests and decodes signed optical values", async () => {
  const oid = "1.3.6.1.2.1.1.1.0";
  const request = encodeSnmpGetRequest(1, "public", [oid]);
  assert.equal(
    request.toString("hex"),
    "302602010104067075626c6963a019020101020100020100300e300c06082b060102010101000500",
  );
  const response = Buffer.from(
    "302802010104067075626c6963a21b0201010201000201003010300e06082b060102010101000202864e",
    "hex",
  );
  assert.deepEqual(decodeSnmpGetResponse(response, 1), [{ oid, value: -31154 }]);
  assert.throws(() => decodeSnmpGetResponse(response, 2), /request ID mismatch/);
  const missing = Buffer.from(response);
  missing[20] = 2;
  assert.throws(() => decodeSnmpGetResponse(missing, 1), /agent returned error 2/);
  assert.doesNotThrow(() => decodeSnmpGetResponse(missing, 1, { allowMissing: true }));
  await assert.rejects(createOpticalPoller("invalid" as never), /Unsupported telemetry mode/);
});

test("verified optical OID profiles build vendor indexes and convert fake SNMP responses", async () => {
  const base: OpticalPollTarget = {
    oltId: "olt-profile-test",
    onuId: "onu-profile-test",
    vendor: "HUAWEI",
    ipAddress: "192.0.2.20",
    snmpCommunity: "test-community",
    oltModel: "MA5608T",
    ponBoard: 1,
    ponPortIndex: 1,
    ponIfIndex: 101,
    onuIndex: 2,
    onuIfIndex: 1002,
  };
  const huaweiRx = "1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4.101.2";
  const huaweiTx = "1.3.6.1.4.1.2011.6.128.1.1.2.51.1.3.101.2";
  const zteRx = "1.3.6.1.4.1.3902.1012.3.50.12.1.1.10.268501248.2.1";
  const zteTx = "1.3.6.1.4.1.3902.1012.3.50.12.1.1.14.268501248.2.1";
  const bdcomGponRx = "1.3.6.1.4.1.3320.10.3.4.1.2.1002";
  const bdcomGponTx = "1.3.6.1.4.1.3320.10.3.4.1.3.1002";
  const bdcomEponRx = "1.3.6.1.4.1.3320.101.10.5.1.5.1002";
  const bdcomEponTx = "1.3.6.1.4.1.3320.101.10.5.1.6.1002";
  const vsolGponRx = "1.3.6.1.4.1.37950.1.1.6.1.1.3.1.7.1.2";
  const vsolGponTx = "1.3.6.1.4.1.37950.1.1.6.1.1.3.1.6.1.2";
  const vsolGponState = "1.3.6.1.4.1.37950.1.1.6.1.1.1.1.5.1.2";
  const vsolEponRx = "1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.7.1.2";
  const vsolEponTx = "1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.6.1.2";
  const values = new Map<string, SnmpValue>([
    [huaweiRx, -3100],
    [huaweiTx, 250],
    [zteRx, -14500],
    [zteTx, 1500],
    [bdcomGponRx, -305],
    [bdcomGponTx, 24],
    [bdcomEponRx, -280],
    [bdcomEponTx, 30],
    [vsolGponRx, "-21.080(dBm)"],
    [vsolGponTx, "2.400(dBm)"],
    [vsolGponState, 1],
    [vsolEponRx, "-22.500(dBm)"],
    [vsolEponTx, "2.500(dBm)"],
  ]);
  const requested: string[] = [];
  const dbmPattern = "^(-?\\d+(?:\\.\\d+)?)\\s*\\(?dBm\\)?$";
  const poller = new LiveSnmpOpticalPoller(fakeSnmpClient(values, requested), {
    "zte-c320-gpon": { rxScale: 0.002, txScale: 0.002 },
    "vsol-v1600d-epon": {
      rxStringPattern: dbmPattern,
      txStringPattern: dbmPattern,
    },
  }, ["192.0.2.0/24"]);
  const results = await poller.poll([
    base,
    { ...base, vendor: "ZTE", oltModel: "C320", ponIfIndex: null },
    { ...base, vendor: "BDCOM", oltModel: null, snmpProfile: "bdcom-gpon" },
    { ...base, vendor: "BDCOM", oltModel: null, snmpProfile: "bdcom-epon" },
    { ...base, vendor: "VSOL", oltModel: "V1600G" },
    { ...base, vendor: "VSOL", oltModel: "V1600D" },
  ]);

  assert.ok(results.every((result) => result.reachable));
  assert.deepEqual(
    results.map((result) => result.rxPowerDbm),
    [-31, -29, -30.5, -28, -21.08, -22.5],
  );
  assert.deepEqual(
    results.map((result) => Math.round((result.txPowerDbm ?? 0) * 1000) / 1000),
    [2.5, 3, 2.4, 3, 2.4, 2.5],
  );
  assert.equal(results[4]?.los, true);
  assert.ok(requested.includes(zteRx));
  assert.ok(requested.includes(vsolGponState));
});

test("live optical polling fails closed for incomplete profiles and missing readings", async () => {
  const base: OpticalPollTarget = {
    oltId: "olt-fail-closed-test",
    onuId: "onu-fail-closed-test",
    vendor: "HUAWEI",
    ipAddress: "192.0.2.21",
    snmpCommunity: "test-community",
    oltModel: "MA5608T",
    ponBoard: 1,
    ponPortIndex: 1,
    ponIfIndex: 101,
    onuIndex: 2,
    onuIfIndex: 1002,
  };
  const requested: string[] = [];
  const poller = new LiveSnmpOpticalPoller(
    fakeSnmpClient(new Map(), requested),
    undefined,
    ["192.0.2.0/24"],
  );
  const results = await poller.poll([
    { ...base, vendor: "UNKNOWN" },
    { ...base, snmpProfile: "unknown-profile" },
    { ...base, vendor: "ZTE", snmpProfile: "huawei-gpon" },
    { ...base, ponIfIndex: null },
    { ...base, vendor: "BDCOM", snmpProfile: "bdcom-epon", onuIfIndex: null },
    { ...base, vendor: "ZTE", oltModel: "C320" },
    { ...base, vendor: "VSOL", oltModel: "V1600D" },
  ]);
  assert.equal(requested.length, 0);
  assert.ok(results.every((result) => !result.reachable));
  assert.match(results[5]?.error ?? "", /validated Rx scale/);
  assert.match(results[6]?.error ?? "", /validated Rx dBm string pattern/);

  const rxOid = "1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4.101.2";
  const missingRequested: string[] = [];
  const missingPoller = new LiveSnmpOpticalPoller(
    fakeSnmpClient(new Map([[rxOid, -2000]]), missingRequested),
    undefined,
    ["192.0.2.0/24"],
  );
  const [missing] = await missingPoller.poll([base]);
  assert.equal(missing?.reachable, false);
  assert.match(missing?.error ?? "", /ONU Tx power did not return an integer/);
  assert.equal(missingRequested.length, 2);

  const deniedRequested: string[] = [];
  const deniedPoller = new LiveSnmpOpticalPoller(
    fakeSnmpClient(new Map(), deniedRequested),
    undefined,
    ["192.0.2.0/24"],
  );
  const [denied] = await deniedPoller.poll([{ ...base, ipAddress: "198.51.100.10" }]);
  assert.equal(denied?.reachable, false);
  assert.match(denied?.error ?? "", /outside the approved SSH networks/);
  assert.equal(deniedRequested.length, 0);
});

test("optical thresholds enforce LOS, dying gasp, warning, and +1 dBm recovery hysteresis", () => {
  const base = { reachable: true, rxPowerDbm: -20, los: false, dyingGasp: false };
  assert.equal(
    classifyOpticalSignal({ ...base, rxPowerDbm: OPTICAL_CRITICAL_THRESHOLD_DBM }),
    "CRITICAL_LOS",
  );
  assert.equal(
    classifyOpticalSignal({ ...base, rxPowerDbm: OPTICAL_CRITICAL_THRESHOLD_DBM + 0.1 }),
    "WARNING_HIGH_ATTENUATION",
  );
  assert.equal(
    classifyOpticalSignal({ ...base, rxPowerDbm: OPTICAL_WARNING_THRESHOLD_DBM }),
    "WARNING_HIGH_ATTENUATION",
  );
  assert.equal(
    classifyOpticalSignal(
      { ...base, rxPowerDbm: OPTICAL_RECOVERY_THRESHOLD_DBM },
      "WARNING_HIGH_ATTENUATION",
    ),
    "WARNING_HIGH_ATTENUATION",
  );
  assert.equal(
    classifyOpticalSignal(
      { ...base, rxPowerDbm: OPTICAL_RECOVERY_THRESHOLD_DBM + 0.1 },
      "WARNING_HIGH_ATTENUATION",
    ),
    "HEALTHY",
  );
  assert.equal(classifyOpticalSignal({ ...base, rxPowerDbm: -35, los: true }), "CRITICAL_LOS");
  assert.equal(
    classifyOpticalSignal({ ...base, rxPowerDbm: -35, los: true, dyingGasp: true }),
    "DYING_GASP_POWER_OFF",
  );
  assert.equal(classifyOpticalSignal({ ...base, reachable: false }), "UNREACHABLE");
});

test("mock polling is deterministic and live mode skips OLTs not explicitly enabled", async () => {
  const fixture = await createNetworkFixture("GUARD");
  const mockPoller = await createOpticalPoller("mock");
  const mockResult = await mockPoller.poll([fixture.target]);
  assert.equal(mockResult[0]?.reachable, true);
  assert.equal(mockResult[0]?.rxPowerDbm, -20);
  assert.equal(mockResult[0]?.target.onuId, fixture.onu.id);

  let called = false;
  const forbiddenPoller: OpticalPoller = {
    poll: async () => {
      called = true;
      throw new Error("Live polling must not be called for a dry-run OLT.");
    },
  };
  const service = new OpticalTelemetryService(forbiddenPoller, "live");
  assert.deepEqual(await service.collectReadings(fixture.olt.business_id), []);
  assert.equal(called, false);

  let collectedTarget: OpticalPollTarget | undefined;
  const mockService = new OpticalTelemetryService(
    {
      poll: async (targets) => {
        collectedTarget = targets[0];
        return [];
      },
    },
    "mock",
  );
  assert.deepEqual(await mockService.collectReadings(fixture.olt.business_id), []);
  assert.equal(collectedTarget?.ponIfIndex, 101);
  assert.equal(collectedTarget?.onuIfIndex, 1001);
  assert.equal(collectedTarget?.snmpProfile, null);
});

test("optical polling persists sparse readings, deduplicates tickets, and never auto-closes recovery", async () => {
  await createPolicy("HIGH");
  await createPolicy("CRITICAL");
  const fixture = await createNetworkFixture("OPTICAL");
  const service = new OpticalTelemetryService({ poll: async () => [] }, "mock");
  let minute = 0;
  const persist = (overrides: Partial<OpticalPollResult>) =>
    service.persistReadings([sample(fixture.target, minute++, overrides)]);

  assert.equal((await persist({ rxPowerDbm: -28.5 })).alertsCreated, 1);
  assert.equal((await persist({ rxPowerDbm: -28 })).alertsCreated, 0);
  assert.equal((await persist({ rxPowerDbm: -26 })).recoveries, 0);
  assert.equal((await persist({ rxPowerDbm: -25.5 })).recoveries, 1);
  assert.equal((await persist({ rxPowerDbm: -25 })).recoveries, 0);
  assert.equal((await persist({ rxPowerDbm: -28.5 })).alertsCreated, 1);
  assert.equal((await persist({ rxPowerDbm: -25.5 })).recoveries, 1);

  const warningEvent = await prisma.networkAlertEvent.findFirst({
    where: {
      onu_id: fixture.onu.id,
      source: NetworkAlertSource.SNMP_OPTICAL,
      trigger_key: "optical_rx_attenuation",
      problem_state: NetworkAlertProblemState.PROBLEM,
    },
    include: { ticket: true },
  });
  assert.ok(warningEvent?.ticket);
  ticketIds.push(warningEvent.ticket.id);
  assert.equal(warningEvent.ticket.priority, "HIGH");
  assert.equal(warningEvent.ticket.assigned_stage, "NOC_L2");
  assert.match(warningEvent.ticket.issue, /High Optical Attenuation Alert: Rx -28\.5 dBm/);
  assert.ok(warningEvent.ticket.response_due_at);
  assert.ok(warningEvent.ticket.resolution_due_at);
  assert.equal(warningEvent.ticket.status, "OPEN");
  assert.ok(
    await prisma.ticketMessage.count({
      where: { ticket_id: warningEvent.ticket.id, body: { contains: "Support verification" } },
    }),
  );
  const recurrentWarning = await prisma.networkAlertEvent.findFirst({
    where: {
      onu_id: fixture.onu.id,
      trigger_key: "optical_rx_attenuation",
      problem_state: NetworkAlertProblemState.PROBLEM,
    },
    orderBy: { processed_at: "desc" },
    include: { ticket: true },
  });
  assert.ok(recurrentWarning?.ticket);
  assert.notEqual(recurrentWarning.ticket.id, warningEvent.ticket.id);
  ticketIds.push(recurrentWarning.ticket.id);

  assert.equal((await persist({ rxPowerDbm: -33.2, los: false })).alertsCreated, 1);
  const criticalEvent = await prisma.networkAlertEvent.findFirst({
    where: {
      onu_id: fixture.onu.id,
      trigger_key: "optical_los",
      problem_state: NetworkAlertProblemState.PROBLEM,
    },
    include: { ticket: true },
  });
  assert.ok(criticalEvent?.ticket);
  ticketIds.push(criticalEvent.ticket.id);
  assert.equal(criticalEvent.ticket.priority, "CRITICAL");
  assert.equal(criticalEvent.ticket.issue_type, "PHYSICAL_LINE");
  assert.equal(criticalEvent.ticket.assigned_stage, "POP_ENGINEER");
  assert.ok(
    await prisma.ticketAssignment.count({
      where: { ticket_id: criticalEvent.ticket.id, pop_id: fixture.pop.id },
    }),
  );

  assert.equal((await persist({ rxPowerDbm: -33.2, los: true, dyingGasp: true })).alertsCreated, 1);
  const powerEvent = await prisma.networkAlertEvent.findFirst({
    where: {
      onu_id: fixture.onu.id,
      trigger_key: "optical_dying_gasp",
      problem_state: NetworkAlertProblemState.PROBLEM,
    },
    include: { ticket: true },
  });
  assert.ok(powerEvent?.ticket);
  ticketIds.push(powerEvent.ticket.id);
  assert.equal(powerEvent.ticket.issue_type, "POWER_ISSUE");
  assert.equal(powerEvent.ticket.assigned_stage, "NOC_L2");
  assert.equal(
    await prisma.ticketAssignment.count({ where: { ticket_id: powerEvent.ticket.id } }),
    0,
  );

  const onu = await prisma.onuDevice.findUniqueOrThrow({ where: { id: fixture.onu.id } });
  assert.equal(onu.optical_status, "DYING_GASP_POWER_OFF");
  assert.equal(onu.last_rx_dbm, -33.2);
  assert.equal(
    await prisma.opticalTelemetryReading.count({ where: { onu_id: fixture.onu.id } }),
    9,
  );
  assert.equal(await prisma.ticket.count({ where: { customer_id: fixture.customer.id } }), 4);

  assert.equal((await persist({ rxPowerDbm: -25 })).recoveries, 1);
  assert.equal((await persist({ rxPowerDbm: -25 })).recoveries, 0);
  const recoveredOnu = await prisma.onuDevice.findUniqueOrThrow({ where: { id: fixture.onu.id } });
  assert.equal(recoveredOnu.optical_status, "HEALTHY");
  assert.equal(recoveredOnu.last_rx_dbm, -25);
  for (const [ticketId, expectedStatus] of [
    [criticalEvent.ticket.id, "ASSIGNED"],
    [powerEvent.ticket.id, "OPEN"],
  ] as const) {
    assert.equal(
      await prisma.ticketMessage.count({
        where: { ticket_id: ticketId, body: { contains: "Support verification" } },
      }),
      1,
    );
    assert.equal(
      (await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status,
      expectedStatus,
    );
  }
});

test("Zabbix webhook authenticates, deduplicates by event ID, correlates tickets, and preserves verification", async () => {
  await createPolicy("CRITICAL");
  const fixture = await createNetworkFixture("ZABBIX");
  const mapping = await prisma.zabbixHostMapping.create({
    data: {
      zabbix_host_id: `zabbix-host-${suffix}`,
      zabbix_host_name: fixture.olt.name,
      pop_id: fixture.pop.id,
      device_type: "OLT",
    },
  });
  mappingIds.push(mapping.id);
  const customerTicket = await prisma.ticket.create({
    data: {
      business_id: `TKT-CUSTOMER-${suffix}`,
      customer_id: fixture.customer.id,
      customer_name: fixture.customer.name,
      type: "HOME",
      category: "NETWORK",
      issue_type: "INTERNET_DOWN",
      issue: "Customer service unavailable",
      priority: "HIGH",
      status: "OPEN",
      assignments: {
        create: {
          pop_id: fixture.pop.id,
          reason: "Existing POP assignment",
          status: "ACTIVE",
        },
      },
    },
  });
  ticketIds.push(customerTicket.id);

  let eventSequence = 0;
  const eventPayload = (
    eventId: string,
    severity = "HIGH",
    eventValue = "1",
    timestamp = new Date(Date.UTC(2026, 11, 1, 0, eventSequence++)),
  ) => ({
    event_id: eventId,
    event_value: eventValue,
    severity,
    host_id: mapping.zabbix_host_id,
    host_name: fixture.olt.name,
    host_ip: fixture.olt.ip_address,
    trigger_key: "net.olt.unreachable",
    trigger_name: "OLT unreachable",
    event_date: timestamp.toISOString().slice(0, 10),
    event_time: timestamp.toISOString().slice(11, 19),
  });

  await withWebhookServer(async (baseUrl) => {
    const unauthorized = await postWebhook(baseUrl, eventPayload(`${suffix}-unauthorized`));
    assert.equal(unauthorized.status, 401);

    const first = await postWebhook(baseUrl, eventPayload(`${suffix}-1`), {
      bearer: env.ZABBIX_WEBHOOK_SECRET,
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.duplicate, false);
    assert.ok(first.body.incidentId);
    assert.ok(first.body.ticketId);
    assert.equal(first.body.linkedCustomerTickets, 1);
    incidentIds.push(first.body.incidentId);
    ticketIds.push(first.body.ticketId);
    eventIds.push(first.body.eventId);

    const incident = await prisma.incident.findUniqueOrThrow({
      where: { id: first.body.incidentId },
    });
    assert.equal(incident.severity, "CRITICAL");
    assert.equal(incident.assigned_team, "NOC");
    assert.equal(incident.pop_id, fixture.pop.id);
    const masterTicket = await prisma.ticket.findUniqueOrThrow({
      where: { id: first.body.ticketId },
    });
    assert.equal(masterTicket.customer_id, null);
    assert.equal(masterTicket.assigned_stage, "NOC_L2");
    assert.equal(masterTicket.priority, "CRITICAL");
    assert.ok(masterTicket.response_due_at);
    assert.ok(masterTicket.resolution_due_at);
    const linkedCustomer = await prisma.ticket.findUniqueOrThrow({
      where: { id: customerTicket.id },
    });
    assert.equal(linkedCustomer.master_ticket_id, masterTicket.id);
    assert.equal(linkedCustomer.status, "OPEN");

    const duplicate = await postWebhook(
      baseUrl,
      { ...eventPayload(`${suffix}-1`, "DISASTER"), host_name: "different-host" },
      { bearer: env.ZABBIX_WEBHOOK_SECRET },
    );
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(duplicate.body.incidentId, incident.id);
    assert.equal(await prisma.incident.count({ where: { pop_id: fixture.pop.id } }), 1);

    const second = await postWebhook(baseUrl, eventPayload(`${suffix}-2`, "DISASTER"), {
      bearer: env.ZABBIX_WEBHOOK_SECRET,
    });
    assert.equal(second.body.duplicate, false);
    assert.equal(second.body.incidentId, incident.id);
    assert.equal(second.body.ticketId, masterTicket.id);
    incidentIds.push(second.body.incidentId);
    ticketIds.push(second.body.ticketId);
    eventIds.push(second.body.eventId);

    const staleResolution = await postWebhook(
      baseUrl,
      eventPayload(`${suffix}-2`, "DISASTER", "0", new Date("2025-01-01T00:00:00.000Z")),
      { bearer: env.ZABBIX_WEBHOOK_SECRET },
    );
    assert.equal(staleResolution.body.duplicate, true);
    assert.equal(
      (await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } })).status,
      "OPEN",
    );

    const warning = await postWebhook(baseUrl, eventPayload(`${suffix}-warning`, "WARNING"), {
      bearer: env.ZABBIX_WEBHOOK_SECRET,
    });
    assert.equal(warning.body.incidentId, null);
    eventIds.push(warning.body.eventId);

    const partialResolution = await postWebhook(baseUrl, eventPayload(`${suffix}-1`, "HIGH", "0"), {
      bearer: env.ZABBIX_WEBHOOK_SECRET,
    });
    assert.equal(partialResolution.status, 200);
    const mitigated = await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } });
    assert.equal(mitigated.status, "MITIGATED");
    assert.equal(mitigated.resolved_at, null);
    assert.equal(
      (await prisma.ticket.findUniqueOrThrow({ where: { id: customerTicket.id } })).status,
      "OPEN",
    );

    const recurring = await postWebhook(baseUrl, eventPayload(`${suffix}-3`, "DISASTER"), {
      bearer: env.ZABBIX_WEBHOOK_SECRET,
    });
    assert.equal(recurring.body.incidentId, incident.id);
    assert.equal(
      (await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } })).status,
      "OPEN",
    );
    eventIds.push(recurring.body.eventId);

    const secondResolution = await postWebhook(
      baseUrl,
      eventPayload(`${suffix}-2`, "DISASTER", "0"),
      { bearer: env.ZABBIX_WEBHOOK_SECRET },
    );
    assert.equal(secondResolution.status, 200);
    assert.equal(
      (await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } })).status,
      "MITIGATED",
    );

    const finalResolution = await postWebhook(
      baseUrl,
      eventPayload(`${suffix}-3`, "DISASTER", "0"),
      { bearer: env.ZABBIX_WEBHOOK_SECRET },
    );
    assert.equal(finalResolution.status, 200);
    const pending = await prisma.incident.findUniqueOrThrow({ where: { id: incident.id } });
    assert.equal(pending.status, "RESOLVED_PENDING_VERIFICATION");
    assert.ok(pending.restored_at);
    assert.equal(pending.resolved_at, null);
    assert.equal(
      (await prisma.ticket.findUniqueOrThrow({ where: { id: customerTicket.id } })).status,
      "OPEN",
    );
    assert.equal(
      (await prisma.ticket.findUniqueOrThrow({ where: { id: masterTicket.id } })).status,
      "OPEN",
    );
    assert.ok(
      await prisma.ticketMessage.count({
        where: { ticket_id: customerTicket.id, body: { contains: "manual Support verification" } },
      }),
    );

    const hmacPayload = eventPayload(`${suffix}-hmac`, "WARNING");
    const rawBody = JSON.stringify(hmacPayload);
    const signature = createHmac("sha256", env.ZABBIX_WEBHOOK_SECRET).update(rawBody).digest("hex");
    const hmac = await postWebhook(baseUrl, hmacPayload, {
      signature: `sha256=${signature}`,
      rawBody,
    });
    assert.equal(hmac.status, 200);
    eventIds.push(hmac.body.eventId);
    const invalidHmac = await postWebhook(baseUrl, hmacPayload, {
      signature: `sha256=${"0".repeat(64)}`,
      rawBody,
    });
    assert.equal(invalidHmac.status, 401);

    const core = await postWebhook(
      baseUrl,
      {
        event_id: `${suffix}-core`,
        event_value: "1",
        severity: "DISASTER",
        host_name: `core-router-${suffix}`,
        trigger_key: "net.core.bgp.down",
        trigger_name: "Core BGP session down",
      },
      { bearer: env.ZABBIX_WEBHOOK_SECRET },
    );
    assert.equal(core.status, 200);
    assert.ok(core.body.incidentId);
    incidentIds.push(core.body.incidentId);
    ticketIds.push(core.body.ticketId);
    eventIds.push(core.body.eventId);
    const coreIncident = await prisma.incident.findUniqueOrThrow({
      where: { id: core.body.incidentId },
    });
    assert.equal(coreIncident.pop_id, null);
    const coreEvent = await prisma.networkAlertEvent.findUniqueOrThrow({
      where: { id: core.body.eventId },
    });
    assert.equal(coreEvent.olt_id, null);
    assert.equal(coreEvent.host_identifier, `core-router-${suffix}`);
  });

  const alert = await prisma.networkAlertEvent.findUniqueOrThrow({
    where: {
      source_source_instance_external_event_id: {
        source: NetworkAlertSource.ZABBIX,
        source_instance: env.ZABBIX_WEBHOOK_SOURCE_INSTANCE,
        external_event_id: `${suffix}-1`,
      },
    },
  });
  assert.equal(alert.source, NetworkAlertSource.ZABBIX);
  assert.equal(alert.problem_state, NetworkAlertProblemState.RESOLVED);
  assert.equal(alert.olt_id, fixture.olt.id);
  assert.equal(alert.pop_id, fixture.pop.id);
});
