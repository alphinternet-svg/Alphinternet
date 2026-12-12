import type { TicketStatus } from "@prisma/client";

import { TicketRepositoryError, type TicketRepository } from "./ticket.types.js";
import type {
  FieldJobActionInput,
  FieldJobListQuery,
  FieldJobOptions,
  TicketAssignmentInput,
  TicketConfirmationInput,
  TicketEscalationInput,
  TicketFieldJobInput,
  TicketHierarchyInput,
  TicketInput,
  TicketListQuery,
  TicketMessageInput,
  TicketMaterialRequestInput,
  TicketRemarkInput,
  TicketStatusInput,
  TicketUpdateInput,
} from "./ticket.types.js";

const transitions: Record<TicketStatus, readonly TicketStatus[]> = {
  NEW: ["OPEN", "DIAGNOSING", "ASSIGNED", "CANCELLED"],
  OPEN: ["DIAGNOSING", "ASSIGNED", "ON_HOLD", "CANCELLED"],
  DIAGNOSING: ["ASSIGNED", "IN_PROGRESS", "WAITING_MATERIAL", "ESCALATED", "ON_HOLD", "CANCELLED"],
  ASSIGNED: ["DIAGNOSING", "IN_PROGRESS", "WAITING_MATERIAL", "ESCALATED", "ON_HOLD", "CANCELLED"],
  IN_PROGRESS: ["RESOLVED", "WAITING_MATERIAL", "ESCALATED", "ON_HOLD", "CANCELLED"],
  WAITING_MATERIAL: ["IN_PROGRESS", "CANCELLED"],
  RESOLVED: ["CUSTOMER_CONFIRMATION", "IN_PROGRESS"],
  CUSTOMER_CONFIRMATION: [],
  CLOSED: ["REOPENED"],
  REOPENED: ["DIAGNOSING", "ASSIGNED", "IN_PROGRESS", "WAITING_MATERIAL", "CANCELLED"],
  ESCALATED: [
    "DIAGNOSING",
    "ASSIGNED",
    "IN_PROGRESS",
    "WAITING_MATERIAL",
    "RESOLVED",
    "ON_HOLD",
    "CANCELLED",
  ],
  ON_HOLD: ["OPEN", "DIAGNOSING", "ASSIGNED", "IN_PROGRESS", "CANCELLED"],
  CANCELLED: [],
};

const physicalIssueTypes = new Set([
  "ROUTER_ISSUE",
  "ONU_ISSUE",
  "OLT_ISSUE",
  "PHYSICAL_LINE",
  "CABLE_DAMAGE",
  "POWER_ISSUE",
]);

export function isPhysicalTicket(issueType: string): boolean {
  return issueType.toUpperCase().includes("PHYSICAL") || physicalIssueTypes.has(issueType);
}

export class TicketServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "TicketServiceError";
  }
}

function mapRepositoryError(error: unknown): never {
  if (error instanceof TicketRepositoryError) {
    throw new TicketServiceError(error.code, error.message, error.statusCode);
  }
  if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
    throw new TicketServiceError(
      "duplicate_ticket_id",
      "A ticket with this business ID already exists.",
      409,
    );
  }
  throw error;
}

export class TicketService {
  constructor(private readonly repository: TicketRepository) {}

  list(query: TicketListQuery) {
    return this.repository.list(query);
  }

  async get(identifier: string) {
    const ticket = await this.repository.findById(identifier);
    if (!ticket) {
      throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
    }
    return ticket;
  }

