import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CircleAlert,
  CircleDollarSign,
  Headset,
  UserRoundPlus,
  Users,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useEffect, useState } from "react";
import { customerGrowth, dashboardStats, recentActivity, revenueTrend } from "@/data/mock-admin";
import { useAdminMock } from "@/contexts/AdminMockContext";
import { backendApi } from "@/services/backend-api";
import { LiveOperationsInsights } from "@/components/admin/LiveOperationsInsights";

type DashboardRecord = Record<string, unknown>;

function rowsFromResponse(value: unknown): DashboardRecord[] {
  if (!value || typeof value !== "object" || !("data" in value) || !Array.isArray(value.data)) {
    throw new Error("The backend returned an unexpected dashboard list response.");
  }
  return value.data.filter(
    (record): record is DashboardRecord =>
      record !== null && typeof record === "object" && !Array.isArray(record),
  );
}

const shortcuts = [
  { label: "Add customer", href: "/admin/customers", icon: Users },
  { label: "Create ticket", href: "/admin/tickets", icon: Headset },
  { label: "New lead", href: "/admin/marketing/leads", icon: UserRoundPlus },
  { label: "Network events", href: "/admin/noc/events", icon: Activity },
];

export function AdminDashboard() {
  if (import.meta.env.PROD) {
    return <LiveOperationsInsights />;
  }
  return <DemoAdminDashboard />;
}

