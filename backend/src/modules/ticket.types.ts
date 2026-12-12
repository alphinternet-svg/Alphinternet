import type { CustomerType, SupportStage, TicketStatus } from "@prisma/client";

export type TicketIssueType =
  | "HOME_SUPPORT"
  | "SME_LOGICAL"
  | "PHYSICAL"
  | "BILLING"
  | "LOGICAL"
  | "INTERNET_DOWN"
  | "SLOW_SPEED"
  | "HIGH_LATENCY"
  | "PACKET_LOSS"
  | "ROUTER_ISSUE"
  | "ONU_ISSUE"
  | "OLT_ISSUE"
  | "LINK_DOWN"
  | "CONFIGURATION"
  | "BILLING_RELATED"
  | "NEW_CONNECTION_SUPPORT"
  | "PHYSICAL_LINE"
  | "CABLE_DAMAGE"
  | "POWER_ISSUE"
  | "OTHER";

export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type TicketListQuery = {
  search?: string;
  businessId?: string;
  customerId?: string;
  customerType?: CustomerType;
  status?: TicketStatus;
  priority?: TicketPriority;
  category?: string;
  issueType?: string;
  assignedEmployeeId?: string;
  assigned?: boolean;
  teamId?: string;
  departmentId?: string;
  popId?: string;
  classification?: "LOGICAL" | "PHYSICAL";
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  limit: number;
  sortBy: "createdAt" | "updatedAt" | "priority" | "status";
  sortOrder: "asc" | "desc";
};

export type TicketInput = {
  businessId?: string;
  customerId: string;
  leadId?: string;
  title?: string;
  category?: string;
  issueType: TicketIssueType;
  issue: string;
  customerType?: CustomerType;
  priority: TicketPriority;
  status?: TicketStatus;
  assignedEmployeeId?: string;
  teamId?: string;
  departmentId?: string;
  area?: string;
  sla?: string;
  changedByEmployeeId?: string;
};

export type TicketUpdateInput = {
  category?: string;
  issueType?: TicketIssueType;
  issue?: string;
  priority?: TicketPriority;
  area?: string | null;
  diagnosis?: string | null;
  sla?: string | null;
};

export type TicketAssignmentInput = {
  employeeId?: string | null;
  teamId?: string | null;
  departmentId?: string | null;
  popId?: string | null;
  assignedByEmployeeId?: string | null;
  reason?: string | null;
};

export type TicketStatusInput = {
  status: TicketStatus;
  changedByEmployeeId?: string | null;
  note?: string | null;
};

export type TicketEscalationInput = {
  level: SupportStage;
  toTeamId?: string | null;
  toEmployeeId?: string | null;
  fromTeamId?: string | null;
  fromEmployeeId?: string | null;
  escalatedByEmployeeId?: string | null;
  reason: string;
};

export type TicketRemarkInput = {
  body: string;
  createdByEmployeeId?: string | null;
};

export type TicketMessageInput = {
  body: string;
  customerVisible: boolean;
  employeeId: string;
};

export type TicketMessageRecord = {
  id: string;
  ticketId: string;
  body: string;
  customerVisible: boolean;
  sender: string | null;
  createdAt: string;
};

export type TicketFieldJobInput = {
  popId?: string | null;
  technicianId?: string | null;
  engineerId?: string | null;
  scheduledAt?: Date | null;
  notes?: string | null;
};

export type FieldJobListQuery = {
  status?: string;
  popId?: string;
  ticketId?: string;
  search?: string;
  actorId?: string;
  manageAll?: boolean;
  page: number;
  limit: number;
};

export type FieldJobActionInput =
  | {
      action: "assign";
      popId?: string | null;
      engineerId?: string | null;
      technicianId?: string | null;
      reason: string;
    }
  | { action: "schedule"; scheduledAt: Date; reason: string }
  | { action: "dispatch"; reason?: string | null }
  | { action: "start"; notes?: string | null }
  | { action: "resume"; notes?: string | null }
  | { action: "work-log"; work: string; outcome?: string | null; notes?: string | null }
  | { action: "complete"; work: string; outcome: string; notes?: string | null }
  | { action: "cancel"; reason: string }
  | { action: "review"; decision: "ACCEPT" | "REJECT"; reason: string };

export type FieldJobRecord = {
  id: string;
  businessId: string;
  ticketId: string | null;
  ticketBusinessId: string | null;
  ticketStatus: TicketStatus | null;
  customerId: string | null;
  customerName: string | null;
  issue: string | null;
  priority: string | null;
  area: string | null;
  popId: string | null;
  popName: string | null;
  engineerId: string | null;
  engineerName: string | null;
  technicianId: string | null;
  technicianName: string | null;
  scheduledAt: string | null;
  status: string;
  notes: string | null;
  work: string | null;
  materialRequests: Array<{
    id: string;
    businessId: string;
    status: string;
    quantity: number;
    item: string;
  }>;
  history: Array<Record<string, unknown>>;
  visits: Array<{
    id: string;
    startedAt: string | null;
    completedAt: string | null;
    outcome: string | null;
    notes: string | null;
  }>;
};

