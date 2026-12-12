import { Prisma } from "@prisma/client";

import { env } from "../../config/env.js";
import { prisma } from "../../database/prisma.js";
import { MockZabbixClient } from "./zabbix.mock.js";
import { ZabbixClient, ZabbixClientError } from "./zabbix.client.js";
import type {
  MonitoringHealth,
  MonitoringSyncSummary,
  ZabbixEvent,
  ZabbixHost,
  ZabbixProblem,
} from "./zabbix.types.js";

export class MonitoringServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "MonitoringServiceError";
  }
}

type ZabbixSourceClient = {
  listHosts: () => Promise<ZabbixHost[]>;
  listProblems: () => Promise<ZabbixProblem[]>;
  listEvents: () => Promise<ZabbixEvent[]>;
  health: () => Promise<MonitoringHealth>;
};

export type MonitoringHostRecord = {
  id: string;
  zabbixHostId: string;
  hostName: string;
  status: string;
  deviceType?: string | null;
  popId?: string | null;
  popName?: string | null;
  lastSyncedAt?: string | null;
};

export type MonitoringProblemRecord = {
  id: string;
  zabbixEventId?: string | null;
  problemId?: string | null;
  hostName?: string | null;
  severity: string;
  status: string;
  problemName: string;
  acknowledged: boolean;
  popId?: string | null;
  popName?: string | null;
  startedAt?: string | null;
  lastSeenAt?: string | null;
};

export type MonitoringEventRecord = {
  id: string;
  eventId?: string | null;
  problemId?: string | null;
  severity: string;
  status: string;
  problemName: string;
  acknowledged: boolean;
  hostName?: string | null;
  popId?: string | null;
  popName?: string | null;
  startedAt?: string | null;
  resolvedAt?: string | null;
  lastSeenAt?: string | null;
};

function safeHealthMessage(message: string): string {
  if (message.includes("not configured")) return "Zabbix monitoring is not configured.";
  return "Monitoring backend is unavailable.";
}

function logSyncFailure(operation: string, identifier: string, error: unknown): void {
  const diagnostic =
    error instanceof ZabbixClientError
      ? error.code
      : error instanceof Error
        ? error.name
        : "unknown_error";
  console.error("Monitoring synchronization failed.", { operation, identifier, diagnostic });
}

function normalizeSeverity(value: string | number | undefined): string {
  const candidate = String(value ?? "INFO")
    .trim()
    .toUpperCase();
  const map: Record<string, string> = {
    "NOT CLASSIFIED": "INFO",
    INFORMATION: "INFO",
    INFO: "INFO",
    "0": "INFO",
    "1": "INFO",
    WARNING: "WARNING",
    "2": "WARNING",
    AVERAGE: "AVERAGE",
    "3": "AVERAGE",
    HIGH: "HIGH",
    "4": "HIGH",
    DISASTER: "DISASTER",
    "5": "DISASTER",
  };
  return map[candidate] ?? "INFO";
}

function normalizeHostStatus(value: number | string | undefined): string {
  const raw = String(value ?? "").trim();
  const map: Record<string, string> = {
    "0": "MONITORED",
    "1": "NOT_MONITORED",
    "2": "DISABLED",
    MONITORED: "MONITORED",
    NOT_MONITORED: "NOT_MONITORED",
    DISABLED: "DISABLED",
  };
  return map[raw] ?? "MONITORED";
}

export class ZabbixMonitoringService {
  constructor(
    private readonly dataSource: "database" | "mock" = env.ZABBIX_DATA_SOURCE,
    private readonly client?: ZabbixSourceClient,
  ) {}

  private getClient(): ZabbixSourceClient {
    if (this.client) return this.client;
    if (this.dataSource === "mock") {
      return new MockZabbixClient();
    }
    if (!env.ZABBIX_URL) {
      throw new MonitoringServiceError(
        "monitoring_zabbix_not_configured",
        "Zabbix integration is not configured.",
        503,
      );
    }
    return new ZabbixClient(
      env.ZABBIX_URL,
      env.ZABBIX_API_TOKEN,
      env.ZABBIX_API_USERNAME,
      env.ZABBIX_API_PASSWORD,
      env.ZABBIX_VERIFY_TLS,
    );
  }

  async health(): Promise<MonitoringHealth> {
    if (this.dataSource === "mock") {
      return {
        ok: true,
        source: "mock",
        configured: true,
        message: "Mock Zabbix mode is enabled for local integration testing.",
      };
    }
    try {
      const health = await this.getClient().health();
      return {
        ...health,
        message: health.ok ? "Zabbix is reachable." : safeHealthMessage(health.message),
      };
    } catch (error) {
      if (error instanceof MonitoringServiceError) throw error;
      if (error instanceof ZabbixClientError) {
        return {
          ok: false,
          source: "live",
          configured: Boolean(env.ZABBIX_URL),
          message: safeHealthMessage(error.message),
        };
      }
      throw new MonitoringServiceError(
        "monitoring_zabbix_unavailable",
        "Zabbix is unavailable.",
        503,
      );
    }
  }