function DemoAdminDashboard() {
  const { records, activity } = useAdminMock();
  const [recentLeads, setRecentLeads] = useState<DashboardRecord[]>([]);
  const [openTickets, setOpenTickets] = useState<DashboardRecord[]>([]);
  const [recentCustomers, setRecentCustomers] = useState<DashboardRecord[]>([]);
  const [backendError, setBackendError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      backendApi.leads.list({ page: 1, limit: 4, sortBy: "createdAt", sortOrder: "desc" }),
      backendApi.tickets.list({ page: 1, limit: 100, sortBy: "createdAt", sortOrder: "desc" }),
      backendApi.customers.list({ page: 1, limit: 4, sortBy: "createdAt", sortOrder: "desc" }),
    ])
      .then(([leadsResult, ticketsResult, customersResult]) => {
        if (!active) return;
        setRecentLeads(rowsFromResponse(leadsResult));
        setOpenTickets(
          rowsFromResponse(ticketsResult).filter(
            (ticket) => !["RESOLVED", "CLOSED", "CANCELLED"].includes(String(ticket["status"])),
          ),
        );
        setRecentCustomers(rowsFromResponse(customersResult));
      })
      .catch((error: unknown) => {
        if (!active) return;
        setBackendError(error instanceof Error ? error.message : "Unable to load dashboard data.");
      });
    return () => {
      active = false;
    };
  }, []);

  const activeAlerts = (records["events"] ?? []).filter((event) => event["status"] !== "RESOLVED");
  const timeline = [...activity.slice(0, 4).map((item) => ({ ...item })), ...recentActivity].slice(
    0,
    6,
  );

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <div className="eyebrow">Saturday, October 3, 2026 · Dhaka</div>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            Good morning, Nusrat
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Here’s what’s happening across your network today.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          {shortcuts.map(({ label, href, icon: Icon }) => (
            <Link
              key={label}
              to={href as never}
              className="inline-flex items-center justify-center gap-2 rounded-md border bg-card px-3 py-2.5 text-xs font-medium hover:border-primary/50 hover:bg-secondary sm:text-sm"
            >
              <Icon className="h-4 w-4 text-primary" />
              {label}
            </Link>
          ))}
        </div>
      </div>

      <p
        role="note"
        className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-muted-foreground"
      >
        <strong className="mr-1 text-foreground">DEMO DATA · DEVELOPMENT ONLY</strong>
        Customer, lead, and ticket lists below load from the backend. Dashboard charts, KPI cards,
        financial summaries, and network alert metrics are sample data.
      </p>
      {backendError && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          Backend dashboard data could not be loaded: {backendError}
        </p>
      )}

      <section
        aria-label="Key performance indicators"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {dashboardStats.map((stat, index) => {
          const down = stat.change.startsWith("-");
          const icons = [
            Users,
            Users,
            UserRoundPlus,
            Headset,
            CircleDollarSign,
            Users,
            CircleAlert,
            CircleDollarSign,
          ];
          const Icon = icons[index]!;
          const href = `/admin/${stat.collection === "leads" ? "marketing/leads" : stat.collection === "events" ? "noc/events" : stat.collection === "invoices" || stat.collection === "payments" ? "billing" : stat.collection === "tickets" ? "tickets" : stat.collection}`;
          return (
            <Link
              key={stat.label}
              to={href as never}
              className="surface-card group min-w-0 p-4 transition-colors hover:border-primary/40 sm:p-5"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">{stat.label}</span>
                <span className="rounded-lg border bg-secondary/70 p-2 text-primary">
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2">
                <strong className="font-display text-2xl font-bold sm:text-3xl">
                  {stat.value}
                </strong>
                <span
                  className={`inline-flex items-center gap-1 text-xs ${down ? "text-warning" : "text-success"}`}
                >
                  {down ? (
                    <ArrowDownRight className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  )}
                  {stat.change}
                </span>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {stat.change === "1 critical" ? "requires attention" : "vs last month"}
              </div>
            </Link>
          );
        })}
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <ChartCard title="Customer growth" note="Active subscriber base · 6 months">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={customerGrowth} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
              <defs>
                <linearGradient id="homeFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-primary)" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="var(--color-primary)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="month"
                stroke="var(--color-muted-foreground)"
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                stroke="var(--color-muted-foreground)"
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => `${Math.round(value / 1000)}k`}
              />
              <Tooltip
                contentStyle={{
                  background: "var(--color-popover)",
                  borderColor: "var(--color-border)",
                  borderRadius: 10,
                }}
              />
              <Legend />
              <Area
                type="monotone"
                dataKey="home"
                name="Home"
                stroke="var(--color-primary)"
                fill="url(#homeFill)"
                strokeWidth={2}
              />
              <Area
                type="monotone"
                dataKey="business"
                name="SME"
                stroke="var(--color-chart-2)"
                fill="transparent"
                strokeWidth={2}
              />
              <Area
                type="monotone"
                dataKey="corporate"
                name="Corporate"
                stroke="var(--color-chart-3)"
                fill="transparent"
                strokeWidth={2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>
        <ChartCard title="Revenue & collections" note="Monthly totals · BDT millions">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={revenueTrend} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
              <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="month"
                stroke="var(--color-muted-foreground)"
                tickLine={false}
                axisLine={false}
              />
              <YAxis stroke="var(--color-muted-foreground)" tickLine={false} axisLine={false} />
              <Tooltip
                contentStyle={{
                  background: "var(--color-popover)",
                  borderColor: "var(--color-border)",
                  borderRadius: 10,
                }}
              />
              <Legend />
              <Line
                type="monotone"
                dataKey="billed"
                name="Billed"
                stroke="var(--color-chart-3)"
                strokeWidth={2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="collected"
                name="Collected"
                stroke="var(--color-primary)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>
      </section>

      <section className="grid gap-5 xl:grid-cols-3">
        <Panel
          title="New connection leads"
          subtitle="Latest opportunities"
          action="/admin/marketing/leads"
        >
          {recentLeads.map((lead) => (
            <a
              key={String(lead["id"])}
              href={`/admin/marketing/leads/${encodeURIComponent(String(lead["businessId"] ?? lead["id"]))}`}
              className="flex items-center justify-between gap-3 border-b py-3 last:border-0"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{String(lead["name"] ?? "")}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {String(lead["customerType"] ?? "")} · {String(lead["area"] ?? "")}
                </div>
              </div>
              <StatusBadge value={String(lead["status"])} />
            </a>
          ))}
        </Panel>
        <Panel
          title="Support workload"
          subtitle={`${openTickets.length} tickets need attention`}
          action="/admin/tickets"
        >
          {openTickets.slice(0, 4).map((ticket) => (
            <a
              key={String(ticket["id"])}
              href={`/admin/tickets/${encodeURIComponent(String(ticket["id"]))}`}
              className="flex items-center justify-between gap-3 border-b py-3 last:border-0"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  {String(ticket["title"] ?? ticket["issue"] ?? "")}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {String(ticket["id"])} · {String(ticket["team"] ?? "")}
                </div>
              </div>
              <StatusBadge value={String(ticket["priority"])} />
            </a>
          ))}
        </Panel>
        <Panel
          title="Network alerts"
          subtitle={`${activeAlerts.length} active · mock monitoring`}
          action="/admin/noc/events"
        >
          {activeAlerts.map((event) => (
            <a
              key={event.id}
              href={`/admin/noc/events/${event.id}`}
              className="flex items-start gap-3 border-b py-3 last:border-0"
            >
              <span
                className={`mt-1 h-2 w-2 shrink-0 rounded-full ${event.severity === "CRITICAL" ? "bg-destructive" : "bg-warning"}`}
              />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{event.summary}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {event.area} · {event.started}
                </div>
              </div>
            </a>
          ))}
        </Panel>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.2fr_1fr]">
        <Panel
          title="Recent activity"
          subtitle="Latest actions across the workspace"
          action="/admin/audit-logs"
        >
          {timeline.map((event) => (
            <div key={event.id} className="flex items-start gap-3 border-b py-3 last:border-0">
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{event.title}</div>
                <div className="mt-1 text-xs text-muted-foreground">{event.detail}</div>
              </div>
              <time className="shrink-0 text-xs text-muted-foreground">{event.time}</time>
            </div>
          ))}
        </Panel>
        <Panel
          title="Recent customer registrations"
          subtitle="Latest backend customer records"
          action="/admin/customers"
        >
          {recentCustomers.map((customer) => (
            <a
              key={String(customer["id"])}
              href={`/admin/customers/${encodeURIComponent(String(customer["businessId"] ?? customer["id"]))}`}
              className="flex items-center justify-between gap-3 border-b py-3 last:border-0"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  {String(customer["fullName"] ?? "")}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {String(customer["businessId"] ?? customer["id"])} ·{" "}
                  {String(customer["area"] ?? "")}
                </div>
              </div>
              <StatusBadge value={String(customer["status"])} />
            </a>
          ))}
        </Panel>
      </section>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">
        <Activity className="h-4 w-4 shrink-0 text-primary" />
        <span className="flex-1 text-muted-foreground">
          Your team has updated service requests today. Review assignments and follow-ups.
        </span>
        <a
          href="/admin/marketing/follow-ups"
          className="inline-flex items-center gap-1 font-medium text-primary"
        >
          View follow-ups <ArrowRight className="h-4 w-4" />
        </a>
      </div>
    </div>
  );
}

