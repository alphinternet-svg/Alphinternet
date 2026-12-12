/**
 * Data access layer. Every function returns a Promise so mock data can later be
 * swapped for real API calls without touching UI components.
 */
import { queryOptions } from "@tanstack/react-query";
import * as mock from "@/data/mock";
import type { AdminRecord } from "@/data/mock-admin";
import {
  createPersistedMockRecord,
  readPersistedAdminCollections,
  updatePersistedMockRecord,
} from "@/services/admin-mock-service";
import { backendRequest } from "@/services/backend-api";
import type { ConnectionRequest, InternetPackage, Segment } from "@/types";

const delay = <T>(value: T, ms = 150) => new Promise<T>((r) => setTimeout(() => r(value), ms));

let sharedMockStateReady = false;

export function activateSharedMockState() {
  sharedMockStateReady = true;
}

function publicCollections() {
  return sharedMockStateReady ? readPersistedAdminCollections() : undefined;
}

function orderedCmsRows(rows: AdminRecord[]): AdminRecord[] {
  return [...rows].sort(
    (left, right) =>
      Number(left["sortOrder"] ?? rows.indexOf(left)) -
      Number(right["sortOrder"] ?? rows.indexOf(right)),
  );
}

function segmentFromAdmin(value: unknown): Segment {
  const normalized = String(value ?? "").toLowerCase();
  return normalized === "sme" || normalized === "corporate" ? normalized : "home";
}

function segmentFromBackend(value: string | null): Segment | null {
  const normalized = value?.toLowerCase();
  return normalized === "home" || normalized === "sme" || normalized === "corporate"
    ? normalized
    : null;
}

function publicPackages(): InternetPackage[] {
  const rows = publicCollections()?.["packages"];
  if (!rows) return mock.packages;
  const campaigns = orderedCmsRows(publicCollections()?.["campaigns"] ?? []);
  const current = mock.packages.map((item) => {
    const saved = rows.find((row) => String(row.name).toLowerCase() === item.name.toLowerCase());
    if (!saved) return item;
    const campaign = campaigns.find(
      (row) =>
        String(row.package ?? "").toLowerCase() === item.name.toLowerCase() &&
        row.status === "ACTIVE",
    );
    const features = String(saved["features"] ?? "")
      .split(/[,\n]/)
      .map((feature) => feature.trim())
      .filter(Boolean);
    const { campaignId: _defaultCampaignId, ...basePackage } = item;
    return {
      ...basePackage,
      category: segmentFromAdmin(saved.type),
      speed: Number.parseInt(String(saved.speed ?? item.speed), 10) || item.speed,
      price: Number(saved["price"] ?? item.price) || item.price,
      installationCharge: Number(saved.installation ?? item.installationCharge),
      ...(features.length ? { features } : {}),
      ...(campaign ? { campaignId: String(campaign.id) } : {}),
      popular: saved["popular"] === true || String(saved["popular"]).toLowerCase() === "true",
      active: saved.status === "PUBLISHED",
    };
  });
  const added: InternetPackage[] = orderedCmsRows(rows)
    .filter(
      (row) =>
        !mock.packages.some((item) => item.name.toLowerCase() === String(row.name).toLowerCase()),
    )
    .filter((row) => row.status === "PUBLISHED")
    .map((row) => ({
      id: String(row.id),
      category: segmentFromAdmin(row.type),
      name: String(row.name ?? "Internet package"),
      speed: Number.parseInt(String(row.speed ?? ""), 10) || 50,
      price: Number(row["price"] ?? 0),
      billingCycle: "Monthly" as const,
      installationCharge: Number(row.installation ?? 0),
      features: String(row["features"] ?? "Unlimited data, 24/7 customer support")
        .split(/[,\n]/)
        .map((feature) => feature.trim())
        .filter(Boolean),
      terms: ["Prices include VAT", "Availability depends on coverage"],
      popular: row["popular"] === true || String(row["popular"]).toLowerCase() === "true",
      availability: "available" as const,
      active: true,
    }));
  return [...current, ...added];
}