  async create(input: TicketInput) {
    try {
      if (!input.customerId) {
        throw new TicketServiceError("customer_required", "A customer is required.", 400);
      }
      return await this.repository.create(input);
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async update(identifier: string, input: TicketUpdateInput) {
    try {
      const ticket = await this.repository.update(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async assign(identifier: string, input: TicketAssignmentInput) {
    if (!input.employeeId && !input.teamId && !input.departmentId && !input.popId) {
      throw new TicketServiceError(
        "assignment_target_required",
        "An employee, team, department, or POP is required.",
        400,
      );
    }
    const current = await this.get(identifier);
    if (current.status === "CLOSED" || current.status === "CANCELLED") {
      throw new TicketServiceError(
        "terminal_ticket_assignment",
        "Closed or cancelled tickets cannot be assigned.",
        409,
      );
    }
    try {
      const ticket = await this.repository.assign(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async changeStatus(identifier: string, input: TicketStatusInput) {
    const current = await this.get(identifier);
    if (current.status !== input.status && !transitions[current.status].includes(input.status)) {
      throw new TicketServiceError(
        "invalid_ticket_status_transition",
        `A ticket cannot move from ${current.status} to ${input.status}.`,
        409,
      );
    }
    if (current.status === "CLOSED" && input.status === "REOPENED" && !input.note?.trim()) {
      throw new TicketServiceError(
        "reopen_reason_required",
        "A reason is required to reopen a closed ticket.",
        400,
      );
    }
    try {
      const ticket = await this.repository.changeStatus(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async escalate(identifier: string, input: TicketEscalationInput) {
    const current = await this.get(identifier);
    if (!transitions[current.status].includes("ESCALATED")) {
      throw new TicketServiceError(
        "invalid_escalation_status",
        `A ticket in ${current.status} cannot be escalated.`,
        409,
      );
    }
    const physical = isPhysicalTicket(current.issueType);
    const validLevel = physical
      ? input.level === "POP_ENGINEER" || input.level === "TECHNICIAN"
      : input.level === "NOC_L2" || input.level === "CORE_L3";
    if (!validLevel) {
      throw new TicketServiceError(
        "invalid_escalation_stage",
        physical
          ? "Physical tickets must be escalated to a POP engineer or technician."
          : "Logical tickets must be escalated to NOC L2 or Core L3.",
        400,
      );
    }
    try {
      const ticket = await this.repository.escalate(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async addRemark(identifier: string, input: TicketRemarkInput) {
    try {
      const ticket = await this.repository.addRemark(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async addMessage(identifier: string, input: TicketMessageInput) {
    try {
      const message = await this.repository.addMessage(identifier, input);
      if (!message) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return message;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async createFieldJob(
    identifier: string,
    input: TicketFieldJobInput,
    actorId: string,
    manageAll = false,
  ) {
    const current = await this.get(identifier);
    if (["RESOLVED", "CUSTOMER_CONFIRMATION", "CLOSED", "CANCELLED"].includes(current.status)) {
      throw new TicketServiceError(
        "inactive_ticket_field_job",
        "A field job cannot be created for a resolved, closed, or cancelled ticket.",
        409,
      );
    }
    if (!isPhysicalTicket(current.issueType)) {
      throw new TicketServiceError(
        "field_job_requires_physical_ticket",
        "A field job can only be linked to a physical ticket.",
        400,
      );
    }
    try {
      const ticket = await this.repository.createFieldJob(identifier, input, actorId, manageAll);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async listFieldJobs(query: FieldJobListQuery) {
    try {
      return await this.repository.listFieldJobs(query);
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async getFieldJob(identifier: string, actorId?: string, manageAll = false) {
    try {
      const job = await this.repository.getFieldJob(identifier, actorId, manageAll);
      if (!job) {
        throw new TicketServiceError("field_job_not_found", "Field job was not found.", 404);
      }
      return job;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async getFieldJobOptions(actorId: string, manageAll = false): Promise<FieldJobOptions> {
    try {
      return await this.repository.getFieldJobOptions(actorId, manageAll);
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async updateFieldJob(
    identifier: string,
    input: FieldJobActionInput,
    actorId: string,
    manageAll = false,
  ) {
    try {
      const job = await this.repository.updateFieldJob(identifier, input, actorId, manageAll);
      if (!job) {
        throw new TicketServiceError("field_job_not_found", "Field job was not found.", 404);
      }
      return job;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async createMaterialRequest(
    identifier: string,
    input: TicketMaterialRequestInput,
    actorId?: string,
    manageAll = false,
  ) {
    if (!actorId) {
      throw new TicketServiceError(
        "actor_required",
        "An authenticated employee is required to request materials.",
        401,
      );
    }
    const current = await this.get(identifier);
    if (
      current.status !== "WAITING_MATERIAL" &&
      !transitions[current.status].includes("WAITING_MATERIAL")
    ) {
      throw new TicketServiceError(
        "invalid_material_request_status",
        `A material request cannot be created for a ticket in ${current.status}.`,
        409,
      );
    }
    try {
      const ticket = await this.repository.createMaterialRequest(
        identifier,
        input,
        actorId,
        manageAll,
      );
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async confirm(identifier: string, input: TicketConfirmationInput) {
    try {
      const ticket = await this.repository.confirm(identifier, input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async linkChild(input: TicketHierarchyInput) {
    const master = await this.get(input.masterTicketId);
    const child = await this.get(input.childTicketId);
    if (master.id === child.id) {
      throw new TicketServiceError(
        "ticket_hierarchy_self_link",
        "A ticket cannot be its own child.",
        400,
      );
    }
    if (!isPhysicalTicket(master.issueType)) {
      throw new TicketServiceError(
        "ticket_hierarchy_requires_physical_master",
        "A master outage ticket must be a physical ticket.",
        400,
      );
    }
    if (master.masterTicketId || child.masterTicketId || child.childTicketIds.length > 0) {
      throw new TicketServiceError(
        "ticket_hierarchy_invalid_depth",
        "Ticket relationships are limited to one master level.",
        409,
      );
    }
    try {
      const ticket = await this.repository.linkChild(input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async unlinkChild(input: TicketHierarchyInput) {
    const [master, child] = await Promise.all([
      this.get(input.masterTicketId),
      this.get(input.childTicketId),
    ]);
    if (child.masterTicketId !== master.id) {
      throw new TicketServiceError(
        "ticket_hierarchy_link_not_found",
        "The child ticket is not linked to this master ticket.",
        409,
      );
    }
    try {
      const ticket = await this.repository.unlinkChild(input);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }

  async softDelete(identifier: string) {
    try {
      const ticket = await this.repository.softDelete(identifier);
      if (!ticket) throw new TicketServiceError("ticket_not_found", "Ticket was not found.", 404);
      return ticket;
    } catch (error) {
      if (error instanceof TicketServiceError) throw error;
      mapRepositoryError(error);
    }
  }
}
