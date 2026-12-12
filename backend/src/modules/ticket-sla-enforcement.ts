import { AuditAction, TicketStatus, type SupportStage } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import { isPhysicalTicket } from "./ticket.service.js";

const terminalStatuses: TicketStatus[] = [
  "RESOLVED",
  "CUSTOMER_CONFIRMATION",
  "CLOSED",
  "CANCELLED",
];

export type TicketSlaEnforcementResult = {
  inspected: number;
  responseBreaches: number;
  resolutionBreaches: number;
  escalated: number;
  escalationTargetUnavailable: number;
};

export async function runTicketSlaEnforcement(
  options: {
    now?: Date;
    limit?: number;
  } = {},
): Promise<TicketSlaEnforcementResult> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 500;
  const tickets = await prisma.ticket.findMany({
    where: {
      deletedAt: null,
      status: { notIn: terminalStatuses },
      sla_policy_id: { not: null },
      OR: [{ response_due_at: { lte: now } }, { resolution_due_at: { lte: now } }],
    },
    orderBy: [{ response_due_at: "asc" }, { resolution_due_at: "asc" }],
    take: limit,
    select: {
      id: true,
      business_id: true,
      issue_type: true,
      status: true,
      team_id: true,
      response_due_at: true,
      resolution_due_at: true,
      first_response_at: true,
      response_breached_at: true,
      resolution_breached_at: true,
      sla_escalated_at: true,
      sla_escalation_step_id: true,
      sla_policy: {
        select: {
          escalation_team_id: true,
          escalation_team: {
            select: { id: true, name: true, department_id: true, active: true, deletedAt: true },
          },
          escalation_steps: {
            orderBy: { position: "asc" },
            include: {
              team: {
                select: {
                  id: true,
                  name: true,
                  department_id: true,
                  active: true,
                  deletedAt: true,
                },
              },
            },
          },
        },
      },
    },
  });
  const result: TicketSlaEnforcementResult = {
    inspected: tickets.length,
    responseBreaches: 0,
    resolutionBreaches: 0,
    escalated: 0,
    escalationTargetUnavailable: 0,
  };

  for (const ticket of tickets) {
    const responseBreached =
      ticket.response_due_at !== null &&
      ticket.response_due_at <= now &&
      (ticket.first_response_at === null || ticket.first_response_at > ticket.response_due_at) &&
      ticket.response_breached_at === null;
    const resolutionBreached =
      ticket.resolution_due_at !== null &&
      ticket.resolution_due_at <= now &&
      ticket.resolution_breached_at === null;
    const hasRecordedBreach =
      ticket.response_breached_at !== null || ticket.resolution_breached_at !== null;
    if (!responseBreached && !resolutionBreached && !hasRecordedBreach) continue;

    await prisma.$transaction(async (transaction) => {
      if (responseBreached || resolutionBreached) {
        const updates = await transaction.ticket.updateMany({
          where: {
            id: ticket.id,
            status: { notIn: terminalStatuses },
            ...(responseBreached ? { response_breached_at: null } : {}),
            ...(resolutionBreached ? { resolution_breached_at: null } : {}),
          },
          data: {
            ...(responseBreached ? { response_breached_at: ticket.response_due_at } : {}),
            ...(resolutionBreached ? { resolution_breached_at: ticket.resolution_due_at } : {}),
          },
        });
        if (updates.count === 0) return;
      }

      if (responseBreached) {
        result.responseBreaches += 1;
        await transaction.auditLog.create({
          data: {
            action: AuditAction.UPDATE,
            module: "tickets",
            entity_type: "TICKET_RESPONSE_SLA_BREACHED",
            entity_id: ticket.id,
            reason: `Customer-visible first response missed the target for ${ticket.business_id}.`,
            new_value: { dueAt: ticket.response_due_at?.toISOString() },
          },
        });
      }
      if (resolutionBreached) {
        result.resolutionBreaches += 1;
        await transaction.auditLog.create({
          data: {
            action: AuditAction.UPDATE,
            module: "tickets",
            entity_type: "TICKET_RESOLUTION_SLA_BREACHED",
            entity_id: ticket.id,
            reason: `Resolution target missed for ${ticket.business_id}.`,
            new_value: { dueAt: ticket.resolution_due_at?.toISOString() },
          },
        });
      }

      const policy = ticket.sla_policy;
      const configuredSteps = policy?.escalation_steps ?? [];
      const legacyStep =
        configuredSteps.length === 0 && policy?.escalation_team
          ? {
              id: null,
              position: 0,
              after_minutes: 0,
              support_stage: null,
              team: policy.escalation_team,
            }
          : null;
      if (legacyStep && ticket.sla_escalated_at !== null) return;
      const steps = configuredSteps.length > 0 ? configuredSteps : legacyStep ? [legacyStep] : [];
      const currentIndex = steps.findIndex((step) => step.id === ticket.sla_escalation_step_id);
      const nextStepIndex = ticket.sla_escalation_step_id === null ? 0 : currentIndex + 1;
      const nextStep = steps[nextStepIndex];
      if (!nextStep) return;

      const breachAnchors = [
        ticket.response_breached_at ?? (responseBreached ? ticket.response_due_at : null),
        ticket.resolution_breached_at ?? (resolutionBreached ? ticket.resolution_due_at : null),
      ].filter((value): value is Date => value !== null);
      const breachAt = breachAnchors.reduce<Date | null>(
        (earliest, value) => (earliest === null || value < earliest ? value : earliest),
        null,
      );
      if (!breachAt || now.getTime() < breachAt.getTime() + nextStep.after_minutes * 60_000) return;
      if (!nextStep.team.active || nextStep.team.deletedAt) {
        result.escalationTargetUnavailable += 1;
        return;
      }

      const level: SupportStage =
        nextStep.support_stage ??
        (isPhysicalTicket(ticket.issue_type ?? "") ? "POP_ENGINEER" : "NOC_L2");
      const reason = `Automatic SLA escalation tier ${nextStepIndex + 1} after ${nextStep.after_minutes} minutes.`;
      const claim = await transaction.ticket.updateMany({
        where: {
          id: ticket.id,
          status: { notIn: terminalStatuses },
          sla_escalation_step_id: ticket.sla_escalation_step_id,
          sla_escalated_at: ticket.sla_escalated_at,
          team_id: ticket.team_id,
        },
        data: {
          sla_escalation_step_id: nextStep.id,
          sla_escalated_at: ticket.sla_escalated_at ?? now,
          status: "ESCALATED",
          team_id: nextStep.team.id,
        },
      });
      if (claim.count === 0) return;

      await transaction.ticketEscalation.updateMany({
        where: { ticket_id: ticket.id, resolved_at: null },
        data: { resolved_at: now },
      });
      await transaction.ticketEscalation.create({
        data: {
          ticket_id: ticket.id,
          level,
          from_team_id: ticket.team_id,
          to_team_id: nextStep.team.id,
          reason,
          sla_escalation_step_id: nextStep.id,
        },
      });
      await transaction.ticketStatusHistory.create({
        data: {
          ticket_id: ticket.id,
          old_status: ticket.status,
          status: "ESCALATED",
          note: reason,
        },
      });
      await transaction.ticketAssignment.updateMany({
        where: { ticket_id: ticket.id, unassigned_at: null },
        data: { unassigned_at: now, status: "ESCALATED" },
      });
      await transaction.ticketAssignment.create({
        data: {
          ticket_id: ticket.id,
          team_id: nextStep.team.id,
          department_id: nextStep.team.department_id,
          reason,
          status: "ESCALATED",
        },
      });
      await transaction.auditLog.create({
        data: {
          action: AuditAction.UPDATE,
          module: "tickets",
          entity_type: "TICKET_SLA_ESCALATED",
          entity_id: ticket.id,
          reason,
          new_value: {
            tier: nextStepIndex + 1,
            afterMinutes: nextStep.after_minutes,
            teamId: nextStep.team.id,
            teamName: nextStep.team.name,
            level,
          },
        },
      });
      result.escalated += 1;
    });
  }
  return result;
}