function publicCampaigns() {
  const rows = publicCollections()?.["campaigns"];
  if (!rows) return mock.campaigns;
  return orderedCmsRows(rows).map((row) => {
    const segment = segmentFromAdmin(row.target);
    const pkg = publicPackages().find(
      (item) => item.name.toLowerCase() === String(row.package ?? "").toLowerCase(),
    );
    return {
      id: String(row.id),
      title: String(row.name ?? "ALPHINTERNET offer"),
      headline: `${String(row.discount ?? "Special offer")} on ${String(row.package ?? "selected packages")}`,
      description: `${String(row.name ?? "Limited-time offer")} for ${segment} customers.`,
      targetSegment: segment,
      packageId: pkg?.id ?? "",
      discount: String(row.discount ?? ""),
      offerPrice: pkg?.price ?? 0,
      startDate: String(row.startDate ?? ""),
      endDate: String(row.endDate ?? ""),
      active: row.status === "ACTIVE",
    };
  });
}

function publicCoverage() {
  const rows = publicCollections()?.["coverage"];
  if (!rows) return mock.coverageAreas;
  return orderedCmsRows(rows).map((row, index) => {
    const fallback = mock.coverageAreas.find(
      (area) => area.name.toLowerCase() === String(row.name).toLowerCase(),
    );
    const status = String(row.status ?? "").toLowerCase();
    return {
      id: String(row.id),
      name: String(row.name ?? "Coverage area"),
      district: String(row.district ?? ""),
      division: String(row.division ?? ""),
      status: (["active", "coming_soon", "not_available"].includes(status)
        ? status
        : "not_available") as (typeof mock.coverageAreas)[number]["status"],
      x: fallback?.x ?? 14 + ((index * 19) % 72),
      y: fallback?.y ?? 20 + ((index * 23) % 65),
    };
  });
}

async function getPortalSnapshot() {
  const response = await backendRequest<{
    data: {
      customer: {
        id: string;
        name: string;
        mobile: string | null;
        email: string | null;
        status: string;
        address: {
          address_line_1: string;
          address_line_2: string | null;
          city: string | null;
          area: string | null;
          district: string | null;
          division: string | null;
          postal_code: string | null;
        } | null;
      };
      primaryServiceId: string | null;
      services: Array<{
        id: string;
        packageName: string | null;
        status: string;
        startDate: string | null;
        ipv4Addresses: string[];
      }>;
      billing: { totalOutstanding: number; overdueAmount: number; status: string };
      invoices: Array<{
        id: string;
        period: string;
        total: number;
        dueAmount: number;
        dueDate: string | null;
        status: string;
        effectiveStatus: string;
      }>;
      payments: Array<{
        id: string;
        number: string;
        amount: number;
        method: string | null;
        status: string;
        paidAt: string | null;
        createdAt: string;
      }>;
      tickets: Array<{
        id: string;
        subject: string;
        priority: string;
        status: string;
        createdAt: string;
        updatedAt: string;
        messages: Array<{ id: string; body: string; createdAt: string; sender: string }>;
      }>;
    };
  }>("/customer-portal");
  return response.data;
}

