import type { CustomerStatus, CustomerType } from "@prisma/client";

export type CustomerListQuery = {
  search?: string;
  customerType?: CustomerType;
  status?: CustomerStatus;
  active?: boolean;
  page: number;
  limit: number;
  sortBy: "createdAt" | "businessId" | "name";
  sortOrder: "asc" | "desc";
};

export type CustomerInput = {
  businessId: string;
  customerType: CustomerType;
  fullName: string;
  email: string;
  mobile: string;
  status: CustomerStatus;
  packageName: string;
  area: string;
  contacts?: Array<{
    name: string;
    role?: string;
    email?: string;
    mobile?: string;
    isPrimary?: boolean;
  }>;
};

export type CustomerUpdateInput = Partial<Omit<CustomerInput, "businessId" | "packageName">>;
export type CustomerServicePackageTarget = {
  customerId: string;
  customerServiceId: string;
  websitePackageId: string;
  packageName: string;
  speed: string | null;
};

export type CustomerView = {
  id: string;
  businessId: string;
  customerType: CustomerType;
  fullName: string;
  email: string;
  mobile: string;
  status: CustomerStatus;
  packageName: string;
  area: string;
  createdAt: string;
};

export type CustomerDetail = CustomerView & {
  contacts: Array<{
    id: string;
    name: string;
    role: string | null;
    email: string | null;
    mobile: string | null;
    isPrimary: boolean;
  }>;
  services: Array<{
    id: string;
    serviceType: string;
    packageName: string | null;
    status: string | null;
    startDate: string | null;
    endDate: string | null;
  }>;
  packages: Array<{
    id: string;
    packageName: string;
    speed: string | null;
    billingCycle: string | null;
    active: boolean;
    websitePackage: { id: string; businessId: string; name: string; tier: string | null } | null;
  }>;
  subscriptions: Array<{
    id: string;
    packageName: string;
    billingCycle: string | null;
    status: string | null;
    startDate: string | null;
    websitePackage: { id: string; businessId: string; name: string; tier: string | null } | null;
  }>;
  communicationLogs: Array<{
    id: string;
    direction: string | null;
    type: string | null;
    result: string | null;
    note: string | null;
    createdAt: string;
  }>;
  tickets: Array<{
    id: string;
    businessId: string;
    status: string;
    category: string | null;
    issue: string | null;
    priority: string | null;
    createdAt: string;
  }>;
};

export interface CustomerRepository {
  list(query: CustomerListQuery): Promise<{ data: CustomerView[]; total: number }>;
  findByIdOrBusinessId(identifier: string): Promise<CustomerDetail | null>;
  findByBusinessId(businessId: string): Promise<CustomerView | null>;
  create(input: CustomerInput): Promise<CustomerView>;
  update(identifier: string, input: CustomerUpdateInput): Promise<CustomerView | null>;
  deactivate(identifier: string): Promise<CustomerView | null>;
  getServicePackageTarget(
    customerIdentifier: string,
    customerServiceId: string,
    websitePackageId: string,
  ): Promise<CustomerServicePackageTarget | null>;
}
