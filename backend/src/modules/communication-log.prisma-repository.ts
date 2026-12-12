import { Prisma } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import {
  CommunicationLogRepositoryError,
  type CommunicationLogInput,
  type CommunicationLogListQuery,
  type CommunicationLogRepository,
  type CommunicationLogView,
} from "./communication-log.types.js";

const communicationLogSelect = {
  id: true,
  customer_id: true,
  customer: { select: { id: true, business_id: true, name: true } },
  lead_id: true,
  lead: {
    select: {
      id: true,
      business_id: true,
      name: true,
      follow_ups: {
        orderBy: { createdAt: "desc" as const },
        take: 1,
        select: { due_at: true },
      },
    },
  },
  ticket_id: true,
  ticket: { select: { id: true, business_id: true, status: true } },
  employee_id: true,
  employee: { select: { id: true, business_id: true, full_name: true } },
  direction: true,
  type: true,
  result: true,
  note: true,
  createdAt: true,
} satisfies Prisma.CommunicationLogSelect;

type CommunicationLogRecord = Prisma.CommunicationLogGetPayload<{
  select: typeof communicationLogSelect;
}>;

function toView(record: CommunicationLogRecord): CommunicationLogView {
  const related =
    record.customer?.business_id ?? record.lead?.business_id ?? record.ticket?.business_id ?? "";
  const followUpAt = record.lead?.follow_ups[0]?.due_at;

  return {
    id: record.id,
    related,
    date: record.createdAt.toISOString(),
    employee: record.employee?.full_name ?? null,
    employeeId: record.employee_id,
    direction: record.direction,
    type: record.type,
    result: record.result,
    attempt: null,
    note: record.note,
    followUp: followUpAt?.toISOString().slice(0, 10) ?? null,
    relatedRecord: record.ticket?.business_id ?? null,
    relatedLead: record.lead?.business_id ?? null,
    customerId: record.customer_id,
    leadId: record.lead_id,
    ticketId: record.ticket_id,
    createdAt: record.createdAt.toISOString(),
    customer: record.customer
      ? {
          id: record.customer.id,
          businessId: record.customer.business_id,
          name: record.customer.name,
        }
      : null,
    lead: record.lead
      ? {
          id: record.lead.id,
          businessId: record.lead.business_id,
          name: record.lead.name,
        }
      : null,
    ticket: record.ticket
      ? {
          id: record.ticket.id,
          businessId: record.ticket.business_id,
          status: record.ticket.status,
        }
      : null,
  };
}

function nestedRecordFilter(identifier: string) {
  return {
    OR: [{ id: identifier }, { business_id: identifier }],
  };
}