export const api = {
  getPackages: async (segment?: Segment) => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{
        data: Array<{
          id: string;
          name: string;
          tier: string | null;
          price: string | null;
          speed: string | null;
          features: string[];
          popular: boolean;
        }>;
      }>("/website/public/packages");
      return response.data
        .flatMap((item) => {
          const category = segmentFromBackend(item.tier);
          const speed = Number.parseInt(item.speed ?? "", 10);
          if (!category || item.price === null || !Number.isFinite(speed) || speed <= 0) return [];
          return [{
            id: item.id,
            category,
            name: item.name,
            speed,
            price: Number(item.price),
            billingCycle: "Monthly" as const,
            installationCharge: 0,
            features: item.features,
            terms: [],
            popular: item.popular,
            availability: "available" as const,
            active: true,
          }];
        })
        .filter((item) => !segment || item.category === segment);
    }
    return delay(publicPackages().filter((p) => p.active && (!segment || p.category === segment)));
  },
  getCampaigns: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{
        data: Array<{
          id: string;
          name: string;
          target: string | null;
          packageName: string | null;
          packageId: string;
          packageTier: string | null;
          discount: string;
          offerPrice: string | null;
          startDate: string;
          endDate: string;
        }>;
      }>("/website/public/campaigns");
      return response.data.flatMap((campaign) => {
        const target = campaign.target?.toLowerCase();
        const targetSegment = segmentFromBackend(
          target && target !== "all" ? target : campaign.packageTier,
        );
        if (!targetSegment) return [];
        return {
          id: campaign.id,
          title: campaign.name,
          headline: `${campaign.discount || "Special offer"} on ${campaign.packageName ?? "selected packages"}`,
          description: campaign.name,
          targetSegment,
          packageId: campaign.packageId,
          discount: campaign.discount,
          offerPrice: Number(campaign.offerPrice ?? 0),
          startDate: campaign.startDate.slice(0, 10),
          endDate: campaign.endDate.slice(0, 10),
          active: true,
        };
      });
    }
    const today = new Date();
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    return delay(
      publicCampaigns().filter((c) => c.active && c.startDate <= date && c.endDate >= date),
    );
  },
  getCoverageAreas: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.coverageAreas }>("/website/public/coverage");
      return response.data;
    }
    return delay(publicCoverage());
  },
  searchCoverage: (q: string) => {
    const term = q.trim().toLowerCase();
    if (import.meta.env.PROD) {
      return api.getCoverageAreas().then((areas) =>
        term ? areas.filter((area) => `${area.name} ${area.district}`.toLowerCase().includes(term)) : [],
      );
    }
    return delay(term ? publicCoverage().filter((a) => `${a.name} ${a.district}`.toLowerCase().includes(term)) : [], 350);
  },
  getStatistics: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.statistics }>("/website/public/statistics");
      return response.data;
    }
    const content = publicCollections()?.["websiteContent"];
    const rows = content?.filter(
      (row) => row.status === "PUBLISHED" && String(row.name).toLowerCase().includes("count"),
    );
    return delay(
      content
        ? orderedCmsRows(rows ?? []).map((row) => ({
            id: row.id,
            value: String(row.value ?? ""),
            label:
              String(row.name ?? "")
                .replace(/count/i, "")
                .trim() || String(row.name),
          }))
        : mock.statistics,
    );
  },
  getBenefits: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.benefits }>("/website/public/benefits");
      return response.data;
    }
    return delay(mock.benefits);
  },
  getServices: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.services }>("/website/public/services");
      return response.data;
    }
    return delay(mock.services);
  },
  getTestimonials: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.testimonials }>("/website/public/testimonials");
      return response.data;
    }
    const content = publicCollections()?.["testimonials"];
    const rows = content?.filter((row) => row.status === "PUBLISHED");
    return delay(
      rows?.length
        ? orderedCmsRows(rows).map((row) => ({
            id: String(row.id),
            name: String(row.name ?? ""),
            role: String(row.role ?? ""),
            quote: String(row.quote ?? ""),
            segment: segmentFromAdmin(row["segment"]),
          }))
        : rows
          ? []
          : mock.testimonials,
    );
  },
  getFaqs: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{ data: typeof mock.faqs }>("/website/public/faqs");
      return response.data;
    }
    const content = publicCollections()?.["faqs"];
    const rows = content?.filter((row) => row.status === "PUBLISHED");
    return delay(
      rows?.length
        ? orderedCmsRows(rows).map((row) => ({
            id: String(row.id),
            question: String(row["question"] ?? ""),
            answer: String(row["answer"] ?? ""),
          }))
        : rows
          ? []
          : mock.faqs,
    );
  },
  getBanners: async () => {
    if (import.meta.env.PROD) {
      const response = await backendRequest<{
        data: Array<{ id: string; title: string; message: string }>;
      }>("/website/public/banners");
      return response.data;
    }
    const date = new Date().toISOString().slice(0, 10);
    const rows = publicCollections()?.["banners"] ?? [];
    return delay(
      orderedCmsRows(rows)
        .filter(
          (row) =>
            row.status === "PUBLISHED" &&
            String(row.startDate ?? "") <= date &&
            String(row.endDate ?? "") >= date,
        )
        .sort((left, right) => Number(left["sortOrder"] ?? 0) - Number(right["sortOrder"] ?? 0))
        .map((row) => ({
          id: row.id,
          title: String(row.title ?? ""),
          message: String(row["message"] ?? ""),
        })),
    );
  },
  submitConnectionRequest: async (req: ConnectionRequest) => {
    const packages = await api.getPackages();
    const pkg = packages.find((item) => item.id === req.packageId);
    const response = await backendRequest<{
      data: { businessId: string; status: string };
      message: string;
    }>("/connection-requests", {
      method: "POST",
      body: JSON.stringify({
        name: req.fullName.trim(),
        mobile: req.mobile.trim(),
        email: req.email.trim(),
        customerType: req.customerType.toUpperCase(),
        area: req.area.trim(),
        address: req.address.trim(),
        packageId: req.packageId || undefined,
        packageName: pkg?.name,
        preferredInstallationAt: req.installDate || undefined,
        message: req.message.trim(),
      }),
    });
    return { ok: true as const, reference: response.data.businessId, req };
  },
  login: async (identifier: string, password: string) => {
    if (import.meta.env.PROD) {
      await backendRequest("/customer-auth/login", {
        method: "POST",
        body: JSON.stringify({ email: identifier, password }),
      });
      return { ok: true as const };
    }
    return delay(
      identifier.length > 2 && password.length >= 4
        ? { ok: true as const }
        : { ok: false as const, error: "Invalid credentials." },
      700,
    );
  },
  portal: {
    getCustomer: () => {
      if (import.meta.env.PROD) {
        return getPortalSnapshot().then((snapshot) => {
          const customer = snapshot.customer;
          const service = snapshot.services[0];
          const address = customer.address;
          return {
            id: customer.id,
            name: customer.name,
            mobile: customer.mobile ?? "",
            email: customer.email ?? "",
            address: address
              ? [
                  address.address_line_1,
                  address.address_line_2,
                  address.area,
                  address.city,
                  address.district,
                  address.division,
                  address.postal_code,
                ]
                  .filter(Boolean)
                  .join(", ")
              : "",
            connectionStatus:
              customer.status === "SUSPENDED"
                ? ("SUSPENDED" as const)
                : customer.status === "PENDING"
                  ? ("PENDING" as const)
                  : ("ACTIVE" as const),
            packageId: service?.packageName ?? "",
            currentBill: snapshot.billing.totalOutstanding,
            dueDate:
              snapshot.invoices.find((invoice) => invoice.dueAmount > 0)?.dueDate ?? "",
            ipType: service?.ipv4Addresses.length ? "Assigned IP" : "Dynamic",
            since: service?.startDate ?? "",
          };
        });
      }
      const row = publicCollections()?.["customers"]?.find(
        (customer) => customer.id === mock.portalCustomer.id,
      );
      const pkg = row
        ? publicPackages().find(
            (item) => item.name.toLowerCase() === String(row.package).toLowerCase(),
          )
        : undefined;
      return delay(
        row
          ? {
              ...mock.portalCustomer,
              name: String(row.name ?? mock.portalCustomer.name),
              mobile: String(row.mobile ?? mock.portalCustomer.mobile),
              email: String(row.email ?? mock.portalCustomer.email),
              address: String(row.address ?? mock.portalCustomer.address),
              connectionStatus:
                row.status === "SUSPENDED"
                  ? ("SUSPENDED" as const)
                  : row.status === "PENDING"
                    ? ("PENDING" as const)
                    : ("ACTIVE" as const),
              packageId: pkg?.id ?? mock.portalCustomer.packageId,
            }
          : mock.portalCustomer,
      );
    },
    getInvoices: async () => {
      if (import.meta.env.PROD) {
        const snapshot = await getPortalSnapshot();
        return snapshot.invoices.map((invoice) => ({
          id: invoice.id,
          period: invoice.period,
          amount: invoice.dueAmount || invoice.total,
          status:
            invoice.effectiveStatus === "PAID" || invoice.status === "PAID"
              ? ("paid" as const)
              : invoice.effectiveStatus === "OVERDUE"
                ? ("overdue" as const)
                : ("due" as const),
          dueDate: invoice.dueDate ?? "",
        }));
      }
      const rows = publicCollections()?.["invoices"];
      const customer = await api.portal.getCustomer();
      const matching = rows?.filter(
        (row) =>
          String(row.customer ?? "").includes(customer.name) ||
          String(row.customer ?? "").includes(customer.id),
      );
      return delay(
        matching?.length
          ? matching.map((row) => ({
              id: String(row.id),
              period: String(row.period ?? ""),
              amount: Number(row.total ?? row.amount ?? 0),
              status:
                row.status === "PAID"
                  ? ("paid" as const)
                  : row.status === "DUE" || row.status === "REMINDER"
                    ? ("due" as const)
                    : ("overdue" as const),
              dueDate: String(row.dueDate ?? ""),
            }))
          : mock.invoices,
      );
    },
    getPayments: async () => {
      if (import.meta.env.PROD) {
        const snapshot = await getPortalSnapshot();
        return snapshot.payments.map((payment) => ({
          id: payment.number,
          date: payment.paidAt ?? payment.createdAt,
          amount: payment.amount,
          method: payment.method ?? "",
          reference: payment.number,
        }));
      }
      const rows = publicCollections()?.["payments"];
      const customer = await api.portal.getCustomer();
      const matching = rows?.filter(
        (row) =>
          String(row.customer ?? "").includes(customer.name) ||
          String(row.customer ?? "").includes(customer.id),
      );
      return delay(
        matching?.length
          ? matching.map((row) => ({
              id: String(row.id),
              date: String(row.date ?? ""),
              amount: Number(row.amount ?? 0),
              method: String(row.method ?? ""),
              reference: String(row.reference ?? ""),
            }))
          : mock.payments,
      );
    },
    getTickets: async () => {
      if (import.meta.env.PROD) {
        const snapshot = await getPortalSnapshot();
        return snapshot.tickets.map((ticket) => ({
          id: ticket.id,
          subject: ticket.subject,
          status: ["RESOLVED", "CLOSED"].includes(ticket.status)
            ? ("resolved" as const)
            : ["NEW", "OPEN", "REOPENED"].includes(ticket.status)
              ? ("open" as const)
              : ("in_progress" as const),
          updatedAt: ticket.updatedAt || ticket.createdAt,
          priority:
            ticket.priority === "HIGH" || ticket.priority === "URGENT"
              ? ("high" as const)
              : ticket.priority === "LOW"
                ? ("low" as const)
                : ("medium" as const),
        }));
      }
      const rows = publicCollections()?.["tickets"];
      const customer = await api.portal.getCustomer();
      const matching = rows?.filter(
        (row) =>
          String(row.customer ?? "").includes(customer.name) ||
          String(row.customer ?? "").includes(customer.id),
      );
      return delay(
        matching?.length
          ? matching.map((row) => ({
              id: String(row.id),
              subject: String(row.issue ?? "Support request"),
              status: ["RESOLVED", "CLOSED"].includes(String(row.status))
                ? ("resolved" as const)
                : ["NEW", "OPEN", "REOPENED"].includes(String(row.status))
                  ? ("open" as const)
                  : ("in_progress" as const),
              updatedAt: String(row.updated ?? row.created ?? ""),
              priority:
                String(row.priority).toLowerCase() === "high" ||
                String(row.priority).toLowerCase() === "urgent"
                  ? ("high" as const)
                  : String(row.priority).toLowerCase() === "low"
                    ? ("low" as const)
                    : ("medium" as const),
            }))
          : mock.tickets,
      );
    },
    getMessages: async () => {
      if (import.meta.env.PROD) {
        const snapshot = await getPortalSnapshot();
        return snapshot.tickets.flatMap((ticket) =>
          ticket.messages.map((message) => ({
            id: message.id,
            title: ticket.subject,
            body: message.body,
            date: message.createdAt,
            read: true,
          })),
        );
      }
      const rows = publicCollections()?.["communications"];
      const customer = await api.portal.getCustomer();
      const tickets = await api.portal.getTickets();
      const ticketIds = new Set(tickets.map((ticket) => ticket.id));
      const matching = rows?.filter(
        (row) =>
          (ticketIds.has(String(row.related)) || row.related === customer.id) &&
          !String(row.type ?? "")
            .toUpperCase()
            .includes("INTERNAL"),
      );
      return delay(
        matching?.length
          ? matching.map((row) => ({
              id: String(row.id),
              title: `${String(row.type ?? "Update")} · ${String(row.result ?? "")}`,
              body: String(row.note ?? ""),
              date: String(row.date ?? ""),
              read: true,
            }))
          : matching
            ? []
            : mock.messages,
      );
    },
    getServiceStatus: async () => {
      if (import.meta.env.PROD) return [];
      return delay(mock.serviceStatus);
    },
    createTicket: async (subject: string, message: string) => {
      if (import.meta.env.PROD) {
        const response = await backendRequest<{ data: { id: string; business_id: string } }>(
          "/customer-portal/tickets",
          {
            method: "POST",
            body: JSON.stringify({ subject: subject.trim(), message: message.trim() }),
          },
        );
        return response.data;
      }
      const customer = await api.portal.getCustomer();
      return createPersistedMockRecord(
        "tickets",
        {
          customer: `${customer.name} · ${customer.id}`,
          type: "HOME",
          issue: subject.trim(),
          message: message.trim(),
          priority: "MEDIUM",
          team: "Home Support L1",
          assigned: "Unassigned",
          status: "NEW",
          created: new Date().toISOString(),
          sla: "24h",
        },
        "TKT",
      );
    },
    updateCustomerProfile: (changes: {
      name?: string;
      mobile?: string;
      email?: string;
      address?: string;
    }) => {
      if (import.meta.env.PROD) {
        throw new Error("Customer profile updates are unavailable through this interface.");
      }
      return updatePersistedMockRecord("customers", mock.portalCustomer.id, changes);
    },
  },
};

