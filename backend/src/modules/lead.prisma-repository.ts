import { Prisma, type LeadStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { prisma } from "../database/prisma.js";
import { LeadConversionError, LeadRepositoryError } from "./lead.types.js";
import type {
  LeadAssignmentInput,
  LeadConversion,
  LeadDetail,
  LeadInput,
  LeadListQuery,
  LeadRepository,
  LeadUpdateInput,
  LeadView,
} from "./lead.types.js";

const leadSummarySelect = {
  id: true,
  business_id: true,
  name: true,
  mobile: true,
  email: true,
  type: true,
  source: true,
  area: true,
  assigned_employee_id: true,
  assigned_employee: { select: { full_name: true } },
  status: true,
  notes: true,
  follow_up_at: true,
  customer_id: true,
  customer: { select: { business_id: true } },
  createdAt: true,
} satisfies Prisma.LeadSelect;

const leadDetailSelect = {
  ...leadSummarySelect,
  assigned_employee: {
    select: { id: true, business_id: true, full_name: true, email: true },
  },
  assignments: {
    orderBy: { assigned_at: "desc" as const },
    select: {
      id: true,
      employee_id: true,
      employee: { select: { full_name: true } },
      assigned_at: true,
      status: true,
    },
  },
  follow_ups: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: { id: true, due_at: true, note: true, status: true, createdAt: true },
  },
  communications: {
    orderBy: { createdAt: "desc" as const },
    take: 20,
    select: {
      id: true,
      direction: true,
      type: true,
      result: true,
      note: true,
      createdAt: true,
    },
  },
  customer: { select: { id: true, business_id: true, name: true, type: true } },
  history: {
    orderBy: { createdAt: "desc" as const },
    take: 50,
    select: { status: true, note: true, createdAt: true },
  },
} satisfies Prisma.LeadSelect;

type LeadSummaryRecord = Prisma.LeadGetPayload<{ select: typeof leadSummarySelect }>;
type LeadDetailRecord = Prisma.LeadGetPayload<{ select: typeof leadDetailSelect }>;

function toLeadView(record: LeadSummaryRecord): LeadView {
  return {
    id: record.business_id,
    businessId: record.business_id,
    name: record.name,
    mobile: record.mobile ?? "",
    email: record.email ?? "",
    customerType: record.type,
    source: record.source ?? "",
    area: record.area ?? "",
    packageName: "",
    assigned: record.assigned_employee?.full_name ?? "Unassigned",
    assignedEmployeeId: record.assigned_employee_id,
    status: record.status,
    notes: record.notes ?? "",
    followUpAt: record.follow_up_at?.toISOString() ?? null,
    convertedCustomer: record.customer?.business_id ?? null,
    createdAt: record.createdAt.toISOString(),
  };
}

function toLeadDetail(record: LeadDetailRecord): LeadDetail {
  return {
    ...toLeadView(record),
    assignedEmployee: record.assigned_employee
      ? {
          id: record.assigned_employee.id,
          businessId: record.assigned_employee.business_id,
          fullName: record.assigned_employee.full_name,
          email: record.assigned_employee.email,
        }
      : null,
    assignments: record.assignments.map((assignment) => ({
      id: assignment.id,
      employeeId: assignment.employee_id,
      employeeName: assignment.employee?.full_name ?? null,
      assignedAt: assignment.assigned_at.toISOString(),
      status: assignment.status,
    })),
    followUps: record.follow_ups.map((followUp) => ({
      id: followUp.id,
      dueAt: followUp.due_at?.toISOString() ?? null,
      note: followUp.note,
      status: followUp.status,
      createdAt: followUp.createdAt.toISOString(),
    })),
    communications: record.communications.map((communication) => ({
      id: communication.id,
      direction: communication.direction,
      type: communication.type,
      result: communication.result,
      note: communication.note,
      createdAt: communication.createdAt.toISOString(),
    })),
    customer: record.customer
      ? {
          id: record.customer.id,
          businessId: record.customer.business_id,
          name: record.customer.name,
          type: record.customer.type,
        }
      : null,
    statusHistory: record.history.map((history) => ({
      status: history.status,
      note: history.note,
      createdAt: history.createdAt.toISOString(),
    })),
  };
}

function identifyLead(identifier: string): Prisma.LeadWhereInput {
  return { OR: [{ id: identifier }, { business_id: identifier }] };
}