function ChartCard({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="surface-card min-w-0 p-4 sm:p-5">
      <div className="mb-4">
        <h2 className="font-display text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{note}</p>
      </div>
      <div className="h-64 min-w-0 sm:h-72">{children}</div>
    </section>
  );
}

function Panel({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle: string;
  action: string;
  children: React.ReactNode;
}) {
  return (
    <section className="surface-card min-w-0 p-4 sm:p-5">
      <header className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-semibold">{title}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <a
          href={action}
          aria-label={`View ${title}`}
          className="rounded p-1 text-muted-foreground hover:text-primary"
        >
          <ArrowRight className="h-4 w-4" />
        </a>
      </header>
      {children}
    </section>
  );
}

function StatusBadge({ value }: { value: string }) {
  const tone = ["ACTIVE", "PAID", "WON", "RESOLVED", "IN_STOCK"].includes(value)
    ? "border-success/30 bg-success/10 text-success"
    : ["CRITICAL", "URGENT", "OVERDUE", "LOST", "OUT_OF_STOCK"].includes(value)
      ? "border-destructive/30 bg-destructive/10 text-destructive"
      : "border-border bg-secondary text-muted-foreground";
  return (
    <span
      className={`inline-flex max-w-36 shrink-0 truncate rounded-full border px-2 py-1 font-mono text-[0.62rem] font-medium tracking-wide ${tone}`}
    >
      {value.replaceAll("_", " ")}
    </span>
  );
}
