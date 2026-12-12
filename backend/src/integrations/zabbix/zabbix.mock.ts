import type { MonitoringHealth, ZabbixEvent, ZabbixHost, ZabbixProblem } from "./zabbix.types.js";

export const mockZabbixHosts: ZabbixHost[] = [
  {
    hostid: "ZBX-HOST-001",
    host: "pop-gla-core-01",
    name: "GLA POP Core Router 01",
    status: 0,
    available: "1",
    type: "ROUTER",
    interfaces: [{ ip: "10.10.0.10", dns: "pop-gla-core-01.internal", port: "10050", type: "1" }],
  },
  {
    hostid: "ZBX-HOST-002",
    host: "pop-ldn-edge-01",
    name: "LDN POP Edge Switch 01",
    status: 0,
    available: "1",
    type: "SWITCH",
    interfaces: [{ ip: "10.20.0.10", dns: "pop-ldn-edge-01.internal", port: "10050", type: "1" }],
  },
];

export const mockZabbixProblems: ZabbixProblem[] = [
  {
    eventid: "ZBX-EVT-1001",
    objectid: "ZBX-PRB-1001",
    hostid: "ZBX-HOST-001",
    name: "Fiber loss above threshold",
    severity: "Average",
    status: "PROBLEM",
    acknowledged: "0",
    lastchange: Date.now() - 3600000,
  },
  {
    eventid: "ZBX-EVT-1002",
    objectid: "ZBX-PRB-1002",
    hostid: "ZBX-HOST-002",
    name: "Power supply temperature warning",
    severity: "Warning",
    status: "PROBLEM",
    acknowledged: "1",
    lastchange: Date.now() - 900000,
  },
];

export const mockZabbixEvents: ZabbixEvent[] = mockZabbixProblems.map((problem) => ({
  eventid: problem.eventid ?? problem.objectid ?? `event-${Math.random().toString(36).slice(2)}`,
  objectid: problem.objectid,
  name: problem.name,
  hostid: problem.hostid,
  severity: problem.severity,
  status: problem.status,
  acknowledged: problem.acknowledged,
  lastchange: problem.lastchange,
}));

export class MockZabbixClient {
  constructor(
    private readonly hosts: ZabbixHost[] = mockZabbixHosts,
    private readonly problems: ZabbixProblem[] = mockZabbixProblems,
    private readonly events: ZabbixEvent[] = mockZabbixEvents,
  ) {}

  async listHosts(): Promise<ZabbixHost[]> {
    return this.hosts;
  }

  async listProblems(): Promise<ZabbixProblem[]> {
    return this.problems;
  }

  async listEvents(): Promise<ZabbixEvent[]> {
    return this.events;
  }

  async health(): Promise<MonitoringHealth> {
    return {
      ok: true,
      source: "mock",
      configured: true,
      message: "Mock Zabbix mode is enabled for local integration testing.",
    };
  }
}
