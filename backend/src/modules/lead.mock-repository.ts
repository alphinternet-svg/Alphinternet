import { LeadRepositoryError } from "./lead.types.js";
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

const leads: LeadDetail[] = [
  {
    id: "LEAD-3018",
    businessId: "LEAD-3018",
    name: "Asha Rahman",
    customerType: "HOME",
    source: "Website",
    mobile: "+880 1701-100200",
    email: "asha@example.com",
    area: "Dhanmondi",
    packageName: "Home 100",
    assigned: "Nusrat Jahan",
    assignedEmployeeId: null,
    status: "NEW",
    followUpAt: "2026-10-04T00:00:00.000Z",
    notes: "Asked about installation timeline",
    convertedCustomer: null,
    createdAt: "2026-10-02T00:00:00.000Z",
    assignedEmployee: null,
    assignments: [],
    followUps: [],
    communications: [],
    customer: null,
    statusHistory: [
      { status: "NEW", note: "Lead created.", createdAt: "2026-10-02T00:00:00.000Z" },
    ],
  },
  {
    id: "LEAD-3017",
    businessId: "LEAD-3017",
    name: "BrightPath Studio",
    customerType: "SME",
    source: "Referral",
    mobile: "+880 1712-222333",
    email: "hello@brightpath.example",
    area: "Gulshan",
    packageName: "Business 100",
    assigned: "Tanvir Ahmed",
    assignedEmployeeId: null,
    status: "QUALIFIED",
    followUpAt: "2026-10-03T00:00:00.000Z",
    notes: "Needs static IP for VPN",
    convertedCustomer: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    assignedEmployee: null,
    assignments: [],
    followUps: [],
    communications: [],
    customer: null,
    statusHistory: [{ status: "QUALIFIED", note: null, createdAt: "2026-10-01T00:00:00.000Z" }],
  },
  {
    id: "LEAD-3016",
    businessId: "LEAD-3016",
    name: "Eastern Textiles",
    customerType: "CORPORATE",
    source: "Field / Offline",
    mobile: "+880 1813-555666",
    email: "procurement@eastern.example",
    area: "Narayanganj",
    packageName: "Enterprise Connectivity",
    assigned: "Farhan Kabir",
    assignedEmployeeId: null,
    status: "NEGOTIATION",
    followUpAt: "2026-10-05T00:00:00.000Z",
    notes: "Three-site quote requested",
    convertedCustomer: null,
    createdAt: "2026-09-30T00:00:00.000Z",
    assignedEmployee: null,
    assignments: [],
    followUps: [],
    communications: [],
    customer: null,
    statusHistory: [{ status: "NEGOTIATION", note: null, createdAt: "2026-09-30T00:00:00.000Z" }],
  },
  {
    id: "LEAD-3015",
    businessId: "LEAD-3015",
    name: "Sadia Islam",
    customerType: "HOME",
    source: "Facebook",
    mobile: "+880 1914-777888",
    email: "sadia@example.com",
    area: "Mirpur",
    packageName: "Home 50",
    assigned: "Unassigned",
    assignedEmployeeId: null,
    status: "CONTACTED",
    followUpAt: "2026-10-06T00:00:00.000Z",
    notes: "Requested evening call",
    convertedCustomer: null,
    createdAt: "2026-09-29T00:00:00.000Z",
    assignedEmployee: null,
    assignments: [],
    followUps: [],
    communications: [],
    customer: null,
    statusHistory: [{ status: "CONTACTED", note: null, createdAt: "2026-09-29T00:00:00.000Z" }],
  },
];

const mockEmployees = new Map([
  ["demo-employee-1", { name: "Nusrat Jahan", businessId: "EMP-001" }],
  ["demo-employee-2", { name: "Tanvir Ahmed", businessId: "EMP-002" }],
  ["demo-employee-3", { name: "Farhan Kabir", businessId: "EMP-003" }],
]);

function asView(lead: LeadDetail): LeadView {
  const {
    assignments: _assignments,
    followUps: _followUps,
    communications: _communications,
    assignedEmployee: _assignedEmployee,
    customer: _customer,
    statusHistory: _statusHistory,
    ...view
  } = lead;
  return view;
}

export class MockLeadRepository implements LeadRepository {
  async list(query: LeadListQuery): Promise<{ data: LeadView[]; total: number }> {
    const filtered = leads
      .filter((lead) => !query.status || lead.status === query.status)
      .filter((lead) => !query.customerType || lead.customerType === query.customerType)
      .filter((lead) => !query.source || lead.source.toLowerCase() === query.source.toLowerCase())
      .filter(
        (lead) =>
          query.assigned === undefined || (lead.assignedEmployeeId !== null) === query.assigned,
      )
      .filter((lead) => !query.createdFrom || new Date(lead.createdAt) >= query.createdFrom)
      .filter((lead) => !query.createdTo || new Date(lead.createdAt) <= query.createdTo)
      .filter((lead) => {
        if (!query.search) return true;
        const search = query.search.toLowerCase();
        return [lead.id, lead.name, lead.email, lead.mobile, lead.source, lead.area].some((value) =>
          value.toLowerCase().includes(search),
        );
      })
      .sort((left, right) => {
        const leftValue =
          query.sortBy === "name"
            ? left.name
            : query.sortBy === "status"
              ? left.status
              : query.sortBy === "followUpAt"
                ? (left.followUpAt ?? "")
                : left.createdAt;
        const rightValue =
          query.sortBy === "name"
            ? right.name
            : query.sortBy === "status"
              ? right.status
              : query.sortBy === "followUpAt"
                ? (right.followUpAt ?? "")
                : right.createdAt;
        return leftValue.localeCompare(rightValue) * (query.sortOrder === "asc" ? 1 : -1);
      });
    const start = (query.page - 1) * query.limit;
    return { data: filtered.slice(start, start + query.limit).map(asView), total: filtered.length };
  }

