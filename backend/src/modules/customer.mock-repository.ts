import type {
  CustomerDetail,
  CustomerInput,
  CustomerListQuery,
  CustomerRepository,
  CustomerUpdateInput,
  CustomerView,
} from "./customer.types.js";

const customers: CustomerView[] = [
  {
    id: "cust-1001",
    businessId: "ALP-1001",
    customerType: "HOME",
    fullName: "Maya Thompson",
    email: "maya.thompson@example.com",
    mobile: "+2348012345678",
    status: "ACTIVE",
    packageName: "Home 25",
    area: "Lagos",
    createdAt: "2026-01-12T08:30:00.000Z",
  },
  {
    id: "cust-1002",
    businessId: "ALP-1002",
    customerType: "SME",
    fullName: "Summit Foods",
    email: "ops@summitfoods.ng",
    mobile: "+2348123456789",
    status: "ACTIVE",
    packageName: "SME Pro 100",
    area: "Abuja",
    createdAt: "2026-02-18T09:15:00.000Z",
  },
];

function toDetail(customer: CustomerView): CustomerDetail {
  return {
    ...customer,
    contacts: [],
    services: [],
    packages: [],
    subscriptions: [],
    communicationLogs: [],
    tickets: [],
  };
}

export class MockCustomerRepository implements CustomerRepository {
  async list(query: CustomerListQuery): Promise<{ data: CustomerView[]; total: number }> {
    const filtered = customers
      .filter((customer) => !query.customerType || customer.customerType === query.customerType)
      .filter((customer) => !query.status || customer.status === query.status)
      .filter(
        (customer) => query.active === undefined || (customer.status === "ACTIVE") === query.active,
      )
      .filter((customer) => {
        if (!query.search) return true;
        const needle = query.search.toLowerCase();
        return [
          customer.businessId,
          customer.fullName,
          customer.email,
          customer.mobile,
          customer.area,
        ].some((value) => value.toLowerCase().includes(needle));
      })
      .sort((left, right) => {
        const leftValue =
          query.sortBy === "businessId"
            ? left.businessId
            : query.sortBy === "name"
              ? left.fullName
              : left.createdAt;
        const rightValue =
          query.sortBy === "businessId"
            ? right.businessId
            : query.sortBy === "name"
              ? right.fullName
              : right.createdAt;
        return leftValue.localeCompare(rightValue) * (query.sortOrder === "asc" ? 1 : -1);
      });
    const offset = (query.page - 1) * query.limit;

    return { data: filtered.slice(offset, offset + query.limit), total: filtered.length };
  }

  async findByIdOrBusinessId(identifier: string): Promise<CustomerDetail | null> {
    const customer = customers.find(
      (entry) => entry.id === identifier || entry.businessId === identifier,
    );
    return customer ? toDetail(customer) : null;
  }

  async findByBusinessId(businessId: string): Promise<CustomerView | null> {
    return customers.find((entry) => entry.businessId === businessId) ?? null;
  }

  async create(input: CustomerInput): Promise<CustomerView> {
    const customer: CustomerView = {
      id: `cust-${crypto.randomUUID()}`,
      businessId: input.businessId,
      customerType: input.customerType,
      fullName: input.fullName,
      email: input.email,
      mobile: input.mobile,
      status: input.status,
      packageName: input.packageName,
      area: input.area,
      createdAt: new Date().toISOString(),
    };
    customers.push(customer);
    return customer;
  }

  async update(identifier: string, input: CustomerUpdateInput): Promise<CustomerView | null> {
    const customer = customers.find(
      (entry) => entry.id === identifier || entry.businessId === identifier,
    );
    if (!customer) return null;

    if (input.customerType) customer.customerType = input.customerType;
    if (input.fullName) customer.fullName = input.fullName;
    if (input.email) customer.email = input.email;
    if (input.mobile) customer.mobile = input.mobile;
    if (input.status) customer.status = input.status;
    if (input.area) customer.area = input.area;
    return customer;
  }

  async deactivate(identifier: string): Promise<CustomerView | null> {
    const index = customers.findIndex(
      (entry) => entry.id === identifier || entry.businessId === identifier,
    );
    if (index === -1) return null;
    const [customer] = customers.splice(index, 1);
    return customer ?? null;
  }

  async getServicePackageTarget(): Promise<null> {
    return null;
  }
}
