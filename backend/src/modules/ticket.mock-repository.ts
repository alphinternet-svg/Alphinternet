import { randomUUID } from "node:crypto";
import type { TicketStatus } from "@prisma/client";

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

const now = "2026-10-02T09:00:00.000Z";
const ticketTemplates: TicketRecord[] = [
  {
    id: "TKT-1001",
    customerId: "cust-1001",
    customer: "Demo Home Customer",
    customerType: "HOME",
    masterTicketId: null,
    childTicketIds: [],
    leadId: null,
    title: "No internet after rain",
    category: "Connectivity",
    issueType: "PHYSICAL",
    issue: "No internet after rain",
    status: "ASSIGNED",
    assignedTo: "EMP-1002",
    assignedEmployeeId: "EMP-1002",
    team: "Home Support L1",
    teamId: "TEAM-01",
    departmentId: "DEP-07",
    priority: "HIGH",
    sla: "24h",
    slaPolicyId: null,
    responseDueAt: null,
    resolutionDueAt: null,
    firstResponseAt: null,
    responseBreachedAt: null,
    resolutionBreachedAt: null,
    slaEscalatedAt: null,
    createdAt: "2026-06-01T09:00:00.000Z",
    updatedAt: "2026-06-01T09:00:00.000Z",
    area: null,
    diagnosis: null,
    remarks: null,
    customerRecord: null,
    lead: null,
    assignmentHistory: [],
    statusHistory: [],
    escalations: [],
    remarksHistory: [],
    communications: [],
    fieldJobs: [],
    materialRequests: [],
    confirmations: [],
  },
  {
    id: "TKT-1002",
    customerId: "cust-1002",
    customer: "Demo SME Customer",
    customerType: "SME",
    masterTicketId: null,
    childTicketIds: [],
    leadId: null,
    title: "SME VPN instability",
    category: "Network",
    issueType: "SME_LOGICAL",
    issue: "SME VPN instability",
    status: "ESCALATED",
    assignedTo: "EMP-1003",
    assignedEmployeeId: "EMP-1003",
    team: "NOC L2",
    teamId: "TEAM-03",
    departmentId: "DEP-08",
    priority: "CRITICAL",
    sla: "8h",
    slaPolicyId: null,
    responseDueAt: null,
    resolutionDueAt: null,
    firstResponseAt: null,
    responseBreachedAt: null,
    resolutionBreachedAt: null,
    slaEscalatedAt: null,
    createdAt: "2026-06-02T11:00:00.000Z",
    updatedAt: "2026-06-02T11:00:00.000Z",
    area: null,
    diagnosis: null,
    remarks: null,
    customerRecord: null,
    lead: null,
    assignmentHistory: [],
    statusHistory: [],
    escalations: [],
    remarksHistory: [],
    communications: [],
    fieldJobs: [],
    materialRequests: [],
    confirmations: [],
  },
];

function matchesIdentifier(actual: string | null, requested?: string): boolean {
  return requested === undefined || actual === requested;
}

function sortValue(ticket: TicketRecord, sortBy: TicketListQuery["sortBy"]): string {
  if (sortBy === "createdAt") return ticket.createdAt;
  if (sortBy === "updatedAt") return ticket.updatedAt;
  return ticket[sortBy] ?? "";
}

function requireTicket(records: TicketRecord[], identifier: string): TicketRecord {
  const ticket = records.find((entry) => entry.id === identifier);
  if (!ticket) throw new TicketRepositoryError("ticket_not_found", 404, "Ticket was not found.");
  return ticket;
}

