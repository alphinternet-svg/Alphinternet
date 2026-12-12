import {
  AuditAction,
  NetworkAlertProblemState,
  NetworkAlertSource,
  Prisma,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";

export class NocServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "noc_operation_failed",
  ) {
    super(message);
    this.name = "NocServiceError";
  }
}

export type NocOverviewMetrics = {
  activeMasterIncidents: number;
  criticalLosOnus: number;
  highAttenuationWarningOnus: number;
  dyingGaspOnus: number;
  unacknowledgedZabbixAlerts: number;
};

export type NocChildTicket = {
  id: string;
  ticketNumber: string;
  customerName: string;
  serviceId: string | null;
  onuSerial: string | null;
  status: string;
};

export type NocMasterIncident = {
  id: string;
  incidentNumber: string;
  title: string;
  severity: string;
  status: string;
  popId: string | null;
  popName: string | null;
  oltId: string | null;
  oltName: string | null;
  startedAt: string;
  updatedAt: string;
  slaDueAt: string | null;
  slaBreached: boolean;
  primaryTicketId: string | null;
  primaryTicketNumber: string | null;
  childTickets: NocChildTicket[];
};

export type NocZabbixAlert = {
  id: string;
  eventId: string;
  triggerKey: string;
  triggerName: string;
  hostName: string;
  hostIp: string | null;
  severity: string;
  state: "PROBLEM" | "RESOLVED";
  acknowledged: boolean;
  processedAt: string;
  popId: string | null;
  popName: string | null;
  oltId: string | null;
  oltName: string | null;
  incidentId: string | null;
  incidentNumber: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
};

export type NocOpticalTelemetry = {
  id: string;
  onuBusinessId: string;
  onuSerial: string;
  customerId: string | null;
  customerName: string;
  serviceId: string | null;
  oltId: string | null;
  oltName: string;
  ponPortId: string | null;
  ponPortName: string;
  popId: string | null;
  popName: string | null;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  status: string;
  dyingGasp: boolean;
  lastPolledAt: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
};

const ACTIVE_INCIDENT_STATUSES = ["OPEN", "INVESTIGATING", "IDENTIFIED", "MITIGATED"];
const RESOLVED_INCIDENT_STATUSES = ["RESOLVED", "CLOSED"];

const ticketCustomerSelect = {
  name: true,
  onus: { take: 1, orderBy: { createdAt: "desc" as const }, select: { serial_number: true } },
  services: { take: 1, orderBy: { createdAt: "desc" as const }, select: { id: true } },
} satisfies Prisma.CustomerSelect;

const ticketSelect = {
  id: true,
  business_id: true,
  status: true,
  customer_id: true,
  customer_name: true,
  customer: { select: ticketCustomerSelect },
} satisfies Prisma.TicketSelect;

