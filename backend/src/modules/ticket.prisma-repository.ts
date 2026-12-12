import { AuditAction, Prisma, type FieldJobStatus, type TicketStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { prisma } from "../database/prisma.js";
import { parseSlaDurationMinutes, TicketSlaPolicyError } from "./ticket-sla-policy.js";
import { TicketRepositoryError } from "./ticket.types.js";
import type {
  TicketAssignmentInput,
  TicketConfirmationInput,
  FieldJobActionInput,
  FieldJobListQuery,
  FieldJobRecord,
  TicketEscalationInput,
  TicketFieldJobInput,
  TicketInput,
  TicketListQuery,
  TicketMessageInput,
  TicketMessageRecord,
  TicketMaterialRequestInput,
  TicketRecord,
  TicketHierarchyInput,
  TicketRemarkInput,
  TicketRepository,
  TicketStatusInput,
  TicketUpdateInput,
} from "./ticket.types.js";

const ticketSelect = {
  id: true,
  business_id: true,
  customer_id: true,
  customer: {
    select: {
      id: true,
      business_id: true,
      name: true,
      type: true,
      contacts: {
        where: { deletedAt: null },
        select: { id: true, name: true, role: true, email: true, mobile: true, is_primary: true },
      },
      services: {
        where: { deletedAt: null },
        select: { id: true, package_name: true, service_type: true, status: true },
      },
      subscriptions: {
        where: { status: "ACTIVE" },
        select: { id: true, package_name: true, status: true },
      },
    },
  },
  master_ticket_id: true,
  master_ticket: { select: { business_id: true } },
  child_tickets: {
    where: { deletedAt: null },
    orderBy: { business_id: "asc" as const },
    take: 100,
    select: { business_id: true },
  },
  lead_id: true,
  lead: { select: { id: true, business_id: true, name: true } },
  type: true,
  category: true,
  issue_type: true,
  issue: true,
  status: true,
  priority: true,
  sla: true,
  sla_policy_id: true,
  response_due_at: true,
  resolution_due_at: true,
  first_response_at: true,
  response_breached_at: true,
  resolution_breached_at: true,
  sla_escalated_at: true,
  area: true,
  diagnosis: true,
  remarks: true,
  assigned_employee_id: true,
  assigned_employee: { select: { id: true, business_id: true, full_name: true } },
  team_id: true,
  team_record: {
    select: {
      id: true,
      name: true,
      department: { select: { id: true, name: true } },
    },
  },
  createdAt: true,
  updatedAt: true,
  assignments: {
    orderBy: { assigned_at: "desc" as const },
    take: 100,
    select: {
      id: true,
      employee_id: true,
      employee: { select: { id: true, business_id: true, full_name: true } },
      team_id: true,
      team_record: { select: { id: true, name: true } },
      department_id: true,
      department: { select: { id: true, name: true } },
      pop_id: true,
      pop: { select: { id: true, business_id: true, name: true } },
      assigned_by_employee_id: true,
      assigned_by: { select: { id: true, business_id: true, full_name: true } },
      assigned_at: true,
      unassigned_at: true,
      reason: true,
      status: true,
    },
  },
  status_history: {
    orderBy: { createdAt: "desc" as const },
    take: 100,
    select: {
      id: true,
      old_status: true,
      status: true,
      changed_by_employee_id: true,
      changed_by: { select: { id: true, business_id: true, full_name: true } },
      note: true,
      createdAt: true,
    },
  },
  escalations: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: {
      id: true,
      level: true,
      from_team_id: true,
      from_team: { select: { id: true, name: true } },
      to_team_id: true,
      to_team: { select: { id: true, name: true } },
      from_employee_id: true,
      from_employee: { select: { id: true, business_id: true, full_name: true } },
      assigned_to_employee_id: true,
      assigned_to: { select: { id: true, business_id: true, full_name: true } },
      reason: true,
      resolved_at: true,
      createdAt: true,
    },
  },
  remarks_entries: {
    orderBy: { createdAt: "desc" as const },
    take: 100,
    select: {
      id: true,
      body: true,
      created_by_id: true,
      created_by: { select: { id: true, business_id: true, full_name: true } },
      createdAt: true,
    },
  },
  communication_logs: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: {
      id: true,
      customer_id: true,
      lead_id: true,
      employee_id: true,
      employee: { select: { id: true, business_id: true, full_name: true } },
      direction: true,
      type: true,
      result: true,
      note: true,
      createdAt: true,
    },
  },
  field_jobs: {
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: {
      id: true,
      business_id: true,
      status: true,
      area: true,
      pop_id: true,
      pop: { select: { id: true, business_id: true, name: true } },
      engineer_id: true,
      engineer: { select: { id: true, business_id: true, full_name: true } },
      technician_id: true,
      technician: {
        select: {
          id: true,
          name: true,
          employee_id: true,
          employee: { select: { business_id: true } },
        },
      },
      scheduled_at: true,
      notes: true,
      work: true,
      visits: {
        orderBy: { createdAt: "desc" as const },
        take: 20,
        select: { id: true, started_at: true, completed_at: true, outcome: true, notes: true },
      },
    },
  },
  material_requests: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: {
      id: true,
      business_id: true,
      inventory_item_id: true,
      inventory_item: { select: { id: true, business_id: true, name: true, sku: true } },
      quantity: true,
      requested_by_id: true,
      requester: { select: { id: true, business_id: true, full_name: true } },
      field_job_id: true,
      field_job: { select: { id: true, business_id: true } },
      stock_location_id: true,
      stock_location: { select: { id: true, name: true, code: true } },
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  confirmations: {
    orderBy: { createdAt: "desc" as const },
    take: 20,
    select: {
      id: true,
      customer_id: true,
      customer: { select: { id: true, business_id: true, name: true } },
      outcome: true,
      contacted_by_employee_id: true,
      contacted_by: { select: { id: true, business_id: true, full_name: true } },
      communication_log_id: true,
      communication_log: { select: { id: true } },
      confirmed: true,
      confirmed_at: true,
      note: true,
      createdAt: true,
    },
  },
} satisfies Prisma.TicketSelect;

type TicketDbRecord = Prisma.TicketGetPayload<{ select: typeof ticketSelect }>;

const fieldJobSelect = {
  id: true,
  business_id: true,
  ticket_id: true,
  ticket: {
    select: {
      business_id: true,
      status: true,
      issue: true,
      priority: true,
    },
  },
  customer_id: true,
  customer: { select: { name: true, business_id: true } },
  area: true,
  pop_id: true,
  pop: { select: { business_id: true, name: true, engineer_id: true } },
  engineer_id: true,
  engineer: { select: { business_id: true, full_name: true } },
  technician_id: true,
  technician: {
    select: {
      id: true,
      name: true,
      employee_id: true,
      employee: { select: { id: true, business_id: true, full_name: true } },
    },
  },
  scheduled_at: true,
  status: true,
  notes: true,
  work: true,
  material_requests: {
    select: {
      id: true,
      business_id: true,
      status: true,
      quantity: true,
      inventory_item: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" as const },
  },
  visits: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: { id: true, started_at: true, completed_at: true, outcome: true, notes: true },
  },
} satisfies Prisma.FieldJobSelect;

type FieldJobDbRecord = Prisma.FieldJobGetPayload<{ select: typeof fieldJobSelect }>;

