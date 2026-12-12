import type { CustomerType, LeadStatus } from "@prisma/client";

export type LeadSource =
  | "Website"
  | "Phone"
  | "Referral"
  | "Facebook"
  | "Social Media"
  | "Marketing Campaign"
  | "Field / Offline"
  | "Other";

export type LeadListQuery = {
  search?: string;
  status?: LeadStatus;
  customerType?: CustomerType;
  source?: LeadSource;
  assigned?: boolean;
  createdFrom?: Date;
  createdTo?: Date;
  page: number;
  limit: number;
  sortBy: "createdAt" | "name" | "status" | "followUpAt";
  sortOrder: "asc" | "desc";
};

export type LeadInput = {
  businessId?: string;
  name: string;
  mobile?: string;
  email?: string;
  source: LeadSource;
  customerType: CustomerType;
  area?: string;
  notes?: string;
  followUpAt?: Date;
  status?: LeadStatus;
};

export type LeadUpdateInput = Partial<Omit<LeadInput, "businessId">>;

export type LeadAssignmentInput = {
  employeeId: string;
  followUpAt?: Date;
  note?: string;
};

export type LeadView = {
  id: string;
  businessId: string;
  name: string;
  mobile: string;
  email: string;
  customerType: CustomerType | null;
  source: string;
  area: string;
  packageName: string;
  assigned: string;
  assignedEmployeeId: string | null;
  status: LeadStatus;
  notes: string;
  followUpAt: string | null;
  convertedCustomer: string | null;
  createdAt: string;
};

export type LeadDetail = LeadView & {
  assignedEmployee: {
    id: string;
    businessId: string;
    fullName: string;
    email: string | null;
  } | null;
  assignments: Array<{
    id: string;
    employeeId: string | null;
    employeeName: string | null;
    assignedAt: string;
    status: string | null;
  }>;
  followUps: Array<{
    id: string;
    dueAt: string | null;
    note: string | null;
    status: string | null;
    createdAt: string;
  }>;
  communications: Array<{
    id: string;
    direction: string | null;
    type: string | null;
    result: string | null;
    note: string | null;
    createdAt: string;
  }>;
  customer: { id: string; businessId: string; name: string; type: CustomerType } | null;
  statusHistory: Array<{ status: LeadStatus; note: string | null; createdAt: string }>;
};

export type LeadConversion = {
  lead: LeadDetail;
  customer: {
    id: string;
    businessId: string;
    name: string;
    type: CustomerType;
    reused: boolean;
  };
};

export interface LeadRepository {
  list(query: LeadListQuery): Promise<{ data: LeadView[]; total: number }>;
  findByIdOrBusinessId(identifier: string): Promise<LeadDetail | null>;
  create(input: LeadInput): Promise<LeadDetail>;
  update(identifier: string, input: LeadUpdateInput): Promise<LeadDetail | null>;
  assign(identifier: string, input: LeadAssignmentInput): Promise<LeadDetail | null>;
  updateStatus(identifier: string, status: LeadStatus, note?: string): Promise<LeadDetail | null>;
  convert(identifier: string): Promise<LeadConversion | null>;
}

export class LeadRepositoryError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(code);
    this.name = "LeadRepositoryError";
  }
}

export class LeadConversionError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "lead_conversion_invalid",
  ) {
    super(message);
    this.name = "LeadConversionError";
  }
}