export class PrismaCommunicationLogRepository implements CommunicationLogRepository {
  async list(
    query: CommunicationLogListQuery,
  ): Promise<{ data: CommunicationLogView[]; total: number }> {
    const and: Prisma.CommunicationLogWhereInput[] = [];
    if (query.search) {
      and.push({
        OR: [
          { type: { contains: query.search, mode: "insensitive" } },
          { direction: { contains: query.search, mode: "insensitive" } },
          { result: { contains: query.search, mode: "insensitive" } },
          { note: { contains: query.search, mode: "insensitive" } },
          { customer: { is: { name: { contains: query.search, mode: "insensitive" } } } },
          {
            customer: {
              is: { business_id: { contains: query.search, mode: "insensitive" } },
            },
          },
          { lead: { is: { name: { contains: query.search, mode: "insensitive" } } } },
          {
            lead: {
              is: { business_id: { contains: query.search, mode: "insensitive" } },
            },
          },
          {
            ticket: {
              is: { business_id: { contains: query.search, mode: "insensitive" } },
            },
          },
          {
            employee: {
              is: { full_name: { contains: query.search, mode: "insensitive" } },
            },
          },
        ],
      });
    }
    if (query.customerId) {
      and.push({ customer: { is: nestedRecordFilter(query.customerId) } });
    }
    if (query.leadId) {
      and.push({ lead: { is: nestedRecordFilter(query.leadId) } });
    }
    if (query.employeeId) {
      and.push({ employee: { is: nestedRecordFilter(query.employeeId) } });
    }
    if (query.ticketId) {
      and.push({ ticket: { is: nestedRecordFilter(query.ticketId) } });
    }
    if (query.type) {
      and.push({ type: { equals: query.type, mode: "insensitive" } });
    }
    if (query.direction) {
      and.push({ direction: { equals: query.direction, mode: "insensitive" } });
    }
    if (query.result) {
      and.push({ result: { equals: query.result, mode: "insensitive" } });
    }
    if (query.dateFrom || query.dateTo) {
      and.push({
        createdAt: {
          ...(query.dateFrom ? { gte: query.dateFrom } : {}),
          ...(query.dateTo ? { lte: query.dateTo } : {}),
        },
      });
    }

    const where: Prisma.CommunicationLogWhereInput = and.length ? { AND: and } : {};
    const [records, total] = await prisma.$transaction([
      prisma.communicationLog.findMany({
        where,
        select: communicationLogSelect,
        orderBy: { [query.sortBy]: query.sortOrder },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.communicationLog.count({ where }),
    ]);
    return { data: records.map(toView), total };
  }

  async findById(identifier: string): Promise<CommunicationLogView | null> {
    const record = await prisma.communicationLog.findFirst({
      where: { OR: [{ id: identifier }] },
      select: communicationLogSelect,
    });
    return record ? toView(record) : null;
  }

  async create(input: CommunicationLogInput): Promise<CommunicationLogView> {
    return prisma.$transaction(async (transaction) => {
      const customer = input.customerId
        ? await transaction.customer.findFirst({
            where: { ...nestedRecordFilter(input.customerId), deletedAt: null },
            select: { id: true },
          })
        : null;
      if (input.customerId && !customer) {
        throw new CommunicationLogRepositoryError(
          "customer_not_found",
          404,
          "The selected customer was not found.",
        );
      }

      const lead = input.leadId
        ? await transaction.lead.findFirst({
            where: { ...nestedRecordFilter(input.leadId), deletedAt: null },
            select: { id: true },
          })
        : null;
      if (input.leadId && !lead) {
        throw new CommunicationLogRepositoryError(
          "lead_not_found",
          404,
          "The selected lead was not found.",
        );
      }

      const employee = input.employeeId
        ? await transaction.employee.findFirst({
            where: { ...nestedRecordFilter(input.employeeId), deletedAt: null },
            select: { id: true },
          })
        : null;
      if (input.employeeId && !employee) {
        throw new CommunicationLogRepositoryError(
          "employee_not_found",
          404,
          "The selected employee was not found.",
        );
      }

      const ticket = input.ticketId
        ? await transaction.ticket.findFirst({
            where: { ...nestedRecordFilter(input.ticketId), deletedAt: null },
            select: { id: true },
          })
        : null;
      if (input.ticketId && !ticket) {
        throw new CommunicationLogRepositoryError(
          "ticket_not_found",
          404,
          "The selected ticket was not found.",
        );
      }

      const record = await transaction.communicationLog.create({
        data: {
          customer_id: customer?.id,
          lead_id: lead?.id,
          employee_id: employee?.id,
          ticket_id: ticket?.id,
          type: input.type,
          direction: input.direction,
          result: input.result,
          note: input.note,
        },
        select: communicationLogSelect,
      });

      if (lead && input.followUpAt) {
        await transaction.leadFollowUp.create({
          data: {
            lead_id: lead.id,
            due_at: input.followUpAt,
            note: input.note,
            status: "PENDING",
          },
        });
      }

      if (!lead || !input.followUpAt) {
        return toView(record);
      }
      const recordWithFollowUp = await transaction.communicationLog.findUniqueOrThrow({
        where: { id: record.id },
        select: communicationLogSelect,
      });
      return toView(recordWithFollowUp);
    });
  }
}
