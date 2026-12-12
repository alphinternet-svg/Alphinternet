import { AuditAction, Prisma, type SupportStage, type TicketStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { parseSlaDurationMinutes, TicketSlaPolicyError } from "./ticket-sla-policy.js";

export class NetworkTicketServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "network_ticket_error",
  ) {
    super(message);
    this.name = "NetworkTicketServiceError";
  }
}

export type NetworkTicketInput = {
  businessId: string;
  customerId?: string | null;
  popId?: string | null;
  issueType: string;
  issue: string;
  category: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  assignedStage: SupportStage;
  routeToPop?: boolean;
  area?: string | null;
  initialStatus?: TicketStatus;
};

export async function createNetworkTicket(
  transaction: Prisma.TransactionClient,
  input: NetworkTicketInput,
) {
  const [customer, pop] = await Promise.all([
    input.customerId
      ? transaction.customer.findUnique({
          where: { id: input.customerId },
          select: { id: true, type: true, name: true },
        })
      : Promise.resolve(null),
    input.popId
      ? transaction.pop.findUnique({
          where: { id: input.popId },
          select: { id: true, name: true, area: true, engineer_id: true },
        })
      : Promise.resolve(null),
  ]);
  if (input.customerId && !customer) {
    throw new NetworkTicketServiceError(
      "The alert customer no longer exists.",
      409,
      "customer_missing",
    );
  }
  if (input.popId && !pop) {
    throw new NetworkTicketServiceError("The alert POP no longer exists.", 409, "pop_missing");
  }

  const slaPolicy = await transaction.slaPolicy.findFirst({
    where: { priority: input.priority, active: true },
    orderBy: { createdAt: "desc" },
    select: { id: true, response_time: true, resolution_time: true },
  });
  const createdAt = new Date();
  let responseDueAt: Date | null = null;
  let resolutionDueAt: Date | null = null;
  if (slaPolicy) {
    try {
      responseDueAt = new Date(
        createdAt.getTime() + parseSlaDurationMinutes(slaPolicy.response_time) * 60_000,
      );
      resolutionDueAt = new Date(
        createdAt.getTime() + parseSlaDurationMinutes(slaPolicy.resolution_time) * 60_000,
      );
    } catch (error) {
      if (error instanceof TicketSlaPolicyError) {
        throw new NetworkTicketServiceError(error.message, 409, "invalid_sla_policy");
      }
      throw error;
    }
  }

  const assignPop = input.routeToPop === true;
  const assignedEmployeeId = assignPop ? (pop?.engineer_id ?? null) : null;
  const status = input.initialStatus ?? (assignedEmployeeId || assignPop ? "ASSIGNED" : "OPEN");
  const ticket = await transaction.ticket.create({
    data: {
      business_id: input.businessId,
      customer_id: customer?.id,
      customer_name: customer?.name ?? "NOC / Network Operations",
      type: customer?.type ?? null,
      category: input.category,
      issue_type: input.issueType,
      issue: input.issue,
      priority: input.priority,
      assigned_stage: input.assignedStage,
      assigned_employee_id: assignedEmployeeId,
      status,
      area: input.area ?? pop?.area ?? null,
      sla_policy_id: slaPolicy?.id ?? null,
      response_due_at: responseDueAt,
      resolution_due_at: resolutionDueAt,
      createdAt,
      status_history: {
        create: {
          old_status: null,
          status,
          note: "Automated network alert ticket created.",
        },
      },
      ...(assignPop
        ? {
            assignments: {
              create: {
                employee_id: assignedEmployeeId,
                pop_id: pop?.id,
                reason: "Physical network fault routed to POP engineering.",
                status: "ACTIVE",
              },
            },
          }
        : {}),
    },
    select: { id: true, business_id: true, sla_policy_id: true },
  });
  await transaction.auditLog.create({
    data: {
      actor_name: "system",
      action: AuditAction.CREATE,
      module: "network_monitoring",
      entity_type: "NETWORK_TICKET",
      entity_id: ticket.id,
      new_value: {
        businessId: ticket.business_id,
        priority: input.priority,
        assignedStage: input.assignedStage,
        popId: pop?.id ?? null,
      },
      reason: input.issue,
    },
  });
  return ticket;
}

export async function addInternalTicketNote(
  transaction: Prisma.TransactionClient,
  ticketId: string,
  body: string,
): Promise<void> {
  const updated = await transaction.ticket.updateMany({
    where: { id: ticketId, deletedAt: null },
    data: { updatedAt: new Date() },
  });
  if (updated.count === 0) return;
  await transaction.ticketMessage.create({
    data: {
      ticket_id: ticketId,
      body,
      is_customer_visible: false,
    },
  });
}

export function networkTicketBusinessId(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}