function mapMockFieldJob(ticket: TicketRecord, job: Record<string, unknown>): FieldJobRecord {
  const id = String(job.id ?? "");
  const businessId = String(job.businessId ?? id);
  const jobRequests = ticket.materialRequests
    .filter((request) => request.fieldJobId === id || request.fieldJobId === businessId)
    .map((request) => ({
      id: String(request.id ?? ""),
      businessId: String(request.businessId ?? request.id ?? ""),
      status: String(request.status ?? "REQUESTED"),
      quantity: Number(request.quantity ?? 0),
      item: String(request.item ?? request.inventoryItemId ?? ""),
    }));
  const visits = Array.isArray(job.visits) ? job.visits : [];
  return {
    id,
    businessId,
    ticketId: ticket.id,
    ticketBusinessId: ticket.id,
    ticketStatus: ticket.status,
    customerId: ticket.customerId,
    customerName: ticket.customer,
    issue: ticket.issue,
    priority: ticket.priority,
    area: typeof job.area === "string" ? job.area : ticket.area,
    popId: typeof job.popId === "string" ? job.popId : null,
    popName: typeof job.pop === "string" ? job.pop : null,
    engineerId: typeof job.engineerId === "string" ? job.engineerId : null,
    engineerName: typeof job.engineer === "string" ? job.engineer : null,
    technicianId: typeof job.technicianId === "string" ? job.technicianId : null,
    technicianName: typeof job.technician === "string" ? job.technician : null,
    scheduledAt: typeof job.scheduledAt === "string" ? job.scheduledAt : null,
    status: String(job.status ?? "PENDING"),
    notes: typeof job.notes === "string" ? job.notes : null,
    work: typeof job.work === "string" ? job.work : null,
    materialRequests: jobRequests,
    history: Array.isArray(job.history) ? (job.history as Array<Record<string, unknown>>) : [],
    visits: visits.map((visit) => {
      const entry = visit as Record<string, unknown>;
      return {
        id: String(entry.id ?? ""),
        startedAt: typeof entry.startedAt === "string" ? entry.startedAt : null,
        completedAt: typeof entry.completedAt === "string" ? entry.completedAt : null,
        outcome: typeof entry.outcome === "string" ? entry.outcome : null,
        notes: typeof entry.notes === "string" ? entry.notes : null,
      };
    }),
  };
}

export class MockTicketRepository implements TicketRepository {
  private readonly tickets: TicketRecord[];

  constructor() {
    this.tickets = structuredClone(ticketTemplates);
  }

  async list(query: TicketListQuery): Promise<{ data: TicketRecord[]; total: number }> {
    const search = query.search?.toLowerCase();
    const records = this.tickets
      .filter(
        (ticket) =>
          !query.businessId || ticket.id.toLowerCase().includes(query.businessId.toLowerCase()),
      )
      .filter((ticket) => matchesIdentifier(ticket.customerId, query.customerId))
      .filter((ticket) => !query.customerType || ticket.customerType === query.customerType)
      .filter((ticket) => !query.status || ticket.status === query.status)
      .filter((ticket) => !query.priority || ticket.priority === query.priority)
      .filter(
        (ticket) =>
          !query.category || ticket.category.toLowerCase() === query.category.toLowerCase(),
      )
      .filter(
        (ticket) =>
          !query.issueType || ticket.issueType.toLowerCase() === query.issueType.toLowerCase(),
      )
      .filter(
        (ticket) =>
          query.assigned === undefined ||
          Boolean(
            ticket.assignedEmployeeId ||
            ticket.teamId ||
            ticket.assignmentHistory.some(
              (assignment) =>
                !assignment.unassignedAt &&
                (assignment.employeeId ||
                  assignment.teamId ||
                  assignment.departmentId ||
                  assignment.popId),
            ),
          ) === query.assigned,
      )
      .filter((ticket) => matchesIdentifier(ticket.assignedEmployeeId, query.assignedEmployeeId))
      .filter((ticket) => matchesIdentifier(ticket.teamId, query.teamId))
      .filter((ticket) => matchesIdentifier(ticket.departmentId, query.departmentId))
      .filter(
        (ticket) =>
          !query.popId || ticket.assignmentHistory.some((entry) => entry.popId === query.popId),
      )
      .filter((ticket) => !query.classification || ticket.issueType.includes(query.classification))
      .filter((ticket) => !query.dateFrom || new Date(ticket.createdAt) >= query.dateFrom)
      .filter((ticket) => !query.dateTo || new Date(ticket.createdAt) <= query.dateTo)
      .filter((ticket) => {
        if (!search) return true;
        return [
          ticket.id,
          ticket.customer,
          ticket.title,
          ticket.category,
          ticket.issueType,
          ticket.issue,
          ticket.assignedTo ?? "",
          ticket.team ?? "",
        ].some((value) => value.toLowerCase().includes(search));
      })
      .sort(
        (left, right) =>
          sortValue(left, query.sortBy).localeCompare(sortValue(right, query.sortBy)) *
          (query.sortOrder === "asc" ? 1 : -1),
      );
    const offset = (query.page - 1) * query.limit;
    return { data: records.slice(offset, offset + query.limit), total: records.length };
  }

