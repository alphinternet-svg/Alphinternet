import { AuditAction } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";

export class IncidentServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "incident_error",
  ) {
    super(message);
    this.name = "IncidentServiceError";
  }
}

export type CreateIncidentInput = {
  title: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  popId?: string | null;
  ticketId?: string | null;
  slaPolicyId?: string | null;
  startedAt?: Date;
  rootCause?: string | null;
};

export type AcknowledgeIncidentInput = {
  incidentId: string;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

export type ResolveIncidentInput = {
  incidentId: string;
  rootCause?: string | null;
  resolutionSummary?: string | null;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

function parseDurationMinutes(durationStr?: string | null): number {
  if (!durationStr) return 240; // Default 4 hours
  const match = durationStr.match(/(\d+)\s*(h|m|hour|minute|min)?/i);
  if (!match) return 240;
  const val = Number.parseInt(match[1], 10);
  const unit = (match[2] ?? "h").toLowerCase();
  if (unit.startsWith("m")) return val;
  return val * 60;
}

export class IncidentService {
  async listIncidents(query?: {
    status?: string;
    severity?: string;
    popId?: string;
    slaBreached?: boolean;
    limit?: number;
    offset?: number;
  }) {
    const where: any = {};
    if (query?.status) where.status = query.status;
    if (query?.severity) where.severity = query.severity;
    if (query?.popId) where.pop_id = query.popId;
    if (query?.slaBreached !== undefined) where.sla_breached = query.slaBreached;

    const [data, total] = await Promise.all([
      prisma.incident.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: query?.limit ?? 50,
        skip: query?.offset ?? 0,
        include: {
          pop: { select: { id: true, name: true, area: true } },
          ticket: { select: { id: true, business_id: true, status: true } },
          sla_policy: true,
          master_incident: { select: { id: true, business_id: true, title: true, status: true } },
          _count: { select: { monitoring_events: true, child_incidents: true } },
        },
      }),
      prisma.incident.count({ where }),
    ]);

    return { data, total };
  }

  async getIncident(id: string) {
    const incident = await prisma.incident.findUnique({
      where: { id },
      include: {
        pop: true,
        ticket: true,
        sla_policy: true,
        master_incident: {
          select: { id: true, business_id: true, title: true, status: true },
        },
        child_incidents: {
          select: { id: true, business_id: true, title: true, status: true, severity: true },
          orderBy: { createdAt: "asc" },
        },
        monitoring_events: {
          orderBy: { createdAt: "desc" },
          take: 20,
        },
      },
    });

    if (!incident) {
      throw new IncidentServiceError("Incident not found.", 404, "incident_not_found");
    }

    const slaStatus = this.calculateSlaMetrics(incident);

    return {
      ...incident,
      slaStatus,
    };
  }

  async linkChildIncident(
    masterIncidentId: string,
    childIncidentId: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    if (masterIncidentId === childIncidentId) {
      throw new IncidentServiceError(
        "An incident cannot be its own master.",
        400,
        "incident_hierarchy_cycle",
      );
    }

    return prisma.$transaction(
      async (transaction) => {
        const [master, child] = await Promise.all([
          transaction.incident.findUnique({ where: { id: masterIncidentId } }),
          transaction.incident.findUnique({ where: { id: childIncidentId } }),
        ]);
        if (!master || !child) {
          throw new IncidentServiceError("Incident not found.", 404, "incident_not_found");
        }
        if (master.master_incident_id) {
          throw new IncidentServiceError(
            "A child incident cannot be used as a master.",
            409,
            "nested_incidents_not_supported",
          );
        }
        if (child.master_incident_id === master.id) return child;
        if (child.master_incident_id) {
          throw new IncidentServiceError(
            "The child incident is already linked to another master.",
            409,
            "incident_already_linked",
          );
        }
        if (await transaction.incident.count({ where: { master_incident_id: child.id } })) {
          throw new IncidentServiceError(
            "A master incident cannot be linked beneath another master.",
            409,
            "nested_incidents_not_supported",
          );
        }
        const update = await transaction.incident.updateMany({
          where: { id: child.id, master_incident_id: null },
          data: { master_incident_id: master.id },
        });
        if (update.count !== 1) {
          throw new IncidentServiceError(
            "The child incident was linked concurrently.",
            409,
            "incident_already_linked",
          );
        }
        if (actor?.employeeId) {
          await transaction.auditLog.create({
            data: {
              actor_id: actor.employeeId,
              actor_name: actor.fullName,
              action: AuditAction.ASSIGN,
              module: "incident",
              entity_type: "INCIDENT",
              entity_id: child.id,
              old_value: { masterIncidentId: null },
              new_value: { masterIncidentId: master.id },
              reason: `Linked to master outage ${master.business_id}`,
            },
          });
        }
        return transaction.incident.findUniqueOrThrow({ where: { id: child.id } });
      },
      { isolationLevel: "Serializable" },
    );
  }

  async unlinkChildIncident(
    masterIncidentId: string,
    childIncidentId: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    return prisma.$transaction(async (transaction) => {
      const child = await transaction.incident.findFirst({
        where: { id: childIncidentId, master_incident_id: masterIncidentId },
      });
      if (!child) {
        throw new IncidentServiceError(
          "The incident is not a child of this master.",
          404,
          "incident_link_not_found",
        );
      }
      const updated = await transaction.incident.update({
        where: { id: child.id },
        data: { master_incident_id: null },
      });
      if (actor?.employeeId) {
        await transaction.auditLog.create({
          data: {
            actor_id: actor.employeeId,
            actor_name: actor.fullName,
            action: AuditAction.UPDATE,
            module: "incident",
            entity_type: "INCIDENT",
            entity_id: child.id,
            old_value: { masterIncidentId },
            new_value: { masterIncidentId: null },
            reason: "Removed child incident from master outage",
          },
        });
      }
      return updated;
    });
  }

  private calculateSlaMetrics(incident: any) {
    if (!incident.sla_policy) {
      return { hasPolicy: false };
    }

    const policy = incident.sla_policy;
    const targetResponseMins = parseDurationMinutes(policy.response_time);
    const targetResolutionMins = parseDurationMinutes(policy.resolution_time);

    const startedAt = new Date(incident.started_at).getTime();
    const ackTime = incident.acknowledged_at
      ? new Date(incident.acknowledged_at).getTime()
      : Date.now();
    const resolveTime = incident.resolved_at
      ? new Date(incident.resolved_at).getTime()
      : Date.now();

    const actualResponseMins = Math.round((ackTime - startedAt) / 60000);
    const actualResolutionMins = Math.round((resolveTime - startedAt) / 60000);

    const responseBreached = actualResponseMins > targetResponseMins;
    const resolutionBreached = actualResolutionMins > targetResolutionMins;

    return {
      hasPolicy: true,
      policyName: policy.name,
      targetResponseMins,
      actualResponseMins,
      responseBreached,
      targetResolutionMins,
      actualResolutionMins,
      resolutionBreached,
      isResolved: Boolean(incident.resolved_at),
    };
  }

  async createIncident(
    input: CreateIncidentInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    const title = input.title?.trim();
    if (!title) {
      throw new IncidentServiceError("Incident title is required.", 400, "incident_missing_title");
    }

    // Auto-select SLA policy matching severity if not provided
    let slaPolicyId = input.slaPolicyId;
    if (!slaPolicyId) {
      const policy = await prisma.slaPolicy.findFirst({
        where: { priority: input.severity, active: true },
      });
      if (policy) slaPolicyId = policy.id;
    }

    const businessId = `INC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    const incident = await prisma.incident.create({
      data: {
        business_id: businessId,
        title,
        severity: input.severity,
        status: "OPEN",
        pop_id: input.popId ?? null,
        ticket_id: input.ticketId ?? null,
        sla_policy_id: slaPolicyId ?? null,
        started_at: input.startedAt ?? new Date(),
        root_cause: input.rootCause ?? null,
      },
    });

    if (actor?.employeeId) {
      await prisma.auditLog.create({
        data: {
          actor_id: actor.employeeId,
          actor_name: actor.fullName,
          action: AuditAction.CREATE,
          module: "incident",
          entity_type: "INCIDENT",
          entity_id: incident.id,
          new_value: { title: incident.title, severity: incident.severity },
          reason: "Created NOC network incident",
        },
      });
    }

    return incident;
  }

  async deduplicateAndLinkMonitoringEvent(
    eventData: {
      zabbixEventId?: string | null;
      zabbixProblemId?: string | null;
      hostMappingId?: string | null;
      popId?: string | null;
      severity: string;
      problemName: string;
      startedAt?: Date | null;
    },
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    // 1. Check if an active incident already exists for this POP or problem name
    const existingIncident = await prisma.incident.findFirst({
      where: {
        status: { in: ["OPEN", "INVESTIGATING", "IDENTIFIED"] },
        ...(eventData.popId ? { pop_id: eventData.popId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    let targetIncidentId: string;

    if (existingIncident) {
      // Deduplicate: Reuse existing incident
      targetIncidentId = existingIncident.id;
    } else {
      // Create new incident
      const severityMap: Record<string, "CRITICAL" | "HIGH" | "MEDIUM" | "LOW"> = {
        DISASTER: "CRITICAL",
        HIGH: "HIGH",
        AVERAGE: "MEDIUM",
        WARNING: "LOW",
        INFO: "LOW",
      };
      const severity = severityMap[eventData.severity.toUpperCase()] ?? "MEDIUM";
      const newInc = await this.createIncident(
        {
          title: `Outage / Alert: ${eventData.problemName}`,
          severity,
          popId: eventData.popId,
          startedAt: eventData.startedAt ?? new Date(),
        },
        actor,
      );
      targetIncidentId = newInc.id;
    }

    // 2. Link monitoring event to the incident
    if (eventData.zabbixEventId) {
      await prisma.monitoringEvent.updateMany({
        where: { zabbix_event_id: eventData.zabbixEventId },
        data: { incident_id: targetIncidentId },
      });
    }

    return { incidentId: targetIncidentId, deduplicated: Boolean(existingIncident) };
  }

  async acknowledgeIncident(input: AcknowledgeIncidentInput) {
    const incident = await prisma.incident.findUnique({
      where: { id: input.incidentId },
      include: { sla_policy: true },
    });
    if (!incident) {
      throw new IncidentServiceError("Incident not found.", 404, "incident_not_found");
    }

    const updated = await prisma.incident.update({
      where: { id: incident.id },
      data: {
        status: "INVESTIGATING",
        acknowledged_at: new Date(),
      },
    });

    if (input.actor?.employeeId) {
      await prisma.auditLog.create({
        data: {
          actor_id: input.actor.employeeId,
          actor_name: input.actor.fullName,
          action: AuditAction.STATUS_CHANGE,
          module: "incident",
          entity_type: "INCIDENT",
          entity_id: incident.id,
          new_value: { status: "INVESTIGATING" },
          reason: "Acknowledged incident",
        },
      });
    }

    return updated;
  }

  async resolveIncident(input: ResolveIncidentInput) {
    const incident = await prisma.incident.findUnique({
      where: { id: input.incidentId },
      include: { sla_policy: true },
    });
    if (!incident) {
      throw new IncidentServiceError("Incident not found.", 404, "incident_not_found");
    }

    const now = new Date();
    let slaBreached = false;

    if (incident.sla_policy) {
      const targetMins = parseDurationMinutes(incident.sla_policy.resolution_time);
      const elapsedMins = (now.getTime() - new Date(incident.started_at).getTime()) / 60000;
      slaBreached = elapsedMins > targetMins;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const resolved = await tx.incident.update({
        where: { id: incident.id },
        data: {
          status: "RESOLVED",
          resolved_at: now,
          restored_at: incident.restored_at ?? now,
          sla_breached: slaBreached,
          root_cause: input.rootCause ?? incident.root_cause,
          resolution_summary: input.resolutionSummary ?? "Restored and resolved",
        },
      });

      // Update linked monitoring events
      await tx.monitoringEvent.updateMany({
        where: { incident_id: incident.id },
        data: { status: "RESOLVED", resolved_at: now },
      });

      // Update linked ticket if exists
      if (incident.ticket_id) {
        await tx.ticket.update({
          where: { id: incident.ticket_id },
          data: {
            status: "RESOLVED",
            remarks: `Resolved via NOC incident ${incident.business_id}: ${input.resolutionSummary ?? "Issue resolved"}`,
          },
        });
      }

      if (input.actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: input.actor.employeeId,
            actor_name: input.actor.fullName,
            action: AuditAction.STATUS_CHANGE,
            module: "incident",
            entity_type: "INCIDENT",
            entity_id: incident.id,
            new_value: { status: "RESOLVED", slaBreached },
            reason: input.resolutionSummary ?? "Incident resolved",
          },
        });
      }

      return resolved;
    });

    return updated;
  }
}

export const incidentService = new IncidentService();