function createBusinessId(): string {
  return `LEAD-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function createCustomerBusinessId(): string {
  return `ALP-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function leadCreateData(input: LeadInput, businessId: string): Prisma.LeadCreateInput {
  const status = input.status ?? "NEW";
  return {
    business_id: businessId,
    name: input.name,
    mobile: input.mobile,
    email: input.email,
    source: input.source,
    type: input.customerType,
    area: input.area,
    notes: input.notes,
    follow_up_at: input.followUpAt,
    status,
    history: { create: { status, note: "Lead created." } },
    ...(input.followUpAt
      ? {
          follow_ups: {
            create: {
              due_at: input.followUpAt,
              note: input.notes,
              status: "PENDING",
            },
          },
        }
      : {}),
  };
}

function leadUpdateData(input: LeadUpdateInput): Prisma.LeadUpdateInput {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.mobile !== undefined ? { mobile: input.mobile } : {}),
    ...(input.email !== undefined ? { email: input.email } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.customerType !== undefined ? { type: input.customerType } : {}),
    ...(input.area !== undefined ? { area: input.area } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.followUpAt !== undefined ? { follow_up_at: input.followUpAt } : {}),
  };
}

export class PrismaLeadRepository implements LeadRepository {
  async list(query: LeadListQuery): Promise<{ data: LeadView[]; total: number }> {
    const where: Prisma.LeadWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.customerType ? { type: query.customerType } : {}),
      ...(query.source ? { source: { equals: query.source, mode: "insensitive" } } : {}),
      ...(query.assigned === true ? { assigned_employee_id: { not: null } } : {}),
      ...(query.assigned === false ? { assigned_employee_id: null } : {}),
      ...(query.search
        ? {
            OR: [
              { business_id: { contains: query.search, mode: "insensitive" } },
              { name: { contains: query.search, mode: "insensitive" } },
              { email: { contains: query.search, mode: "insensitive" } },
              { mobile: { contains: query.search, mode: "insensitive" } },
              { source: { contains: query.search, mode: "insensitive" } },
              { area: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(query.createdFrom || query.createdTo
        ? {
            createdAt: {
              ...(query.createdFrom ? { gte: query.createdFrom } : {}),
              ...(query.createdTo ? { lte: query.createdTo } : {}),
            },
          }
        : {}),
    };
    const sortFields = {
      createdAt: "createdAt",
      name: "name",
      status: "status",
      followUpAt: "follow_up_at",
    } as const;
    const orderBy = {
      [sortFields[query.sortBy]]: query.sortOrder,
    } as Prisma.LeadOrderByWithRelationInput;
    const [records, total] = await prisma.$transaction([
      prisma.lead.findMany({
        where,
        select: leadSummarySelect,
        orderBy,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.lead.count({ where }),
    ]);

    return { data: records.map(toLeadView), total };
  }

  async findByIdOrBusinessId(identifier: string): Promise<LeadDetail | null> {
    const record = await prisma.lead.findFirst({
      where: { ...identifyLead(identifier), deletedAt: null },
      select: leadDetailSelect,
    });
    return record ? toLeadDetail(record) : null;
  }

  async create(input: LeadInput): Promise<LeadDetail> {
    const businessId = input.businessId ?? createBusinessId();
    const duplicate = await prisma.lead.findUnique({
      where: { business_id: businessId },
      select: { id: true },
    });
    if (duplicate) {
      throw new LeadRepositoryError("duplicate_business_id", 409);
    }
    const record = await prisma.lead.create({
      data: leadCreateData(input, businessId),
      select: leadDetailSelect,
    });
    return toLeadDetail(record);
  }

  async update(identifier: string, input: LeadUpdateInput): Promise<LeadDetail | null> {
    const existing = await prisma.lead.findFirst({
      where: { ...identifyLead(identifier), deletedAt: null },
      select: { id: true },
    });
    if (!existing) return null;

    return prisma.$transaction(async (transaction) => {
      const record = await transaction.lead.update({
        where: { id: existing.id },
        data: {
          ...leadUpdateData(input),
          ...(input.followUpAt
            ? {
                follow_ups: {
                  create: {
                    due_at: input.followUpAt,
                    note: input.notes,
                    status: "PENDING",
                  },
                },
              }
            : {}),
        },
        select: leadDetailSelect,
      });
      return toLeadDetail(record);
    });
  }

  async assign(identifier: string, input: LeadAssignmentInput): Promise<LeadDetail | null> {
    const [lead, employee] = await Promise.all([
      prisma.lead.findFirst({
        where: { ...identifyLead(identifier), deletedAt: null },
        select: { id: true, status: true },
      }),
      prisma.employee.findFirst({
        where: {
          OR: [{ id: input.employeeId }, { business_id: input.employeeId }],
          status: "ACTIVE",
          deletedAt: null,
        },
        select: { id: true },
      }),
    ]);
    if (!lead) return null;
    if (!employee) {
      throw new LeadRepositoryError("employee_not_found", 404);
    }

    return prisma.$transaction(async (transaction) => {
      const status = lead.status === "NEW" ? "ASSIGNED" : lead.status;
      await transaction.leadAssignment.create({
        data: {
          lead_id: lead.id,
          employee_id: employee.id,
          status: "ASSIGNED",
        },
      });
      if (input.followUpAt) {
        await transaction.leadFollowUp.create({
          data: {
            lead_id: lead.id,
            due_at: input.followUpAt,
            note: input.note,
            status: "PENDING",
          },
        });
      }
      if (status !== lead.status) {
        await transaction.leadStatusHistory.create({
          data: { lead_id: lead.id, status, note: "Lead assigned." },
        });
      }
      const record = await transaction.lead.update({
        where: { id: lead.id },
        data: {
          assigned_employee_id: employee.id,
          status,
          ...(input.followUpAt ? { follow_up_at: input.followUpAt } : {}),
        },
        select: leadDetailSelect,
      });
      return toLeadDetail(record);
    });
  }

  async updateStatus(
    identifier: string,
    status: LeadStatus,
    note?: string,
  ): Promise<LeadDetail | null> {
    const lead = await prisma.lead.findFirst({
      where: { ...identifyLead(identifier), deletedAt: null },
      select: { id: true, status: true },
    });
    if (!lead) return null;

    return prisma.$transaction(async (transaction) => {
      if (lead.status !== status) {
        await transaction.leadStatusHistory.create({
          data: { lead_id: lead.id, status, note },
        });
      }
      const record = await transaction.lead.update({
        where: { id: lead.id },
        data: { status },
        select: leadDetailSelect,
      });
      return toLeadDetail(record);
    });
  }

  async convert(identifier: string): Promise<LeadConversion | null> {
    const lead = await prisma.lead.findFirst({
      where: { ...identifyLead(identifier), deletedAt: null },
      select: {
        id: true,
        business_id: true,
        name: true,
        mobile: true,
        email: true,
        type: true,
        source: true,
        area: true,
        status: true,
        customer_id: true,
      },
    });
    if (!lead) return null;
    if (!lead.type) {
      throw new LeadConversionError("Lead customer type is required for conversion.");
    }
    const customerType = lead.type;

    return prisma.$transaction(
      async (transaction) => {
        const current = await transaction.lead.findUnique({
          where: { id: lead.id },
          select: { customer_id: true, status: true },
        });
        if (!current) return null;

        if (current.customer_id) {
          const existingCustomer = await transaction.customer.findUnique({
            where: { id: current.customer_id },
            select: { id: true, business_id: true, name: true, type: true },
          });
          if (!existingCustomer) {
            throw new LeadConversionError(
              "Lead is linked to a customer record that no longer exists.",
              409,
              "invalid_customer_link",
            );
          }
          if (current.status !== "WON") {
            await transaction.leadStatusHistory.create({
              data: {
                lead_id: lead.id,
                status: "WON",
                note: "Lead converted to customer.",
              },
            });
          }
          const convertedLead = await transaction.lead.update({
            where: { id: lead.id },
            data: { status: "WON" },
            select: leadDetailSelect,
          });
          await transaction.communicationLog.updateMany({
            where: { lead_id: lead.id, customer_id: null },
            data: { customer_id: existingCustomer.id },
          });
          return {
            lead: toLeadDetail(convertedLead),
            customer: {
              id: existingCustomer.id,
              businessId: existingCustomer.business_id,
              name: existingCustomer.name,
              type: existingCustomer.type,
              reused: true,
            },
          };
        }

        let customer = await transaction.customer.findFirst({
          where: {
            type: customerType,
            deletedAt: null,
            OR: [
              ...(lead.email
                ? [{ email: { equals: lead.email, mode: "insensitive" as const } }]
                : []),
              ...(lead.mobile ? [{ mobile: lead.mobile }] : []),
            ],
          },
          select: { id: true, business_id: true, name: true, type: true },
        });
        const reused = Boolean(customer);

        if (!customer) {
          customer = await transaction.customer.create({
            data: {
              business_id: createCustomerBusinessId(),
              type: customerType,
              name: lead.name,
              mobile: lead.mobile,
              email: lead.email,
              status: "PENDING",
              ...(lead.area
                ? {
                    addresses: {
                      create: {
                        label: "Service address",
                        address_line_1: lead.area,
                        area: lead.area,
                        is_primary: true,
                      },
                    },
                  }
                : {}),
              ...(lead.type === "CORPORATE"
                ? {
                    contacts: {
                      create: {
                        name: lead.name,
                        email: lead.email,
                        mobile: lead.mobile,
                        is_primary: true,
                      },
                    },
                  }
                : {}),
            },
            select: { id: true, business_id: true, name: true, type: true },
          });
        }

        if (lead.status !== "WON") {
          await transaction.leadStatusHistory.create({
            data: { lead_id: lead.id, status: "WON", note: "Lead converted to customer." },
          });
        }
        const convertedLead = await transaction.lead.update({
          where: { id: lead.id },
          data: { status: "WON", customer_id: customer.id },
          select: leadDetailSelect,
        });
        await transaction.communicationLog.updateMany({
          where: { lead_id: lead.id, customer_id: null },
          data: { customer_id: customer.id },
        });

        return {
          lead: toLeadDetail(convertedLead),
          customer: {
            id: customer.id,
            businessId: customer.business_id,
            name: customer.name,
            type: customer.type,
            reused,
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
}
