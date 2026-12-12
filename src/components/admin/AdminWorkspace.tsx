import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  Clock3,
  FilePlus2,
  Filter,
  LoaderCircle,
  MoreHorizontal,
  Search,
  ShieldAlert,
  Trash2,
  UserRoundCheck,
  Workflow,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { adminModules, type AdminModule, type AdminRecord } from "@/data/mock-admin";
import { useAdminMock } from "@/contexts/AdminMockContext";
import { formatBDT } from "@/services/api";
import { StatusPill } from "@/components/site/StatusBadge";
import { BillingWorkspace } from "@/components/admin/BillingWorkspace";
import { ConnectionRequestsWorkspace } from "@/components/admin/ConnectionRequestsWorkspace";
import { HRMSWorkspace } from "@/components/admin/HRMSWorkspace";
import { EmployeeManagementWorkspace } from "@/components/admin/EmployeeManagementWorkspace";
import { DepartmentRosterWorkspace } from "@/components/admin/DepartmentRosterWorkspace";
import { IncidentWorkspace } from "@/components/admin/IncidentWorkspace";
import { ResellerWorkspace } from "@/components/admin/ResellerWorkspace";
import {
  AdminBackendWorkspace,
  type BackendModule,
} from "@/components/admin/AdminBackendWorkspace";
import { NocCommandCenter } from "@/components/admin/NocCommandCenter";
import { WebsiteCampaignWorkspace } from "@/components/admin/WebsiteCampaignWorkspace";
import { LiveOperationsInsights } from "@/components/admin/LiveOperationsInsights";
import { FiberPlantWorkspace } from "@/components/admin/FiberPlantWorkspace";
import { ProcurementWorkspace } from "@/components/admin/ProcurementWorkspace";

