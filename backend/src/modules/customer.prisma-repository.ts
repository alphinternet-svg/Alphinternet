import { CustomerStatus, Prisma, ServiceLifecycleStatus, type CustomerType } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import type {
  CustomerDetail,
  CustomerInput,
  CustomerListQuery,
  CustomerRepository,
  CustomerServicePackageTarget,
  CustomerUpdateInput,
  CustomerView,
} from "./customer.types.js";

const customerSummarySelect = {
  id: true,
  business_id: true,
  type: true,
  name: true,
  email: true,
  mobile: true,
  status: true,
  package_name: true,
  createdAt: true,
  addresses: {
    where: { deletedAt: null },
    orderBy: [{ is_primary: "desc" as const }, { createdAt: "desc" as const }],
    take: 1,
    select: { area: true, address_line_1: true },
  },
  packages: {
    where: { active: true, deletedAt: null },
    orderBy: { createdAt: "desc" as const },
    take: 1,
    select: { package_name: true },
  },
} satisfies Prisma.CustomerSelect;

function serviceStatusForCustomer(status: CustomerStatus): ServiceLifecycleStatus {
  if (status === CustomerStatus.ACTIVE) return ServiceLifecycleStatus.ACTIVE;
  if (status === CustomerStatus.PENDING) return ServiceLifecycleStatus.PENDING_ACTIVATION;
  if (status === CustomerStatus.SUSPENDED) return ServiceLifecycleStatus.SUSPENDED;
  return ServiceLifecycleStatus.TERMINATED;
}

const customerDetailSelect = {
  ...customerSummarySelect,
  contacts: {
    where: { deletedAt: null },
    orderBy: [{ is_primary: "desc" as const }, { createdAt: "asc" as const }],
    select: {
      id: true,
      name: true,
      role: true,
      email: true,
      mobile: true,
      is_primary: true,
    },
  },
  services: {
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" as const },
    select: {
      id: true,
      service_type: true,
      package_name: true,
      status: true,
      start_date: true,
      end_date: true,
    },
  },
  packages: {
    where: { active: true, deletedAt: null },
    orderBy: { createdAt: "desc" as const },
    select: {
      id: true,
      package_name: true,
      speed: true,
      billing_cycle: true,
      active: true,
      website_package: { select: { id: true, business_id: true, name: true, tier: true } },
    },
  },
  subscriptions: {
    where: { status: "ACTIVE" },
    orderBy: { createdAt: "desc" as const },
    select: {
      id: true,
      package_name: true,
      billing_cycle: true,
      status: true,
      start_date: true,
      website_package: { select: { id: true, business_id: true, name: true, tier: true } },
    },
  },
  communication_logs: {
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
  tickets: {
    where: { deletedAt: null },
    orderBy: { createdAt: "desc" as const },
    take: 20,
    select: {
      id: true,
      business_id: true,
      status: true,
      category: true,
      issue: true,
      priority: true,
      createdAt: true,
    },
  },
} satisfies Prisma.CustomerSelect;

type CustomerSummaryRecord = Prisma.CustomerGetPayload<{ select: typeof customerSummarySelect }>;
type CustomerDetailRecord = Prisma.CustomerGetPayload<{ select: typeof customerDetailSelect }>;

function toCustomerView(record: CustomerSummaryRecord): CustomerView {
  return {
    id: record.id,
    businessId: record.business_id,
    customerType: record.type,
    fullName: record.name,
    email: record.email ?? "",
    mobile: record.mobile ?? "",
    status: record.status,
    packageName: record.packages[0]?.package_name ?? record.package_name ?? "",
    area: record.addresses[0]?.area ?? record.addresses[0]?.address_line_1 ?? "",
    createdAt: record.createdAt.toISOString(),
  };
}

function toCustomerDetail(record: CustomerDetailRecord): CustomerDetail {
  return {
    ...toCustomerView(record),
    contacts: record.contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.email,
      mobile: contact.mobile,
      isPrimary: contact.is_primary,
    })),
    services: record.services.map((service) => ({
      id: service.id,
      serviceType: service.service_type,
      packageName: service.package_name,
      status: service.status,
      startDate: service.start_date?.toISOString() ?? null,
      endDate: service.end_date?.toISOString() ?? null,
    })),
    packages: record.packages.map((customerPackage) => ({
      id: customerPackage.id,
      packageName: customerPackage.package_name,
      speed: customerPackage.speed,
      billingCycle: customerPackage.billing_cycle,
      active: customerPackage.active,
      websitePackage: customerPackage.website_package
        ? {
            id: customerPackage.website_package.id,
            businessId: customerPackage.website_package.business_id,
            name: customerPackage.website_package.name,
            tier: customerPackage.website_package.tier,
          }
        : null,
    })),
    subscriptions: record.subscriptions.map((subscription) => ({
      id: subscription.id,
      packageName: subscription.package_name,
      billingCycle: subscription.billing_cycle,
      status: subscription.status,
      startDate: subscription.start_date?.toISOString() ?? null,
      websitePackage: subscription.website_package
        ? {
            id: subscription.website_package.id,
            businessId: subscription.website_package.business_id,
            name: subscription.website_package.name,
            tier: subscription.website_package.tier,
          }
        : null,
    })),
    communicationLogs: record.communication_logs.map((entry) => ({
      id: entry.id,
      direction: entry.direction,
      type: entry.type,
      result: entry.result,
      note: entry.note,
      createdAt: entry.createdAt.toISOString(),
    })),
    tickets: record.tickets.map((ticket) => ({
      id: ticket.id,
      businessId: ticket.business_id,
      status: ticket.status,
      category: ticket.category,
      issue: ticket.issue,
      priority: ticket.priority,
      createdAt: ticket.createdAt.toISOString(),
    })),
  };
}