  async findById(identifier: string): Promise<TicketRecord | null> {
    return this.tickets.find((ticket) => ticket.id === identifier) ?? null;
  }

  async create(input: TicketInput): Promise<TicketRecord> {
    const id = input.businessId ?? `TKT-${randomUUID().toUpperCase()}`;
    if (this.tickets.some((ticket) => ticket.id === id)) {
      throw new TicketRepositoryError(
        "duplicate_ticket_id",
        409,
        "Ticket business ID already exists.",
      );
    }
    const status = input.status ?? "NEW";
    const createdAt = new Date().toISOString();
    const record: TicketRecord = {
      id,
      customerId: input.customerId,
      customer: input.customerId,
      customerType: input.customerType ?? null,
      masterTicketId: null,
      childTicketIds: [],
      leadId: input.leadId ?? null,
      title: input.title ?? input.issue,
      category: input.category ?? "OTHER",
      issueType: input.issueType,
      issue: input.issue,
      status,
      assignedTo: input.assignedEmployeeId ?? null,
      assignedEmployeeId: input.assignedEmployeeId ?? null,
      team: input.teamId ?? null,
      teamId: input.teamId ?? null,
      departmentId: input.departmentId ?? null,
      priority: input.priority,
      sla: input.sla ?? null,
      slaPolicyId: null,
      responseDueAt: null,
      resolutionDueAt: null,
      firstResponseAt: null,
      responseBreachedAt: null,
      resolutionBreachedAt: null,
      slaEscalatedAt: null,
      createdAt,
      updatedAt: createdAt,
      area: input.area ?? null,
      diagnosis: null,
      remarks: null,
      customerRecord: null,
      lead: input.leadId
        ? { id: input.leadId, businessId: input.leadId, name: input.leadId }
        : null,
      assignmentHistory: [],
      statusHistory: [
        {
          oldStatus: null,
          status,
          changedByEmployeeId: input.changedByEmployeeId ?? null,
          changedAt: createdAt,
          note: "Ticket created.",
        },
      ],
      escalations: [],
      remarksHistory: [],
      communications: [],
      fieldJobs: [],
      materialRequests: [],
      confirmations: [],
    };
    this.tickets.unshift(record);
    if (input.assignedEmployeeId || input.teamId || input.departmentId) {
      await this.assign(id, {
        employeeId: input.assignedEmployeeId,
        teamId: input.teamId,
        departmentId: input.departmentId,
        assignedByEmployeeId: input.changedByEmployeeId,
        reason: "Initial ticket assignment.",
      });
    }
    return record;
  }

  async update(identifier: string, input: TicketUpdateInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    if (input.category !== undefined) ticket.category = input.category;
    if (input.issueType !== undefined) ticket.issueType = input.issueType;
    if (input.issue !== undefined) {
      ticket.issue = input.issue;
      ticket.title = input.issue;
    }
    if (input.priority !== undefined) ticket.priority = input.priority;
    if (input.area !== undefined) ticket.area = input.area;
    if (input.diagnosis !== undefined) ticket.diagnosis = input.diagnosis;
    if (input.sla !== undefined) ticket.sla = input.sla;
    ticket.updatedAt = new Date().toISOString();
    return ticket;
  }