  async findByIdOrBusinessId(identifier: string): Promise<LeadDetail | null> {
    return leads.find((lead) => lead.id === identifier || lead.businessId === identifier) ?? null;
  }

  async create(input: LeadInput): Promise<LeadDetail> {
    const now = new Date().toISOString();
    const businessId = input.businessId ?? `LEAD-${randomUUID().toUpperCase()}`;
    if (leads.some((lead) => lead.businessId === businessId)) {
      throw new LeadRepositoryError("duplicate_business_id", 409);
    }
    const status = input.status ?? "NEW";
    const lead: LeadDetail = {
      id: businessId,
      businessId,
      name: input.name,
      mobile: input.mobile ?? "",
      email: input.email ?? "",
      customerType: input.customerType,
      source: input.source,
      area: input.area ?? "",
      packageName: "",
      assigned: "Unassigned",
      assignedEmployeeId: null,
      status,
      notes: input.notes ?? "",
      followUpAt: input.followUpAt?.toISOString() ?? null,
      convertedCustomer: null,
      createdAt: now,
      assignedEmployee: null,
      assignments: [],
      followUps: input.followUpAt
        ? [
            {
              id: randomUUID(),
              dueAt: input.followUpAt.toISOString(),
              note: input.notes ?? null,
              status: "PENDING",
              createdAt: now,
            },
          ]
        : [],
      communications: [],
      customer: null,
      statusHistory: [{ status, note: "Lead created.", createdAt: now }],
    };
    leads.unshift(lead);
    return lead;
  }

  async update(identifier: string, input: LeadUpdateInput): Promise<LeadDetail | null> {
    const lead = leads.find((entry) => entry.id === identifier || entry.businessId === identifier);
    if (!lead) return null;
    if (input.name !== undefined) lead.name = input.name;
    if (input.mobile !== undefined) lead.mobile = input.mobile;
    if (input.email !== undefined) lead.email = input.email;
    if (input.customerType !== undefined) {
      lead.customerType = input.customerType;
    }
    if (input.source !== undefined) lead.source = input.source;
    if (input.area !== undefined) lead.area = input.area;
    if (input.notes !== undefined) lead.notes = input.notes;
    if (input.followUpAt !== undefined) {
      lead.followUpAt = input.followUpAt.toISOString();
      lead.followUps.unshift({
        id: randomUUID(),
        dueAt: lead.followUpAt,
        note: input.notes ?? null,
        status: "PENDING",
        createdAt: new Date().toISOString(),
      });
    }
    return lead;
  }

  async assign(identifier: string, input: LeadAssignmentInput): Promise<LeadDetail | null> {
    const lead = leads.find((entry) => entry.id === identifier || entry.businessId === identifier);
    if (!lead) return null;
    const employee = mockEmployees.get(input.employeeId);
    if (!employee) throw new LeadRepositoryError("employee_not_found", 404);
    const now = new Date().toISOString();
    lead.assigned = employee.name;
    lead.assignedEmployeeId = employee.businessId;
    lead.assignedEmployee = {
      id: input.employeeId,
      businessId: employee.businessId,
      fullName: employee.name,
      email: null,
    };
    lead.assignments.unshift({
      id: randomUUID(),
      employeeId: input.employeeId,
      employeeName: employee.name,
      assignedAt: now,
      status: "ASSIGNED",
    });
    if (input.followUpAt) {
      lead.followUpAt = input.followUpAt.toISOString();
      lead.followUps.unshift({
        id: randomUUID(),
        dueAt: lead.followUpAt,
        note: input.note ?? null,
        status: "PENDING",
        createdAt: now,
      });
    }
    if (lead.status === "NEW") {
      lead.status = "ASSIGNED";
      lead.statusHistory.unshift({ status: "ASSIGNED", note: "Lead assigned.", createdAt: now });
    }
    return lead;
  }

  async updateStatus(
    identifier: string,
    status: LeadDetail["status"],
    note?: string,
  ): Promise<LeadDetail | null> {
    const lead = leads.find((entry) => entry.id === identifier || entry.businessId === identifier);
    if (!lead) return null;
    if (lead.status !== status) {
      lead.status = status;
      lead.statusHistory.unshift({
        status,
        note: note ?? null,
        createdAt: new Date().toISOString(),
      });
    }
    return lead;
  }

  async convert(identifier: string): Promise<LeadConversion | null> {
    const lead = leads.find((entry) => entry.id === identifier || entry.businessId === identifier);
    if (!lead) return null;
    if (lead.convertedCustomer) {
      return {
        lead,
        customer: {
          id: lead.convertedCustomer,
          businessId: lead.convertedCustomer,
          name: lead.customer?.name ?? lead.name,
          type: lead.customerType ?? "HOME",
          reused: true,
        },
      };
    }
    const customerId = `mock-customer-${randomUUID()}`;
    lead.status = "WON";
    lead.convertedCustomer = customerId;
    lead.customer = {
      id: customerId,
      businessId: customerId,
      name: lead.name,
      type: lead.customerType ?? "HOME",
    };
    lead.statusHistory.unshift({
      status: "WON",
      note: "Lead converted to customer.",
      createdAt: new Date().toISOString(),
    });
    return {
      lead,
      customer: { ...lead.customer, reused: false },
    };
  }
}
import { randomUUID } from "node:crypto";
