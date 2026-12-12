import { randomUUID } from "node:crypto";

import type {
  CommunicationLogInput,
  CommunicationLogListQuery,
  CommunicationLogRepository,
  CommunicationLogView,
} from "./communication-log.types.js";

const communicationLogs: CommunicationLogView[] = [
  {
    id: "COM-8801",
    related: "LEAD-3018",
    date: "2026-10-02T10:24:00.000Z",
    employee: "Nusrat Jahan",
    employeeId: null,
    direction: "OUTBOUND",
    type: "PHONE",
    result: "NO_ANSWER",
    attempt: 1,
    note: "Left a callback message",
    followUp: "2026-10-04",
    relatedRecord: null,
    relatedLead: "LEAD-3018",
    customerId: null,
    leadId: "LEAD-3018",
    ticketId: null,
    createdAt: "2026-10-02T10:24:00.000Z",
    customer: null,
    lead: { id: "LEAD-3018", businessId: "LEAD-3018", name: "Asha Rahman" },
    ticket: null,
  },
  {
    id: "COM-8800",
    related: "TKT-4418",
    date: "2026-10-02T09:52:00.000Z",
    employee: "Tanvir Ahmed",
    employeeId: null,
    direction: "INBOUND",
    type: "PHONE",
    result: "ANSWERED",
    attempt: 2,
    note: "Confirmed evening call preference",
    followUp: "2026-10-03",
    relatedRecord: "TKT-4418",
    relatedLead: null,
    customerId: null,
    leadId: null,
    ticketId: "TKT-4418",
    createdAt: "2026-10-02T09:52:00.000Z",
    customer: null,
    lead: null,
    ticket: { id: "TKT-4418", businessId: "TKT-4418", status: "OPEN" },
  },
];

function matchesIdentifier(value: string | null, requested: string | undefined): boolean {
  return requested === undefined || value === requested;
}

function matchesDate(value: string, query: CommunicationLogListQuery): boolean {
  const date = new Date(value);
  return (!query.dateFrom || date >= query.dateFrom) && (!query.dateTo || date <= query.dateTo);
}

function sortValue(log: CommunicationLogView, sortBy: CommunicationLogListQuery["sortBy"]): string {
  if (sortBy === "createdAt") return log.createdAt;
  return log[sortBy] ?? "";
}

export class MockCommunicationLogRepository implements CommunicationLogRepository {
  async list(
    query: CommunicationLogListQuery,
  ): Promise<{ data: CommunicationLogView[]; total: number }> {
    const search = query.search?.toLowerCase();
    const filtered = communicationLogs
      .filter((log) =>
        matchesIdentifier(log.customerId ?? log.customer?.businessId ?? null, query.customerId),
      )
      .filter((log) => matchesIdentifier(log.leadId ?? log.relatedLead, query.leadId))
      .filter((log) => matchesIdentifier(log.employeeId, query.employeeId))
      .filter((log) => matchesIdentifier(log.ticketId ?? log.relatedRecord, query.ticketId))
      .filter((log) => !query.type || log.type?.toLowerCase() === query.type.toLowerCase())
      .filter(
        (log) => !query.direction || log.direction?.toLowerCase() === query.direction.toLowerCase(),
      )
      .filter((log) => !query.result || log.result?.toLowerCase() === query.result.toLowerCase())
      .filter((log) => matchesDate(log.createdAt, query))
      .filter((log) => {
        if (!search) return true;
        return [
          log.id,
          log.related,
          log.employee ?? "",
          log.direction ?? "",
          log.type ?? "",
          log.result ?? "",
          log.note ?? "",
          log.customer?.name ?? "",
          log.lead?.name ?? "",
          log.ticket?.businessId ?? "",
        ].some((value) => value.toLowerCase().includes(search));
      })
      .sort(
        (left, right) =>
          sortValue(left, query.sortBy).localeCompare(sortValue(right, query.sortBy)) *
          (query.sortOrder === "asc" ? 1 : -1),
      );

    const offset = (query.page - 1) * query.limit;
    return {
      data: filtered.slice(offset, offset + query.limit),
      total: filtered.length,
    };
  }

  async findById(identifier: string): Promise<CommunicationLogView | null> {
    return communicationLogs.find((log) => log.id === identifier) ?? null;
  }

  async create(input: CommunicationLogInput): Promise<CommunicationLogView> {
    const createdAt = new Date().toISOString();
    const lead = input.leadId
      ? {
          id: input.leadId,
          businessId: input.leadId,
          name: input.leadId,
        }
      : null;
    const customer = input.customerId
      ? {
          id: input.customerId,
          businessId: input.customerId,
          name: input.customerId,
        }
      : null;
    const ticket = input.ticketId
      ? {
          id: input.ticketId,
          businessId: input.ticketId,
          status: "UNKNOWN",
        }
      : null;
    const record: CommunicationLogView = {
      id: `COM-${randomUUID().toUpperCase()}`,
      related: customer?.businessId ?? lead?.businessId ?? ticket?.businessId ?? "",
      date: createdAt,
      employee: input.employeeId ?? null,
      employeeId: input.employeeId ?? null,
      direction: input.direction,
      type: input.type,
      result: input.result ?? null,
      attempt: null,
      note: input.note ?? null,
      followUp: input.followUpAt?.toISOString().slice(0, 10) ?? null,
      relatedRecord: ticket?.businessId ?? null,
      relatedLead: lead?.businessId ?? null,
      customerId: input.customerId ?? null,
      leadId: input.leadId ?? null,
      ticketId: input.ticketId ?? null,
      createdAt,
      customer,
      lead,
      ticket,
    };
    communicationLogs.unshift(record);
    return record;
  }
}
