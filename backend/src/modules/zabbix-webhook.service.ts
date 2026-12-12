import {
  AuditAction,
  NetworkAlertProblemState,
  NetworkAlertSeverity,
  NetworkAlertSource,
  Prisma,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import {
  addInternalTicketNote,
  createNetworkTicket,
  networkTicketBusinessId,
} from "./network-ticket.service.js";

const ZABBIX_LOCK_NAMESPACE = 74102;
const ACTIVE_INCIDENT_STATUSES = ["OPEN", "INVESTIGATING", "IDENTIFIED", "MITIGATED"];
const OPEN_TICKET_STATUSES = [
  "NEW",
  "OPEN",
  "DIAGNOSING",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_MATERIAL",
  "CUSTOMER_CONFIRMATION",
  "REOPENED",
  "ESCALATED",
  "ON_HOLD",
] as const;

export class ZabbixWebhookError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "zabbix_webhook_error",
  ) {
    super(message);
    this.name = "ZabbixWebhookError";
  }
}

const payloadSchema = z
  .object({
    event_id: z.union([z.string(), z.number()]),
    event_value: z.union([z.string(), z.number()]).optional(),
    event_status: z.string().optional(),
    status: z.string().optional(),
    severity: z.union([z.string(), z.number()]),
    host_id: z.union([z.string(), z.number()]).optional(),
    host_name: z.string().optional(),
    host_ip: z.string().optional(),
    trigger_key: z.string().optional(),
    trigger_name: z.string().optional(),
    problem_name: z.string().optional(),
    event_date: z.string().optional(),
    event_time: z.string().optional(),
    host: z
      .object({
        id: z.union([z.string(), z.number()]).optional(),
        hostid: z.union([z.string(), z.number()]).optional(),
        name: z.string().optional(),
        ip: z.string().optional(),
      })
      .passthrough()
      .optional(),
    trigger: z
      .object({
        id: z.union([z.string(), z.number()]).optional(),
        key: z.string().optional(),
        name: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type NormalizedZabbixEvent = {
  externalEventId: string;
  severity: NetworkAlertSeverity;
  problemState: NetworkAlertProblemState;
  triggerKey: string;
  problemName: string;
  hostId: string | null;
  hostName: string | null;
  hostIp: string | null;
  startedAt: Date | null;
  rawPayload: Record<string, unknown>;
};

function text(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return null;
}

function normalizeSeverity(value: string | number): NetworkAlertSeverity {
  const normalized = String(value).trim().toUpperCase();
  const numeric: Record<string, NetworkAlertSeverity> = {
    "0": NetworkAlertSeverity.INFO,
    "1": NetworkAlertSeverity.WARNING,
    "2": NetworkAlertSeverity.AVERAGE,
    "3": NetworkAlertSeverity.HIGH,
    "4": NetworkAlertSeverity.DISASTER,
    "5": NetworkAlertSeverity.DISASTER,
  };
  const severity = numeric[normalized] ?? normalized;
  if (Object.values(NetworkAlertSeverity).includes(severity as NetworkAlertSeverity)) {
    return severity as NetworkAlertSeverity;
  }
  throw new ZabbixWebhookError("Unsupported Zabbix severity.", 400, "invalid_severity");
}

function normalizeProblemState(payload: z.infer<typeof payloadSchema>): NetworkAlertProblemState {
  const value = text(payload.event_value)?.toUpperCase();
  if (value && ["0", "RESOLVED", "RECOVERY", "OK"].includes(value)) {
    return NetworkAlertProblemState.RESOLVED;
  }
  if (value && ["1", "PROBLEM", "ACTIVE"].includes(value)) {
    return NetworkAlertProblemState.PROBLEM;
  }
  const status = (payload.event_status ?? payload.status ?? "").trim().toUpperCase();
  if (["RESOLVED", "RECOVERY", "OK"].includes(status)) {
    return NetworkAlertProblemState.RESOLVED;
  }
  if (["PROBLEM", "ACTIVE"].includes(status)) return NetworkAlertProblemState.PROBLEM;
  throw new ZabbixWebhookError(
    "Zabbix event_value or event_status must identify PROBLEM or RESOLVED.",
    400,
    "invalid_problem_state",
  );
}

function normalizeStartedAt(date: string | undefined, time: string | undefined): Date | null {
  if (!date) return null;
  const candidate = new Date(time ? `${date}T${time}Z` : date);
  return Number.isFinite(candidate.getTime()) ? candidate : null;
}

export function normalizeZabbixEvent(rawPayload: unknown): NormalizedZabbixEvent {
  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new ZabbixWebhookError("Invalid Zabbix webhook payload.", 400, "invalid_payload");
  }
  const payload = parsed.data;
  const externalEventId = text(payload.event_id);
  if (!externalEventId || externalEventId.length > 128) {
    throw new ZabbixWebhookError("A valid event_id is required.", 400, "invalid_event_id");
  }
  const hostName = text(payload.host_name) ?? text(payload.host?.name);
  const hostIp = text(payload.host_ip) ?? text(payload.host?.ip);
  const hostId = text(payload.host_id) ?? text(payload.host?.id) ?? text(payload.host?.hostid);
  const problemName =
    text(payload.problem_name) ?? text(payload.trigger_name) ?? text(payload.trigger?.name);
  const triggerKey =
    text(payload.trigger_key) ?? text(payload.trigger?.key) ?? problemName ?? externalEventId;
  return {
    externalEventId,
    severity: normalizeSeverity(payload.severity),
    problemState: normalizeProblemState(payload),
    triggerKey: triggerKey.slice(0, 255),
    problemName: (problemName ?? triggerKey).slice(0, 500),
    hostId,
    hostName,
    hostIp,
    startedAt: normalizeStartedAt(payload.event_date, payload.event_time),
    rawPayload: payload as Record<string, unknown>,
  };
}

type ResolvedHost = {
  popId: string | null;
  oltId: string | null;
  hostIdentifier: string;
};

async function resolveHost(
  transaction: Prisma.TransactionClient,
  event: NormalizedZabbixEvent,
): Promise<ResolvedHost> {
  const hostIdentifier = event.hostName ?? event.hostIp ?? event.hostId ?? "unknown";
  const mapping =
    event.hostId || event.hostName
      ? await transaction.zabbixHostMapping.findFirst({
          where: {
            OR: [
              ...(event.hostId ? [{ zabbix_host_id: event.hostId }] : []),
              ...(event.hostName
                ? [{ zabbix_host_name: { equals: event.hostName, mode: "insensitive" as const } }]
                : []),
            ],
          },
          select: { pop_id: true },
        })
      : null;
  const namedOlt = event.hostName
    ? await transaction.oltDevice.findFirst({
        where: {
          OR: [
            { business_id: event.hostName },
            { name: { equals: event.hostName, mode: "insensitive" as const } },
          ],
        },
        select: { id: true, pop_id: true },
      })
    : null;
  const olt =
    namedOlt ??
    (event.hostIp
      ? await transaction.oltDevice.findFirst({
          where: { OR: [{ ip_address: event.hostIp }, { management_ip: event.hostIp }] },
          select: { id: true, pop_id: true },
        })
      : null);
  const pop = event.hostName
    ? await transaction.pop.findFirst({
        where: {
          OR: [
            { business_id: event.hostName },
            { name: { equals: event.hostName, mode: "insensitive" as const } },
          ],
        },
        select: { id: true },
      })
    : null;
  return {
    popId: olt?.pop_id ?? mapping?.pop_id ?? pop?.id ?? null,
    oltId: olt?.id ?? null,
    hostIdentifier,
  };
}

function incidentScope(scope: ResolvedHost): Prisma.IncidentWhereInput {
  if (scope.popId) return { pop_id: scope.popId };
  if (scope.oltId) {
    return { network_alert_events: { some: { olt_id: scope.oltId } } };
  }
  return { network_alert_events: { some: { host_identifier: scope.hostIdentifier } } };
}

async function findActiveIncident(transaction: Prisma.TransactionClient, scope: ResolvedHost) {
  return transaction.incident.findFirst({
    where: {
      ...incidentScope(scope),
      severity: "CRITICAL",
      assigned_team: "NOC",
      master_incident_id: null,
      status: { in: ACTIVE_INCIDENT_STATUSES },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, business_id: true, ticket_id: true, status: true },
  });
}

async function linkAffectedCustomerTickets(
  transaction: Prisma.TransactionClient,
  masterTicketId: string,
  masterBusinessId: string,
  scope: ResolvedHost,
): Promise<number> {
  if (!scope.popId && !scope.oltId) return 0;
  const topology: Prisma.TicketWhereInput[] = [];
  if (scope.popId) {
    topology.push(
      { assignments: { some: { pop_id: scope.popId, unassigned_at: null } } },
      { field_jobs: { some: { pop_id: scope.popId, deletedAt: null } } },
      {
        customer: {
          is: { onus: { some: { olt: { is: { pop_id: scope.popId } } } } },
        },
      },
    );
  }
  if (scope.oltId) {
    topology.push({ customer: { is: { onus: { some: { olt_id: scope.oltId } } } } });
  }
  const tickets = await transaction.ticket.findMany({
    where: {
      deletedAt: null,
      customer_id: { not: null },
      master_ticket_id: null,
      status: { in: [...OPEN_TICKET_STATUSES] },
      child_tickets: { none: { deletedAt: null } },
      OR: topology,
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  let linked = 0;
  for (const ticket of tickets) {
    const updated = await transaction.ticket.updateMany({
      where: { id: ticket.id, master_ticket_id: null },
      data: { master_ticket_id: masterTicketId },
    });
    if (updated.count !== 1) continue;
    linked += 1;
    await addInternalTicketNote(
      transaction,
      ticket.id,
      `Correlated with critical NOC master incident ticket ${masterBusinessId}. Monitoring recovery will not close this customer ticket; Support verification remains required.`,
    );
    await transaction.auditLog.create({
      data: {
        actor_name: "system",
        action: AuditAction.UPDATE,
        module: "network_monitoring",
        entity_type: "MASTER_CHILD_LINKED",
        entity_id: ticket.id,
        new_value: { masterTicketId },
        reason: "Zabbix outage correlation",
      },
    });
  }
  return linked;
}

async function handleProblem(
  transaction: Prisma.TransactionClient,
  event: NormalizedZabbixEvent,
  eventId: string,
) {
  const scope = await resolveHost(transaction, event);
  let incident = await findActiveIncident(transaction, scope);
  let masterTicket = incident?.ticket_id
    ? await transaction.ticket.findFirst({
        where: {
          id: incident.ticket_id,
          deletedAt: null,
          status: { in: [...OPEN_TICKET_STATUSES] },
        },
        select: { id: true, business_id: true, sla_policy_id: true },
      })
    : null;

  if (!masterTicket) {
    masterTicket = await createNetworkTicket(transaction, {
      businessId: networkTicketBusinessId("NET-ZABBIX"),
      popId: scope.popId,
      issueType: "OLT_ISSUE",
      issue: `NOC investigation: ${event.problemName} on ${scope.hostIdentifier}.`,
      category: "NETWORK_OUTAGE",
      priority: "CRITICAL",
      assignedStage: "NOC_L2",
      initialStatus: "OPEN",
    });
  }

  if (!incident) {
    const slaPolicy = masterTicket.sla_policy_id
      ? await transaction.slaPolicy.findUnique({
          where: { id: masterTicket.sla_policy_id },
          select: { id: true },
        })
      : null;
    incident = await transaction.incident.create({
      data: {
        business_id: `INC-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`,
        title: `Critical network incident: ${event.problemName}`,
        severity: "CRITICAL",
        assigned_team: "NOC",
        status: "OPEN",
        pop_id: scope.popId,
        ticket_id: masterTicket.id,
        sla_policy_id: slaPolicy?.id ?? null,
        started_at: event.startedAt ?? new Date(),
        root_cause: `Zabbix trigger ${event.triggerKey}`,
      },
      select: { id: true, business_id: true, ticket_id: true, status: true },
    });
  } else {
    incident = await transaction.incident.update({
      where: { id: incident.id },
      data: {
        ticket_id: masterTicket.id,
        severity: "CRITICAL",
        assigned_team: "NOC",
        ...(incident.status === "MITIGATED"
          ? { status: "OPEN", restored_at: null, resolution_summary: null }
          : {}),
      },
      select: { id: true, business_id: true, ticket_id: true, status: true },
    });
  }

  const linkedCustomerTickets = await linkAffectedCustomerTickets(
    transaction,
    masterTicket.id,
    masterTicket.business_id,
    scope,
  );
  await transaction.networkAlertEvent.update({
    where: { id: eventId },
    data: {
      pop_id: scope.popId,
      olt_id: scope.oltId,
      incident_id: incident.id,
      ticket_id: masterTicket.id,
    },
  });
  await transaction.auditLog.create({
    data: {
      actor_name: "system",
      action: AuditAction.CREATE,
      module: "network_monitoring",
      entity_type: "ZABBIX_PROBLEM_CORRELATED",
      entity_id: eventId,
      new_value: {
        incidentId: incident.id,
        masterTicketId: masterTicket.id,
        linkedCustomerTickets,
      },
      reason: event.problemName,
    },
  });
  return { incidentId: incident.id, ticketId: masterTicket.id, linkedCustomerTickets };
}

async function handleResolution(
  transaction: Prisma.TransactionClient,
  event: NormalizedZabbixEvent,
  alert: {
    id: string;
    incident_id: string | null;
    ticket_id: string | null;
    pop_id: string | null;
    olt_id: string | null;
    host_identifier: string;
  },
) {
  let incident = alert.incident_id
    ? await transaction.incident.findUnique({
        where: { id: alert.incident_id },
        select: { id: true, ticket_id: true },
      })
    : null;
  if (!incident) {
    incident = await transaction.incident.findFirst({
      where: {
        network_alert_events: {
          some: {
            trigger_key: event.triggerKey,
            host_identifier: alert.host_identifier,
            problem_state: NetworkAlertProblemState.PROBLEM,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, ticket_id: true },
    });
  }
  if (!incident) {
    return { incidentId: null, ticketId: alert.ticket_id, linkedCustomerTickets: 0 };
  }

  const remainingProblems = await transaction.networkAlertEvent.count({
    where: {
      incident_id: incident.id,
      problem_state: NetworkAlertProblemState.PROBLEM,
    },
  });
  const status = remainingProblems > 0 ? "MITIGATED" : "RESOLVED_PENDING_VERIFICATION";
  const now = new Date();
  await transaction.incident.update({
    where: { id: incident.id },
    data: {
      status,
      restored_at: now,
      resolution_summary: `Zabbix event ${event.externalEventId} resolved; awaiting Support verification.`,
    },
  });
  const ticketIds = incident.ticket_id
    ? await transaction.ticket.findMany({
        where: {
          deletedAt: null,
          OR: [{ id: incident.ticket_id }, { master_ticket_id: incident.ticket_id }],
        },
        select: { id: true },
      })
    : [];
  for (const ticket of ticketIds) {
    await addInternalTicketNote(
      transaction,
      ticket.id,
      `Zabbix recovery received for ${event.problemName} (event ${event.externalEventId}). Incident is ${status}; customer ticket status is unchanged pending manual Support verification.`,
    );
  }
  await transaction.networkAlertEvent.update({
    where: { id: alert.id },
    data: { incident_id: incident.id, ticket_id: incident.ticket_id },
  });
  await transaction.auditLog.create({
    data: {
      actor_name: "system",
      action: AuditAction.STATUS_CHANGE,
      module: "network_monitoring",
      entity_type: "ZABBIX_EVENT_RESOLVED",
      entity_id: alert.id,
      new_value: { incidentId: incident.id, status },
      reason: event.problemName,
    },
  });
  return {
    incidentId: incident.id,
    ticketId: incident.ticket_id,
    linkedCustomerTickets: ticketIds.length,
  };
}

export async function ingestZabbixEvent(rawPayload: unknown) {
  const event = normalizeZabbixEvent(rawPayload);
  return prisma.$transaction(
    async (transaction) => {
      await transaction.$executeRaw`
        SELECT pg_advisory_xact_lock(
          ${ZABBIX_LOCK_NAMESPACE}::int,
          hashtext(${`${env.ZABBIX_WEBHOOK_SOURCE_INSTANCE}:${event.externalEventId}`})::int
        )
      `;
      const existing = await transaction.networkAlertEvent.findUnique({
        where: {
          source_source_instance_external_event_id: {
            source: NetworkAlertSource.ZABBIX,
            source_instance: env.ZABBIX_WEBHOOK_SOURCE_INSTANCE,
            external_event_id: event.externalEventId,
          },
        },
      });
      if (
        existing &&
        ((existing.event_at !== null &&
          event.startedAt !== null &&
          event.startedAt.getTime() <= existing.event_at.getTime()) ||
          existing.problem_state === event.problemState ||
          (existing.problem_state === NetworkAlertProblemState.RESOLVED &&
            event.problemState === NetworkAlertProblemState.PROBLEM))
      ) {
        return {
          duplicate: true,
          eventId: existing.id,
          incidentId: existing.incident_id,
          ticketId: existing.ticket_id,
          linkedCustomerTickets: 0,
        };
      }

      const scope = await resolveHost(transaction, event);
      const alert = existing
        ? await transaction.networkAlertEvent.update({
            where: { id: existing.id },
            data: {
              severity: event.severity,
              problem_state: event.problemState,
              raw_payload: event.rawPayload as Prisma.InputJsonValue,
              event_at: event.startedAt ?? existing.event_at,
              processed_at: new Date(),
            },
          })
        : await transaction.networkAlertEvent.create({
            data: {
              source: NetworkAlertSource.ZABBIX,
              source_instance: env.ZABBIX_WEBHOOK_SOURCE_INSTANCE,
              external_event_id: event.externalEventId,
              trigger_key: event.triggerKey,
              host_identifier: scope.hostIdentifier,
              pop_id: scope.popId,
              olt_id: scope.oltId,
              severity: event.severity,
              problem_state: event.problemState,
              event_at: event.startedAt,
              raw_payload: event.rawPayload as Prisma.InputJsonValue,
            },
          });
      const result =
        event.problemState === NetworkAlertProblemState.PROBLEM
          ? event.severity === NetworkAlertSeverity.HIGH ||
            event.severity === NetworkAlertSeverity.DISASTER
            ? await handleProblem(transaction, event, alert.id)
            : { incidentId: null, ticketId: null, linkedCustomerTickets: 0 }
          : await handleResolution(transaction, event, alert);
      return { duplicate: false, eventId: alert.id, ...result };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