  async listHosts(): Promise<MonitoringHostRecord[]> {
    if (this.dataSource === "mock") {
      return [
        {
          id: "mock-host-001",
          zabbixHostId: "ZBX-HOST-001",
          hostName: "GLA POP Core Router 01",
          status: "MONITORED",
          deviceType: "ROUTER",
          popId: null,
          popName: null,
          lastSyncedAt: new Date().toISOString(),
        },
        {
          id: "mock-host-002",
          zabbixHostId: "ZBX-HOST-002",
          hostName: "LDN POP Edge Switch 01",
          status: "MONITORED",
          deviceType: "SWITCH",
          popId: null,
          popName: null,
          lastSyncedAt: new Date().toISOString(),
        },
      ];
    }

    const records = await prisma.zabbixHostMapping.findMany({
      orderBy: { last_synced_at: "desc" },
      include: { pop: { select: { id: true, business_id: true, name: true } } },
    });

    return records.map((record) => ({
      id: record.id,
      zabbixHostId: record.zabbix_host_id,
      hostName: record.zabbix_host_name,
      status: record.status ?? "MONITORED",
      deviceType: record.device_type,
      popId: record.pop_id,
      popName: record.pop?.name ?? null,
      lastSyncedAt: record.last_synced_at?.toISOString() ?? null,
    }));
  }

  async listProblems(): Promise<MonitoringProblemRecord[]> {
    if (this.dataSource === "mock") {
      const client = this.getClient();
      const [problems, hosts] = await Promise.all([client.listProblems(), client.listHosts()]);
      const hostNames = new Map(hosts.map((host) => [host.hostid, host.name ?? host.host]));
      return problems.map((problem) => ({
        id: problem.objectid ?? problem.eventid ?? problem.name ?? "unknown",
        zabbixEventId: problem.eventid ?? null,
        problemId: problem.objectid ?? null,
        hostName: problem.hostid ? (hostNames.get(problem.hostid) ?? null) : null,
        severity: normalizeSeverity(problem.severity),
        status: String(problem.status ?? "PROBLEM").toUpperCase(),
        problemName: problem.name ?? "Monitoring problem",
        acknowledged: String(problem.acknowledged ?? "0") === "1",
        startedAt:
          typeof problem.lastchange === "number"
            ? new Date(problem.lastchange).toISOString()
            : null,
        lastSeenAt:
          typeof problem.lastchange === "number"
            ? new Date(problem.lastchange).toISOString()
            : null,
      }));
    }

    const records = await prisma.monitoringEvent.findMany({
      orderBy: { last_seen_at: "desc" },
      include: {
        pop: { select: { name: true } },
        host_mapping: { select: { zabbix_host_id: true, zabbix_host_name: true } },
      },
    });

    return records.map((record) => ({
      id: record.id,
      zabbixEventId: record.zabbix_event_id,
      problemId: record.zabbix_problem_id,
      hostName: record.host_mapping?.zabbix_host_name ?? null,
      severity: record.severity,
      status: record.status,
      problemName: record.problem_name,
      acknowledged: record.acknowledged,
      popId: record.pop_id ?? null,
      popName: record.pop?.name ?? null,
      startedAt: record.started_at?.toISOString() ?? null,
      lastSeenAt: record.last_seen_at?.toISOString() ?? null,
    }));
  }

  async listEvents(): Promise<MonitoringEventRecord[]> {
    if (this.dataSource === "mock") {
      const client = this.getClient();
      const [events, hosts] = await Promise.all([client.listEvents(), client.listHosts()]);
      const hostNames = new Map(hosts.map((host) => [host.hostid, host.name ?? host.host]));
      return events.map((event) => ({
        id: event.eventid ?? event.objectid ?? "unknown",
        eventId: event.eventid ?? null,
        problemId: event.objectid ?? null,
        severity: normalizeSeverity(event.severity),
        status: String(event.status ?? "PROBLEM").toUpperCase(),
        problemName: event.name ?? "Monitoring event",
        acknowledged: String(event.acknowledged ?? "0") === "1",
        hostName: event.hostid ? (hostNames.get(event.hostid) ?? null) : null,
        popId: null,
        popName: null,
        startedAt:
          typeof event.lastchange === "number" ? new Date(event.lastchange).toISOString() : null,
        resolvedAt: null,
        lastSeenAt:
          typeof event.lastchange === "number" ? new Date(event.lastchange).toISOString() : null,
      }));
    }

    const records = await prisma.monitoringEvent.findMany({
      orderBy: { last_seen_at: "desc" },
      include: {
        pop: { select: { name: true } },
        host_mapping: { select: { zabbix_host_name: true } },
      },
    });

    return records.map((record) => ({
      id: record.id,
      eventId: record.zabbix_event_id,
      problemId: record.zabbix_problem_id,
      severity: record.severity,
      status: record.status,
      problemName: record.problem_name,
      acknowledged: record.acknowledged,
      hostName: record.host_mapping?.zabbix_host_name ?? null,
      popId: record.pop_id ?? null,
      popName: record.pop?.name ?? null,
      startedAt: record.started_at?.toISOString() ?? null,
      resolvedAt: record.resolved_at?.toISOString() ?? null,
      lastSeenAt: record.last_seen_at?.toISOString() ?? null,
    }));
  }