  async assign(identifier: string, input: TicketAssignmentInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    if (ticket.status === "CLOSED" || ticket.status === "CANCELLED") {
      throw new TicketRepositoryError(
        "terminal_ticket_assignment",
        409,
        "Closed or cancelled tickets cannot be assigned.",
      );
    }
    const at = new Date().toISOString();
    ticket.assignmentHistory.unshift({
      id: randomUUID(),
      employeeId: input.employeeId ?? null,
      teamId: input.teamId ?? null,
      departmentId: input.departmentId ?? null,
      popId: input.popId ?? null,
      assignedByEmployeeId: input.assignedByEmployeeId ?? null,
      assignedAt: at,
      unassignedAt: null,
      reason: input.reason ?? null,
      status: "ACTIVE",
    });
    ticket.assignedEmployeeId = input.employeeId ?? null;
    ticket.assignedTo = input.employeeId ?? null;
    ticket.teamId = input.teamId ?? null;
    ticket.team = input.teamId ?? null;
    ticket.departmentId = input.departmentId ?? null;
    if (ticket.status === "NEW" || ticket.status === "OPEN") {
      ticket.statusHistory.unshift({
        oldStatus: ticket.status,
        status: "ASSIGNED",
        changedByEmployeeId: input.assignedByEmployeeId ?? null,
        changedAt: at,
        note: input.reason ?? "Ticket assigned.",
      });
      ticket.status = "ASSIGNED";
    }
    ticket.updatedAt = at;
    return ticket;
  }

  async changeStatus(identifier: string, input: TicketStatusInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    if (ticket.status === "WAITING_MATERIAL" && input.status === "IN_PROGRESS") {
      const linked = ticket.materialRequests.length > 0;
      const unresolved = ticket.materialRequests.some((mr) =>
        ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(String(mr.status)),
      );
      if (!linked || unresolved) {
        throw new TicketRepositoryError(
          "material_not_resolved",
          409,
          "Resolve linked material requests before work resumes.",
        );
      }
    }
    if (input.status === "RESOLVED") {
      const unresolved = ticket.materialRequests.some((mr) =>
        ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(String(mr.status)),
      );
      if (unresolved) {
        throw new TicketRepositoryError(
          "unresolved_material_requests",
          409,
          "Cannot resolve ticket with unresolved material requests.",
        );
      }
    }
    const at = new Date().toISOString();
    ticket.statusHistory.unshift({
      oldStatus: ticket.status,
      status: input.status,
      changedByEmployeeId: input.changedByEmployeeId ?? null,
      changedAt: at,
      note: input.note ?? null,
    });
    ticket.status = input.status;
    if (input.status === "IN_PROGRESS") {
      for (const fieldJob of ticket.fieldJobs) {
        const job = fieldJob as Record<string, unknown>;
        if (job.status === "WAITING_MATERIAL") {
          job.status = "IN_PROGRESS";
          const visits = Array.isArray(job.visits)
            ? (job.visits as Array<Record<string, unknown>>)
            : [];
          visits.unshift({
            id: randomUUID(),
            startedAt: at,
            completedAt: null,
            outcome: null,
            notes: input.note ?? "Work resumed after material requests were resolved.",
          });
          job.visits = visits;
        }
      }
    }
    ticket.updatedAt = at;
    return ticket;
  }