export class PrismaCustomerRepository implements CustomerRepository {
  async list(query: CustomerListQuery): Promise<{ data: CustomerView[]; total: number }> {
    const conditions: Prisma.CustomerWhereInput[] = [{ deletedAt: null }];

    if (query.customerType) conditions.push({ type: query.customerType });
    if (query.status) conditions.push({ status: query.status });
    if (query.active === true) conditions.push({ status: "ACTIVE" });
    if (query.active === false) conditions.push({ status: { not: "ACTIVE" } });
    if (query.search) {
      conditions.push({
        OR: [
          { business_id: { contains: query.search, mode: "insensitive" } },
          { name: { contains: query.search, mode: "insensitive" } },
          { company_name: { contains: query.search, mode: "insensitive" } },
          { email: { contains: query.search, mode: "insensitive" } },
          { mobile: { contains: query.search, mode: "insensitive" } },
        ],
      });
    }

    const where: Prisma.CustomerWhereInput = { AND: conditions };
    const orderBy = {
      [query.sortBy === "businessId"
        ? "business_id"
        : query.sortBy === "name"
          ? "name"
          : "createdAt"]: query.sortOrder,
    } satisfies Prisma.CustomerOrderByWithRelationInput;
    const [records, total] = await prisma.$transaction([
      prisma.customer.findMany({
        where,
        select: customerSummarySelect,
        orderBy,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.customer.count({ where }),
    ]);

    return { data: records.map(toCustomerView), total };
  }

  async findByIdOrBusinessId(identifier: string): Promise<CustomerDetail | null> {
    const record = await prisma.customer.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: customerDetailSelect,
    });
    return record ? toCustomerDetail(record) : null;
  }

  async findByBusinessId(businessId: string): Promise<CustomerView | null> {
    const record = await prisma.customer.findFirst({
      where: { business_id: businessId, deletedAt: null },
      select: customerSummarySelect,
    });
    return record ? toCustomerView(record) : null;
  }

