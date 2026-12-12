export type CommunicationLogListQuery = {
  search?: string;
  customerId?: string;
  leadId?: string;
  employeeId?: string;
  ticketId?: string;
  type?: string;
  direction?: string;
  result?: string;
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  limit: number;
  sortBy: "createdAt" | "type" | "direction" | "result";
  sortOrder: "asc" | "desc";
};

export type CommunicationLogInput = {
  customerId?: string;
  leadId?: string;
  employeeId?: string;
  ticketId?: string;
  type: string;
  direction: string;
  result?: string;
  note?: string;
  followUpAt?: Date;
};

export type CommunicationLogView = {
  id: string;
  related: string;
  date: string;
  employee: string | null;
  employeeId: string | null;
  direction: string | null;
  type: string | null;
  result: string | null;
  attempt: number | null;
  note: string | null;
  followUp: string | null;
  relatedRecord: string | null;
  relatedLead: string | null;
  customerId: string | null;
  leadId: string | null;
  ticketId: string | null;
  createdAt: string;
  customer: { id: string; businessId: string; name: string } | null;
  lead: { id: string; businessId: string; name: string } | null;
  ticket: { id: string; businessId: string; status: string } | null;
};

export interface CommunicationLogRepository {
  list(query: CommunicationLogListQuery): Promise<{ data: CommunicationLogView[]; total: number }>;
  findById(identifier: string): Promise<CommunicationLogView | null>;
  create(input: CommunicationLogInput): Promise<CommunicationLogView>;
}

export class CommunicationLogRepositoryError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message = code,
  ) {
    super(message);
    this.name = "CommunicationLogRepositoryError";
  }
}