const masterIncidentSelect = {
  id: true,
  business_id: true,
  title: true,
  severity: true,
  status: true,
  master_incident_id: true,
  pop_id: true,
  pop: { select: { id: true, name: true } },
  ticket_id: true,
  ticket: {
    select: {
      ...ticketSelect,
      child_tickets: {
        where: { deletedAt: null },
        orderBy: { business_id: "asc" as const },
        take: 100,
        select: ticketSelect,
      },
    },
  },
  sla_policy: { select: { resolution_time: true } },
  started_at: true,
  updatedAt: true,
  sla_breached: true,
  network_alert_events: {
    orderBy: { processed_at: "desc" as const },
    take: 20,
    select: {
      olt_id: true,
      olt: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.IncidentSelect;

type MasterIncidentRecord = Prisma.IncidentGetPayload<{ select: typeof masterIncidentSelect }>;
type NocTicketRecord = Prisma.TicketGetPayload<{ select: typeof ticketSelect }>;

function durationMinutes(value: string | null): number {
  if (!value) return 240;
  const match = value.match(/(\d+)\s*(h|m|hour|minute|min)?/i);
  if (!match) return 240;
  const amount = Number.parseInt(match[1] ?? "0", 10);
  return (match[2] ?? "h").toLowerCase().startsWith("m") ? amount : amount * 60;
}

function mapTicket(ticket: NocTicketRecord): NocChildTicket {
  return {
    id: ticket.id,
    ticketNumber: ticket.business_id,
    customerName: ticket.customer?.name ?? ticket.customer_name ?? "Unassigned customer",
    serviceId: ticket.customer?.services[0]?.id ?? null,
    onuSerial: ticket.customer?.onus[0]?.serial_number ?? null,
    status: ticket.status,
  };
}

function mapIncident(incident: MasterIncidentRecord): NocMasterIncident {
  const olt = incident.network_alert_events.find((event) => event.olt_id)?.olt ?? null;
  const slaDueAt = incident.sla_policy
    ? new Date(
        incident.started_at.getTime() + durationMinutes(incident.sla_policy.resolution_time) * 60_000,
      )
    : null;
  const slaBreached =
    RESOLVED_INCIDENT_STATUSES.includes(incident.status)
      ? incident.sla_breached
      : Boolean(slaDueAt && slaDueAt.getTime() < Date.now());

  return {
    id: incident.id,
    incidentNumber: incident.business_id,
    title: incident.title,
    severity: incident.severity,
    status: incident.status,
    popId: incident.pop_id ?? incident.pop?.id ?? null,
    popName: incident.pop?.name ?? null,
    oltId: olt?.id ?? null,
    oltName: olt?.name ?? null,
    startedAt: incident.started_at.toISOString(),
    updatedAt: incident.updatedAt.toISOString(),
    slaDueAt: slaDueAt?.toISOString() ?? null,
    slaBreached,
    primaryTicketId: incident.ticket_id,
    primaryTicketNumber: incident.ticket?.business_id ?? null,
    childTickets: incident.ticket?.child_tickets.map(mapTicket) ?? [],
  };
}

async function findMasterIncident(id: string): Promise<NocMasterIncident> {
  const incident = await prisma.incident.findUnique({
    where: { id },
    select: masterIncidentSelect,
  });
  if (!incident || incident.master_incident_id) {
    throw new NocServiceError("Master incident not found.", 404, "incident_not_found");
  }
  return mapIncident(incident);
}

export async function getNocOverviewMetrics(): Promise<NocOverviewMetrics> {
  const [
    activeMasterIncidents,
    criticalLosOnus,
    highAttenuationWarningOnus,
    dyingGaspOnus,
    unacknowledgedZabbixAlerts,
  ] = await Promise.all([
    prisma.incident.count({
      where: {
        master_incident_id: null,
        status: { notIn: RESOLVED_INCIDENT_STATUSES },
      },
    }),
    prisma.onuDevice.count({ where: { optical_status: "CRITICAL_LOS" } }),
    prisma.onuDevice.count({ where: { optical_status: "WARNING_HIGH_ATTENUATION" } }),
    prisma.onuDevice.count({ where: { optical_status: "DYING_GASP_POWER_OFF" } }),
    prisma.networkAlertEvent.count({
      where: { source: NetworkAlertSource.ZABBIX, problem_state: NetworkAlertProblemState.PROBLEM },
    }),
  ]);

  return {
    activeMasterIncidents,
    criticalLosOnus,
    highAttenuationWarningOnus,
    dyingGaspOnus,
    unacknowledgedZabbixAlerts,
  };
}

export async function listMasterIncidents(): Promise<NocMasterIncident[]> {
  const incidents = await prisma.incident.findMany({
    where: {
      master_incident_id: null,
      status: { notIn: RESOLVED_INCIDENT_STATUSES },
    },
    orderBy: [{ sla_breached: "desc" }, { started_at: "asc" }],
    take: 200,
    select: masterIncidentSelect,
  });
  return incidents.map(mapIncident);
}

export async function linkChildTicketsToIncident(
  incidentId: string,
  ticketIds: string[],
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
): Promise<{ incidentId: string; linkedTicketIds: string[]; alreadyLinkedTicketIds: string[] }> {
  const uniqueTicketIds = [...new Set(ticketIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueTicketIds.length === 0) {
    throw new NocServiceError("Select at least one child ticket.", 400, "ticket_ids_required");
  }
  if (uniqueTicketIds.length > 100) {
    throw new NocServiceError("At most 100 tickets can be linked at once.", 400, "too_many_tickets");
  }

  return prisma.$transaction(
    async (transaction) => {
      const incident = await transaction.incident.findUnique({
        where: { id: incidentId },
        select: { id: true, business_id: true, ticket_id: true, master_incident_id: true, status: true },
      });
      if (!incident || incident.master_incident_id) {
        throw new NocServiceError("Master incident not found.", 404, "incident_not_found");
      }
      if (RESOLVED_INCIDENT_STATUSES.includes(incident.status)) {
        throw new NocServiceError(
          "Resolved incidents cannot accept new child tickets.",
          409,
          "incident_resolved",
        );
      }
      if (!incident.ticket_id) {
        throw new NocServiceError(
          "This master incident has no primary ticket to link children to.",
          409,
          "incident_primary_ticket_required",
        );
      }

      const primaryTicket = await transaction.ticket.findFirst({
        where: { id: incident.ticket_id, deletedAt: null },
        select: { id: true, master_ticket_id: true },
      });
      if (!primaryTicket || primaryTicket.master_ticket_id) {
        throw new NocServiceError(
          "The incident primary ticket is unavailable for child links.",
          409,
          "incident_primary_ticket_invalid",
        );
      }

      const tickets = await transaction.ticket.findMany({
        where: { id: { in: uniqueTicketIds }, deletedAt: null },
        select: { id: true, master_ticket_id: true },
      });
      if (tickets.length !== uniqueTicketIds.length) {
        throw new NocServiceError("One or more tickets were not found.", 404, "ticket_not_found");
      }

      const linkedTicketIds: string[] = [];
      const alreadyLinkedTicketIds: string[] = [];
      for (const ticket of tickets) {
        if (ticket.id === primaryTicket.id) {
          throw new NocServiceError(
            "The primary ticket cannot be linked as its own child.",
            400,
            "ticket_hierarchy_self_link",
          );
        }
        if (ticket.master_ticket_id === primaryTicket.id) {
          alreadyLinkedTicketIds.push(ticket.id);
          continue;
        }
        if (ticket.master_ticket_id) {
          throw new NocServiceError(
            "A selected ticket is already linked to another master ticket.",
            409,
            "ticket_hierarchy_already_linked",
          );
        }
        const childCount = await transaction.ticket.count({
          where: { master_ticket_id: ticket.id, deletedAt: null },
        });
        if (childCount > 0) {
          throw new NocServiceError(
            "A master ticket with children cannot become a child ticket.",
            409,
            "ticket_hierarchy_invalid_depth",
          );
        }
        await transaction.ticket.update({
          where: { id: ticket.id },
          data: { master_ticket_id: primaryTicket.id },
        });
        linkedTicketIds.push(ticket.id);
        if (actor?.employeeId) {
          await transaction.auditLog.create({
            data: {
              actor_id: actor.employeeId,
              actor_name: actor.fullName,
              action: AuditAction.ASSIGN,
              module: "incident",
              entity_type: "INCIDENT_CHILD_TICKET",
              entity_id: ticket.id,
              old_value: { masterTicketId: null },
              new_value: { masterTicketId: primaryTicket.id, incidentId },
              reason: `Linked child ticket to master outage ${incident.business_id}`,
            },
          });
        }
      }

      return { incidentId, linkedTicketIds, alreadyLinkedTicketIds };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function updateIncidentStatus(
  incidentId: string,
  status: "OPEN" | "INVESTIGATING" | "IDENTIFIED" | "MITIGATED",
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
): Promise<NocMasterIncident> {
  await prisma.$transaction(async (transaction) => {
    const incident = await transaction.incident.findUnique({
      where: { id: incidentId },
      select: { id: true, business_id: true, master_incident_id: true, status: true, resolution_summary: true },
    });
    if (!incident || incident.master_incident_id) {
      throw new NocServiceError("Master incident not found.", 404, "incident_not_found");
    }
    if (RESOLVED_INCIDENT_STATUSES.includes(incident.status)) {
      throw new NocServiceError(
        "Resolved incidents cannot be moved back to an active NOC state.",
        409,
        "incident_resolved",
      );
    }

    const now = new Date();
    await transaction.incident.update({
      where: { id: incident.id },
      data: {
        status,
        ...(status === "MITIGATED"
          ? {
              restored_at: now,
              resolution_summary:
                incident.resolution_summary ?? "Mitigated; pending Support verification.",
            }
          : {}),
      },
    });
    if (actor?.employeeId) {
      await transaction.auditLog.create({
        data: {
          actor_id: actor.employeeId,
          actor_name: actor.fullName,
          action: AuditAction.STATUS_CHANGE,
          module: "incident",
          entity_type: "INCIDENT",
          entity_id: incident.id,
          old_value: { status: incident.status },
          new_value: { status },
          reason:
            status === "MITIGATED"
              ? "Mitigated pending Support verification; customer tickets remain open"
              : "NOC incident status updated",
        },
      });
    }
  });

  return findMasterIncident(incidentId);
}

function payloadRecord(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function payloadText(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function listZabbixAlerts(query?: {
  severity?: "DISASTER" | "HIGH" | "AVERAGE" | "WARNING" | "INFO";
  state?: "PROBLEM" | "RESOLVED";
  limit?: number;
}): Promise<NocZabbixAlert[]> {
  const alerts = await prisma.networkAlertEvent.findMany({
    where: {
      source: NetworkAlertSource.ZABBIX,
      ...(query?.severity ? { severity: query.severity } : {}),
      ...(query?.state ? { problem_state: query.state } : {}),
    },
    orderBy: { processed_at: "desc" },
    take: query?.limit ?? 50,
    include: {
      pop: { select: { id: true, name: true } },
      olt: { select: { id: true, name: true } },
      incident: { select: { id: true, business_id: true } },
      ticket: { select: { id: true, business_id: true } },
    },
  });

  return alerts.map((alert) => {
    const payload = payloadRecord(alert.raw_payload);
    const host = payloadRecord(alert.raw_payload)["host"];
    const nestedHost = host && typeof host === "object" && !Array.isArray(host)
      ? (host as Record<string, unknown>)
      : {};
    const trigger = payload["trigger"];
    const nestedTrigger = trigger && typeof trigger === "object" && !Array.isArray(trigger)
      ? (trigger as Record<string, unknown>)
      : {};
    const nestedText = (record: Record<string, unknown>, key: string) => {
      const value = record[key];
      return typeof value === "string" && value.trim() ? value.trim() : null;
    };
    return {
      id: alert.id,
      eventId: alert.external_event_id,
      triggerKey: alert.trigger_key,
      triggerName:
        payloadText(payload, "trigger_name") ??
        payloadText(payload, "problem_name") ??
        nestedText(nestedTrigger, "name") ??
        alert.trigger_key,
      hostName:
        payloadText(payload, "host_name") ??
        nestedText(nestedHost, "name") ??
        alert.host_identifier,
      hostIp: payloadText(payload, "host_ip") ?? nestedText(nestedHost, "ip"),
      severity: alert.severity,
      state: alert.problem_state,
      acknowledged: false,
      processedAt: alert.processed_at.toISOString(),
      popId: alert.pop_id,
      popName: alert.pop?.name ?? null,
      oltId: alert.olt_id,
      oltName: alert.olt?.name ?? null,
      incidentId: alert.incident_id,
      incidentNumber: alert.incident?.business_id ?? null,
      ticketId: alert.ticket_id,
      ticketNumber: alert.ticket?.business_id ?? null,
    };
  });
}

export async function listOpticalTelemetry(query?: {
  status?: "HEALTHY" | "WARNING_HIGH_ATTENUATION" | "CRITICAL_LOS" | "DYING_GASP_POWER_OFF" | "UNREACHABLE";
  oltId?: string;
  popId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ data: NocOpticalTelemetry[]; total: number; limit: number; offset: number }> {
  const search = query?.search?.trim();
  const where: Prisma.OnuDeviceWhereInput = {
    ...(query?.status ? { optical_status: query.status } : {}),
    ...(query?.oltId ? { olt_id: query.oltId } : {}),
    ...(query?.popId ? { olt: { pop_id: query.popId } } : {}),
    ...(search
      ? {
          OR: [
            { serial_number: { contains: search, mode: "insensitive" } },
            { business_id: { contains: search, mode: "insensitive" } },
            { customer: { name: { contains: search, mode: "insensitive" } } },
            { customer_service: { id: { contains: search, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const limit = query?.limit ?? 100;
  const offset = query?.offset ?? 0;
  const [onus, total] = await Promise.all([
    prisma.onuDevice.findMany({
      where,
      orderBy: [{ optical_status: "asc" }, { last_polled_at: "desc" }],
      take: limit,
      skip: offset,
      include: {
        customer: { select: { id: true, name: true } },
        customer_service: { select: { id: true } },
        olt: { select: { id: true, name: true, pop_id: true, pop: { select: { id: true, name: true } } } },
        pon_port: { select: { id: true, name: true } },
        optical_readings: {
          orderBy: { polled_at: "desc" },
          take: 1,
          select: { dying_gasp: true },
        },
        network_alert_events: {
          where: {
            source: NetworkAlertSource.SNMP_OPTICAL,
            problem_state: NetworkAlertProblemState.PROBLEM,
            ticket_id: { not: null },
          },
          orderBy: { processed_at: "desc" },
          take: 1,
          select: {
            ticket_id: true,
            ticket: { select: { id: true, business_id: true } },
          },
        },
      },
    }),
    prisma.onuDevice.count({ where }),
  ]);

  return {
    data: onus.map((onu) => {
      const ticket = onu.network_alert_events[0]?.ticket ?? null;
      return {
        id: onu.id,
        onuBusinessId: onu.business_id,
        onuSerial: onu.serial_number,
        customerId: onu.customer_id,
        customerName: onu.customer?.name ?? "Unassigned",
        serviceId: onu.customer_service_id,
        oltId: onu.olt_id,
        oltName: onu.olt?.name ?? "Unassigned OLT",
        ponPortId: onu.pon_port_id,
        ponPortName: onu.pon_port?.name ?? "—",
        popId: onu.olt?.pop_id ?? null,
        popName: onu.olt?.pop?.name ?? null,
        rxPowerDbm: onu.last_rx_dbm,
        txPowerDbm: onu.last_tx_dbm,
        status: onu.optical_status,
        dyingGasp: onu.optical_readings[0]?.dying_gasp ?? onu.optical_status === "DYING_GASP_POWER_OFF",
        lastPolledAt: onu.last_polled_at?.toISOString() ?? null,
        ticketId: ticket?.id ?? onu.network_alert_events[0]?.ticket_id ?? null,
        ticketNumber: ticket?.business_id ?? null,
      };
    }),
    total,
    limit,
    offset,
  };
}

export const ACTIVE_NOC_INCIDENT_STATUSES = ACTIVE_INCIDENT_STATUSES;