export const q = {
  packages: () => queryOptions({ queryKey: ["packages"], queryFn: () => api.getPackages() }),
  campaigns: () => queryOptions({ queryKey: ["campaigns"], queryFn: api.getCampaigns }),
  coverage: () => queryOptions({ queryKey: ["coverage"], queryFn: api.getCoverageAreas }),
  statistics: () => queryOptions({ queryKey: ["statistics"], queryFn: api.getStatistics }),
  benefits: () => queryOptions({ queryKey: ["benefits"], queryFn: api.getBenefits }),
  services: () => queryOptions({ queryKey: ["services"], queryFn: api.getServices }),
  testimonials: () => queryOptions({ queryKey: ["testimonials"], queryFn: api.getTestimonials }),
  faqs: () => queryOptions({ queryKey: ["faqs"], queryFn: api.getFaqs }),
  banners: () => queryOptions({ queryKey: ["banners"], queryFn: api.getBanners }),
  customer: () =>
    queryOptions({ queryKey: ["portal", "customer"], queryFn: api.portal.getCustomer }),
  invoices: () =>
    queryOptions({ queryKey: ["portal", "invoices"], queryFn: api.portal.getInvoices }),
  payments: () =>
    queryOptions({ queryKey: ["portal", "payments"], queryFn: api.portal.getPayments }),
  tickets: () => queryOptions({ queryKey: ["portal", "tickets"], queryFn: api.portal.getTickets }),
  messages: () =>
    queryOptions({ queryKey: ["portal", "messages"], queryFn: api.portal.getMessages }),
  serviceStatus: () =>
    queryOptions({ queryKey: ["portal", "status"], queryFn: api.portal.getServiceStatus }),
};

export const formatBDT = (n: number) => `৳${n.toLocaleString("en-US")}`;
export const formatDate = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
export const formatSpeed = (mbps: number) =>
  mbps >= 1000 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`;