function fieldJobView(
  record: FieldJobDbRecord,
  history: Array<Record<string, unknown>> = [],
): FieldJobRecord {
  return {
    id: record.id,
    businessId: record.business_id,
    ticketId: record.ticket_id,
    ticketBusinessId: record.ticket?.business_id ?? null,
    ticketStatus: record.ticket?.status ?? null,
    customerId: record.customer?.business_id ?? record.customer_id,
    customerName: record.customer?.name ?? null,
    issue: record.ticket?.issue ?? null,
    priority: record.ticket?.priority ?? null,
    area: record.area,
    popId: record.pop?.business_id ?? null,
    popName: record.pop?.name ?? null,
    engineerId: record.engineer?.business_id ?? null,
    engineerName: record.engineer?.full_name ?? null,
    technicianId: record.technician?.employee?.business_id ?? record.technician?.id ?? null,
    technicianName: record.technician?.name ?? null,
    scheduledAt: record.scheduled_at?.toISOString() ?? null,
    status: record.status,
    notes: record.notes,
    work: record.work,
    materialRequests: record.material_requests.map((request) => ({
      id: request.id,
      businessId: request.business_id,
      status: request.status,
      quantity: request.quantity,
      item: request.inventory_item.name,
    })),
    history,
    visits: record.visits.map((visit) => ({
      id: visit.id,
      startedAt: visit.started_at?.toISOString() ?? null,
      completedAt: visit.completed_at?.toISOString() ?? null,
      outcome: visit.outcome,
      notes: visit.notes,
    })),
  };
}
function view(record: TicketDbRecord): TicketRecord {
  const activeAssignment = record.assignments.find((entry) => !entry.unassigned_at);
  const customerName = record.customer?.name ?? "Unknown customer";
  const customerBusinessId = record.customer?.business_id ?? record.customer_id ?? "";
  return {
    id: record.business_id,
    customerId: customerBusinessId,
    customer: customerBusinessId ? `${customerName} · ${customerBusinessId}` : customerName,
    customerType: record.type,
    masterTicketId: record.master_ticket?.business_id ?? null,
    childTicketIds: record.child_tickets.map((ticket) => ticket.business_id),
    leadId: record.lead?.business_id ?? null,
    title: record.issue ?? record.category ?? "Support ticket",
    category: record.category ?? "",
    issueType: record.issue_type ?? "",
    issue: record.issue ?? "",
    status: record.status,
    assignedTo: record.assigned_employee?.full_name ?? null,
    assignedEmployeeId:
      record.assigned_employee?.business_id ?? activeAssignment?.employee?.business_id ?? null,
    team: record.team_record?.name ?? activeAssignment?.team_record?.name ?? null,
    teamId: record.team_id ?? activeAssignment?.team_id ?? null,
    departmentId: record.team_record?.department.id ?? activeAssignment?.department_id ?? null,
    priority: record.priority ?? "MEDIUM",
    sla: record.sla,
    slaPolicyId: record.sla_policy_id,
    responseDueAt: record.response_due_at?.toISOString() ?? null,
    resolutionDueAt: record.resolution_due_at?.toISOString() ?? null,
    firstResponseAt: record.first_response_at?.toISOString() ?? null,
    responseBreachedAt: record.response_breached_at?.toISOString() ?? null,
    resolutionBreachedAt: record.resolution_breached_at?.toISOString() ?? null,
    slaEscalatedAt: record.sla_escalated_at?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    area: record.area,
    diagnosis: record.diagnosis,
    remarks: record.remarks_entries[0]?.body ?? record.remarks,
    customerRecord: record.customer
      ? {
          id: record.customer.id,
          businessId: record.customer.business_id,
          name: record.customer.name,
          type: record.customer.type,
        }
      : null,
    lead: record.lead
      ? { id: record.lead.id, businessId: record.lead.business_id, name: record.lead.name }
      : null,
    assignmentHistory: record.assignments.map((assignment) => ({
      id: assignment.id,
      employeeId: assignment.employee?.business_id ?? null,
      employeeBusinessId: assignment.employee?.business_id ?? null,
      employee: assignment.employee?.full_name ?? null,
      teamId: assignment.team_id,
      team: assignment.team_record?.name ?? null,
      departmentId: assignment.department_id,
      department: assignment.department?.name ?? null,
      popId: assignment.pop?.business_id ?? null,
      pop: assignment.pop?.business_id ?? null,
      assignedByEmployeeId: assignment.assigned_by?.business_id ?? null,
      assignedBy: assignment.assigned_by?.full_name ?? null,
      assignedAt: assignment.assigned_at.toISOString(),
      unassignedAt: assignment.unassigned_at?.toISOString() ?? null,
      reason: assignment.reason,
      status: assignment.status,
    })),
    statusHistory: record.status_history.map((history) => ({
      id: history.id,
      oldStatus: history.old_status,
      status: history.status,
      changedByEmployeeId: history.changed_by?.business_id ?? null,
      changedBy: history.changed_by?.full_name ?? null,
      note: history.note,
      changedAt: history.createdAt.toISOString(),
    })),
    escalations: record.escalations.map((escalation) => ({
      id: escalation.id,
      level: escalation.level,
      fromTeamId: escalation.from_team_id,
      fromTeam: escalation.from_team?.name ?? null,
      toTeamId: escalation.to_team_id,
      toTeam: escalation.to_team?.name ?? null,
      fromEmployeeId: escalation.from_employee?.business_id ?? null,
      fromEmployee: escalation.from_employee?.full_name ?? null,
      toEmployeeId: escalation.assigned_to?.business_id ?? null,
      toEmployee: escalation.assigned_to?.full_name ?? null,
      reason: escalation.reason,
      createdAt: escalation.createdAt.toISOString(),
      resolvedAt: escalation.resolved_at?.toISOString() ?? null,
    })),
    remarksHistory: record.remarks_entries.map((remark) => ({
      id: remark.id,
      body: remark.body,
      createdByEmployeeId: remark.created_by?.business_id ?? null,
      createdBy: remark.created_by?.full_name ?? null,
      createdAt: remark.createdAt.toISOString(),
    })),
    communications: record.communication_logs.map((communication) => ({
      id: communication.id,
      customerId: communication.customer_id,
      leadId: communication.lead_id,
      employeeId: communication.employee?.business_id ?? null,
      employee: communication.employee?.full_name ?? null,
      direction: communication.direction,
      type: communication.type,
      result: communication.result,
      note: communication.note,
      createdAt: communication.createdAt.toISOString(),
    })),
    fieldJobs: record.field_jobs.map((job) => ({
      id: job.id,
      businessId: job.business_id,
      status: job.status,
      area: job.area,
      popId: job.pop_id,
      pop: job.pop?.name ?? null,
      engineerId: job.engineer?.business_id ?? null,
      engineer: job.engineer?.full_name ?? null,
      technicianId: job.technician?.employee?.business_id ?? job.technician?.id ?? null,
      technician: job.technician?.name ?? null,
      scheduledAt: job.scheduled_at?.toISOString() ?? null,
      notes: job.notes,
      work: job.work,
      visits: job.visits.map((visit) => ({
        id: visit.id,
        startedAt: visit.started_at?.toISOString() ?? null,
        completedAt: visit.completed_at?.toISOString() ?? null,
        outcome: visit.outcome,
        notes: visit.notes,
      })),
    })),
    materialRequests: record.material_requests.map((request) => ({
      id: request.id,
      businessId: request.business_id,
      inventoryItemId: request.inventory_item.business_id,
      item: request.inventory_item.name,
      sku: request.inventory_item.sku,
      quantity: request.quantity,
      requestedByEmployeeId: request.requester?.business_id ?? null,
      requestedBy: request.requester?.full_name ?? null,
      fieldJobId: request.field_job?.business_id ?? null,
      stockLocationId: request.stock_location?.code ?? request.stock_location_id,
      location: request.stock_location?.name ?? null,
      status: request.status,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
    })),
    confirmations: record.confirmations.map((confirmation) => ({
      id: confirmation.id,
      customerId: confirmation.customer_id,
      customer: confirmation.customer?.name ?? null,
      outcome: confirmation.outcome ?? (confirmation.confirmed ? "CONFIRMED" : "NOT_CONFIRMED"),
      contactedByEmployeeId: confirmation.contacted_by?.business_id ?? null,
      contactedBy: confirmation.contacted_by?.full_name ?? null,
      communicationLogId: confirmation.communication_log_id,
      confirmed: confirmation.confirmed,
      contactedAt: confirmation.confirmed_at?.toISOString() ?? null,
      note: confirmation.note,
      createdAt: confirmation.createdAt.toISOString(),
    })),
  };
}

function identify(identifier: string): Prisma.TicketWhereInput {
  return { OR: [{ id: identifier }, { business_id: identifier }] };
}

function nestedIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { business_id: identifier }] };
}

function teamIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { name: identifier }] };
}

function departmentIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { name: identifier }] };
}

function stockLocationIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { code: identifier }] };
}