  async mapPop(
    hostId: string,
    popId: string,
  ): Promise<{ id: string; popId: string; zabbixHostId: string }> {
    const record = await prisma.zabbixHostMapping.findUnique({
      where: { zabbix_host_id: hostId },
    });
    if (!record)
      throw new MonitoringServiceError(
        "monitoring_host_not_found",
        "Zabbix host mapping not found.",
        404,
      );

    const pop = await prisma.pop.findUnique({ where: { id: popId } });
    if (!pop) throw new MonitoringServiceError("monitoring_pop_not_found", "POP not found.", 404);

    const updated = await prisma.zabbixHostMapping.update({
      where: { id: record.id },
      data: { pop_id: pop.id, last_synced_at: new Date(), status: "MONITORED" },
    });

    await prisma.monitoringEvent.updateMany({
      where: { host_mapping_id: record.id },
      data: { pop_id: pop.id },
    });

    return {
      id: updated.id,
      popId: updated.pop_id ?? pop.id,
      zabbixHostId: updated.zabbix_host_id,
    };
  }

  async sync(): Promise<MonitoringSyncSummary> {
    const client = this.getClient();
    const [hosts, problems] = await Promise.all([client.listHosts(), client.listProblems()]);

    let created = 0;
    let updated = 0;
    let failed = 0;
    const synchronizedHostMappingIds: string[] = [];

    for (const host of hosts) {
      const zabbixHostId = String(host.hostid ?? host.host);
      const mappedName = host.name ?? host.host;
      try {
        const existing = await prisma.zabbixHostMapping.findUnique({
          where: { zabbix_host_id: zabbixHostId },
        });
        if (existing) {
          await prisma.zabbixHostMapping.update({
            where: { id: existing.id },
            data: {
              zabbix_host_name: mappedName,
              device_type: host.type ?? existing.device_type,
              status: normalizeHostStatus(host.status),
              last_synced_at: new Date(),
            },
          });
          synchronizedHostMappingIds.push(existing.id);
          updated += 1;
        } else {
          const createdMapping = await prisma.zabbixHostMapping.create({
            data: {
              zabbix_host_id: zabbixHostId,
              zabbix_host_name: mappedName,
              device_type: host.type ?? null,
              status: normalizeHostStatus(host.status),
              last_synced_at: new Date(),
            },
          });
          synchronizedHostMappingIds.push(createdMapping.id);
          created += 1;
        }
      } catch (error) {
        logSyncFailure("host", zabbixHostId, error);
        failed += 1;
      }
    }

    const currentEventIds = new Set<string>();
    for (const problem of problems) {
      const eventId = problem.eventid ?? problem.objectid ?? `problem-${problem.name ?? "unknown"}`;
      currentEventIds.add(eventId);
      const hostMapping = problem.hostid
        ? await prisma.zabbixHostMapping.findUnique({
            where: { zabbix_host_id: String(problem.hostid) },
          })
        : null;

      const payload = {
        zabbix_event_id: eventId,
        zabbix_problem_id: problem.objectid ?? null,
        host_mapping_id: hostMapping?.id ?? null,
        pop_id: hostMapping?.pop_id ?? null,
        severity: normalizeSeverity(problem.severity),
        status: "ACTIVE",
        resolved_at: null,
        problem_name: problem.name ?? "Monitoring problem",
        acknowledged: String(problem.acknowledged ?? "0") === "1",
        started_at:
          typeof problem.lastchange === "number" ? new Date(problem.lastchange) : new Date(),
        last_seen_at: new Date(),
        metadata: {
          source: "zabbix",
          rawStatus: String(problem.status ?? "PROBLEM"),
          rawSeverity: String(problem.severity ?? "Information"),
        },
      };

      try {
        const existing = await prisma.monitoringEvent.findUnique({
          where: { zabbix_event_id: eventId },
        });
        if (existing) {
          await prisma.monitoringEvent.update({
            where: { id: existing.id },
            data: payload,
          });
        } else {
          await prisma.monitoringEvent.create({ data: payload });
        }
      } catch (error) {
        logSyncFailure("problem", eventId, error);
        failed += 1;
      }
    }

    const eventWhere: Prisma.MonitoringEventWhereInput = {
      status: "ACTIVE",
      host_mapping_id: { in: synchronizedHostMappingIds },
    };
    if (currentEventIds.size > 0) {
      eventWhere.zabbix_event_id = { notIn: [...currentEventIds] };
    }

    const stale = await prisma.monitoringEvent.updateMany({
      where: eventWhere,
      data: { status: "RESOLVED", resolved_at: new Date() },
    });

    return {
      hostsProcessed: hosts.length,
      problemsProcessed: problems.length,
      created,
      updated,
      resolved: stale.count,
      failed,
    };
  }
}