  async escalate(identifier: string, input: TicketEscalationInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    const at = new Date().toISOString();
    ticket.escalations.unshift({
      id: randomUUID(),
      level: input.level,
      fromTeamId: ticket.teamId,
      toTeamId: input.toTeamId ?? null,
      fromEmployeeId: input.fromEmployeeId ?? null,
      toEmployeeId: input.toEmployeeId ?? null,
      reason: input.reason,
      createdAt: at,
      resolvedAt: null,
    });
    ticket.statusHistory.unshift({
      oldStatus: ticket.status,
      status: "ESCALATED",
      changedByEmployeeId: input.fromEmployeeId ?? null,
      changedAt: at,
      note: input.reason,
    });
    ticket.status = "ESCALATED";
    ticket.teamId = input.toTeamId ?? ticket.teamId;
    ticket.team = ticket.teamId;
    ticket.assignedEmployeeId = input.toEmployeeId ?? null;
    ticket.assignedTo = ticket.assignedEmployeeId;
    return ticket;
  }

  async addRemark(identifier: string, input: TicketRemarkInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    const remark = {
      id: randomUUID(),
      body: input.body,
      createdByEmployeeId: input.createdByEmployeeId ?? null,
      createdAt: new Date().toISOString(),
    };
    ticket.remarksHistory.unshift(remark);
    ticket.remarks = input.body;
    return ticket;
  }