  async create(input: CustomerInput): Promise<CustomerView> {
    const packageRecord = await prisma.websitePackage.findFirst({
      where: { name: input.packageName, tier: input.customerType, active: true },
      select: { id: true, speed: true },
    });

    const record = await prisma.customer.create({
      data: {
        business_id: input.businessId,
        type: input.customerType,
        name: input.fullName,
        email: input.email,
        mobile: input.mobile,
        status: input.status,
        package_name: input.packageName,
        ...(input.area
          ? {
              addresses: {
                create: {
                  label: "Service address",
                  address_line_1: input.area,
                  area: input.area,
                  is_primary: true,
                },
              },
            }
          : {}),
        ...(input.contacts?.length
          ? {
              contacts: {
                create: input.contacts.map((contact) => ({
                  name: contact.name,
                  role: contact.role,
                  email: contact.email,
                  mobile: contact.mobile,
                  is_primary: contact.isPrimary ?? false,
                })),
              },
            }
          : {}),
        ...(input.packageName
          ? {
              packages: {
                create: {
                  package_name: input.packageName,
                  speed: packageRecord?.speed ?? undefined,
                  website_package_id: packageRecord?.id,
                  active: true,
                },
              },
              services: {
                create: {
                  service_type: "INTERNET",
                  package_name: input.packageName,
                  status: serviceStatusForCustomer(input.status),
                  start_date: new Date(),
                },
              },
            }
          : {}),
      },
      select: customerSummarySelect,
    });
    return toCustomerView(record);
  }

  async update(identifier: string, input: CustomerUpdateInput): Promise<CustomerView | null> {
    const existing = await prisma.customer.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: { id: true },
    });
    if (!existing) return null;

    return prisma.$transaction(async (transaction) => {
      if (input.area) {
        await transaction.customerAddress.updateMany({
          where: { customer_id: existing.id, is_primary: true, deletedAt: null },
          data: { is_primary: false },
        });
        await transaction.customerAddress.create({
          data: {
            customer_id: existing.id,
            label: "Service address",
            address_line_1: input.area,
            area: input.area,
            is_primary: true,
          },
        });
      }

      const record = await transaction.customer.update({
        where: { id: existing.id },
        data: {
          ...(input.customerType ? { type: input.customerType } : {}),
          ...(input.fullName ? { name: input.fullName } : {}),
          ...(input.email ? { email: input.email } : {}),
          ...(input.mobile ? { mobile: input.mobile } : {}),
          ...(input.status ? { status: input.status } : {}),
        },
        select: customerSummarySelect,
      });
      return toCustomerView(record);
    });
  }

  async deactivate(identifier: string): Promise<CustomerView | null> {
    const record = await prisma.customer.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: { id: true },
    });
    if (!record) return null;

    const updated = await prisma.customer.update({
      where: { id: record.id },
      data: { status: "INACTIVE", deletedAt: new Date() },
      select: customerSummarySelect,
    });
    return toCustomerView(updated);
  }

  async getServicePackageTarget(
    customerIdentifier: string,
    customerServiceId: string,
    websitePackageId: string,
  ): Promise<CustomerServicePackageTarget | null> {
    const customer = await prisma.customer.findFirst({
      where: {
        deletedAt: null,
        OR: [{ id: customerIdentifier }, { business_id: customerIdentifier }],
      },
      select: { id: true, type: true },
    });
    if (!customer) return null;

    const [service, websitePackage] = await Promise.all([
      prisma.customerService.findFirst({
        where: { id: customerServiceId, customer_id: customer.id, deletedAt: null },
        select: { id: true, status: true },
      }),
      prisma.websitePackage.findFirst({
        where: { id: websitePackageId, active: true, tier: customer.type },
        select: { id: true, name: true, speed: true },
      }),
    ]);
    if (!service || !websitePackage || service.status === "TERMINATED") return null;
    return {
      customerId: customer.id,
      customerServiceId: service.id,
      websitePackageId: websitePackage.id,
      packageName: websitePackage.name,
      speed: websitePackage.speed,
    };
  }
}

export const customerTypeValues: CustomerType[] = ["HOME", "SME", "CORPORATE"];