function createTicketId(): string {
  return `TKT-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function createBusinessId(prefix: "JOB" | "MR"): string {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function classificationWhere(classification: "LOGICAL" | "PHYSICAL"): Prisma.TicketWhereInput {
  return classification === "LOGICAL"
    ? { issue_type: { contains: "LOGICAL", mode: "insensitive" } }
    : {
        OR: [
          { issue_type: { contains: "PHYSICAL", mode: "insensitive" } },
          {
            issue_type: {
              in: [
                "ROUTER_ISSUE",
                "ONU_ISSUE",
                "OLT_ISSUE",
                "PHYSICAL_LINE",
                "CABLE_DAMAGE",
                "POWER_ISSUE",
              ],
            },
          },
        ],
      };
}

async function lookupEmployee(transaction: Prisma.TransactionClient, identifier?: string | null) {
  if (!identifier) return null;
  const employee = await transaction.employee.findFirst({
    where: {
      ...nestedIdentifier(identifier),
      status: "ACTIVE",
      access_state: "ACTIVE",
      terminated_at: null,
      deletedAt: null,
    },
    select: { id: true, team_id: true, department_id: true, full_name: true },
  });
  if (!employee) {
    throw new TicketRepositoryError(
      "employee_not_found",
      404,
      "The selected active employee was not found.",
    );
  }
  return employee;
}

async function assertTicketSourceScope(
  ticket: {
    assigned_employee_id: string | null;
    assigned_employee: { id: string; team_id: string | null; department_id: string | null } | null;
    team_id: string | null;
    assignments: Array<{
      employee_id: string | null;
      department_id: string | null;
      pop: { engineer_id: string | null } | null;
    }>;
  },
  actor: { id: string; team_id: string | null; department_id: string | null } | null,
  manageAll: boolean,
): Promise<void> {
  if (manageAll || !actor) return;
  const inScope =
    ticket.assigned_employee_id === actor?.id ||
    (actor?.team_id != null && ticket.team_id === actor.team_id) ||
    (actor?.team_id != null && ticket.assigned_employee?.team_id === actor.team_id) ||
    (actor?.department_id != null &&
      (ticket.assigned_employee?.department_id === actor.department_id ||
        ticket.assignments.some(
          (assignment) =>
            assignment.employee_id === actor.id ||
            assignment.department_id === actor.department_id ||
            assignment.pop?.engineer_id === actor.id,
        )));
  if (!inScope) {
    throw new TicketRepositoryError(
      "ticket_scope_forbidden",
      403,
      "You may only create work for tickets within your authorized scope.",
    );
  }
}

async function lookupTeam(transaction: Prisma.TransactionClient, identifier?: string | null) {
  if (!identifier) return null;
  const team = await transaction.team.findFirst({
    where: { ...teamIdentifier(identifier), active: true, deletedAt: null },
    select: { id: true, department_id: true },
  });
  if (!team) {
    throw new TicketRepositoryError(
      "team_not_found",
      404,
      "The selected active team was not found.",
    );
  }
  return team;
}

async function lookupDepartment(transaction: Prisma.TransactionClient, identifier?: string | null) {
  if (!identifier) return null;
  const department = await transaction.department.findFirst({
    where: { ...departmentIdentifier(identifier), active: true, deletedAt: null },
    select: { id: true },
  });
  if (!department) {
    throw new TicketRepositoryError(
      "department_not_found",
      404,
      "The selected active department was not found.",
    );
  }
  return department;
}

async function lookupPop(transaction: Prisma.TransactionClient, identifier?: string | null) {
  if (!identifier) return null;
  const pop = await transaction.pop.findFirst({
    where: { ...nestedIdentifier(identifier), status: { not: "INACTIVE" } },
    select: { id: true, engineer_id: true },
  });
  if (!pop) {
    throw new TicketRepositoryError("pop_not_found", 404, "The selected POP was not found.");
  }
  return pop;
}

async function lookupTicket(transaction: Prisma.TransactionClient, identifier: string) {
  const ticket = await transaction.ticket.findFirst({
    where: { ...identify(identifier), deletedAt: null },
    select: {
      id: true,
      customer_id: true,
      lead_id: true,
      team_id: true,
      assigned_employee_id: true,
      status: true,
      issue_type: true,
    },
  });
  if (!ticket) {
    throw new TicketRepositoryError("ticket_not_found", 404, "Ticket was not found.");
  }
  return ticket;
}

async function assignInTransaction(
  transaction: Prisma.TransactionClient,
  ticketId: string,
  input: TicketAssignmentInput,
) {
  const [employee, team, department, pop, assignedBy] = await Promise.all([
    lookupEmployee(transaction, input.employeeId),
    lookupTeam(transaction, input.teamId),
    lookupDepartment(transaction, input.departmentId),
    lookupPop(transaction, input.popId),
    lookupEmployee(transaction, input.assignedByEmployeeId),
  ]);
  if (team && employee?.team_id && employee.team_id !== team.id) {
    throw new TicketRepositoryError(
      "assignment_employee_team_mismatch",
      400,
      "The selected employee does not belong to the selected team.",
    );
  }
  if (department && employee?.department_id && employee.department_id !== department.id) {
    throw new TicketRepositoryError(
      "assignment_employee_department_mismatch",
      400,
      "The selected employee does not belong to the selected department.",
    );
  }
  const departmentId = department?.id ?? team?.department_id ?? employee?.department_id ?? null;
  if (department && team && department.id !== team.department_id) {
    throw new TicketRepositoryError(
      "assignment_department_mismatch",
      400,
      "The selected team does not belong to the selected department.",
    );
  }
  const ticket = await transaction.ticket.findUniqueOrThrow({
    where: { id: ticketId },
    select: { status: true },
  });
  await transaction.ticketAssignment.updateMany({
    where: { ticket_id: ticketId, unassigned_at: null },
    data: { unassigned_at: new Date(), status: "REASSIGNED" },
  });
  await transaction.ticketAssignment.create({
    data: {
      ticket_id: ticketId,
      employee_id: employee?.id,
      team_id: team?.id,
      department_id: departmentId,
      pop_id: pop?.id,
      assigned_by_employee_id: assignedBy?.id,
      reason: input.reason,
      status: "ACTIVE",
    },
  });
  const nextStatus =
    ticket.status === "NEW" || ticket.status === "OPEN" ? "ASSIGNED" : ticket.status;
  if (nextStatus !== ticket.status) {
    await transaction.ticketStatusHistory.create({
      data: {
        ticket_id: ticketId,
        old_status: ticket.status,
        status: nextStatus,
        changed_by_employee_id: assignedBy?.id,
        note: input.reason ?? "Ticket assigned.",
      },
    });
  }
  await transaction.ticket.update({
    where: { id: ticketId },
    data: {
      assigned_employee_id: employee?.id ?? null,
      team_id: team?.id ?? null,
      status: nextStatus,
    },
  });
}

export class PrismaTicketRepository implements TicketRepository {
  async list(query: TicketListQuery): Promise<{ data: TicketRecord[]; total: number }> {
    const filters: Prisma.TicketWhereInput[] = [{ deletedAt: null }];
    if (query.search) {
      filters.push({
        OR: [
          { business_id: { contains: query.search, mode: "insensitive" } },
          { issue: { contains: query.search, mode: "insensitive" } },
          { category: { contains: query.search, mode: "insensitive" } },
          { issue_type: { contains: query.search, mode: "insensitive" } },
          { customer: { is: { name: { contains: query.search, mode: "insensitive" } } } },
          { customer: { is: { business_id: { contains: query.search, mode: "insensitive" } } } },
          {
            assigned_employee: {
              is: { full_name: { contains: query.search, mode: "insensitive" } },
            },
          },
          { team_record: { is: { name: { contains: query.search, mode: "insensitive" } } } },
        ],
      });
    }
    if (query.businessId)
      filters.push({ business_id: { contains: query.businessId, mode: "insensitive" } });
    if (query.customerId) filters.push({ customer: { is: nestedIdentifier(query.customerId) } });
    if (query.customerType) filters.push({ type: query.customerType });
    if (query.status) filters.push({ status: query.status });
    if (query.priority) filters.push({ priority: query.priority });
    if (query.assigned !== undefined) {
      filters.push(
        query.assigned
          ? {
              OR: [
                { assigned_employee_id: { not: null } },
                { team_id: { not: null } },
                {
                  assignments: {
                    some: {
                      unassigned_at: null,
                      OR: [
                        { employee_id: { not: null } },
                        { team_id: { not: null } },
                        { department_id: { not: null } },
                        { pop_id: { not: null } },
                      ],
                    },
                  },
                },
              ],
            }
          : {
              AND: [
                { assigned_employee_id: null },
                { team_id: null },
                {
                  assignments: {
                    none: {
                      unassigned_at: null,
                      OR: [
                        { employee_id: { not: null } },
                        { team_id: { not: null } },
                        { department_id: { not: null } },
                        { pop_id: { not: null } },
                      ],
                    },
                  },
                },
              ],
            },
      );
    }
    if (query.category) filters.push({ category: { equals: query.category, mode: "insensitive" } });
    if (query.issueType)
      filters.push({ issue_type: { equals: query.issueType, mode: "insensitive" } });
    if (query.assignedEmployeeId) {
      filters.push({
        OR: [
          { assigned_employee: { is: nestedIdentifier(query.assignedEmployeeId) } },
          {
            assignments: {
              some: {
                employee: { is: nestedIdentifier(query.assignedEmployeeId) },
                unassigned_at: null,
              },
            },
          },
        ],
      });
    }
    if (query.teamId) {
      filters.push({
        OR: [
          { team_record: { is: teamIdentifier(query.teamId) } },
          {
            assignments: {
              some: { team_record: { is: teamIdentifier(query.teamId) }, unassigned_at: null },
            },
          },
        ],
      });
    }
    if (query.departmentId) {
      filters.push({
        OR: [
          {
            team_record: {
              is: { department: { is: departmentIdentifier(query.departmentId) } },
            },
          },
          {
            assignments: {
              some: {
                department: { is: departmentIdentifier(query.departmentId) },
                unassigned_at: null,
              },
            },
          },
        ],
      });
    }
    if (query.popId) {
      filters.push({
        OR: [
          { field_jobs: { some: { pop: { is: nestedIdentifier(query.popId) }, deletedAt: null } } },
          {
            assignments: {
              some: { pop: { is: nestedIdentifier(query.popId) }, unassigned_at: null },
            },
          },
        ],
      });
    }
    if (query.classification) filters.push(classificationWhere(query.classification));
    if (query.dateFrom || query.dateTo) {
      filters.push({
        createdAt: {
          ...(query.dateFrom ? { gte: query.dateFrom } : {}),
          ...(query.dateTo ? { lte: query.dateTo } : {}),
        },
      });
    }
    const where: Prisma.TicketWhereInput = { AND: filters };
    const [records, total] = await prisma.$transaction([
      prisma.ticket.findMany({
        where,
        select: ticketSelect,
        orderBy: { [query.sortBy]: query.sortOrder },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.ticket.count({ where }),
    ]);
    return { data: records.map(view), total };
  }

  async findById(identifier: string): Promise<TicketRecord | null> {
    const record = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: ticketSelect,
    });
    return record ? view(record) : null;
  }

  async create(input: TicketInput): Promise<TicketRecord> {
    return prisma.$transaction(async (transaction) => {
      if (input.businessId) {
        const existingTicket = await transaction.ticket.findUnique({
          where: { business_id: input.businessId },
          select: { id: true },
        });
        if (existingTicket) {
          throw new TicketRepositoryError(
            "duplicate_ticket_id",
            409,
            "Ticket business ID already exists.",
          );
        }
      }
      const customer = await transaction.customer.findFirst({
        where: { ...nestedIdentifier(input.customerId), deletedAt: null },
        select: { id: true, type: true },
      });
      if (!customer) {
        throw new TicketRepositoryError(
          "customer_not_found",
          404,
          "The selected customer was not found.",
        );
      }
      if (input.customerType && input.customerType !== customer.type) {
        throw new TicketRepositoryError(
          "customer_type_mismatch",
          400,
          "Ticket customer type must match the customer record.",
        );
      }
      const lead = input.leadId
        ? await transaction.lead.findFirst({
            where: { ...nestedIdentifier(input.leadId), deletedAt: null },
            select: { id: true },
          })
        : null;
      if (input.leadId && !lead) {
        throw new TicketRepositoryError("lead_not_found", 404, "The selected lead was not found.");
      }
      const changedBy = await lookupEmployee(transaction, input.changedByEmployeeId);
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
            throw new TicketRepositoryError("invalid_sla_policy", 409, error.message);
          }
          throw error;
        }
      }
      const created = await transaction.ticket.create({
        data: {
          business_id: input.businessId ?? createTicketId(),
          customer_id: customer.id,
          lead_id: lead?.id,
          type: customer.type,
          category: input.category ?? "OTHER",
          issue_type: input.issueType,
          issue: input.issue,
          priority: input.priority,
          status: input.status ?? "NEW",
          area: input.area,
          sla: input.sla,
          sla_policy_id: slaPolicy?.id,
          response_due_at: responseDueAt,
          resolution_due_at: resolutionDueAt,
          createdAt,
          status_history: {
            create: {
              old_status: null,
              status: input.status ?? "NEW",
              changed_by_employee_id: changedBy?.id,
              note: "Ticket created.",
            },
          },
        },
        select: { id: true },
      });
      if (input.assignedEmployeeId || input.teamId || input.departmentId) {
        await assignInTransaction(transaction, created.id, {
          employeeId: input.assignedEmployeeId,
          teamId: input.teamId,
          departmentId: input.departmentId,
          assignedByEmployeeId: input.changedByEmployeeId,
          reason: "Initial ticket assignment.",
        });
      }
      const record = await transaction.ticket.findUniqueOrThrow({
        where: { id: created.id },
        select: ticketSelect,
      });
      return view(record);
    });
  }

  async update(identifier: string, input: TicketUpdateInput): Promise<TicketRecord | null> {
    const existing = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!existing) return null;
    const record = await prisma.ticket.update({
      where: { id: existing.id },
      data: {
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.issueType !== undefined ? { issue_type: input.issueType } : {}),
        ...(input.issue !== undefined ? { issue: input.issue } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.area !== undefined ? { area: input.area } : {}),
        ...(input.diagnosis !== undefined ? { diagnosis: input.diagnosis } : {}),
        ...(input.sla !== undefined ? { sla: input.sla } : {}),
      },
      select: ticketSelect,
    });
    return view(record);
  }

  async assign(identifier: string, input: TicketAssignmentInput): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!ticket) return null;
    await prisma.$transaction(async (transaction) => {
      await assignInTransaction(transaction, ticket.id, input);
    });
    return this.findById(identifier);
  }

  async changeStatus(identifier: string, input: TicketStatusInput): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true, status: true },
    });
    if (!ticket) return null;
    const employee = await prisma.employee.findFirst({
      where: input.changedByEmployeeId
        ? { ...nestedIdentifier(input.changedByEmployeeId), deletedAt: null }
        : { id: "__no_employee__" },
      select: { id: true, full_name: true },
    });
    if (input.changedByEmployeeId && !employee) {
      throw new TicketRepositoryError(
        "employee_not_found",
        404,
        "The status-changing employee was not found.",
      );
    }
    let resumeJobs: Array<{ id: string; technician_id: string | null }> = [];
    if (ticket.status === "WAITING_MATERIAL" && input.status === "IN_PROGRESS") {
      const [linked, unresolved] = await Promise.all([
        prisma.materialRequest.count({ where: { ticket_id: ticket.id } }),
        prisma.materialRequest.count({
          where: {
            ticket_id: ticket.id,
            status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"] },
          },
        }),
      ]);
      if (!linked || unresolved) {
        throw new TicketRepositoryError(
          "material_not_resolved",
          409,
          "Resolve linked material requests before work resumes.",
        );
      }
      resumeJobs = await prisma.fieldJob.findMany({
        where: { ticket_id: ticket.id, deletedAt: null, status: "WAITING_MATERIAL" },
        select: { id: true, technician_id: true, status: true },
      });
    }
    const fieldJobs =
      input.status === "RESOLVED"
        ? await prisma.fieldJob.findMany({
            where: { ticket_id: ticket.id, deletedAt: null, status: { not: "CANCELLED" } },
            select: {
              id: true,
              status: true,
              technician_id: true,
              technician: { select: { employee_id: true } },
            },
          })
        : [];
    if (input.status === "RESOLVED") {
      const unresolved = await prisma.materialRequest.count({
        where: {
          ticket_id: ticket.id,
          status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"] },
        },
      });
      if (unresolved > 0) {
        throw new TicketRepositoryError(
          "unresolved_material_requests",
          409,
          "Cannot resolve ticket with unresolved material requests.",
        );
      }
      if (fieldJobs.some((job) => job.status !== "COMPLETED")) {
        throw new TicketRepositoryError(
          "field_job_incomplete",
          409,
          "Complete or cancel linked field jobs before resolving the ticket.",
        );
      }
      if (fieldJobs.length) {
        const accepted = await prisma.auditLog.count({
          where: {
            module: "field_jobs",
            entity_type: "FIELD_JOB_SUPPORT_ACCEPTED",
            entity_id: { in: fieldJobs.map((job) => job.id) },
          },
        });
        if (accepted < fieldJobs.length) {
          throw new TicketRepositoryError(
            "field_job_review_required",
            409,
            "Support must accept linked field-job completion before resolving the ticket.",
          );
        }
      }
    }
    await prisma.$transaction(async (transaction) => {
      const lockedTicket = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Ticket" WHERE id = ${ticket.id} FOR UPDATE
      `;
      if (lockedTicket.length === 0) {
        throw new TicketRepositoryError("ticket_not_found", 404, "Ticket was not found.");
      }
      const current = await transaction.ticket.findUnique({
        where: { id: ticket.id },
        select: { status: true },
      });
      if (!current || current.status !== ticket.status) {
        throw new TicketRepositoryError(
          "ticket_status_changed",
          409,
          "Ticket status changed while this update was being processed.",
        );
      }
      if (input.status === "RESOLVED") {
        const technicianIds = [
          ...new Set(
            fieldJobs.flatMap((job) =>
              job.technician_id && job.technician?.employee_id ? [job.technician_id] : [],
            ),
          ),
        ];
        if (technicianIds.length) {
          const recorded = await transaction.technicianMaterialLedger.groupBy({
            by: ["technician_id"],
            where: {
              ticket_id: ticket.id,
              technician_id: { in: technicianIds },
              transaction_type: "CONSUMED_ON_TICKET",
            },
            _count: { _all: true },
          });
          const recordedTechnicians = new Set(recorded.map(({ technician_id }) => technician_id));
          if (technicianIds.some((technicianId) => !recordedTechnicians.has(technicianId))) {
            throw new TicketRepositoryError(
              "technician_material_record_required",
              409,
              "Record materials used or explicitly mark NO_MATERIALS_USED for each assigned technician before resolving the ticket.",
            );
          }
        }
      }
      await transaction.ticketStatusHistory.create({
        data: {
          ticket_id: ticket.id,
          old_status: ticket.status,
          status: input.status,
          changed_by_employee_id: employee?.id,
          note: input.note,
        },
      });
      await transaction.ticket.update({
        where: { id: ticket.id },
        data: { status: input.status },
      });
      for (const job of resumeJobs) {
        await transaction.fieldJob.update({
          where: { id: job.id },
          data: { status: "IN_PROGRESS" },
        });
        await transaction.fieldVisit.create({
          data: {
            field_job_id: job.id,
            technician_id: job.technician_id,
            started_at: new Date(),
            notes: input.note ?? "Work resumed after material requests were resolved.",
          },
        });
        await transaction.auditLog.create({
          data: {
            actor: employee ? { connect: { id: employee.id } } : undefined,
            actor_name: employee?.full_name,
            action: "UPDATE",
            module: "field_jobs",
            entity_type: "FIELD_JOB_RESUMED_AFTER_MATERIAL",
            entity_id: job.id,
            reason: input.note,
            old_value: { status: "WAITING_MATERIAL" },
            new_value: { status: "IN_PROGRESS" },
          },
        });
      }
      if (ticket.status === "ESCALATED" && input.status !== "ESCALATED") {
        await transaction.ticketEscalation.updateMany({
          where: { ticket_id: ticket.id, resolved_at: null },
          data: { resolved_at: new Date() },
        });
      }
    });
    return this.findById(identifier);
  }

  async escalate(identifier: string, input: TicketEscalationInput): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true, status: true, team_id: true },
    });
    if (!ticket) return null;
    await prisma.$transaction(async (transaction) => {
      const [fromTeam, targetTeam, targetEmployee, fromEmployee] = await Promise.all([
        lookupTeam(transaction, input.fromTeamId),
        lookupTeam(transaction, input.toTeamId),
        lookupEmployee(transaction, input.toEmployeeId),
        lookupEmployee(transaction, input.escalatedByEmployeeId ?? input.fromEmployeeId),
      ]);
      if (!targetTeam && !targetEmployee) {
        throw new TicketRepositoryError(
          "escalation_target_required",
          400,
          "An escalation team or employee is required.",
        );
      }
      if (targetTeam && targetEmployee?.team_id && targetEmployee.team_id !== targetTeam.id) {
        throw new TicketRepositoryError(
          "escalation_employee_team_mismatch",
          400,
          "The selected employee does not belong to the escalation team.",
        );
      }
      if (
        targetTeam &&
        targetEmployee?.department_id &&
        targetEmployee.department_id !== targetTeam.department_id
      ) {
        throw new TicketRepositoryError(
          "escalation_employee_department_mismatch",
          400,
          "The selected employee does not belong to the escalation team's department.",
        );
      }
      await transaction.ticketEscalation.updateMany({
        where: { ticket_id: ticket.id, resolved_at: null },
        data: { resolved_at: new Date() },
      });
      await transaction.ticketEscalation.create({
        data: {
          ticket_id: ticket.id,
          level: input.level,
          from_team_id: fromTeam?.id ?? ticket.team_id,
          to_team_id: targetTeam?.id,
          from_employee_id: fromEmployee?.id,
          assigned_to_employee_id: targetEmployee?.id,
          reason: input.reason,
        },
      });
      await transaction.ticketStatusHistory.create({
        data: {
          ticket_id: ticket.id,
          old_status: ticket.status,
          status: "ESCALATED",
          changed_by_employee_id: fromEmployee?.id,
          note: input.reason,
        },
      });
      await transaction.ticket.update({
        where: { id: ticket.id },
        data: {
          status: "ESCALATED",
          team_id: targetTeam?.id ?? ticket.team_id,
          assigned_employee_id: targetEmployee?.id ?? null,
        },
      });
      await transaction.ticketAssignment.updateMany({
        where: { ticket_id: ticket.id, unassigned_at: null },
        data: { unassigned_at: new Date(), status: "ESCALATED" },
      });
      await transaction.ticketAssignment.create({
        data: {
          ticket_id: ticket.id,
          employee_id: targetEmployee?.id,
          team_id: targetTeam?.id,
          department_id: targetTeam?.department_id,
          assigned_by_employee_id: fromEmployee?.id,
          reason: input.reason,
          status: "ESCALATED",
        },
      });
    });
    return this.findById(identifier);
  }

  async addRemark(identifier: string, input: TicketRemarkInput): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!ticket) return null;
    const employee = await prisma.employee.findFirst({
      where: input.createdByEmployeeId
        ? { ...nestedIdentifier(input.createdByEmployeeId), deletedAt: null }
        : { id: "__no_employee__" },
      select: { id: true },
    });
    if (input.createdByEmployeeId && !employee) {
      throw new TicketRepositoryError(
        "employee_not_found",
        404,
        "The remark author was not found.",
      );
    }
    await prisma.ticketRemark.create({
      data: { ticket_id: ticket.id, body: input.body, created_by_id: employee?.id },
    });
    return this.findById(identifier);
  }

  async addMessage(
    identifier: string,
    input: TicketMessageInput,
  ): Promise<TicketMessageRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!ticket) return null;
    const employee = await prisma.employee.findFirst({
      where: { ...nestedIdentifier(input.employeeId), deletedAt: null },
      select: { id: true, full_name: true },
    });
    if (!employee) {
      throw new TicketRepositoryError(
        "employee_not_found",
        404,
        "The ticket message author was not found.",
      );
    }
    return prisma.$transaction(async (transaction) => {
      const message = await transaction.ticketMessage.create({
        data: {
          ticket_id: ticket.id,
          sender_id: employee.id,
          body: input.body,
          is_customer_visible: input.customerVisible,
        },
        select: {
          id: true,
          ticket_id: true,
          body: true,
          is_customer_visible: true,
          createdAt: true,
        },
      });
      await transaction.ticket.update({
        where: { id: ticket.id },
        data: { updatedAt: new Date() },
      });
      if (input.customerVisible) {
        await transaction.ticket.updateMany({
          where: { id: ticket.id, first_response_at: null },
          data: { first_response_at: message.createdAt },
        });
      }
      await transaction.auditLog.create({
        data: {
          actor_id: employee.id,
          actor_name: employee.full_name,
          action: AuditAction.CREATE,
          module: "tickets",
          entity_type: input.customerVisible
            ? "CUSTOMER_VISIBLE_TICKET_MESSAGE"
            : "INTERNAL_TICKET_MESSAGE",
          entity_id: message.id,
        },
      });
      return {
        id: message.id,
        ticketId: message.ticket_id,
        body: message.body,
        customerVisible: message.is_customer_visible,
        sender: employee.full_name,
        createdAt: message.createdAt.toISOString(),
      };
    });
  }

  async createFieldJob(
    identifier: string,
    input: TicketFieldJobInput,
    actorId: string,
    manageAll = false,
  ): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: {
        id: true,
        customer_id: true,
        area: true,
        status: true,
        assigned_employee_id: true,
        assigned_employee: {
          select: { id: true, team_id: true, department_id: true },
        },
        team_id: true,
        assignments: {
          where: { unassigned_at: null },
          select: {
            employee_id: true,
            department_id: true,
            pop: { select: { engineer_id: true } },
          },
        },
      },
    });
    if (!ticket) return null;
    await prisma.$transaction(async (transaction) => {
      const [pop, engineer, actor] = await Promise.all([
        lookupPop(transaction, input.popId),
        lookupEmployee(transaction, input.engineerId),
        lookupEmployee(transaction, actorId),
      ]);
      await assertTicketSourceScope(ticket, actor, manageAll);
      if (pop && !manageAll && pop.engineer_id !== actor?.id) {
        throw new TicketRepositoryError(
          "pop_scope_forbidden",
          403,
          "You may only create field work within your assigned POP.",
        );
      }
      if (
        engineer &&
        !manageAll &&
        (actor?.department_id
          ? engineer.department_id !== actor.department_id
          : engineer.id !== actor?.id)
      ) {
        throw new TicketRepositoryError(
          "employee_scope_forbidden",
          403,
          "You may only assign employees within your authorized organizational scope.",
        );
      }
      let technicianId: string | undefined;
      if (input.technicianId) {
        const technician = await transaction.technician.findFirst({
          where: {
            OR: [
              { id: input.technicianId },
              { employee_id: input.technicianId },
              { employee: { is: { business_id: input.technicianId } } },
            ],
            status: { not: "INACTIVE" },
            employee: { status: "ACTIVE", access_state: "ACTIVE", deletedAt: null },
          },
          select: {
            id: true,
            employee_id: true,
            employee: { select: { id: true, department_id: true } },
          },
        });
        if (!technician) {
          throw new TicketRepositoryError(
            "technician_not_found",
            404,
            "The selected technician was not found.",
          );
        }
        if (
          !manageAll &&
          (!technician.employee ||
            (actor?.department_id
              ? technician.employee.department_id !== actor.department_id
              : technician.employee.id !== actor?.id))
        ) {
          throw new TicketRepositoryError(
            "employee_scope_forbidden",
            403,
            "You may only assign technicians within your authorized organizational scope.",
          );
        }
        technicianId = technician.id;
      }
      const job = await transaction.fieldJob.create({
        data: {
          business_id: createBusinessId("JOB"),
          ticket_id: ticket.id,
          customer_id: ticket.customer_id,
          area: ticket.area,
          pop_id: pop?.id,
          engineer_id: engineer?.id,
          technician_id: technicianId,
          scheduled_at: input.scheduledAt,
          status: input.scheduledAt
            ? "SCHEDULED"
            : engineer || technicianId || pop
              ? "ASSIGNED"
              : "PENDING",
          notes: input.notes,
        },
        select: { id: true },
      });
      const nextStatus: TicketStatus = ticket.status === "NEW" ? "ASSIGNED" : ticket.status;
      if (nextStatus !== ticket.status) {
        await transaction.ticketStatusHistory.create({
          data: {
            ticket_id: ticket.id,
            old_status: ticket.status,
            status: nextStatus,
            note: "Field job created.",
          },
        });
        await transaction.ticket.update({
          where: { id: ticket.id },
          data: { status: nextStatus },
        });
      }
      if (engineer || pop || technicianId) {
        await transaction.ticketAssignment.create({
          data: {
            ticket_id: ticket.id,
            employee_id: engineer?.id,
            pop_id: pop?.id,
            assigned_by_employee_id: actor?.id,
            reason: input.notes ?? `Field job ${job.id} assignment.`,
            status: "ACTIVE",
          },
        });
      }
      await transaction.auditLog.create({
        data: {
          actor_id: actor?.id,
          actor_name: actor?.full_name,
          action: "CREATE",
          module: "field_jobs",
          entity_type: "FIELD_JOB_CREATED",
          entity_id: job.id,
          reason: input.notes,
          new_value: {
            businessId: job.id,
            ticketId: ticket.id,
            popId: pop?.id ?? null,
            engineerId: engineer?.id ?? null,
            technicianId: technicianId ?? null,
            scheduledAt: input.scheduledAt?.toISOString() ?? null,
          },
        },
      });
    });
    return this.findById(identifier);
  }

  async listFieldJobs(
    query: FieldJobListQuery,
  ): Promise<{ data: FieldJobRecord[]; total: number }> {
    const filters: Prisma.FieldJobWhereInput[] = [{ deletedAt: null }];
    if (query.status) filters.push({ status: query.status as FieldJobStatus });
    if (query.ticketId) {
      filters.push({ ticket: { is: { ...identify(query.ticketId), deletedAt: null } } });
    }
    if (query.popId) {
      filters.push({
        pop: { is: { OR: [{ id: query.popId }, { business_id: query.popId }] } },
      });
    }
    if (query.search) {
      filters.push({
        OR: [
          { business_id: { contains: query.search, mode: "insensitive" } },
          { ticket: { is: { business_id: { contains: query.search, mode: "insensitive" } } } },
          { customer: { is: { name: { contains: query.search, mode: "insensitive" } } } },
          { pop: { is: { name: { contains: query.search, mode: "insensitive" } } } },
        ],
      });
    }
    if (!query.manageAll) {
      filters.push({
        OR: [
          { engineer_id: query.actorId ?? "__no_employee__" },
          { technician: { is: { employee_id: query.actorId ?? "__no_employee__" } } },
          { pop: { is: { engineer_id: query.actorId ?? "__no_employee__" } } },
        ],
      });
    }
    const where: Prisma.FieldJobWhereInput = { AND: filters };
    const [rows, total] = await prisma.$transaction([
      prisma.fieldJob.findMany({
        where,
        select: fieldJobSelect,
        orderBy: [{ scheduled_at: "asc" }, { createdAt: "desc" }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.fieldJob.count({ where }),
    ]);
    const auditRows = rows.length
      ? await prisma.auditLog.findMany({
          where: { module: "field_jobs", entity_id: { in: rows.map((row) => row.id) } },
          select: {
            entity_id: true,
            entity_type: true,
            actor_name: true,
            reason: true,
            old_value: true,
            new_value: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        })
      : [];
    const histories = new Map<string, Array<Record<string, unknown>>>();
    for (const entry of auditRows) {
      if (!entry.entity_id) continue;
      const events = histories.get(entry.entity_id) ?? [];
      events.push({
        event: entry.entity_type,
        actor: entry.actor_name,
        reason: entry.reason,
        oldValue: entry.old_value,
        newValue: entry.new_value,
        createdAt: entry.createdAt.toISOString(),
      });
      histories.set(entry.entity_id, events);
    }
    return { data: rows.map((row) => fieldJobView(row, histories.get(row.id) ?? [])), total };
  }

  async getFieldJobOptions(actorId: string, manageAll = false) {
    const actor = await prisma.employee.findFirst({
      where: { id: actorId, status: "ACTIVE", access_state: "ACTIVE", deletedAt: null },
      select: { id: true, department_id: true },
    });
    if (!actor) {
      throw new TicketRepositoryError("employee_not_found", 404, "The active actor was not found.");
    }
    const employeeScope = manageAll
      ? {}
      : actor.department_id
        ? { department_id: actor.department_id }
        : { id: actor.id };
    const [pops, employees, technicians] = await Promise.all([
      prisma.pop.findMany({
        where: {
          status: { not: "INACTIVE" },
          ...(!manageAll ? { engineer_id: actor.id } : {}),
        },
        select: { id: true, business_id: true, name: true, area: true },
        orderBy: { name: "asc" },
      }),
      prisma.employee.findMany({
        where: {
          ...employeeScope,
          status: "ACTIVE",
          access_state: "ACTIVE",
          terminated_at: null,
          deletedAt: null,
        },
        select: { business_id: true, full_name: true },
        orderBy: { full_name: "asc" },
        take: 500,
      }),
      prisma.technician.findMany({
        where: {
          status: { not: "INACTIVE" },
          employee: {
            is: {
              ...employeeScope,
              status: "ACTIVE",
              access_state: "ACTIVE",
              terminated_at: null,
              deletedAt: null,
            },
          },
        },
        select: {
          id: true,
          name: true,
          employee: { select: { business_id: true } },
        },
        orderBy: { name: "asc" },
        take: 500,
      }),
    ]);
    return {
      pops: pops.map((pop) => ({
        id: pop.id,
        businessId: pop.business_id,
        name: pop.name,
        area: pop.area,
      })),
      employees: employees.map((employee) => ({
        businessId: employee.business_id,
        fullName: employee.full_name,
      })),
      technicians: technicians.map((technician) => ({
        id: technician.employee?.business_id ?? technician.id,
        name: technician.name,
        employeeBusinessId: technician.employee?.business_id ?? null,
      })),
    };
  }

  async getFieldJob(
    identifier: string,
    actorId?: string,
    manageAll = false,
  ): Promise<FieldJobRecord | null> {
    const job = await prisma.fieldJob.findFirst({
      where: { ...nestedIdentifier(identifier), deletedAt: null },
      select: fieldJobSelect,
    });
    if (!job) return null;
    if (
      actorId &&
      !manageAll &&
      job.engineer_id !== actorId &&
      job.technician?.employee_id !== actorId &&
      job.pop?.engineer_id !== actorId
    ) {
      throw new TicketRepositoryError(
        "field_job_scope_forbidden",
        403,
        "You do not have access to this POP field job.",
      );
    }
    const auditRows = await prisma.auditLog.findMany({
      where: { module: "field_jobs", entity_id: job.id },
      select: {
        entity_type: true,
        actor_name: true,
        reason: true,
        old_value: true,
        new_value: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
    return fieldJobView(
      job,
      auditRows.map((entry) => ({
        event: entry.entity_type,
        actor: entry.actor_name,
        reason: entry.reason,
        oldValue: entry.old_value,
        newValue: entry.new_value,
        createdAt: entry.createdAt.toISOString(),
      })),
    );
  }

  async updateFieldJob(
    identifier: string,
    input: FieldJobActionInput,
    actorId: string,
    manageAll = false,
  ): Promise<FieldJobRecord | null> {
    const actor = await prisma.employee.findFirst({
      where: { id: actorId, status: "ACTIVE", access_state: "ACTIVE", deletedAt: null },
      select: { id: true, full_name: true, department_id: true },
    });
    if (!actor) {
      throw new TicketRepositoryError("employee_not_found", 404, "The active actor was not found.");
    }

    await prisma.$transaction(async (transaction) => {
      const current = await transaction.fieldJob.findFirst({
        where: { ...nestedIdentifier(identifier), deletedAt: null },
        select: {
          id: true,
          business_id: true,
          ticket_id: true,
          pop_id: true,
          engineer_id: true,
          technician_id: true,
          scheduled_at: true,
          status: true,
          notes: true,
          work: true,
          pop: { select: { engineer_id: true } },
          technician: { select: { employee_id: true } },
        },
      });
      if (!current)
        throw new TicketRepositoryError("field_job_not_found", 404, "Field job not found.");
      if (
        !manageAll &&
        current.engineer_id !== actor.id &&
        current.technician?.employee_id !== actor.id &&
        current.pop?.engineer_id !== actor.id
      ) {
        throw new TicketRepositoryError(
          "field_job_scope_forbidden",
          403,
          "You do not have access to this POP field job.",
        );
      }
      const now = new Date();
      const oldValue = {
        status: current.status,
        popId: current.pop_id,
        engineerId: current.engineer_id,
        technicianId: current.technician_id,
        scheduledAt: current.scheduled_at?.toISOString() ?? null,
      };
      let auditType = `FIELD_JOB_${input.action.replace("-", "_").toUpperCase()}`;
      let reason: string | null = null;
      let nextStatus = current.status;
      let newValue: Record<string, unknown> = {};

      if (
        current.status === "CANCELLED" ||
        (current.status === "COMPLETED" && input.action !== "review")
      ) {
        throw new TicketRepositoryError(
          "terminal_field_job",
          409,
          "Completed or cancelled field jobs cannot be changed.",
        );
      }

      switch (input.action) {
        case "assign": {
          const [pop, engineer] = await Promise.all([
            lookupPop(transaction, input.popId),
            lookupEmployee(transaction, input.engineerId),
          ]);
          let technicianId: string | null = null;
          if (input.technicianId) {
            const technician = await transaction.technician.findFirst({
              where: {
                OR: [
                  { id: input.technicianId },
                  { employee_id: input.technicianId },
                  { employee: { is: { business_id: input.technicianId } } },
                ],
                status: { not: "INACTIVE" },
                employee: { status: "ACTIVE", access_state: "ACTIVE", deletedAt: null },
              },
              select: { id: true },
            });
            if (!technician) {
              throw new TicketRepositoryError(
                "technician_not_found",
                404,
                "The selected active technician was not found.",
              );
            }
            technicianId = technician.id;
          }
          const targetPopId = pop?.id ?? current.pop_id;
          if (!manageAll && targetPopId) {
            const targetPop =
              pop ??
              (await transaction.pop.findUnique({
                where: { id: targetPopId },
                select: { engineer_id: true },
              }));
            if (targetPop?.engineer_id !== actor.id) {
              throw new TicketRepositoryError(
                "pop_scope_forbidden",
                403,
                "You may only assign field work within your assigned POP.",
              );
            }
          }
          if (current.ticket_id) {
            await transaction.ticketAssignment.updateMany({
              where: { ticket_id: current.ticket_id, unassigned_at: null },
              data: { unassigned_at: now, status: "REASSIGNED" },
            });
            await transaction.ticketAssignment.create({
              data: {
                ticket_id: current.ticket_id,
                employee_id: engineer?.id,
                pop_id: targetPopId,
                assigned_by_employee_id: actor.id,
                reason: input.reason,
                status: "ACTIVE",
              },
            });
          }
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: {
              pop_id: targetPopId,
              engineer_id: engineer?.id ?? null,
              technician_id: technicianId,
              status: "ASSIGNED",
            },
          });
          nextStatus = "ASSIGNED";
          reason = input.reason;
          newValue = {
            popId: targetPopId,
            engineerId: engineer?.id ?? null,
            technicianId,
          };
          break;
        }
        case "schedule": {
          const oldAt = current.scheduled_at?.toISOString() ?? null;
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: { scheduled_at: input.scheduledAt, status: "SCHEDULED" },
          });
          nextStatus = "SCHEDULED";
          reason = input.reason;
          auditType = oldAt ? "FIELD_JOB_RESCHEDULED" : "FIELD_JOB_SCHEDULED";
          newValue = { scheduledAt: input.scheduledAt.toISOString() };
          break;
        }
        case "dispatch": {
          if (!["ASSIGNED", "SCHEDULED"].includes(current.status)) {
            throw new TicketRepositoryError(
              "invalid_field_job_transition",
              409,
              "Only assigned or scheduled jobs can be dispatched.",
            );
          }
          const prior = await transaction.auditLog.findFirst({
            where: {
              module: "field_jobs",
              entity_type: "FIELD_JOB_DISPATCHED",
              entity_id: current.id,
            },
            select: { id: true },
          });
          if (prior) {
            throw new TicketRepositoryError(
              "duplicate_dispatch",
              409,
              "This field job has already been dispatched.",
            );
          }
          reason = input.reason ?? null;
          newValue = { dispatchedAt: now.toISOString() };
          break;
        }
        case "start": {
          if (!["ASSIGNED", "SCHEDULED"].includes(current.status)) {
            throw new TicketRepositoryError(
              "invalid_field_job_transition",
              409,
              "Only assigned or scheduled jobs can be started.",
            );
          }
          const openVisit = await transaction.fieldVisit.findFirst({
            where: { field_job_id: current.id, completed_at: null },
            select: { id: true },
          });
          if (openVisit) {
            throw new TicketRepositoryError(
              "visit_already_open",
              409,
              "A field visit is already in progress.",
            );
          }
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: { status: "IN_PROGRESS", ...(input.notes ? { notes: input.notes } : {}) },
          });
          await transaction.fieldVisit.create({
            data: {
              field_job_id: current.id,
              technician_id: current.technician_id,
              started_at: now,
              notes: input.notes,
            },
          });
          nextStatus = "IN_PROGRESS";
          reason = input.notes ?? null;
          newValue = { startedAt: now.toISOString() };
          break;
        }
        case "resume": {
          if (current.status !== "WAITING_MATERIAL") {
            throw new TicketRepositoryError(
              "invalid_field_job_transition",
              409,
              "Only field jobs waiting for material can be resumed.",
            );
          }
          const [linked, unresolved] = await Promise.all([
            transaction.materialRequest.count({ where: { field_job_id: current.id } }),
            transaction.materialRequest.count({
              where: {
                field_job_id: current.id,
                status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"] },
              },
            }),
          ]);
          if (!linked || unresolved) {
            throw new TicketRepositoryError(
              "material_not_resolved",
              409,
              "Resolve linked material requests before resuming work.",
            );
          }
          const ticket = current.ticket_id
            ? await transaction.ticket.findUnique({
                where: { id: current.ticket_id },
                select: { status: true },
              })
            : null;
          if (!ticket)
            throw new TicketRepositoryError("ticket_not_found", 404, "Linked ticket not found.");
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: { status: "IN_PROGRESS", ...(input.notes ? { notes: input.notes } : {}) },
          });
          await transaction.fieldVisit.create({
            data: {
              field_job_id: current.id,
              technician_id: current.technician_id,
              started_at: now,
              notes: input.notes ?? "Work resumed after material requests were resolved.",
            },
          });
          if (ticket.status === "WAITING_MATERIAL") {
            await transaction.ticketStatusHistory.create({
              data: {
                ticket_id: current.ticket_id!,
                old_status: ticket.status,
                status: "IN_PROGRESS",
                changed_by_employee_id: actor.id,
                note: input.notes ?? "Field work resumed after material requests were resolved.",
              },
            });
            await transaction.ticket.update({
              where: { id: current.ticket_id! },
              data: { status: "IN_PROGRESS" },
            });
          }
          nextStatus = "IN_PROGRESS";
          reason = input.notes ?? null;
          newValue = { resumedAt: now.toISOString() };
          break;
        }
        case "work-log": {
          if (current.status !== "IN_PROGRESS") {
            throw new TicketRepositoryError(
              "invalid_field_job_transition",
              409,
              "Work logs can only be recorded while a field job is in progress.",
            );
          }
          const openVisit = await transaction.fieldVisit.findFirst({
            where: { field_job_id: current.id, completed_at: null },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          });
          const work = [current.work, input.work].filter(Boolean).join("\n");
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: { work, ...(input.notes ? { notes: input.notes } : {}) },
          });
          if (openVisit) {
            await transaction.fieldVisit.update({
              where: { id: openVisit.id },
              data: { notes: input.notes ?? input.work, outcome: input.outcome },
            });
          } else {
            await transaction.fieldVisit.create({
              data: {
                field_job_id: current.id,
                technician_id: current.technician_id,
                started_at: now,
                notes: input.notes ?? input.work,
                outcome: input.outcome,
              },
            });
          }
          reason = input.notes ?? null;
          newValue = { work: input.work, outcome: input.outcome ?? null };
          break;
        }
        case "complete": {
          if (current.status !== "IN_PROGRESS") {
            throw new TicketRepositoryError(
              "invalid_field_job_transition",
              409,
              "Only in-progress field jobs can be completed.",
            );
          }
          const unresolved = await transaction.materialRequest.count({
            where: {
              field_job_id: current.id,
              status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "ISSUED", "RESERVED"] },
            },
          });
          if (unresolved) {
            throw new TicketRepositoryError(
              "unresolved_material_requests",
              409,
              "Resolve linked material requests before completing field work.",
            );
          }
          const openVisit = await transaction.fieldVisit.findFirst({
            where: { field_job_id: current.id, completed_at: null },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          });
          const work = [current.work, input.work].filter(Boolean).join("\n");
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: { status: "COMPLETED", work, ...(input.notes ? { notes: input.notes } : {}) },
          });
          if (openVisit) {
            await transaction.fieldVisit.update({
              where: { id: openVisit.id },
              data: { completed_at: now, outcome: input.outcome, notes: input.notes ?? input.work },
            });
          } else {
            await transaction.fieldVisit.create({
              data: {
                field_job_id: current.id,
                technician_id: current.technician_id,
                started_at: now,
                completed_at: now,
                outcome: input.outcome,
                notes: input.notes ?? input.work,
              },
            });
          }
          nextStatus = "COMPLETED";
          reason = input.outcome;
          newValue = { completedAt: now.toISOString(), work: input.work, outcome: input.outcome };
          break;
        }
        case "cancel": {
          await transaction.fieldJob.update({
            where: { id: current.id },
            data: {
              status: "CANCELLED",
              notes: [current.notes, input.reason].filter(Boolean).join("\n"),
            },
          });
          nextStatus = "CANCELLED";
          reason = input.reason;
          newValue = { status: "CANCELLED" };
          break;
        }
        case "review": {
          if (current.status !== "COMPLETED" || !current.ticket_id) {
            throw new TicketRepositoryError(
              "field_job_not_reviewable",
              409,
              "Only completed field jobs linked to a ticket can be reviewed.",
            );
          }
          const unresolved = await transaction.materialRequest.count({
            where: {
              field_job_id: current.id,
              status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "ISSUED", "RESERVED"] },
            },
          });
          if (unresolved) {
            throw new TicketRepositoryError(
              "unresolved_material_requests",
              409,
              "Resolve linked material requests before accepting field completion.",
            );
          }
          const ticket = await transaction.ticket.findUnique({
            where: { id: current.ticket_id },
            select: { status: true },
          });
          if (!ticket)
            throw new TicketRepositoryError("ticket_not_found", 404, "Linked ticket not found.");
          const ticketStatus: TicketStatus =
            input.decision === "ACCEPT" ? "CUSTOMER_CONFIRMATION" : "IN_PROGRESS";
          await transaction.ticketStatusHistory.create({
            data: {
              ticket_id: current.ticket_id,
              old_status: ticket.status,
              status: ticketStatus,
              changed_by_employee_id: actor.id,
              note: `Field completion ${input.decision.toLowerCase()}: ${input.reason}`,
            },
          });
          await transaction.ticket.update({
            where: { id: current.ticket_id },
            data: { status: ticketStatus },
          });
          if (input.decision === "REJECT") {
            await transaction.fieldJob.update({
              where: { id: current.id },
              data: { status: "IN_PROGRESS" },
            });
            nextStatus = "IN_PROGRESS";
          }
          reason = input.reason;
          auditType = `FIELD_JOB_SUPPORT_${input.decision}ED`;
          newValue = { decision: input.decision, ticketStatus };
          break;
        }
      }

      await transaction.auditLog.create({
        data: {
          actor_id: actor.id,
          actor_name: actor.full_name,
          action: input.action === "assign" ? "UPDATE" : "UPDATE",
          module: "field_jobs",
          entity_type: auditType,
          entity_id: current.id,
          old_value: oldValue,
          new_value: { status: nextStatus, ...newValue },
          reason,
        },
      });
    });
    return this.getFieldJob(identifier, actorId, manageAll);
  }

  async createMaterialRequest(
    identifier: string,
    input: TicketMaterialRequestInput,
    actorId?: string,
    manageAll = false,
  ): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: {
        id: true,
        status: true,
        assigned_employee_id: true,
        assigned_employee: {
          select: { id: true, team_id: true, department_id: true },
        },
        team_id: true,
        assignments: {
          where: { unassigned_at: null },
          select: {
            employee_id: true,
            department_id: true,
            pop: { select: { engineer_id: true } },
          },
        },
      },
    });
    if (!ticket) return null;
    await prisma.$transaction(async (transaction) => {
      const [item, requester, actor] = await Promise.all([
        transaction.inventoryItem.findFirst({
          where: { ...nestedIdentifier(input.inventoryItemId), deletedAt: null },
          select: { id: true },
        }),
        lookupEmployee(transaction, input.requestedByEmployeeId),
        actorId ? lookupEmployee(transaction, actorId) : Promise.resolve(null),
      ]);
      await assertTicketSourceScope(ticket, actor, manageAll);
      if (!actor) {
        throw new TicketRepositoryError(
          "actor_required",
          401,
          "An authenticated employee is required to request materials.",
        );
      }
      if (!manageAll && requester?.id !== actor.id) {
        throw new TicketRepositoryError(
          "material_request_actor_mismatch",
          403,
          "A material request must be attributed to the authenticated employee.",
        );
      }
      if (!item) {
        throw new TicketRepositoryError(
          "inventory_item_not_found",
          404,
          "The selected inventory item was not found.",
        );
      }
      const fieldJob = input.fieldJobId
        ? await transaction.fieldJob.findFirst({
            where: { ...nestedIdentifier(input.fieldJobId), ticket_id: ticket.id, deletedAt: null },
            select: {
              id: true,
              engineer_id: true,
              technician: { select: { employee_id: true } },
            },
          })
        : await transaction.fieldJob.findFirst({
            where: { ticket_id: ticket.id, deletedAt: null },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              engineer_id: true,
              technician: { select: { employee_id: true } },
            },
          });
      if (input.fieldJobId && !fieldJob) {
        throw new TicketRepositoryError(
          "field_job_not_found",
          404,
          "The selected ticket field job was not found.",
        );
      }
      if (
        fieldJob &&
        !manageAll &&
        fieldJob.engineer_id !== actor.id &&
        fieldJob.technician?.employee_id !== actor.id
      ) {
        throw new TicketRepositoryError(
          "field_job_technician_forbidden",
          403,
          "The selected field job is not assigned to the requesting technician.",
        );
      }
      const location = input.stockLocationId
        ? await transaction.stockLocation.findFirst({
            where: { ...stockLocationIdentifier(input.stockLocationId) },
            select: { id: true },
          })
        : null;
      if (input.stockLocationId && !location) {
        throw new TicketRepositoryError(
          "stock_location_not_found",
          404,
          "The selected stock location was not found.",
        );
      }
      await transaction.materialRequest.create({
        data: {
          business_id: createBusinessId("MR"),
          inventory_item_id: item.id,
          quantity: input.quantity,
          requested_by_id: requester?.id,
          ticket_id: ticket.id,
          field_job_id: fieldJob?.id,
          stock_location_id: location?.id,
          status: "REQUESTED",
        },
      });
      if (fieldJob) {
        await transaction.fieldJob.update({
          where: { id: fieldJob.id },
          data: { status: "WAITING_MATERIAL" },
        });
      }
      if (ticket.status !== "WAITING_MATERIAL") {
        await transaction.ticketStatusHistory.create({
          data: {
            ticket_id: ticket.id,
            old_status: ticket.status,
            status: "WAITING_MATERIAL",
            changed_by_employee_id: actor.id,
            note: "Material request created.",
          },
        });
        await transaction.ticket.update({
          where: { id: ticket.id },
          data: { status: "WAITING_MATERIAL" },
        });
      }
    });
    return this.findById(identifier);
  }

  async confirm(identifier: string, input: TicketConfirmationInput): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true, customer_id: true, status: true },
    });
    if (!ticket) return null;
    if (ticket.status !== "CUSTOMER_CONFIRMATION") {
      throw new TicketRepositoryError(
        "ticket_not_awaiting_confirmation",
        409,
        "Ticket must be in CUSTOMER_CONFIRMATION before recording customer feedback.",
      );
    }
    if (!ticket.customer_id) {
      throw new TicketRepositoryError(
        "ticket_customer_required",
        409,
        "Ticket has no linked customer.",
      );
    }
    await prisma.$transaction(async (transaction) => {
      const [employee, communication] = await Promise.all([
        lookupEmployee(transaction, input.contactedByEmployeeId),
        input.communicationLogId
          ? transaction.communicationLog.findFirst({
              where: {
                id: input.communicationLogId,
                ticket_id: ticket.id,
                customer_id: ticket.customer_id,
              },
              select: { id: true },
            })
          : null,
      ]);
      if (input.communicationLogId && !communication) {
        throw new TicketRepositoryError(
          "communication_log_not_found",
          404,
          "The communication record is not linked to this ticket and customer.",
        );
      }
      const nextStatus = input.outcome === "CONFIRMED" ? "CLOSED" : "REOPENED";
      await transaction.customerConfirmation.create({
        data: {
          ticket_id: ticket.id,
          customer_id: ticket.customer_id,
          outcome: input.outcome,
          confirmed: input.outcome === "CONFIRMED",
          confirmed_at: new Date(),
          contacted_by_employee_id: employee?.id,
          communication_log_id: communication?.id,
          note: input.note,
        },
      });
      await transaction.ticketStatusHistory.create({
        data: {
          ticket_id: ticket.id,
          old_status: ticket.status,
          status: nextStatus,
          changed_by_employee_id: employee?.id,
          note: input.note ?? `Customer confirmation: ${input.outcome}.`,
        },
      });
      await transaction.ticket.update({
        where: { id: ticket.id },
        data: { status: nextStatus },
      });
    });
    return this.findById(identifier);
  }

  async linkChild(input: TicketHierarchyInput): Promise<TicketRecord | null> {
    let childId: string | null = null;
    await prisma.$transaction(
      async (transaction) => {
        const [master, child] = await Promise.all([
          transaction.ticket.findFirst({
            where: { ...identify(input.masterTicketId), deletedAt: null },
            select: { id: true, business_id: true, master_ticket_id: true },
          }),
          transaction.ticket.findFirst({
            where: { ...identify(input.childTicketId), deletedAt: null },
            select: { id: true, business_id: true, master_ticket_id: true },
          }),
        ]);
        if (!master || !child) return;
        if (master.id === child.id) {
          throw new TicketRepositoryError(
            "ticket_hierarchy_self_link",
            400,
            "A ticket cannot be its own child.",
          );
        }
        if (master.master_ticket_id) {
          throw new TicketRepositoryError(
            "ticket_hierarchy_invalid_depth",
            409,
            "A child ticket cannot become a master ticket.",
          );
        }
        if (child.master_ticket_id) {
          throw new TicketRepositoryError(
            "ticket_hierarchy_already_linked",
            409,
            "The child ticket is already linked to a master ticket.",
          );
        }
        const childCount = await transaction.ticket.count({
          where: { master_ticket_id: child.id, deletedAt: null },
        });
        if (childCount > 0) {
          throw new TicketRepositoryError(
            "ticket_hierarchy_invalid_depth",
            409,
            "A master ticket with children cannot become a child ticket.",
          );
        }
        const employee = await lookupEmployee(transaction, input.changedByEmployeeId);
        await transaction.ticket.update({
          where: { id: child.id },
          data: { master_ticket_id: master.id },
        });
        await transaction.auditLog.create({
          data: {
            actor: employee ? { connect: { id: employee.id } } : undefined,
            actor_name: employee?.full_name,
            action: AuditAction.UPDATE,
            module: "tickets",
            entity_type: "MASTER_CHILD_LINKED",
            entity_id: child.id,
            old_value: { masterTicketId: null },
            new_value: { masterTicketId: master.business_id },
          },
        });
        childId = child.id;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!childId) return null;
    const record = await prisma.ticket.findUnique({ where: { id: childId }, select: ticketSelect });
    return record ? view(record) : null;
  }

  async unlinkChild(input: TicketHierarchyInput): Promise<TicketRecord | null> {
    let childId: string | null = null;
    await prisma.$transaction(
      async (transaction) => {
        const master = await transaction.ticket.findFirst({
          where: { ...identify(input.masterTicketId), deletedAt: null },
          select: { id: true, business_id: true },
        });
        const child = await transaction.ticket.findFirst({
          where: { ...identify(input.childTicketId), deletedAt: null },
          select: { id: true, business_id: true, master_ticket_id: true },
        });
        if (!master || !child) return;
        if (child.master_ticket_id !== master.id) {
          throw new TicketRepositoryError(
            "ticket_hierarchy_link_not_found",
            409,
            "The child ticket is not linked to this master ticket.",
          );
        }
        const employee = await lookupEmployee(transaction, input.changedByEmployeeId);
        await transaction.ticket.update({
          where: { id: child.id },
          data: { master_ticket_id: null },
        });
        await transaction.auditLog.create({
          data: {
            actor: employee ? { connect: { id: employee.id } } : undefined,
            actor_name: employee?.full_name,
            action: AuditAction.UPDATE,
            module: "tickets",
            entity_type: "MASTER_CHILD_UNLINKED",
            entity_id: child.id,
            old_value: { masterTicketId: master.business_id },
            new_value: { masterTicketId: null },
          },
        });
        childId = child.id;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (!childId) return null;
    const record = await prisma.ticket.findUnique({ where: { id: childId }, select: ticketSelect });
    return record ? view(record) : null;
  }

  async softDelete(identifier: string): Promise<TicketRecord | null> {
    const ticket = await prisma.ticket.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!ticket) return null;
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { deletedAt: new Date() },
    });
    const record = await prisma.ticket.findUnique({
      where: { id: ticket.id },
      select: ticketSelect,
    });
    return record ? view(record) : null;
  }
}