const knownModules: Record<string, AdminModule> = {
  billing: {
    title: "Billing overview",
    description: "Receivables, reminders, suspensions, and reconnection workflow.",
    collection: "invoices",
    fields: ["customer", "period", "package", "total", "dueDate", "status"],
    columns: ["id", "customer", "total", "dueDate", "status"],
    statuses: ["DUE", "REMINDER", "GRACE_PERIOD", "SUSPENDED", "PAID"],
  },
  inventory: {
    title: "Inventory overview",
    description: "Stock position, reorder risk, field allocations, and store requests.",
    collection: "inventory",
    fields: [
      "name",
      "category",
      "quantity",
      "available",
      "reserved",
      "minimum",
      "location",
      "status",
    ],
    columns: ["id", "name", "category", "quantity", "available", "reserved", "location", "status"],
    statuses: ["IN_STOCK", "LOW_STOCK", "OUT_OF_STOCK"],
  },
  "inventory/procurement": {
    title: "Suppliers & procurement",
    description: "Supplier records and purchase order approval and receiving workflow.",
    collection: "inventory",
    fields: ["supplier", "items", "status", "expectedAt", "total"],
    columns: ["id", "supplier", "status", "expectedAt", "total"],
  },
  "ftth/plant": {
    title: "Fiber plant & route map",
    description: "Georeferenced fiber routes and POP connectivity.",
    collection: "events",
    fields: ["code", "name", "sourcePop", "destinationPop", "status"],
    columns: ["code", "name", "sourcePop", "destinationPop", "status"],
  },
  field: {
    title: "Field operations",
    description: "Dispatch queue, technician availability, and jobs waiting for materials.",
    collection: "jobs",
    fields: ["ticket", "customer", "area", "pop", "technician", "scheduled", "priority", "status"],
    columns: ["id", "ticket", "customer", "area", "technician", "scheduled", "priority", "status"],
    statuses: ["PENDING", "ASSIGNED", "IN_PROGRESS", "WAITING_MATERIAL", "COMPLETED", "CANCELLED"],
  },
  noc: {
    title: "NOC dashboard",
    description: "Network health and active incidents from the live monitoring API.",
    collection: "events",
    fields: ["severity", "device", "area", "summary", "started", "owner", "status"],
    columns: ["id", "severity", "device", "area", "summary", "started", "owner", "status"],
    statuses: ["CRITICAL", "MAJOR", "MINOR", "WARNING", "RESOLVED"],
  },
  marketing: {
    title: "Marketing overview",
    description: "Manage customer acquisition opportunities and campaign follow-through.",
    collection: "leads",
    fields: ["name", "type", "source", "mobile", "area", "assigned", "status", "followUp"],
    columns: ["id", "name", "type", "source", "area", "assigned", "status", "followUp"],
    statuses: [
      "NEW",
      "ASSIGNED",
      "CONTACTED",
      "QUALIFIED",
      "NEGOTIATION",
      "QUOTATION",
      "FOLLOW-UP",
      "WON",
      "LOST",
    ],
  },
  "communication-logs": {
    title: "Communication logs",
    description: "Customer, lead, employee, and ticket communication history.",
    collection: "communications",
    fields: ["related", "employee", "type", "direction", "result", "note"],
    columns: ["id", "related", "employee", "type", "direction", "result"],
  },
  "support-queue": {
    title: "Support queue",
    description: "Unresolved tickets across customer support and technical teams.",
    collection: "tickets",
    fields: ["customer", "issue", "priority", "team", "assigned", "sla", "status"],
    columns: ["id", "customer", "issue", "priority", "team", "assigned", "sla", "status"],
    statuses: ["NEW", "OPEN", "ASSIGNED", "IN_PROGRESS", "ESCALATED", "ON_HOLD"],
  },
  "marketing/campaigns": {
    title: "Marketing campaigns",
    description: "Campaign targets, package offers, active dates, and acquisition performance.",
    collection: "campaigns",
    fields: ["name", "target", "package", "discount", "startDate", "endDate", "status"],
    columns: ["id", "name", "target", "package", "discount", "startDate", "endDate", "status"],
    statuses: ["ACTIVE", "SCHEDULED", "EXPIRED", "DRAFT"],
  },
  "marketing/offers": {
    title: "Marketing offers",
    description: "Offer content and customer segment eligibility.",
    collection: "campaigns",
    fields: ["name", "target", "package", "discount", "startDate", "endDate", "status"],
    columns: ["id", "name", "target", "package", "discount", "startDate", "endDate", "status"],
    statuses: ["ACTIVE", "SCHEDULED", "EXPIRED", "DRAFT"],
  },
  invoices: {
    title: "Invoices",
    description: "Customer billing periods, outstanding balances, and due dates.",
    collection: "invoices",
    fields: ["customer", "period", "package", "amount", "discount", "total", "dueDate", "status"],
    columns: ["id", "customer", "period", "package", "total", "dueDate", "status"],
    statuses: ["DUE", "REMINDER", "GRACE_PERIOD", "SUSPENDED", "PAID", "FAILED"],
  },
  payments: {
    title: "Payments",
    description: "Mock payment ledger. No payment gateway is connected.",
    collection: "payments",
    fields: ["customer", "invoice", "date", "amount", "method", "reference", "status"],
    columns: ["id", "customer", "invoice", "date", "amount", "method", "reference", "status"],
    statuses: ["PENDING", "PAID", "FAILED", "REFUNDED"],
  },
  escalations: {
    title: "Escalations",
    description: "Tickets requiring specialist, NOC, or management attention.",
    collection: "tickets",
    fields: ["customer", "issue", "priority", "team", "assigned", "sla", "status"],
    columns: ["id", "customer", "issue", "priority", "team", "assigned", "sla", "status"],
    statuses: ["ESCALATED", "URGENT", "CRITICAL"],
  },
  reports: {
    title: "Reports & analytics",
    description:
      "Operational reports across customer growth, SLA, collections, and field operations.",
    collection: "reports",
    fields: ["name", "owner", "period", "updated", "status"],
    columns: ["name", "summary", "period", "updated", "status"],
  },
  analytics: {
    title: "Analytics",
    description: "Business health and trend reporting using centralized demo data.",
    collection: "reports",
    fields: ["name", "owner", "period", "updated", "status"],
    columns: ["name", "summary", "period", "updated", "status"],
  },
  crm: {
    title: "Customer relationship management",
    description: "Customer accounts and the service relationships around them.",
    collection: "customers",
    fields: ["name", "type", "mobile", "email", "area", "package", "status"],
    columns: ["id", "name", "type", "mobile", "area", "package", "status", "billing"],
    statuses: ["ACTIVE", "PENDING", "SUSPENDED", "DISCONNECTED", "INACTIVE"],
  },
  settings: {
    title: "System settings",
    description: "Local interface preferences and configurable service defaults.",
    collection: "settings",
    fields: ["name", "value", "updatedBy", "status"],
    columns: ["id", "name", "value", "updatedBy", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "audit-logs": {
    title: "Audit activity",
    description: "Recent mock actions performed in this admin workspace.",
    collection: "audit",
    fields: ["title", "detail", "employee", "time", "status"],
    columns: ["id", "title", "detail", "employee", "time", "status"],
  },
  "employees/departments": {
    title: "Departments",
    description: "Organizational departments and accountable department leads.",
    collection: "departments",
    fields: ["name", "head", "employees", "status"],
    columns: ["id", "name", "head", "employees", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "employees/teams": {
    title: "Teams",
    description: "Operational, support, field, and commercial teams.",
    collection: "teams",
    fields: ["name", "department", "manager", "members", "status"],
    columns: ["id", "name", "department", "manager", "members", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "employees/designations": {
    title: "Designations",
    description: "Job titles used across ALPHINTERNET departments.",
    collection: "designations",
    fields: ["name", "department", "level", "status"],
    columns: ["id", "name", "department", "level", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "employees/levels": {
    title: "Employee levels",
    description: "Career levels and reporting bands.",
    collection: "levels",
    fields: ["name", "rank", "description", "status"],
    columns: ["id", "name", "rank", "description", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "employees/roles": {
    title: "Roles & access",
    description: "Live role catalog and permission policy boundaries enforced by the backend.",
    collection: "roles",
    fields: ["name", "scope", "permissions", "members", "status"],
    columns: ["id", "name", "scope", "permissions", "members", "status"],
    statuses: ["ACTIVE", "INACTIVE"],
  },
  "employees/permissions": {
    title: "Permission matrix",
    description: "Live permission catalog used by authenticated role and employee access policies.",
    collection: "permissions",
    fields: ["name", "area", "description", "status"],
    columns: ["id", "name", "area", "description", "status"],
    statuses: ["GRANTED", "RESTRICTED"],
  },
  "billing/packages": {
    title: "Billing packages",
    description: "Service packages and recurring monthly pricing.",
    collection: "packages",
    fields: [
      "name",
      "type",
      "speed",
      "price",
      "features",
      "popular",
      "billingCycle",
      "installation",
      "status",
    ],
    columns: [
      "id",
      "name",
      "type",
      "speed",
      "price",
      "popular",
      "billingCycle",
      "installation",
      "status",
    ],
    statuses: ["PUBLISHED", "DRAFT", "ARCHIVED"],
  },
  "billing/subscriptions": {
    title: "Subscriptions",
    description: "Customer package subscriptions and their billing lifecycle.",
    collection: "subscriptions",
    fields: ["customer", "package", "startDate", "billingCycle", "status"],
    columns: ["id", "customer", "package", "startDate", "billingCycle", "status"],
    statuses: ["ACTIVE", "PENDING", "SUSPENDED", "CANCELLED"],
  },
  "inventory/transactions": {
    title: "Inventory transactions",
    description: "Receipts, issues, returns, and adjustments across stock locations.",
    collection: "stock",
    fields: ["item", "movement", "quantity", "location", "employee", "date", "status"],
    columns: ["id", "item", "movement", "quantity", "location", "employee", "date", "status"],
    statuses: ["RECEIVED", "ISSUED", "RETURNED", "ADJUSTED"],
  },
  "field/pop": {
    title: "POP operations",
    description: "Point-of-presence locations, assigned engineers, and field workload.",
    collection: "pops",
    fields: ["name", "area", "engineer", "activeJobs", "capacity", "status"],
    columns: ["id", "name", "area", "engineer", "activeJobs", "capacity", "status"],
    statuses: ["OPERATIONAL", "DEGRADED", "MAINTENANCE"],
  },
  "field/material-requests": {
    title: "Field material requests",
    description: "Materials requested for dispatched field jobs.",
    collection: "materials",
    fields: ["item", "quantity", "requestedBy", "ticket", "job", "location", "status"],
    columns: ["id", "item", "quantity", "requestedBy", "ticket", "job", "location", "status"],
    statuses: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "ISSUED", "REJECTED", "RETURNED"],
  },
  "noc/alerts": {
    title: "Network alerts",
    description: "Active mock network alerts and their acknowledgement lifecycle.",
    collection: "events",
    fields: ["severity", "device", "area", "summary", "started", "owner", "status"],
    columns: ["id", "severity", "device", "area", "summary", "started", "owner", "status"],
    statuses: ["OPEN", "ACKNOWLEDGED", "RESOLVED"],
  },
  website: {
    title: "Website content management",
    description: "Manage public website content with preview-safe mock data.",
    collection: "websiteContent",
    fields: ["name", "value", "updatedBy", "status"],
    columns: ["id", "name", "value", "updatedBy", "status"],
    statuses: ["PUBLISHED", "DRAFT"],
  },
};

const reportNames: [string, string][] = [
  ["Customer Growth", "Subscriber movement by Home, SME, and Corporate segment"],
  ["New Connections", "Activation volume, installation time, and area coverage"],
  ["Customer Churn", "Disconnections, suspensions, and retention by area"],
  ["Revenue", "Billed revenue and collections"],
  ["Outstanding Billing", "Due accounts, reminders, and suspension risk"],
  ["Payments", "Payment method mix and reconciliation"],
  ["Ticket Volume", "Support demand by issue type, priority, and team"],
  ["Ticket SLA", "Priority targets, aging, and SLA attainment"],
  ["Resolution Time", "Time-to-resolution patterns by support group"],
  ["Employee Workload", "Assignments and active queues by employee"],
  ["Lead Conversion", "Acquisition sources, qualified leads, and conversion"],
  ["Campaign Performance", "Active campaign offers and follow-up pipeline"],
  ["Inventory Stock", "Stock position, consumption, and reorder alerts"],
  ["Material Usage", "Requested, approved, issued, and returned equipment"],
  ["Field Jobs", "Scheduled jobs, completion, and material delays"],
  ["Network Incidents", "Alert severity and time to resolution"],
];

const reportCollections: Record<string, string> = {
  "Customer Growth": "customers",
  "New Connections": "customers",
  "Customer Churn": "customers",
  Revenue: "invoices",
  "Outstanding Billing": "invoices",
  Payments: "payments",
  "Ticket Volume": "tickets",
  "Ticket SLA": "tickets",
  "Resolution Time": "tickets",
  "Employee Workload": "employees",
  "Lead Conversion": "leads",
  "Campaign Performance": "campaigns",
  "Inventory Stock": "inventory",
  "Material Usage": "materials",
  "Field Jobs": "jobs",
  "Network Incidents": "events",
};

export function AdminWorkspace({
  splat,
  initialSearch = "",
}: {
  splat: string;
  initialSearch?: string;
}) {
  const path = splat.replace(/^\/+|\/+$/g, "");
  const parts = path.split("/").filter(Boolean);
  const exactModule = adminModules[path] ?? knownModules[path];
  const candidateModulePath = parts.slice(0, -1).join("/");
  const candidateModule = adminModules[candidateModulePath] ?? knownModules[candidateModulePath];
  const entityId =
    !exactModule && candidateModule && parts.length > 1
      ? decodeURIComponent(parts[parts.length - 1]!)
      : "";
  const modulePath = entityId ? candidateModulePath : path;
  const mappedPath = modulePath === "crm" ? "crm" : modulePath;
  if (mappedPath === "ftth/plant") return <FiberPlantWorkspace />;
  if (mappedPath === "inventory/procurement") return <ProcurementWorkspace />;
  if (mappedPath === "noc" || mappedPath === "noc/events") return <NocCommandCenter />;
  if (mappedPath === "marketing/campaigns" || mappedPath === "website/campaigns") {
    return <WebsiteCampaignWorkspace kind="campaigns" />;
  }
  if (mappedPath === "marketing/offers" || mappedPath === "website/offers") {
    return <WebsiteCampaignWorkspace kind="offers" />;
  }
  if ((mappedPath === "reports" || mappedPath === "analytics") && import.meta.env.PROD) {
    return <LiveOperationsInsights />;
  }
  if (mappedPath === "connection-requests") return <ConnectionRequestsWorkspace />;
  if (mappedPath === "hrms") return <HRMSWorkspace />;
  if (mappedPath === "rosters") return <DepartmentRosterWorkspace />;
  if (mappedPath === "employees") {
    return (
      <EmployeeManagementWorkspace
        {...(entityId ? { id: entityId } : {})}
        initialSearch={initialSearch}
      />
    );
  }
  if (mappedPath === "resellers") return <ResellerWorkspace />;
  if (mappedPath === "incidents") return <IncidentWorkspace />;
  if (parts[0] === "billing" && parts[1] === "customers" && parts[2]) {
    return <BillingWorkspace page="customer-summary" id={decodeURIComponent(parts[2])} />;
  }
  const definition =
    adminModules[mappedPath] ??
    knownModules[mappedPath] ??
    moduleDefinition(mappedPath || "dashboard");

  const liveModuleByPath: Record<string, BackendModule> = {
    customers: "customers",
    crm: "customers",
    "marketing/leads": "leads",
    "marketing/follow-ups": "leads",
    tickets: "tickets",
    "support-queue": "tickets",
    escalations: "tickets",
    "employees/departments": "departments",
    "employees/teams": "teams",
    "employees/designations": "designations",
    "employees/levels": "levels",
    "employees/roles": "roles",
    "employees/permissions": "permissions",
    "communication-logs": "communication-logs",
    billing: "billing",
    "billing/invoices": "billing",
    "billing/payments": "billing",
    "billing/subscriptions": "billing",
  };
  const liveModule = liveModuleByPath[mappedPath] ?? null;

  if (liveModule) {
    if (liveModule === "billing") {
      if (mappedPath === "billing") return <BillingWorkspace page="dashboard" />;
      if (mappedPath === "billing/invoices") {
        return entityId ? (
          <BillingWorkspace page="invoice-detail" id={entityId} />
        ) : (
          <BillingWorkspace page="invoices" />
        );
      }
      if (mappedPath === "billing/payments") {
        return entityId ? (
          <BillingWorkspace page="payment-detail" id={entityId} />
        ) : (
          <BillingWorkspace page="payments" />
        );
      }
      if (mappedPath === "billing/subscriptions") {
        return entityId ? (
          <BillingWorkspace page="subscription-detail" id={entityId} />
        ) : (
          <BillingWorkspace page="subscriptions" />
        );
      }
    }
    return (
      <AdminBackendWorkspace
        path={mappedPath}
        module={liveModule}
        initialSearch={initialSearch}
        {...(entityId ? { id: entityId } : {})}
      />
    );
  }

  if (mappedPath === "reports" || mappedPath === "analytics") {
    return <ReportsWorkspace definition={definition} reportSlug={entityId} />;
  }

  if (import.meta.env.PROD) {
    return (
      <div role="alert" className="m-6 rounded-md border p-6 text-sm text-muted-foreground">
        <h1 className="font-semibold text-foreground">Workspace unavailable in production</h1>
        <p className="mt-2">
          {definition.title} is a local demo workspace without a production data source. Connect it
          to a production API before enabling it for operators.
        </p>
      </div>
    );
  }

  if (entityId)
    return <AdminRecordDetail definition={definition} id={entityId} path={mappedPath} />;
  return <AdminRecordList definition={definition} path={mappedPath} />;
}

function moduleDefinition(path: string): AdminModule {
  const title = path
    .split("/")
    .filter(Boolean)
    .map((piece) => piece.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()))
    .join(" · ");
  return {
    title,
    description: `Manage ${title.toLowerCase()} using local frontend mock data.`,
    collection: path === "website" ? "websiteContent" : "settings",
    fields: ["name", "description", "owner", "status"],
    columns: ["id", "name", "description", "owner", "status"],
    statuses: ["ACTIVE", "DRAFT", "INACTIVE"],
  };
}

function AdminRecordList({ definition, path }: { definition: AdminModule; path: string }) {
  const { records, search, createRecord, updateRecord, deleteRecord, notify, setSearch } =
    useAdminMock();
  const [filter, setFilter] = useState("ALL");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [areaFilter, setAreaFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const reorderable = path.startsWith("website/") && path !== "website/pops";
  const data = useMemo(() => {
    const rows = records[definition.collection] ?? [];
    if (!reorderable) return rows;
    return [...rows].sort(
      (left, right) =>
        Number(left["sortOrder"] ?? rows.indexOf(left)) -
        Number(right["sortOrder"] ?? rows.indexOf(right)),
    );
  }, [definition.collection, records, reorderable]);
  const previewPath =
    path === "website/packages"
      ? "/packages"
      : path === "website/campaigns" || path === "website/offers"
        ? "/offers"
        : path === "website/coverage"
          ? "/coverage"
          : path === "website/statistics"
            ? "/about"
            : path === "website/faq"
              ? "/support"
              : "/";
  const isSpecial = path === "marketing/follow-ups" || path === "escalations";

  useEffect(() => {
    const timer = window.setTimeout(() => setLoading(false), 160);
    return () => window.clearTimeout(timer);
  }, [path]);

  useEffect(() => setPage(1), [search, filter, typeFilter, areaFilter, path]);

  const filtered = useMemo(
    () =>
      data.filter((item) => {
        if (
          isSpecial &&
          path === "marketing/follow-ups" &&
          !String(item.status).includes("FOLLOW") &&
          !item.followUp
        )
          return false;
        if (
          isSpecial &&
          path === "escalations" &&
          item.status !== "ESCALATED" &&
          item.priority !== "URGENT"
        )
          return false;
        if (filter !== "ALL" && item.status !== filter) return false;
        if (typeFilter !== "ALL" && String(item.type ?? "").toUpperCase() !== typeFilter)
          return false;
        if (areaFilter !== "ALL" && String(item.area ?? item.district ?? "") !== areaFilter)
          return false;
        return `${item.id} ${Object.values(item).join(" ")}`
          .toLowerCase()
          .includes(search.trim().toLowerCase());
      }),
    [areaFilter, data, filter, isSpecial, path, search, typeFilter],
  );
  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const statusField = definition.fields.includes("status") ? "status" : undefined;
  const hasTypeFilter =
    ["customers", "crm", "marketing/leads", "marketing/follow-ups"].includes(path) ||
    path.endsWith("/packages");
  const hasAreaFilter = ["customers", "crm", "marketing/leads"].includes(path);
  const typeOptions = [
    ...new Set(data.map((item) => String(item.type ?? "").toUpperCase()).filter(Boolean)),
  ];
  const areaOptions = [
    ...new Set(data.map((item) => String(item.area ?? item.district ?? "")).filter(Boolean)),
  ];

  function changePermission(record: AdminRecord, status: string) {
    const actor = (records["employees"] ?? []).find((employee) => employee.name === "Nusrat Jahan");
    const currentRole = String(actor?.role ?? "");
    const permissionArea = String(record.area ?? "").toLowerCase();
    const isAdministrator = currentRole === "System Administrator";
    const withinManagerScope =
      currentRole === "CRM Manager" &&
      ["customers", "leads"].some((area) => permissionArea.includes(area));
    if (!isAdministrator && !withinManagerScope) {
      notify(`${currentRole || "Current user"} cannot change permissions outside their authority.`);
      return;
    }
    const reason = window.prompt(`Reason for changing ${String(record.name)} access:`);
    if (!reason?.trim()) return;
    updateRecord(definition.collection, record.id, {
      status,
      reason: reason.trim(),
      updatedBy: String(actor?.name ?? "Current employee"),
    });
  }

  function moveContentRecord(recordId: string, direction: -1 | 1) {
    const currentIndex = data.findIndex((record) => record.id === recordId);
    const targetIndex = currentIndex + direction;
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= data.length) return;
    const reordered = [...data];
    [reordered[currentIndex], reordered[targetIndex]] = [
      reordered[targetIndex]!,
      reordered[currentIndex]!,
    ];
    reordered.forEach((record, index) =>
      updateRecord(definition.collection, record.id, { sortOrder: index }),
    );
    notify("Website content order updated.");
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
      <div
        role="note"
        className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-muted-foreground"
      >
        Local demo/mock workspace: changes here are browser demo state, not PostgreSQL. Customers,
        leads, tickets, communication logs, and employees use the live backend workspaces.
      </div>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="min-w-0">
          <p className="eyebrow">Operations workspace</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{definition.title}</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{definition.description}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {path.startsWith("website/") && (
            <a
              href={previewPath}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-secondary"
            >
              <ArrowUpRight className="h-4 w-4" /> Preview public page
            </a>
          )}
          <button
            type="button"
            onClick={() => notify("List refreshed from the current mock state.")}
            className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Workflow className="h-4 w-4" /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setFormOpen(true)}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CirclePlus className="h-4 w-4" />
            {definition.createLabel ?? `Add ${definition.title.replace(/s$/, "").toLowerCase()}`}
          </button>
        </div>
      </div>

      {path.startsWith("website/") && (
        <div className="flex flex-wrap gap-2" aria-label="Website content sections">
          {[
            ["Homepage", "homepage"],
            ["Packages", "packages"],
            ["Campaigns", "campaigns"],
            ["Offers", "offers"],
            ["Coverage", "coverage"],
            ["POPs", "pops"],
            ["Statistics", "statistics"],
            ["Testimonials", "testimonials"],
            ["FAQ", "faq"],
            ["Announcements", "announcements"],
            ["Banners", "banners"],
          ].map(([label, slug]) => (
            <a
              key={slug}
              href={`/admin/website/${slug}`}
              className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${path === `website/${slug}` ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </a>
          ))}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <MiniMetric label="Records" value={String(data.length)} />
        <MiniMetric label="Matching results" value={String(filtered.length)} />
        <MiniMetric label="Current page" value={`${page} / ${pageCount}`} />
      </div>

      <section className="surface-card min-w-0 overflow-hidden">
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
          <label className="relative w-full max-w-md">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label={`Search ${definition.title.toLowerCase()}`}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={`Search ${definition.title.toLowerCase()}…`}
              className="h-10 w-full rounded-md border border-input bg-background pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            <label htmlFor="admin-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="admin-status-filter"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="h-10 min-w-36 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="ALL">All statuses</option>
              {[
                ...new Set([
                  ...data.map((item) => String(item.status ?? "")),
                  ...(definition.statuses ?? []),
                ]),
              ]
                .filter(Boolean)
                .map((status) => (
                  <option key={status} value={status}>
                    {status.replaceAll("_", " ")}
                  </option>
                ))}
            </select>
            {hasTypeFilter && (
              <label className="sr-only" htmlFor="admin-type-filter">
                Filter by customer type
              </label>
            )}
            {hasTypeFilter && (
              <select
                id="admin-type-filter"
                aria-label="Filter by customer type or package segment"
                value={typeFilter}
                onChange={(event) => setTypeFilter(event.target.value)}
                className="h-10 min-w-32 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="ALL">All types</option>
                {typeOptions.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            )}
            {hasAreaFilter && (
              <select
                aria-label="Filter by area"
                value={areaFilter}
                onChange={(event) => setAreaFilter(event.target.value)}
                className="h-10 min-w-32 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="ALL">All areas</option>
                {areaOptions.map((area) => (
                  <option key={area}>{area}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {loading ? (
          <div
            className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground"
            role="status"
          >
            <LoaderCircle className="h-4 w-4 animate-spin" /> Loading{" "}
            {definition.title.toLowerCase()}…
          </div>
        ) : rows.length === 0 ? (
          <div className="flex min-h-52 flex-col items-center justify-center px-5 text-center">
            <div className="rounded-full border bg-secondary p-3">
              <Search className="h-5 w-5 text-muted-foreground" />
            </div>
            <h2 className="mt-3 font-semibold">No matching records</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Adjust the search or status filter, or create a new record.
            </p>
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="mt-3 text-sm font-medium text-primary hover:underline"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead className="bg-secondary/45 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  {definition.columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className="whitespace-nowrap px-4 py-3 font-medium"
                    >
                      {humanize(column)}
                    </th>
                  ))}
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((record) => (
                  <tr key={record.id} className="transition-colors hover:bg-secondary/25">
                    {definition.columns.map((column) => (
                      <td key={column} className="max-w-56 px-4 py-3.5">
                        {column === "id" ? (
                          <a
                            href={`/admin/${path}/${encodeURIComponent(record.id)}`}
                            className="font-mono text-xs font-medium text-primary hover:underline"
                          >
                            {String(record[column] ?? "—")}
                          </a>
                        ) : column === "status" ||
                          column === "priority" ||
                          column === "severity" ? (
                          <StatusPill status={String(record[column] ?? "UNKNOWN")} />
                        ) : (
                          <span className="block truncate" title={String(record[column] ?? "")}>
                            {formatCell(column, record[column])}
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-1">
                        {reorderable && (
                          <>
                            <button
                              type="button"
                              aria-label={`Move ${record.id} up`}
                              title="Move up"
                              disabled={data.findIndex((item) => item.id === record.id) === 0}
                              onClick={() => moveContentRecord(record.id, -1)}
                              className="rounded p-2 text-muted-foreground hover:bg-secondary disabled:opacity-40"
                            >
                              <ArrowUp className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${record.id} down`}
                              title="Move down"
                              disabled={
                                data.findIndex((item) => item.id === record.id) === data.length - 1
                              }
                              onClick={() => moveContentRecord(record.id, 1)}
                              className="rounded p-2 text-muted-foreground hover:bg-secondary disabled:opacity-40"
                            >
                              <ArrowDown className="h-4 w-4" />
                            </button>
                          </>
                        )}
                        {statusField && definition.statuses?.length ? (
                          <label className="sr-only" htmlFor={`status-${record.id}`}>
                            Change status for {String(record.name ?? record.customer ?? record.id)}
                          </label>
                        ) : null}
                        {statusField && definition.statuses?.length ? (
                          <select
                            id={`status-${record.id}`}
                            aria-label={`Change status for ${String(record.name ?? record.customer ?? record.id)}`}
                            value={String(record.status ?? "")}
                            onChange={(event) => {
                              if (definition.collection === "permissions")
                                changePermission(record, event.target.value);
                              else
                                updateRecord(definition.collection, record.id, {
                                  status: event.target.value,
                                });
                            }}
                            className="max-w-32 rounded border border-input bg-background px-2 py-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {[...new Set([String(record.status ?? ""), ...definition.statuses!])]
                              .filter(Boolean)
                              .map((status) => (
                                <option key={status}>{status}</option>
                              ))}
                          </select>
                        ) : null}
                        <a
                          href={`/admin/${path}/${encodeURIComponent(record.id)}`}
                          aria-label={`View ${record.id}`}
                          className="rounded p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"
                        >
                          <ArrowUpRight className="h-4 w-4" />
                        </a>
                        <button
                          type="button"
                          aria-label={`Archive ${record.id}`}
                          onClick={() => {
                            if (window.confirm(`Archive ${record.id} from this mock workspace?`))
                              deleteRecord(definition.collection, record.id);
                          }}
                          className="rounded p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-col gap-3 border-t px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            Showing {filtered.length ? (page - 1) * pageSize + 1 : 0}–
            {Math.min(page * pageSize, filtered.length)} of {filtered.length} records
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous page"
              disabled={page <= 1}
              onClick={() => setPage((previous) => Math.max(1, previous - 1))}
              className="rounded border p-1.5 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span>
              Page {page} of {pageCount}
            </span>
            <button
              type="button"
              aria-label="Next page"
              disabled={page >= pageCount}
              onClick={() => setPage((previous) => Math.min(pageCount, previous + 1))}
              className="rounded border p-1.5 disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </section>

      {formOpen && (
        <CreateRecordDialog
          definition={definition}
          onClose={() => setFormOpen(false)}
          onCreate={(values) => {
            const record = createRecord(definition.collection, values);
            setFormOpen(false);
            notify(
              `${definition.title.replace(/s$/, "")} ${record.id} is ready in the mock workspace.`,
            );
          }}
        />
      )}
    </div>
  );
}

function AdminRecordDetail({
  definition,
  id,
  path,
}: {
  definition: AdminModule;
  id: string;
  path: string;
}) {
  const { records, updateRecord, createRecord, notify } = useAdminMock();
  const record = (records[definition.collection] ?? []).find((item) => item.id === id);
  const [tab, setTab] = useState("Overview");
  const [note, setNote] = useState("");
  const [direction, setDirection] = useState("OUTBOUND");
  const [contactType, setContactType] = useState("PHONE");
  const [contactResult, setContactResult] = useState("ANSWERED");
  const [followUpDate, setFollowUpDate] = useState("");
  const [relatedRecord, setRelatedRecord] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState("");
  const [materialItem, setMaterialItem] = useState("Wi-Fi 6 Router");
  const communications = (records["communications"] ?? []).filter(
    (entry) =>
      entry.related === id || entry.related === record?.customer || entry.related === record?.name,
  );

  if (!record) {
    return (
      <div className="mx-auto max-w-3xl p-6 sm:p-10">
        <Link
          to={`/admin/${path}` as never}
          className="inline-flex items-center gap-2 text-sm text-primary"
        >
          <ArrowLeft className="h-4 w-4" /> Back to {definition.title}
        </Link>
        <div className="surface-card mt-6 p-10 text-center">
          <h1 className="text-2xl font-bold">Record not found</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            This identifier does not match a record in the current mock dataset.
          </p>
        </div>
      </div>
    );
  }

  const detailRecord: AdminRecord = record;
  const customerPackages = records["packages"] ?? [];
  const relatedTickets = (records["tickets"] ?? []).filter(
    (entry) =>
      String(entry.customer ?? "").includes(id) ||
      String(entry.customer ?? "").includes(String(record.name ?? "")),
  );
  const relatedInvoices = (records["invoices"] ?? []).filter(
    (entry) =>
      String(entry.customer ?? "").includes(id) ||
      String(entry.customer ?? "").includes(String(record.name ?? "")),
  );
  const relatedComplaints = (records["complaints"] ?? []).filter(
    (entry) => entry.customer === id || entry.customer === record.name,
  );
  const customerAudit = (records["audit"] ?? []).filter((entry) =>
    String(entry["detail"] ?? "").includes(id),
  );

  const detailTabs = [
    "Overview",
    ...(path === "customers" || path === "crm"
      ? [
          "Connection",
          "Billing",
          "Tickets",
          "Communication",
          "Service History",
          "Network",
          "Installation",
          "Documents",
          "Complaints",
          "Activity",
        ]
      : path === "employees"
        ? [
            "Personal",
            "Employment",
            "Access & Permissions",
            "Tickets",
            "Customers",
            "Communication",
            "Performance",
            "Attendance",
            "Documents",
            "Login & Security",
            "Activity Log",
          ]
        : path.includes("leads")
          ? ["Customer Info", "Communication", "Follow-ups", "Notes", "Status History", "Quotation"]
          : path.includes("tickets") || path === "support-queue" || path === "escalations"
            ? [
                "Customer",
                "Diagnosis",
                "Assignment",
                "Communication",
                "Internal Remarks",
                "Status History",
                "Escalation",
                "Field Job",
                "Materials",
                "Resolution",
                "Activity Log",
              ]
            : ["Details", "Activity"]),
  ];
  const fields =
    tab === "Overview" ||
    tab === "Details" ||
    tab === "Customer Info" ||
    tab === "Connection" ||
    tab === "Personal" ||
    tab === "Personal Info" ||
    tab === "Employment"
      ? Object.entries(record).filter(
          ([key]) => key !== "id" && key !== "remarks" && key !== "address",
        )
      : tab === "Network"
        ? Object.entries(record).filter(([key]) =>
            /username|ip|olt|pon|onu|connectiontype/i.test(key),
          )
        : tab === "Installation"
          ? Object.entries(record).filter(([key]) =>
              /installation|connectiondate|activation|address|technician/i.test(key),
            )
          : ["Billing", "Tickets", "Service History", "Complaints", "Activity"].includes(tab)
            ? []
            : tab === "Internal Remarks" ||
                tab === "Diagnosis" ||
                tab === "Resolution" ||
                tab === "Notes"
              ? Object.entries(record).filter(([key]) =>
                  /remark|diagnos|resolu|note|work|address/i.test(key),
                )
              : Object.entries(record).filter(([key]) =>
                  /status|team|assigned|priority|sla|follow|date|ticket|job|material|access|role/i.test(
                    key,
                  ),
                );

  function performWorkflow() {
    if (path.includes("leads") && detailRecord.status === "WON") {
      if (detailRecord.convertedCustomer) {
        notify(`Lead is already linked to customer ${detailRecord.convertedCustomer}.`);
        return;
      }
      const mobile = String(detailRecord.mobile ?? "").trim();
      const email = String(detailRecord.email ?? "")
        .trim()
        .toLowerCase();
      const existingCustomer = (records["customers"] ?? []).find((customer) => {
        const sameMobile = mobile && String(customer.mobile ?? "").trim() === mobile;
        const sameEmail =
          email &&
          String(customer.email ?? "")
            .trim()
            .toLowerCase() === email;
        return Boolean(sameMobile || sameEmail);
      });
      if (existingCustomer) {
        updateRecord(definition.collection, id, {
          convertedCustomer: existingCustomer.id,
          status: "WON",
        });
        notify(`Already linked to customer ${existingCustomer.id}; no duplicate was created.`);
        return;
      }
      const customer = createRecord("customers", {
        name: String(detailRecord.name ?? "New customer"),
        type: String(detailRecord.type ?? "HOME"),
        mobile: String(detailRecord.mobile ?? ""),
        email: String(detailRecord.email ?? ""),
        area: String(detailRecord.area ?? ""),
        package: String(detailRecord.package ?? "Pending package"),
        status: "PENDING",
        billing: "PENDING",
        assigned: String(detailRecord.assigned ?? "Unassigned"),
        address: String(detailRecord.address ?? ""),
        connectionType: "FTTH",
        connectionDate: new Date().toISOString().slice(0, 10),
        installationDate: String(detailRecord["installDate"] ?? ""),
      });
      updateRecord(definition.collection, id, { convertedCustomer: customer.id, status: "WON" });
      communications.forEach((entry) => {
        const { id: _oldId, ...details } = entry;
        createRecord("communications", { ...details, related: customer.id, relatedLead: id });
      });
      notify(`Lead converted to customer ${customer.id}.`);
      return;
    }
    if (path === "customers" || path === "crm") {
      changeCustomerStatus(detailRecord.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED");
      return;
    }
    if (path === "employees") {
      if (detailRecord.status === "TERMINATED" || detailRecord.status === "INACTIVE") {
        notify("This employee account is already inactive.");
        return;
      }
      if (window.confirm(`Terminate ${String(detailRecord.name)} and revoke mock sessions?`)) {
        updateRecord(definition.collection, id, {
          status: "TERMINATED",
          access: "REVOKED",
          sessions: "REVOKED",
          vpn: "REVOKED",
          tokens: "REVOKED",
          panelAccess: "REVOKED",
          login: "DISABLED",
        });
        notify("Termination recorded. Mock access revoked and audit event created.");
      }
      return;
    }
    if (path.includes("tickets") || path === "support-queue" || path === "escalations") {
      const status = String(detailRecord.status);
      const transitions: Record<string, string> = {
        NEW: "OPEN",
        OPEN: "DIAGNOSING",
        DIAGNOSING: "ASSIGNED",
        ASSIGNED: "IN_PROGRESS",
        IN_PROGRESS: "RESOLVED",
        RESOLVED: "CUSTOMER_CONFIRMATION",
        CUSTOMER_CONFIRMATION: "CLOSED",
        CLOSED: "REOPENED",
        REOPENED: "DIAGNOSING",
      };
      if (status === "WAITING_MATERIAL") {
        const issued = (records["materials"] ?? []).some(
          (material) => material.ticket === id && material.status === "ISSUED",
        );
        if (!issued) {
          notify("This ticket is waiting for material to be issued from inventory.");
          return;
        }
      }
      const next =
        status === "WAITING_MATERIAL" ? "IN_PROGRESS" : (transitions[status] ?? "IN_PROGRESS");
      updateRecord(definition.collection, id, { status: next });
      notify(`Ticket moved to ${next.replaceAll("_", " ").toLowerCase()}.`);
      return;
    }
    if (definition.collection === "materials") {
      if (["REQUESTED", "PENDING_APPROVAL"].includes(String(detailRecord.status))) {
        updateRecord(definition.collection, id, { status: "APPROVED" });
        notify(`Material request ${id} approved.`);
        return;
      }
      if (detailRecord.status === "APPROVED") {
        const itemName = String(detailRecord.item ?? "");
        const quantity = Number(detailRecord.quantity ?? 1);
        const item = (records["inventory"] ?? []).find(
          (row) => String(row.name ?? "").toLowerCase() === itemName.toLowerCase(),
        );
        if (!item || Number(item.quantity ?? 0) < quantity) {
          notify(`Cannot issue ${itemName}: the store does not have enough stock.`);
          return;
        }
        const remaining = Number(item.quantity ?? 0) - quantity;
        const available = Math.max(0, Number(item.available ?? item.quantity ?? 0) - quantity);
        updateRecord("inventory", item.id, {
          quantity: remaining,
          available,
          status:
            remaining <= Number(item.minimum ?? 0)
              ? remaining === 0
                ? "OUT_OF_STOCK"
                : "LOW_STOCK"
              : "IN_STOCK",
        });
        updateRecord(definition.collection, id, { status: "ISSUED" });
        createRecord("stock", {
          item: itemName,
          movement: "ISSUED",
          quantity,
          location: String(detailRecord.location ?? item.location ?? ""),
          employee: String(detailRecord["requestedBy"] ?? "Store"),
          date: new Date().toISOString().slice(0, 10),
          status: "COMPLETED",
          request: id,
          job: String(detailRecord.job ?? ""),
        });
        const linkedJob = String(detailRecord.job ?? "");
        if (linkedJob) updateRecord("jobs", linkedJob, { status: "IN_PROGRESS" });
        const linkedTicket = String(detailRecord.ticket ?? "");
        if (linkedTicket) updateRecord("tickets", linkedTicket, { status: "IN_PROGRESS" });
        notify(`${quantity} × ${itemName} issued. Store stock is now ${remaining}.`);
        return;
      }
      if (detailRecord.status === "ISSUED") {
        const itemName = String(detailRecord.item ?? "");
        const quantity = Number(detailRecord.quantity ?? 1);
        const item = (records["inventory"] ?? []).find(
          (row) => String(row.name ?? "").toLowerCase() === itemName.toLowerCase(),
        );
        if (!item || !Number.isFinite(quantity) || quantity <= 0) {
          notify(`Cannot return ${itemName}: the request or inventory record is invalid.`);
          return;
        }
        const restored = Number(item.quantity ?? 0) + quantity;
        const available = Number(item.available ?? 0) + quantity;
        updateRecord("inventory", item.id, {
          quantity: restored,
          available,
          status: restored <= Number(item.minimum ?? 0) ? "LOW_STOCK" : "IN_STOCK",
        });
        updateRecord(definition.collection, id, { status: "RETURNED" });
        createRecord("stock", {
          item: itemName,
          movement: "RETURNED",
          quantity,
          location: String(detailRecord.location ?? item.location ?? ""),
          employee: String(detailRecord["requestedBy"] ?? "Store"),
          date: new Date().toISOString().slice(0, 10),
          status: "COMPLETED",
          request: id,
          job: String(detailRecord.job ?? ""),
        });
        notify(`${quantity} × ${itemName} returned. Store stock is now ${restored}.`);
        return;
      }
      notify(`Material request ${id} is ${String(detailRecord.status).toLowerCase()}.`);
      return;
    }
    if (path.startsWith("field/jobs")) {
      const transitions: Record<string, string> = {
        PENDING: "ASSIGNED",
        ASSIGNED: "SCHEDULED",
        SCHEDULED: "IN_PROGRESS",
        IN_PROGRESS: "COMPLETED",
      };
      const next = transitions[String(detailRecord.status)] ?? String(detailRecord.status);
      updateRecord(definition.collection, id, { status: next });
      if (next === "COMPLETED" && detailRecord.ticket) {
        updateRecord("tickets", String(detailRecord.ticket), {
          status: "RESOLVED",
          resolution: String(detailRecord.resolution ?? "Field work completed"),
        });
      }
      notify(`Field job moved to ${next.replaceAll("_", " ").toLowerCase()}.`);
      return;
    }
    if (path === "noc/events" || path === "noc/alerts") {
      const next =
        detailRecord.status === "OPEN"
          ? "ACKNOWLEDGED"
          : detailRecord.status === "ACKNOWLEDGED"
            ? "RESOLVED"
            : "OPEN";
      updateRecord(definition.collection, id, { status: next });
      if (next === "RESOLVED" && detailRecord.ticket) {
        updateRecord("tickets", String(detailRecord.ticket), {
          status: "RESOLVED",
          resolution: `Network event ${id} resolved`,
        });
      }
      notify(`Network event ${id} marked ${next.toLowerCase()}.`);
      return;
    }
    if (path.includes("invoices") && detailRecord.status !== "PAID") {
      const status = String(detailRecord.status);
      const billingTransitions: Record<string, string> = {
        DUE: "REMINDER",
        REMINDER: "GRACE_PERIOD",
        GRACE_PERIOD: "SUSPENDED",
      };
      const next = billingTransitions[status];
      if (next) {
        updateRecord(definition.collection, id, { status: next });
        if (next === "SUSPENDED") {
          const customer = (records["customers"] ?? []).find((row) =>
            String(detailRecord.customer ?? "").includes(String(row.name ?? "")),
          );
          if (customer) {
            updateRecord("customers", customer.id, { status: "SUSPENDED", billing: "OVERDUE" });
            (records["subscriptions"] ?? [])
              .filter((row) => String(row.customer).includes(customer.id))
              .forEach((subscription) =>
                updateRecord("subscriptions", subscription.id, { status: "SUSPENDED" }),
              );
          }
        }
        notify(`Invoice ${id} advanced to ${next.replaceAll("_", " ").toLowerCase()}.`);
        return;
      }
      createRecord("payments", {
        customer: String(detailRecord.customer ?? ""),
        invoice: id,
        date: new Date().toISOString().slice(0, 10),
        amount: Number(detailRecord.total ?? detailRecord.amount ?? 0),
        method: "Manual",
        reference: `DEMO-${Date.now()}`,
        status: "PAID",
      });
      updateRecord(definition.collection, id, { status: "PAID" });
      const customer = (records["customers"] ?? []).find((row) =>
        String(detailRecord.customer ?? "").includes(String(row.name ?? "")),
      );
      if (customer) {
        updateRecord("customers", customer.id, { status: "ACTIVE", billing: "PAID" });
        (records["subscriptions"] ?? [])
          .filter((row) => String(row.customer).includes(customer.id))
          .forEach((subscription) =>
            updateRecord("subscriptions", subscription.id, { status: "ACTIVE" }),
          );
      }
      notify(`Payment recorded and invoice ${id} marked paid; service reconnected.`);
      return;
    }
    if (definition.statuses?.length) {
      const current = String(detailRecord.status);
      const next =
        definition.statuses[
          (definition.statuses.indexOf(current) + 1) % definition.statuses.length
        ]!;
      updateRecord(definition.collection, id, { status: next });
    } else {
      notify("Action recorded in mock activity history.");
    }
  }

  function createFieldJob() {
    if (!path.includes("tickets") && path !== "support-queue" && path !== "escalations") {
      notify("Field jobs can be created from a support ticket.");
      return;
    }
    if (String(detailRecord["issueType"] ?? "").toUpperCase() === "LOGICAL") {
      notify("Logical issues should be assigned to NOC L2 instead of field dispatch.");
      return;
    }
    const existing = (records["jobs"] ?? []).find((job) => job.ticket === id);
    if (existing) {
      notify(`This ticket is already linked to field job ${existing.id}.`);
      return;
    }

    const job = createRecord("jobs", {
      ticket: id,
      customer: String(detailRecord.customer ?? ""),
      area: String(detailRecord.area ?? ""),
      pop: String(detailRecord.pop ?? detailRecord.area ?? "Unassigned POP"),
      engineer: "Unassigned",
      technician: "Unassigned",
      scheduled: new Date(Date.now() + 86_400_000).toISOString().slice(0, 16),
      priority: String(detailRecord.priority ?? "MEDIUM"),
      status: "ASSIGNED",
      materials: "",
      notes: String(detailRecord.issue ?? ""),
      work: String(detailRecord.issue ?? ""),
    });
    updateRecord("tickets", id, {
      job: job.id,
      status: "ASSIGNED",
      team: "POP Engineer",
      assigned: "Unassigned",
    });
    notify(`Field job ${job.id} was created and linked to ticket ${id}.`);
  }

  function escalateTicket() {
    if (!path.includes("tickets") && path !== "support-queue" && path !== "escalations") {
      notify("Escalations can only be created from a support ticket.");
      return;
    }
    const existingEvent = (records["events"] ?? []).find(
      (event) => event.ticket === id && event.status !== "RESOLVED",
    );
    if (existingEvent) {
      notify(`Ticket is already linked to active network event ${existingEvent.id}.`);
      return;
    }
    const event = createRecord("events", {
      ticket: id,
      severity: String(detailRecord.priority ?? "HIGH"),
      device: String(detailRecord.area ?? "Network operations"),
      area: String(detailRecord.area ?? ""),
      summary: String(detailRecord.issue ?? "Ticket escalated for network investigation"),
      started: new Date().toISOString(),
      owner: "NOC L2",
      status: "OPEN",
    });
    updateRecord("tickets", id, {
      status: "ESCALATED",
      team: "NOC L2",
      assigned: "NOC L2",
      networkEvent: event.id,
    });
    notify(`Ticket escalated to NOC L2 as event ${event.id}.`);
  }

  function createMaterialRequest() {
    const ticketId =
      path.includes("tickets") || path === "support-queue" || path === "escalations"
        ? id
        : String(detailRecord.ticket ?? "");
    if (!ticketId) {
      notify("A field job or linked ticket is required to request materials.");
      return;
    }
    let job = path.startsWith("field/jobs")
      ? detailRecord
      : (records["jobs"] ?? []).find((entry) => entry.ticket === ticketId);
    if (!job) {
      job = createRecord("jobs", {
        ticket: ticketId,
        customer: String(detailRecord.customer ?? ""),
        area: String(detailRecord.area ?? ""),
        pop: String(detailRecord.pop ?? detailRecord.area ?? "Unassigned POP"),
        engineer: "Unassigned",
        technician: "Unassigned",
        scheduled: new Date(Date.now() + 86_400_000).toISOString().slice(0, 16),
        priority: String(detailRecord.priority ?? "MEDIUM"),
        status: "WAITING_MATERIAL",
        materials: materialItem,
        notes: String(detailRecord.issue ?? ""),
        work: String(detailRecord.issue ?? ""),
      });
    } else {
      updateRecord("jobs", job.id, { status: "WAITING_MATERIAL", materials: materialItem });
    }
    const request = createRecord("materials", {
      item: materialItem,
      quantity: 1,
      requestedBy: String(detailRecord.assigned ?? "Field technician"),
      ticket: ticketId,
      job: job.id,
      location: String(detailRecord.area ?? "Central Store"),
      status: "REQUESTED",
    });
    updateRecord("jobs", job.id, { status: "WAITING_MATERIAL", materials: materialItem });
    updateRecord("tickets", ticketId, { job: job.id, status: "WAITING_MATERIAL" });
    notify(`Material request ${request.id} is linked to field job ${job.id}.`);
  }

  function recordCustomerTicket() {
    const ticket = createRecord("tickets", {
      customer: `${String(detailRecord.name ?? "")} · ${id}`,
      type: String(detailRecord.type ?? "HOME"),
      issue: "Customer-requested support",
      priority: "MEDIUM",
      team: String(detailRecord.type) === "HOME" ? "Home Support L1" : "Corporate + SME Support L1",
      assigned: "Unassigned",
      status: "NEW",
      sla: "24h",
      created: new Date().toISOString(),
      area: String(detailRecord.area ?? ""),
    });
    notify(`Support ticket ${ticket.id} was created for ${id}.`);
  }

  function recordCustomerComplaint() {
    const complaint = createRecord("complaints", {
      customer: id,
      name: String(detailRecord.name ?? ""),
      category: "Service feedback",
      description: "Customer complaint recorded by account team",
      created: new Date().toISOString(),
      status: "OPEN",
    });
    notify(`Complaint ${complaint.id} was recorded.`);
  }

  function changeCustomerStatus(status: "ACTIVE" | "SUSPENDED") {
    updateRecord("customers", id, { status });
    (records["subscriptions"] ?? [])
      .filter((subscription) => String(subscription.customer).includes(id))
      .forEach((subscription) =>
        updateRecord("subscriptions", subscription.id, {
          status: status === "ACTIVE" ? "ACTIVE" : "SUSPENDED",
        }),
      );
    notify(status === "ACTIVE" ? "Customer reconnected." : "Customer service suspended.");
  }

  function changeCustomerPackage() {
    const nextPackage = customerPackages.find((item) => item.name === selectedPackage);
    if (!nextPackage) {
      notify("Select a valid package first.");
      return;
    }
    updateRecord("customers", id, {
      package: String(nextPackage.name),
      packageId: String(nextPackage.id),
    });
    const subscription = (records["subscriptions"] ?? []).find((item) =>
      String(item.customer).includes(id),
    );
    if (subscription)
      updateRecord("subscriptions", subscription.id, { package: String(nextPackage.name) });
    else
      createRecord("subscriptions", {
        customer: `${String(detailRecord.name ?? "")} · ${id}`,
        package: String(nextPackage.name),
        startDate: new Date().toISOString().slice(0, 10),
        billingCycle: String(nextPackage.billingCycle ?? "Monthly"),
        status: String(detailRecord.status ?? "ACTIVE"),
      });
    notify(`Package updated to ${String(nextPackage.name)}.`);
  }

  function addNote(event: FormEvent) {
    event.preventDefault();
    if (!note.trim()) return;
    const communication = createRecord("communications", {
      related: id,
      date: new Date().toLocaleString(),
      employee: "Nusrat Jahan",
      direction,
      type: tab === "Internal Remarks" || tab === "Notes" ? "INTERNAL NOTE" : contactType,
      result: tab === "Internal Remarks" || tab === "Notes" ? "RECORDED" : contactResult,
      attempt: communications.length + 1,
      note: note.trim(),
      followUp: followUpDate,
      relatedRecord: relatedRecord.trim(),
    });
    const normalizedPath = path.includes("leads") ? "leads" : "tickets";
    const linkedId = relatedRecord.trim();
    if (linkedId) {
      const collection = (records["leads"] ?? []).some((entry) => entry.id === linkedId)
        ? "leads"
        : "tickets";
      updateRecord(collection, linkedId, {
        followUp: followUpDate,
        lastCommunication: communication.id,
      });
    } else if (path === "customers" || path === "crm") {
      updateRecord("customers", id, {
        lastCommunication: communication.id,
        lastContact: communication.date,
      });
    } else if (normalizedPath) {
      updateRecord(definition.collection, id, {
        followUp: followUpDate,
        lastCommunication: communication.id,
      });
    }
    setNote("");
    setFollowUpDate("");
    setRelatedRecord("");
  }

  return (
    <div className="mx-auto max-w-[1500px] space-y-6 p-4 sm:p-6 xl:p-8">
      <a
        href={`/admin/${path}`}
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-primary"
      >
        <ArrowLeft className="h-4 w-4" /> Back to {definition.title}
      </a>
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0">
          <p className="eyebrow">
            {definition.title} · {id}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="break-words text-3xl font-bold sm:text-4xl">
              {String(
                record.name ?? record.customer ?? record.issue ?? record.title ?? record.item ?? id,
              )}
            </h1>
            {record.status && <StatusPill status={String(record.status)} />}
            {record.priority && <StatusPill status={String(record.priority)} />}
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            {String(
              record.type ??
                record.team ??
                record.area ??
                record.department ??
                definition.description,
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={performWorkflow}
            disabled={
              definition.collection === "materials" &&
              ["RETURNED", "REJECTED"].includes(String(record.status))
            }
            className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            <UserRoundCheck className="h-4 w-4" />{" "}
            {path.includes("leads")
              ? record.status === "WON"
                ? "Convert to customer"
                : "Advance lead"
              : path === "customers" || path === "crm"
                ? record.status === "SUSPENDED"
                  ? "Reconnect service"
                  : "Suspend service"
                : path === "employees"
                  ? "Start termination"
                  : path.includes("invoices")
                    ? record.status === "DUE"
                      ? "Send reminder"
                      : record.status === "REMINDER"
                        ? "Start grace period"
                        : record.status === "GRACE_PERIOD"
                          ? "Suspend service"
                          : record.status === "PAID"
                            ? "Payment recorded"
                            : "Record payment & reconnect"
                    : definition.collection === "materials"
                      ? record.status === "APPROVED"
                        ? "Issue material"
                        : record.status === "ISSUED"
                          ? "Return material"
                          : record.status === "RETURNED"
                            ? "Material returned"
                            : ["REQUESTED", "PENDING_APPROVAL"].includes(String(record.status))
                              ? "Approve request"
                              : "Request unavailable"
                      : path.startsWith("field/jobs")
                        ? "Advance field job"
                        : path.startsWith("noc/")
                          ? "Advance event status"
                          : "Advance workflow"}
          </button>
          <button
            type="button"
            onClick={() => {
              if (path === "customers" || path === "crm") {
                recordCustomerTicket();
                return;
              }
              if (path.includes("leads")) {
                const quotation = createRecord("quotations", {
                  lead: id,
                  customer: String(record.name ?? ""),
                  package: String(record.package ?? ""),
                  amount: Number(
                    customerPackages.find((item) => item.name === record.package)?.["price"] ?? 0,
                  ),
                  created: new Date().toISOString(),
                  status: "DRAFT",
                });
                notify(`Quotation ${quotation.id} was saved.`);
                return;
              }
              setTab("Communication");
              notify("Add the update in the communication log below.");
            }}
            className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-secondary"
          >
            <FilePlus2 className="h-4 w-4" />{" "}
            {path.includes("leads")
              ? "Create quotation"
              : path === "customers" || path === "crm"
                ? "Create support ticket"
                : "Add communication"}
          </button>
        </div>
      </div>

      <div
        className="flex gap-2 overflow-x-auto border-b pb-2"
        role="tablist"
        aria-label={`${definition.title} detail sections`}
      >
        {detailTabs.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            onClick={() => setTab(name)}
            className={`shrink-0 rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tab === name ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
          >
            {name}
          </button>
        ))}
      </div>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="surface-card min-w-0 p-5 sm:p-6" role="tabpanel">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-xl font-semibold">{tab}</h2>
            <button
              type="button"
              aria-label="Edit record"
              onClick={() => setEditOpen(true)}
              className="rounded-md border px-3 py-1.5 text-xs hover:bg-secondary"
            >
              Edit record
            </button>
          </div>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2">
            {fields.map(([key, value]) => (
              <div key={key} className="min-w-0 rounded-lg border bg-secondary/20 p-3">
                <dt className="text-xs text-muted-foreground">{humanize(key)}</dt>
                <dd className="mt-1 break-words text-sm font-medium">{formatCell(key, value)}</dd>
              </div>
            ))}
            {tab === "Overview" && record.address && (
              <div className="rounded-lg border bg-secondary/20 p-3 sm:col-span-2">
                <dt className="text-xs text-muted-foreground">Full address</dt>
                <dd className="mt-1 break-words text-sm font-medium">{String(record.address)}</dd>
              </div>
            )}
          </dl>
          {(path === "customers" || path === "crm") && tab === "Billing" && (
            <div className="mt-5 space-y-3">
              <h3 className="font-medium">Customer invoices</h3>
              {relatedInvoices.length ? (
                relatedInvoices.map((invoice) => (
                  <a
                    key={invoice.id}
                    href={`/admin/billing/invoices/${encodeURIComponent(invoice.id)}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm hover:bg-secondary/40"
                  >
                    <span>{String(invoice.period ?? invoice.id)}</span>
                    <span>{formatCell("total", invoice.total ?? invoice.amount)}</span>
                    <StatusPill status={String(invoice.status ?? "UNKNOWN")} />
                  </a>
                ))
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No invoices are linked to this customer.
                </p>
              )}
            </div>
          )}
          {(path === "customers" || path === "crm") && tab === "Tickets" && (
            <div className="mt-5 space-y-3">
              <h3 className="font-medium">Customer support tickets</h3>
              {relatedTickets.length ? (
                relatedTickets.map((ticket) => (
                  <a
                    key={ticket.id}
                    href={`/admin/tickets/${encodeURIComponent(ticket.id)}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm hover:bg-secondary/40"
                  >
                    <span className="min-w-0 flex-1">{String(ticket.issue ?? ticket.id)}</span>
                    <StatusPill status={String(ticket.status ?? "UNKNOWN")} />
                  </a>
                ))
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No tickets are linked to this customer.
                </p>
              )}
            </div>
          )}
          {(path === "customers" || path === "crm") && tab === "Complaints" && (
            <div className="mt-5 space-y-3">
              <h3 className="font-medium">Complaints</h3>
              {relatedComplaints.length ? (
                relatedComplaints.map((complaint) => (
                  <div key={complaint.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="text-sm">
                        {String(complaint.category ?? "Complaint")}
                      </strong>
                      <StatusPill status={String(complaint.status ?? "OPEN")} />
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {String(complaint.description ?? "")}
                    </p>
                  </div>
                ))
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No complaints have been recorded.
                </p>
              )}
            </div>
          )}
          {(path === "customers" || path === "crm") && tab === "Service History" && (
            <div className="mt-5 space-y-3">
              <h3 className="font-medium">Service history</h3>
              {[
                ...relatedTickets,
                ...(records["jobs"] ?? []).filter((job) =>
                  relatedTickets.some((ticket) => ticket.id === job.ticket),
                ),
              ].map((item) => (
                <TimelineItem
                  key={item.id}
                  title={String(item.issue ?? item.work ?? "Service event")}
                  detail={`${String(item.id)} · ${String(item.status ?? "")}`}
                  time={String(item.updated ?? item.created ?? item.scheduled ?? "—")}
                />
              ))}
              {!relatedTickets.length && (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No service history is available.
                </p>
              )}
            </div>
          )}
          {(path === "customers" || path === "crm") && tab === "Activity" && (
            <div className="mt-5 space-y-3">
              <h3 className="font-medium">Customer activity</h3>
              {customerAudit.length ? (
                customerAudit
                  .slice(0, 12)
                  .map((entry) => (
                    <TimelineItem
                      key={entry.id}
                      title={String(entry.title ?? "Activity")}
                      detail={String(entry["detail"] ?? "")}
                      time={String(entry["time"] ?? "")}
                    />
                  ))
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No activity has been recorded yet.
                </p>
              )}
            </div>
          )}
          {path === "employees" && tab === "Access & Permissions" && (
            <div className="mt-5 rounded-lg border border-warning/30 bg-warning/5 p-4 text-sm text-muted-foreground">
              <div className="flex items-center gap-2 font-medium text-warning">
                <ShieldAlert className="h-4 w-4" /> Mock authorization only
              </div>
              Permission listings are illustrative and are not enforced security controls.
            </div>
          )}
          {tab === "Communication" && <CommunicationTimeline entries={communications} />}
          {(tab === "Internal Remarks" || tab === "Notes") && (
            <CommunicationTimeline entries={communications} internalOnly />
          )}
          {(tab === "Status History" || tab === "Activity" || tab === "Activity Log") && (
            <div className="mt-5 space-y-3">
              <TimelineItem
                title="Record created"
                detail={`Mock ${definition.title.toLowerCase()} record`}
                time={String(record.created ?? record.date ?? "Today")}
              />
              <TimelineItem
                title="Current workflow status"
                detail={String(record.status ?? "Active")}
                time="Current"
              />
              <TimelineItem
                title="Employee activity"
                detail="Nusrat Jahan · Workspace update"
                time="Today"
              />
            </div>
          )}
          {(tab === "Internal Remarks" || tab === "Notes" || tab === "Communication") && (
            <form onSubmit={addNote} className="mt-5 border-t pt-4">
              <p className="mb-3 text-sm font-medium">
                {tab === "Internal Remarks" || tab === "Notes"
                  ? "Add an internal note"
                  : "Log customer communication"}
              </p>
              {tab === "Communication" && (
                <div className="mb-3 grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    Direction
                    <select
                      value={direction}
                      onChange={(event) => setDirection(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm text-foreground"
                    >
                      <option>OUTBOUND</option>
                      <option>INBOUND</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    Contact type
                    <select
                      value={contactType}
                      onChange={(event) => setContactType(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm text-foreground"
                    >
                      <option>PHONE</option>
                      <option>SMS</option>
                      <option>EMAIL</option>
                      <option>WHATSAPP</option>
                      <option>IN_PERSON</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    Result
                    <select
                      value={contactResult}
                      onChange={(event) => setContactResult(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm text-foreground"
                    >
                      <option>ANSWERED</option>
                      <option>NO_ANSWER</option>
                      <option>WRONG_NUMBER</option>
                      <option>CALLBACK_REQUESTED</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground">
                    Follow-up date
                    <input
                      type="date"
                      value={followUpDate}
                      onChange={(event) => setFollowUpDate(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm text-foreground"
                    />
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground sm:col-span-2">
                    Related ticket or lead ID (optional)
                    <input
                      value={relatedRecord}
                      onChange={(event) => setRelatedRecord(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm text-foreground"
                      placeholder="TKT-… or LEAD-…"
                    />
                  </label>
                </div>
              )}
              <label htmlFor="detail-note" className="mb-2 block text-sm font-medium">
                {tab === "Communication" ? "Interaction note" : "Note"}
              </label>
              <textarea
                id="detail-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                maxLength={500}
                className="w-full rounded-md border border-input bg-background p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="Record a customer interaction or internal note…"
              />
              <div className="mt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={!note.trim()}
                  className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
                >
                  Save to mock timeline
                </button>
              </div>
            </form>
          )}
        </section>
        <aside className="space-y-5">
          <section className="surface-card p-5">
            <h2 className="font-display font-semibold">Quick actions</h2>
            <div className="mt-4 grid gap-2">
              {path === "customers" || path === "crm" ? (
                <>
                  <label
                    htmlFor="customer-package"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    Change package
                  </label>
                  <select
                    id="customer-package"
                    value={selectedPackage || String(record.package ?? "")}
                    onChange={(event) => setSelectedPackage(event.target.value)}
                    className="h-10 rounded-md border bg-background px-3 text-sm"
                  >
                    {customerPackages.map((item) => (
                      <option key={item.id} value={String(item.name)}>
                        {String(item.name)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={changeCustomerPackage}
                    className="rounded-md border px-3 py-2 text-left text-sm hover:bg-secondary"
                  >
                    Save package change
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      changeCustomerStatus(record.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED")
                    }
                    className="rounded-md border px-3 py-2 text-left text-sm hover:bg-secondary"
                  >
                    {record.status === "SUSPENDED" ? "Reconnect service" : "Suspend service"}
                  </button>
                  <button
                    type="button"
                    onClick={recordCustomerTicket}
                    className="rounded-md border px-3 py-2 text-left text-sm hover:bg-secondary"
                  >
                    Create support ticket
                  </button>
                  <button
                    type="button"
                    onClick={recordCustomerComplaint}
                    className="rounded-md border px-3 py-2 text-left text-sm hover:bg-secondary"
                  >
                    Add complaint
                  </button>
                </>
              ) : path.includes("tickets") ||
                path === "support-queue" ||
                path === "escalations" ||
                path.startsWith("field/jobs") ? (
                <>
                  <button
                    type="button"
                    onClick={performWorkflow}
                    className="flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-secondary"
                  >
                    <Check className="h-4 w-4 text-primary" /> Update workflow
                  </button>
                  {path.includes("tickets") &&
                    String(record.type ?? "").toUpperCase() !== "HOME" && (
                      <button
                        type="button"
                        onClick={escalateTicket}
                        className="flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-secondary"
                      >
                        <ShieldAlert className="h-4 w-4 text-primary" /> Escalate to NOC L2
                      </button>
                    )}
                  {(path.includes("tickets") ||
                    path === "support-queue" ||
                    path === "escalations") && (
                    <button
                      type="button"
                      onClick={createFieldJob}
                      className="flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-secondary"
                    >
                      <Clock3 className="h-4 w-4 text-primary" /> Create field job
                    </button>
                  )}
                  <div className="grid gap-2 rounded-md border p-3">
                    <label
                      htmlFor="material-item"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Requested stock item
                    </label>
                    <select
                      id="material-item"
                      value={materialItem}
                      onChange={(event) => setMaterialItem(event.target.value)}
                      className="h-10 rounded-md border bg-background px-3 text-sm"
                    >
                      {(records["inventory"] ?? []).map((item) => (
                        <option key={item.id}>{String(item.name ?? item.id)}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={createMaterialRequest}
                      className="flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-secondary"
                    >
                      <MoreHorizontal className="h-4 w-4 text-primary" /> Request material
                    </button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  onClick={performWorkflow}
                  className="flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm hover:bg-secondary"
                >
                  <Check className="h-4 w-4 text-primary" /> Update workflow
                </button>
              )}
            </div>
          </section>
          <section className="surface-card p-5">
            <h2 className="font-display font-semibold">Activity timeline</h2>
            <div className="mt-2">
              <TimelineItem
                title="Mock workflow ready"
                detail="Changes update local interface state only."
                time="Now"
              />
              <TimelineItem
                title="Assigned employee"
                detail={String(record.assigned ?? record.technician ?? "Nusrat Jahan")}
                time="Today"
              />
              {communications.slice(0, 2).map((entry) => (
                <TimelineItem
                  key={entry.id}
                  title={String(entry.type)}
                  detail={String(entry.note)}
                  time={String(entry.date)}
                />
              ))}
            </div>
          </section>
        </aside>
      </div>
      {editOpen && (
        <CreateRecordDialog
          definition={definition}
          initialRecord={record}
          onClose={() => setEditOpen(false)}
          onSave={(changes) => {
            updateRecord(definition.collection, id, changes);
            setEditOpen(false);
            notify(`${definition.title.replace(/s$/, "")} ${id} was updated.`);
          }}
        />
      )}
    </div>
  );
}

function ReportsWorkspace({
  definition,
  reportSlug,
}: {
  definition: AdminModule;
  reportSlug: string;
}) {
  const { records } = useAdminMock();
  const [range, setRange] = useState("30 days");
  const [segment, setSegment] = useState("All customer types");
  const [area, setArea] = useState("All areas");
  const [department, setDepartment] = useState("All departments");
  const [employee, setEmployee] = useState("All employees");
  const [status, setStatus] = useState("All statuses");
  const selectedReport = reportNames.find(
    ([title]) => title.toLowerCase().replaceAll(" ", "-") === reportSlug,
  );
  const collection = selectedReport ? reportCollections[selectedReport[0]]! : "customers";
  const rows = records[collection] ?? [];
  const days = Number.parseInt(range, 10);
  const cutoff = Date.now() - days * 86_400_000;
  const filteredRows = rows.filter((row) => {
    if (segment !== "All customer types") {
      const value = String(row.type ?? row.target ?? "").toUpperCase();
      if (value !== segment) return false;
    }
    if (area !== "All areas" && String(row.area ?? row.district ?? "") !== area) return false;
    if (department !== "All departments" && String(row.department ?? "") !== department)
      return false;
    if (
      employee !== "All employees" &&
      ![row.assigned, row.technician, row["employee"], row.owner].some(
        (value) => String(value ?? "") === employee,
      )
    )
      return false;
    if (status !== "All statuses" && String(row.status ?? "") !== status) return false;
    const date = row.created ?? row.date ?? row.connectionDate ?? row.scheduled ?? row.started;
    const timestamp = date ? Date.parse(String(date)) : Number.NaN;
    if (!Number.isNaN(timestamp) && timestamp < cutoff) return false;
    return true;
  });
  const areas = [
    ...new Set(rows.map((row) => String(row.area ?? row.district ?? "")).filter(Boolean)),
  ];
  const departments = [...new Set(rows.map((row) => String(row.department ?? "")).filter(Boolean))];
  const employees = [
    ...new Set(
      rows
        .flatMap((row) => [row.assigned, row.technician, row["employee"], row.owner])
        .map((value) => String(value ?? ""))
        .filter((value) => value && value !== "Unassigned"),
    ),
  ];
  const statuses = [...new Set(rows.map((row) => String(row.status ?? "")).filter(Boolean))];
  const groupField =
    collection === "customers" || collection === "leads"
      ? "type"
      : collection === "invoices" || collection === "tickets"
        ? "status"
        : "status";
  const groups = filteredRows.reduce<Record<string, number>>((counts, row) => {
    const group = String(row[groupField] ?? "Other");
    counts[group] = (counts[group] ?? 0) + 1;
    return counts;
  }, {});
  const highestGroup = Math.max(1, ...Object.values(groups));
  const allCount = (key: string) => (records[key] ?? []).length;

  return (
    <div className="mx-auto max-w-[1500px] space-y-6 p-4 sm:p-6 xl:p-8">
      <div>
        <p className="eyebrow">Business intelligence · Mock data</p>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-bold sm:text-4xl">
            {selectedReport?.[0] ?? definition.title}
          </h1>
          {selectedReport && (
            <a
              href="/admin/reports"
              className="rounded-md border px-3 py-2 text-sm hover:bg-secondary"
            >
              Back to reports
            </a>
          )}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">{definition.description}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="text-xs text-muted-foreground">
          Date range
          <select
            value={range}
            onChange={(event) => setRange(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            {["7 days", "30 days", "90 days", "12 months"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Customer type
          <select
            value={segment}
            onChange={(event) => setSegment(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            {["All customer types", "HOME", "SME", "CORPORATE"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Area
          <select
            value={area}
            onChange={(event) => setArea(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            <option>All areas</option>
            {areas.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Department
          <select
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            <option>All departments</option>
            {departments.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Employee
          <select
            value={employee}
            onChange={(event) => setEmployee(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            <option>All employees</option>
            {employees.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Status
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            className="ml-2 h-9 rounded border border-input bg-background px-2 text-sm text-foreground"
          >
            {["All statuses", ...statuses].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MiniMetric
          label={selectedReport ? `${selectedReport[0]} records` : "Customers"}
          value={selectedReport ? String(filteredRows.length) : String(allCount("customers"))}
        />
        <MiniMetric label="Leads" value={String(allCount("leads"))} />
        <MiniMetric
          label="Open tickets"
          value={String(
            (records["tickets"] ?? []).filter(
              (item) => !["CLOSED", "RESOLVED"].includes(String(item.status)),
            ).length,
          )}
        />
        <MiniMetric
          label="Low stock items"
          value={String(
            (records["inventory"] ?? []).filter((item) =>
              ["LOW_STOCK", "OUT_OF_STOCK"].includes(String(item.status)),
            ).length,
          )}
        />
      </div>
      {selectedReport ? (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,0.8fr)]">
          <section className="surface-card p-5">
            <h2 className="font-display text-lg font-semibold">
              Breakdown by {humanize(groupField)}
            </h2>
            <div
              className="mt-5 space-y-4"
              role="img"
              aria-label={`${selectedReport[0]} records grouped by ${groupField}`}
            >
              {Object.entries(groups).length ? (
                Object.entries(groups).map(([label, count]) => (
                  <div
                    key={label}
                    className="grid grid-cols-[8rem_minmax(0,1fr)_2.5rem] items-center gap-3"
                  >
                    <span className="truncate text-sm">{label.replaceAll("_", " ")}</span>
                    <div className="h-3 overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${(count / highestGroup) * 100}%` }}
                      />
                    </div>
                    <span className="text-right text-sm tabular-nums">{count}</span>
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground">
                  No records match the selected filters.
                </p>
              )}
            </div>
          </section>
          <section className="surface-card min-w-0 overflow-hidden">
            <h2 className="border-b p-5 font-display text-lg font-semibold">Filtered records</h2>
            {filteredRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <thead className="bg-secondary/50 text-xs uppercase text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        Record
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Name / details
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredRows.slice(0, 20).map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-3 font-mono text-xs">{row.id}</td>
                        <td className="max-w-72 truncate px-4 py-3">
                          {String(
                            row.name ?? row.customer ?? row.issue ?? row.item ?? row.summary ?? "—",
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <StatusPill status={String(row.status ?? "READY")} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="p-5 text-sm text-muted-foreground">
                No report rows match these filters.
              </p>
            )}
          </section>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {reportNames.map(([title, description], index) => (
            <a
              key={title}
              href={`/admin/reports/${title.toLowerCase().replaceAll(" ", "-")}`}
              className="surface-card group min-w-0 p-5 hover:border-primary/40"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="rounded-lg border bg-primary/10 p-2 text-primary">
                  <ArrowUpRight className="h-4 w-4" />
                </div>
                <StatusPill status={index % 4 === 0 ? "UPDATED" : "READY"} />
              </div>
              <h2 className="mt-4 font-display text-lg font-semibold">{title}</h2>
              <p className="mt-2 text-sm text-muted-foreground">{description}</p>
              <div className="mt-5 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                <span>Updated today</span>
                <span className="text-primary group-hover:underline">Open report →</span>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function CreateRecordDialog({
  definition,
  initialRecord,
  onClose,
  onCreate,
  onSave,
}: {
  definition: AdminModule;
  initialRecord?: AdminRecord;
  onClose: () => void;
  onCreate?: (values: Omit<AdminRecord, "id">) => void;
  onSave?: (values: Partial<AdminRecord>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      definition.fields.map((field) => [
        field,
        initialRecord?.[field] !== undefined
          ? String(initialRecord[field])
          : field === "status"
            ? (definition.statuses?.[0] ?? "ACTIVE")
            : "",
      ]),
    ),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, value.trim()]),
    );
    if (initialRecord) onSave?.(trimmed);
    else onCreate?.(trimmed);
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-5"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-record-title"
        className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Mock workspace</p>
            <h2 id="create-record-title" className="mt-1 font-display text-2xl font-semibold">
              {initialRecord ? "Edit" : "Create"} {definition.title.replace(/s$/, "").toLowerCase()}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Changes are saved to the local mock workspace only.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close create form"
            onClick={onClose}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            Close
          </button>
        </div>
        <form onSubmit={submit} className="mt-6 grid gap-4 sm:grid-cols-2">
          {definition.fields.map((field) => (
            <label
              key={field}
              className={`grid gap-1.5 text-sm ${["address", "description", "quote", "message", "summary"].includes(field) ? "sm:col-span-2" : ""}`}
            >
              <span className="text-muted-foreground">
                {humanize(field)}
                {field === "name" || field === "customer" || field === "issue" ? " *" : ""}
              </span>
              {field === "status" && definition.statuses?.length ? (
                <select
                  value={values[field]}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, [field]: event.target.value }))
                  }
                  className="h-10 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {definition.statuses.map((status) => (
                    <option key={status}>{status}</option>
                  ))}
                </select>
              ) : (
                <input
                  value={values[field]}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, [field]: event.target.value }))
                  }
                  required={["name", "customer", "issue"].includes(field)}
                  maxLength={field === "note" ? 500 : 180}
                  className="h-10 min-w-0 rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  placeholder={`Enter ${humanize(field).toLowerCase()}`}
                />
              )}
            </label>
          ))}
          <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:col-span-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border px-4 py-2 text-sm hover:bg-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
            >
              <CirclePlus className="h-4 w-4" />{" "}
              {initialRecord ? "Save changes" : "Create mock record"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function CommunicationTimeline({
  entries,
  internalOnly = false,
}: {
  entries: AdminRecord[];
  internalOnly?: boolean;
}) {
  const visible = internalOnly
    ? entries.filter((entry) => String(entry.type).includes("NOTE"))
    : entries;
  return (
    <div className="mt-5 space-y-3">
      <h3 className="font-medium">{internalOnly ? "Internal remarks" : "Communication history"}</h3>
      {visible.length ? (
        visible.map((entry) => (
          <TimelineItem
            key={entry.id}
            title={`${entry.type} · ${entry.result}`}
            detail={String(entry.note)}
            time={String(entry.date)}
          />
        ))
      ) : (
        <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">
          No communication recorded yet.
        </p>
      )}
    </div>
  );
}

function TimelineItem({ title, detail, time }: { title: string; detail: string; time: string }) {
  return (
    <div className="relative flex gap-3 pb-2">
      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <div className="mt-0.5 break-words text-xs text-muted-foreground">{detail}</div>
      </div>
      <time className="shrink-0 text-[0.68rem] text-muted-foreground">{time}</time>
    </div>
  );
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="surface-card min-w-0 p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 truncate font-display text-xl font-semibold">{value}</div>
    </div>
  );
}

function humanize(value: string) {
  return value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatCell(key: string, value: string | number | boolean | undefined) {
  if (value === undefined || value === "") return "—";
  if (
    ["amount", "total", "price", "discount"].includes(key.toLowerCase()) &&
    typeof value === "number"
  )
    return formatBDT(value);
  return String(value).replaceAll("_", " ");
}