  async addMessage(
    identifier: string,
    input: TicketMessageInput,
  ): Promise<TicketMessageRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    const message: TicketMessageRecord = {
      id: randomUUID(),
      ticketId: ticket.id,
      body: input.body,
      customerVisible: input.customerVisible,
      sender: input.employeeId,
      createdAt: new Date().toISOString(),
    };
    ticket.communications.unshift(message);
    ticket.updatedAt = message.createdAt;
    return message;
  }

  async createFieldJob(
    identifier: string,
    input: TicketFieldJobInput,
    actorId?: string,
    _manageAll = false,
  ): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    ticket.fieldJobs.unshift({
      id: randomUUID(),
      businessId: `JOB-${randomUUID()}`,
      status: "ASSIGNED",
      popId: input.popId ?? null,
      engineerId: input.engineerId ?? null,
      technicianId: input.technicianId ?? null,
      scheduledAt: input.scheduledAt?.toISOString() ?? null,
      notes: input.notes ?? null,
      visits: [],
    });
    if (ticket.status === "NEW") {
      ticket.statusHistory.unshift({
        oldStatus: ticket.status,
        status: "ASSIGNED",
        changedByEmployeeId: actorId ?? null,
        changedAt: new Date().toISOString(),
        note: "Field job created.",
      });
      ticket.status = "ASSIGNED";
    }
    return ticket;
  }

  async listFieldJobs(
    query: FieldJobListQuery,
  ): Promise<{ data: FieldJobRecord[]; total: number }> {
    let jobs = this.tickets.flatMap((ticket) =>
      ticket.fieldJobs.map((job) => mapMockFieldJob(ticket, job)),
    );
    if (query.status) jobs = jobs.filter((job) => job.status === query.status);
    if (query.ticketId)
      jobs = jobs.filter(
        (job) => job.ticketId === query.ticketId || job.ticketBusinessId === query.ticketId,
      );
    if (query.popId) jobs = jobs.filter((job) => job.popId === query.popId);
    if (query.search) {
      const search = query.search.toLowerCase();
      jobs = jobs.filter((job) =>
        [job.businessId, job.ticketBusinessId, job.customerName, job.popName, job.issue].some(
          (value) => value?.toLowerCase().includes(search),
        ),
      );
    }
    if (!query.manageAll && query.actorId) {
      jobs = jobs.filter(
        (job) => job.engineerId === query.actorId || job.technicianId === query.actorId,
      );
    }
    const offset = (query.page - 1) * query.limit;
    return { data: jobs.slice(offset, offset + query.limit), total: jobs.length };
  }

  async getFieldJobOptions(): Promise<import("./ticket.types.js").FieldJobOptions> {
    const jobs = this.tickets.flatMap((ticket) =>
      ticket.fieldJobs.map((job) => mapMockFieldJob(ticket, job)),
    );
    return {
      pops: [
        ...new Map(
          jobs
            .filter((job) => job.popId)
            .map((job) => [
              job.popId!,
              {
                id: job.popId!,
                businessId: job.popId!,
                name: job.popName ?? job.popId!,
                area: job.area,
              },
            ]),
        ).values(),
      ],
      employees: [
        ...new Map(
          jobs
            .filter((job) => job.engineerId)
            .map((job) => [
              job.engineerId!,
              {
                businessId: job.engineerId!,
                fullName: job.engineerName ?? job.engineerId!,
              },
            ]),
        ).values(),
      ],
      technicians: [
        ...new Map(
          jobs
            .filter((job) => job.technicianId)
            .map((job) => [
              job.technicianId!,
              {
                id: job.technicianId!,
                name: job.technicianName ?? job.technicianId!,
                employeeBusinessId: job.technicianId,
              },
            ]),
        ).values(),
      ],
    };
  }

  async getFieldJob(
    identifier: string,
    actorId?: string,
    manageAll = false,
  ): Promise<FieldJobRecord | null> {
    for (const ticket of this.tickets) {
      const job = ticket.fieldJobs.find(
        (entry) => entry.id === identifier || entry.businessId === identifier,
      );
      if (!job) continue;
      const view = mapMockFieldJob(ticket, job);
      if (actorId && !manageAll && view.engineerId !== actorId && view.technicianId !== actorId) {
        throw new TicketRepositoryError(
          "field_job_scope_forbidden",
          403,
          "You do not have access to this POP field job.",
        );
      }
      return view;
    }
    return null;
  }

  async updateFieldJob(
    identifier: string,
    input: FieldJobActionInput,
    _actorId: string,
    _manageAll = false,
  ): Promise<FieldJobRecord | null> {
    for (const ticket of this.tickets) {
      const job = ticket.fieldJobs.find(
        (entry) => entry.id === identifier || entry.businessId === identifier,
      );
      if (!job) continue;
      const record = job as Record<string, unknown>;
      const status = String(record.status ?? "PENDING");
      if (["COMPLETED", "CANCELLED"].includes(status) && input.action !== "review") {
        throw new TicketRepositoryError(
          "terminal_field_job",
          409,
          "Completed or cancelled field jobs cannot be changed.",
        );
      }
      const history = Array.isArray(record.history)
        ? (record.history as Array<Record<string, unknown>>)
        : [];
      const at = new Date().toISOString();
      switch (input.action) {
        case "assign":
          record.popId = input.popId ?? record.popId ?? null;
          record.engineerId = input.engineerId ?? null;
          record.technicianId = input.technicianId ?? null;
          record.status = "ASSIGNED";
          break;
        case "schedule":
          record.scheduledAt = input.scheduledAt.toISOString();
          record.status = "SCHEDULED";
          break;
        case "dispatch":
          if (!["ASSIGNED", "SCHEDULED"].includes(status))
            throw new TicketRepositoryError("invalid_field_job_transition", 409);
          break;
        case "start":
          if (!["ASSIGNED", "SCHEDULED"].includes(status))
            throw new TicketRepositoryError("invalid_field_job_transition", 409);
          record.status = "IN_PROGRESS";
          (record.visits as Array<Record<string, unknown>>).unshift({
            id: randomUUID(),
            startedAt: at,
            completedAt: null,
            outcome: null,
            notes: input.notes ?? null,
          });
          break;
        case "resume": {
          if (status !== "WAITING_MATERIAL")
            throw new TicketRepositoryError("invalid_field_job_transition", 409);
          const linked = ticket.materialRequests.filter(
            (request) =>
              request.fieldJobId === record.id || request.fieldJobId === record.businessId,
          );
          if (
            !linked.length ||
            linked.some((request) =>
              ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(
                String(request.status),
              ),
            )
          ) {
            throw new TicketRepositoryError("material_not_resolved", 409);
          }
          record.status = "IN_PROGRESS";
          ticket.status = "IN_PROGRESS";
          ticket.statusHistory.unshift({
            oldStatus: "WAITING_MATERIAL",
            status: "IN_PROGRESS",
            changedByEmployeeId: _actorId,
            changedAt: at,
            note: input.notes ?? "Work resumed after material requests were resolved.",
          });
          (record.visits as Array<Record<string, unknown>>).unshift({
            id: randomUUID(),
            startedAt: at,
            completedAt: null,
            outcome: null,
            notes: input.notes ?? null,
          });
          break;
        }
        case "work-log":
          if (status !== "IN_PROGRESS")
            throw new TicketRepositoryError("invalid_field_job_transition", 409);
          record.work = [String(record.work ?? ""), input.work].filter(Boolean).join("\n");
          (record.visits as Array<Record<string, unknown>>).unshift({
            id: randomUUID(),
            startedAt: at,
            completedAt: at,
            outcome: input.outcome ?? null,
            notes: input.notes ?? input.work,
          });
          break;
        case "complete":
          if (status !== "IN_PROGRESS")
            throw new TicketRepositoryError("invalid_field_job_transition", 409);
          if (
            ticket.materialRequests.some((request) =>
              ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "ISSUED", "RESERVED"].includes(
                String(request.status),
              ),
            )
          ) {
            throw new TicketRepositoryError("unresolved_material_requests", 409);
          }
          record.work = [String(record.work ?? ""), input.work].filter(Boolean).join("\n");
          record.status = "COMPLETED";
          (record.visits as Array<Record<string, unknown>>).unshift({
            id: randomUUID(),
            startedAt: at,
            completedAt: at,
            outcome: input.outcome,
            notes: input.notes ?? input.work,
          });
          break;
        case "cancel":
          record.status = "CANCELLED";
          record.notes = [String(record.notes ?? ""), input.reason].filter(Boolean).join("\n");
          break;
        case "review":
          if (status !== "COMPLETED")
            throw new TicketRepositoryError("field_job_not_reviewable", 409);
          if (
            ticket.materialRequests.some(
              (request) =>
                request.fieldJobId === record.id &&
                ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "ISSUED", "RESERVED"].includes(
                  String(request.status),
                ),
            )
          )
            throw new TicketRepositoryError("unresolved_material_requests", 409);
          if (input.decision === "REJECT") {
            record.status = "IN_PROGRESS";
            ticket.status = "IN_PROGRESS";
          } else {
            record.supportAccepted = true;
            ticket.status = "CUSTOMER_CONFIRMATION";
          }
          break;
      }
      history.unshift({
        action: input.action,
        at,
        actorId: _actorId,
        reason: "reason" in input ? input.reason : null,
      });
      record.history = history;
      record.updatedAt = at;
      return mapMockFieldJob(ticket, job);
    }
    return null;
  }

  async createMaterialRequest(
    identifier: string,
    input: TicketMaterialRequestInput,
    actorId?: string,
    manageAll = false,
  ): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    if (!actorId) {
      throw new TicketRepositoryError(
        "actor_required",
        401,
        "An authenticated employee is required to request materials.",
      );
    }
    const requester = input.requestedByEmployeeId ?? actorId;
    if (!manageAll && requester !== actorId) {
      throw new TicketRepositoryError(
        "material_request_actor_mismatch",
        403,
        "A material request must be attributed to the authenticated employee.",
      );
    }
    const fieldJob = input.fieldJobId
      ? ticket.fieldJobs.find((job) => job.id === input.fieldJobId || job.businessId === input.fieldJobId)
      : ticket.fieldJobs[0];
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
      fieldJob.engineerId !== actorId &&
      fieldJob.technicianId !== actorId
    ) {
      throw new TicketRepositoryError(
        "field_job_technician_forbidden",
        403,
        "The selected field job is not assigned to the requesting technician.",
      );
    }
    ticket.materialRequests.unshift({
      id: randomUUID(),
      businessId: `MR-${randomUUID()}`,
      inventoryItemId: input.inventoryItemId,
      quantity: input.quantity,
      requestedByEmployeeId: requester,
      fieldJobId: fieldJob ? String(fieldJob.id) : null,
      stockLocationId: input.stockLocationId ?? null,
      status: "REQUESTED",
      createdAt: new Date().toISOString(),
    });
    if (fieldJob) fieldJob.status = "WAITING_MATERIAL";
    ticket.statusHistory.unshift({
      oldStatus: ticket.status,
      status: "WAITING_MATERIAL",
      changedByEmployeeId: actorId,
      changedAt: new Date().toISOString(),
      note: "Material request created.",
    });
    ticket.status = "WAITING_MATERIAL";
    return ticket;
  }

  async confirm(identifier: string, input: TicketConfirmationInput): Promise<TicketRecord | null> {
    const ticket = this.tickets.find((entry) => entry.id === identifier);
    if (!ticket) return null;
    if (ticket.status !== "CUSTOMER_CONFIRMATION") {
      throw new TicketRepositoryError("ticket_not_awaiting_confirmation", 409);
    }
    const status: TicketStatus = input.outcome === "CONFIRMED" ? "CLOSED" : "REOPENED";
    const at = new Date().toISOString();
    ticket.confirmations.unshift({
      id: randomUUID(),
      outcome: input.outcome,
      contactedByEmployeeId: input.contactedByEmployeeId ?? null,
      communicationLogId: input.communicationLogId ?? null,
      confirmed: input.outcome === "CONFIRMED",
      contactedAt: at,
      note: input.note ?? null,
    });
    ticket.statusHistory.unshift({
      oldStatus: ticket.status,
      status,
      changedByEmployeeId: input.contactedByEmployeeId ?? null,
      changedAt: at,
      note: input.note ?? null,
    });
    ticket.status = status;
    return ticket;
  }

  async linkChild(input: TicketHierarchyInput): Promise<TicketRecord | null> {
    const master = requireTicket(this.tickets, input.masterTicketId);
    const child = requireTicket(this.tickets, input.childTicketId);
    if (master.id === child.id) {
      throw new TicketRepositoryError(
        "ticket_hierarchy_self_link",
        400,
        "A ticket cannot be its own child.",
      );
    }
    if (master.masterTicketId || child.masterTicketId || child.childTicketIds.length > 0) {
      throw new TicketRepositoryError(
        "ticket_hierarchy_invalid_depth",
        409,
        "Ticket relationships are limited to one master level.",
      );
    }
    if (master.childTicketIds.includes(child.id)) {
      throw new TicketRepositoryError(
        "ticket_hierarchy_duplicate",
        409,
        "Ticket is already linked.",
      );
    }
    child.masterTicketId = master.id;
    master.childTicketIds.push(child.id);
    return child;
  }

  async unlinkChild(input: TicketHierarchyInput): Promise<TicketRecord | null> {
    const master = requireTicket(this.tickets, input.masterTicketId);
    const child = requireTicket(this.tickets, input.childTicketId);
    if (child.masterTicketId !== master.id) {
      throw new TicketRepositoryError(
        "ticket_hierarchy_link_not_found",
        409,
        "The child ticket is not linked to this master ticket.",
      );
    }
    child.masterTicketId = null;
    master.childTicketIds = master.childTicketIds.filter((ticketId) => ticketId !== child.id);
    return child;
  }

  async softDelete(identifier: string): Promise<TicketRecord | null> {
    const index = this.tickets.findIndex((ticket) => ticket.id === identifier);
    if (index < 0) return null;
    const [deleted] = this.tickets.splice(index, 1);
    return deleted ?? null;
  }
}
