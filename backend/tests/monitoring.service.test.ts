import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { MockZabbixClient } from "../src/integrations/zabbix/zabbix.mock.js";
import { ZabbixMonitoringService } from "../src/integrations/zabbix/zabbix.service.js";

test("monitoring service syncs mock Zabbix data and records mapped internal events", async () => {
  const suffix = randomUUID();
  const hostId = `ZBX-HOST-${suffix}`;
  const eventId = `ZBX-EVT-${suffix}`;
  const problemId = `ZBX-PRB-${suffix}`;
  let popId: string | undefined;
  const service = new ZabbixMonitoringService(
    "mock",
    new MockZabbixClient(
      [{ hostid: hostId, host: hostId, name: "Isolated monitoring test host", status: 0 }],
      [
        {
          eventid: eventId,
          objectid: problemId,
          hostid: hostId,
          name: "Isolated monitoring test problem",
          severity: "Average",
          status: "PROBLEM",
          acknowledged: "0",
          lastchange: Date.now() - 60_000,
        },
      ],
      [],
    ),
  );

  try {
    const pop = await prisma.pop.create({
      data: {
        business_id: `POP-MON-${suffix}`,
        name: "Monitoring Test POP",
        area: "GULSHAN",
        status: "OPERATIONAL",
      },
    });
    popId = pop.id;

    const summary = await service.sync();

    assert.equal(summary.hostsProcessed, 1);
    assert.equal(summary.problemsProcessed, 1);
    assert.equal(summary.created, 1);

    const repeatedSummary = await service.sync();
    assert.equal(repeatedSummary.updated, 1);

    const mapping = await prisma.zabbixHostMapping.findUnique({
      where: { zabbix_host_id: hostId },
    });
    assert.ok(mapping);

    const event = await prisma.monitoringEvent.findUnique({
      where: { zabbix_event_id: eventId },
    });
    assert.ok(event);
    assert.equal(event.severity, "AVERAGE");
    assert.equal(event.status, "ACTIVE");
    assert.equal(await prisma.monitoringEvent.count({ where: { zabbix_event_id: eventId } }), 1);

    const mappedPop = await service.mapPop(hostId, pop.id);
    assert.equal(mappedPop.popId, pop.id);

    const updatedEvent = await prisma.monitoringEvent.findUnique({
      where: { zabbix_event_id: eventId },
    });
    assert.ok(updatedEvent);
    assert.equal(updatedEvent.pop_id, pop.id);
  } finally {
    await prisma.monitoringEvent.deleteMany({ where: { zabbix_event_id: eventId } });
    await prisma.zabbixHostMapping.deleteMany({ where: { zabbix_host_id: hostId } });
    if (popId) await prisma.pop.delete({ where: { id: popId } });
  }
});

test("monitoring service normalizes named and numeric Zabbix severities", async () => {
  const suffix = randomUUID();
  const hostId = `ZBX-HOST-${suffix}`;
  const severityCases = [
    ["NOT CLASSIFIED", "INFO"],
    ["INFORMATION", "INFO"],
    ["WARNING", "WARNING"],
    ["AVERAGE", "AVERAGE"],
    ["HIGH", "HIGH"],
    ["DISASTER", "DISASTER"],
    ["0", "INFO"],
    ["1", "INFO"],
    ["2", "WARNING"],
    ["3", "AVERAGE"],
    ["4", "HIGH"],
    ["5", "DISASTER"],
  ] as const;
  const eventIds = severityCases.map((_, index) => `ZBX-EVT-${suffix}-${index}`);
  const problems = severityCases.map(([severity], index) => ({
    eventid: eventIds[index],
    objectid: `ZBX-PRB-${suffix}-${index}`,
    hostid: hostId,
    name: `Severity test ${severity}`,
    severity,
    status: "PROBLEM",
    acknowledged: "0",
    lastchange: Date.now() - 60_000,
  }));
  const service = new ZabbixMonitoringService(
    "mock",
    new MockZabbixClient(
      [{ hostid: hostId, host: hostId, name: "Severity test host" }],
      problems,
      [],
    ),
  );

  try {
    const summary = await service.sync();
    assert.equal(summary.problemsProcessed, severityCases.length);
    const records = await prisma.monitoringEvent.findMany({
      where: { zabbix_event_id: { in: eventIds } },
      select: { zabbix_event_id: true, severity: true },
    });
    assert.equal(records.length, severityCases.length);
    for (const [index, [, expectedSeverity]] of severityCases.entries()) {
      assert.equal(
        records.find((record) => record.zabbix_event_id === eventIds[index])?.severity,
        expectedSeverity,
      );
    }
  } finally {
    await prisma.monitoringEvent.deleteMany({ where: { zabbix_event_id: { in: eventIds } } });
    await prisma.zabbixHostMapping.deleteMany({ where: { zabbix_host_id: hostId } });
  }
});

test("monitoring service resolves and reactivates events scoped to synchronized hosts", async () => {
  const suffix = randomUUID();
  const hostId = `ZBX-HOST-${suffix}`;
  const eventId = `ZBX-EVT-${suffix}`;
  const problem = {
    eventid: eventId,
    objectid: `ZBX-PRB-${suffix}`,
    hostid: hostId,
    name: "Lifecycle test problem",
    severity: "Warning",
    status: "PROBLEM",
    acknowledged: "0",
    lastchange: Date.now() - 60_000,
  };
  const problems = [problem];
  const service = new ZabbixMonitoringService(
    "mock",
    new MockZabbixClient(
      [{ hostid: hostId, host: hostId, name: "Lifecycle test host" }],
      problems,
      [],
    ),
  );

  try {
    await service.sync();
    problems.splice(0, 1);
    const resolutionSummary = await service.sync();
    const resolvedEvent = await prisma.monitoringEvent.findUnique({
      where: { zabbix_event_id: eventId },
    });
    assert.equal(resolutionSummary.resolved, 1);
    assert.equal(resolvedEvent?.status, "RESOLVED");
    assert.ok(resolvedEvent?.resolved_at);

    problems.push(problem);
    await service.sync();
    const activeEvent = await prisma.monitoringEvent.findUnique({
      where: { zabbix_event_id: eventId },
    });
    assert.equal(activeEvent?.status, "ACTIVE");
    assert.equal(activeEvent?.resolved_at, null);
  } finally {
    await prisma.monitoringEvent.deleteMany({ where: { zabbix_event_id: eventId } });
    await prisma.zabbixHostMapping.deleteMany({ where: { zabbix_host_id: hostId } });
  }
});

test("monitoring health reports explicit mock integration state", async () => {
  const service = new ZabbixMonitoringService("mock", new MockZabbixClient());
  const result = await service.health();
  assert.equal(result.source, "mock");
  assert.equal(result.ok, true);
  assert.equal(result.configured, true);
});