export type FieldJobOptions = {
  pops: Array<{ id: string; businessId: string; name: string; area: string | null }>;
  employees: Array<{ businessId: string; fullName: string }>;
  technicians: Array<{ id: string; name: string; employeeBusinessId: string | null }>;
};

export type TicketMaterialRequestInput = {
  inventoryItemId: string;
  quantity: number;
  requestedByEmployeeId?: string | null;
  fieldJobId?: string | null;
  stockLocationId?: string | null;
};

export type TicketConfirmationInput = {
  outcome: "CONFIRMED" | "NOT_CONFIRMED" | "NO_RESPONSE";
  contactedByEmployeeId?: string | null;
  communicationLogId?: string | null;
  note?: string | null;
};

export type TicketHierarchyInput = {
  masterTicketId: string;
  childTicketId: string;
  changedByEmployeeId?: string | null;
};

export type TicketRecord = {
  id: string;
  customerId: string;
  customer: string;
  customerType: CustomerType | null;
  masterTicketId: string | null;
  childTicketIds: string[];
  leadId: string | null;
  title: string;
  category: string;
  issueType: string;
  issue: string;
  status: TicketStatus;
  assignedTo: string | null;
  assignedEmployeeId: string | null;
  team: string | null;
  teamId: string | null;
  departmentId: string | null;
  priority: string;
  sla: string | null;
  slaPolicyId: string | null;
  responseDueAt: string | null;
  resolutionDueAt: string | null;
  firstResponseAt: string | null;
  responseBreachedAt: string | null;
  resolutionBreachedAt: string | null;
  slaEscalatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  area: string | null;
  diagnosis: string | null;
  remarks: string | null;
  customerRecord: { id: string; businessId: string; name: string; type: CustomerType } | null;
  lead: { id: string; businessId: string; name: string } | null;
  assignmentHistory: Array<Record<string, unknown>>;
  statusHistory: Array<Record<string, unknown>>;
  escalations: Array<Record<string, unknown>>;
  remarksHistory: Array<Record<string, unknown>>;
  communications: Array<Record<string, unknown>>;
  fieldJobs: Array<Record<string, unknown>>;
  materialRequests: Array<Record<string, unknown>>;
  confirmations: Array<Record<string, unknown>>;
};

export interface TicketRepository {
  list(query: TicketListQuery): Promise<{ data: TicketRecord[]; total: number }>;
  findById(identifier: string): Promise<TicketRecord | null>;
  create(input: TicketInput): Promise<TicketRecord>;
  update(identifier: string, input: TicketUpdateInput): Promise<TicketRecord | null>;
  assign(identifier: string, input: TicketAssignmentInput): Promise<TicketRecord | null>;
  changeStatus(identifier: string, input: TicketStatusInput): Promise<TicketRecord | null>;
  escalate(identifier: string, input: TicketEscalationInput): Promise<TicketRecord | null>;
  addRemark(identifier: string, input: TicketRemarkInput): Promise<TicketRecord | null>;
  addMessage(identifier: string, input: TicketMessageInput): Promise<TicketMessageRecord | null>;
  createFieldJob(
    identifier: string,
    input: TicketFieldJobInput,
    actorId: string,
    manageAll?: boolean,
  ): Promise<TicketRecord | null>;
  listFieldJobs(query: FieldJobListQuery): Promise<{ data: FieldJobRecord[]; total: number }>;
  getFieldJobOptions(actorId: string, manageAll?: boolean): Promise<FieldJobOptions>;
  getFieldJob(
    identifier: string,
    actorId?: string,
    manageAll?: boolean,
  ): Promise<FieldJobRecord | null>;
  updateFieldJob(
    identifier: string,
    input: FieldJobActionInput,
    actorId: string,
    manageAll?: boolean,
  ): Promise<FieldJobRecord | null>;
  createMaterialRequest(
    identifier: string,
    input: TicketMaterialRequestInput,
    actorId?: string,
    manageAll?: boolean,
  ): Promise<TicketRecord | null>;
  confirm(identifier: string, input: TicketConfirmationInput): Promise<TicketRecord | null>;
  linkChild(input: TicketHierarchyInput): Promise<TicketRecord | null>;
  unlinkChild(input: TicketHierarchyInput): Promise<TicketRecord | null>;
  softDelete(identifier: string): Promise<TicketRecord | null>;
}

export class TicketRepositoryError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message = code,
  ) {
    super(message);
    this.name = "TicketRepositoryError";
  }
}
