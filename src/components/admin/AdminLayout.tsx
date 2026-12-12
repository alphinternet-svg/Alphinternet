import { useLocation } from "@tanstack/react-router";
import {
  Activity,
  BarChart3,
  Bell,
  Boxes,
  BriefcaseBusiness,
  Building2,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  FileText,
  Globe2,
  Headset,
  LayoutDashboard,
  Menu,
  Network,
  Radio,
  Search,
  Settings2,
  ShieldCheck,
  Users,
  Wifi,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Logo } from "@/components/site/Logo";
import { AdminMockProvider, useAdminMock } from "@/contexts/AdminMockContext";
import { EmployeeSessionContext } from "@/contexts/employee-session";
import { cn } from "@/lib/utils";
import {
  EmployeeAuthError,
  employeeAuthApi,
  type EmployeeIdentity,
} from "@/services/employee-auth-api";

type NavigationGroup = {
  section: string;
  icon: LucideIcon;
  links: { label: string; href: string }[];
};

const navigation: NavigationGroup[] = [
  {
    section: "OVERVIEW",
    icon: LayoutDashboard,
    links: [{ label: "Dashboard", href: "/admin/dashboard" }],
  },
  {
    section: "CUSTOMERS",
    icon: Users,
    links: [
      { label: "Customers", href: "/admin/customers" },
      { label: "CRM", href: "/admin/crm" },
    ],
  },
  {
    section: "SUPPORT",
    icon: Headset,
    links: [
      { label: "Tickets", href: "/admin/tickets" },
      { label: "Communication Logs", href: "/admin/communication-logs" },
      { label: "Support Queue", href: "/admin/support-queue" },
      { label: "Escalations", href: "/admin/escalations" },
    ],
  },
  {
    section: "MARKETING",
    icon: BriefcaseBusiness,
    links: [
      { label: "Leads", href: "/admin/marketing/leads" },
      { label: "Connection Requests", href: "/admin/connection-requests" },
      { label: "Follow-ups", href: "/admin/marketing/follow-ups" },
      { label: "Campaigns", href: "/admin/marketing/campaigns" },
      { label: "Offers", href: "/admin/marketing/offers" },
    ],
  },
  {
    section: "OPERATIONS",
    icon: Boxes,
    links: [
      { label: "Field Jobs", href: "/admin/field/jobs" },
      { label: "POP Operations", href: "/admin/field/pop" },
      { label: "Inventory", href: "/admin/inventory?view=materials" },
      { label: "Suppliers & Procurement", href: "/admin/inventory/procurement" },
      { label: "Material Requests", href: "/admin/inventory?view=requests" },
      { label: "Transactions", href: "/admin/inventory?view=movements" },
    ],
  },
  {
    section: "NETWORK",
    icon: Network,
    links: [
      { label: "Monitoring", href: "/admin/monitoring" },
      { label: "Incidents", href: "/admin/incidents" },
      { label: "NOC Dashboard", href: "/admin/noc" },
      { label: "Network Events", href: "/admin/noc/events" },
      { label: "Devices", href: "/admin/noc/devices" },
      { label: "IPAM", href: "/admin/ipam" },
      { label: "FTTH", href: "/admin/ftth" },
      { label: "Fiber Plant GIS", href: "/admin/ftth/plant" },
      { label: "Provisioning", href: "/admin/provisioning" },
    ],
  },
  {
    section: "RADIUS",
    icon: Radio,
    links: [{ label: "RADIUS / AAA", href: "/admin/radius" }],
  },
  {
    section: "BILLING",
    icon: CircleDollarSign,
    links: [
      { label: "Billing", href: "/admin/billing" },
      { label: "Invoices", href: "/admin/billing/invoices" },
      { label: "Payments", href: "/admin/billing/payments" },
      { label: "Packages", href: "/admin/billing/packages" },
      { label: "Subscriptions", href: "/admin/billing/subscriptions" },
    ],
  },
  {
    section: "RESELLERS",
    icon: CircleDollarSign,
    links: [{ label: "Reseller Accounts", href: "/admin/resellers" }],
  },
  {
    section: "EMPLOYEES",
    icon: Building2,
    links: [
      { label: "Employees", href: "/admin/employees" },
      { label: "Department Rosters", href: "/admin/rosters" },
      { label: "HRMS", href: "/admin/hrms" },
      { label: "Departments", href: "/admin/employees/departments" },
      { label: "Teams", href: "/admin/employees/teams" },
      { label: "Designations", href: "/admin/employees/designations" },
      { label: "Levels", href: "/admin/employees/levels" },
      { label: "Roles & Permissions", href: "/admin/employees/roles" },
      { label: "Permission Matrix", href: "/admin/employees/permissions" },
    ],
  },
  {
    section: "WEBSITE",
    icon: Globe2,
    links: [
      { label: "Homepage", href: "/admin/website/homepage" },
      { label: "Packages", href: "/admin/website/packages" },
      { label: "Campaigns", href: "/admin/website/campaigns" },
      { label: "Offers", href: "/admin/website/offers" },
      { label: "Coverage", href: "/admin/website/coverage" },
      { label: "POPs", href: "/admin/website/pops" },
      { label: "Statistics", href: "/admin/website/statistics" },
      { label: "Testimonials", href: "/admin/website/testimonials" },
      { label: "FAQ", href: "/admin/website/faq" },
      { label: "Announcements", href: "/admin/website/announcements" },
      { label: "Banners", href: "/admin/website/banners" },
    ],
  },
  {
    section: "INSIGHTS",
    icon: BarChart3,
    links: [
      { label: "Reports", href: "/admin/reports" },
      { label: "Analytics", href: "/admin/analytics" },
    ],
  },
  {
    section: "SETTINGS",
    icon: Settings2,
    links: [
      { label: "System Settings", href: "/admin/settings" },
      { label: "Audit Logs", href: "/admin/audit-logs" },
    ],
  },
];

function AdminShell({ children }: { children: React.ReactNode }) {
  const { pathname, href: currentHref } = useLocation();
  const { search, setSearch, toast } = useAdminMock();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [employee, setEmployee] = useState<EmployeeIdentity | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    employeeAuthApi
      .current()
      .then(({ data }) => {
        if (active) setEmployee(data.employee);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof EmployeeAuthError && error.status === 401) {
          const returnTo = `${window.location.pathname}${window.location.search}`;
          window.location.replace(`/employee-login?returnTo=${encodeURIComponent(returnTo)}`);
          return;
        }
        setAuthError(error instanceof Error ? error.message : "Unable to verify employee access.");
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function logout() {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await employeeAuthApi.logout();
      window.location.replace("/employee-login");
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Unable to log out.");
      setLoggingOut(false);
    }
  }

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Verifying employee session…
      </div>
    );
  }
  if (!employee) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
        <ShieldCheck className="h-8 w-8 text-destructive" />
        <p className="font-medium">Employee access could not be verified.</p>
        {authError && <p className="max-w-md text-sm text-muted-foreground">{authError}</p>}
        <a className="text-sm text-primary underline" href="/employee-login">
          Open employee sign in
        </a>
      </div>
    );
  }
  const visibleNavigation = navigation
    .map((group) => ({
      ...group,
      links: group.links.filter((link) => {
        if (link.href.includes("/admin/noc")) {
          return ["monitoring.read", "incident.read", "ftth.read"].every((permission) =>
            employee.permissions.includes(permission),
          );
        }
        const required = permissionForAdminLink(link.href);
        return !required || employee.permissions.includes(required);
      }),
    }))
    .filter((group) => group.links.length > 0);
  const activeTitle =
    visibleNavigation
      .flatMap((group) => group.links)
      .find((link) => currentHref === link.href || pathname === link.href)?.label ??
    (pathname === "/admin" ? "Dashboard" : "Workspace");

  return (
    <EmployeeSessionContext.Provider value={employee}>
      <div className="min-h-screen bg-background text-foreground lg:flex">
        {mobileOpen && (
          <button
            type="button"
            aria-label="Close navigation"
            className="fixed inset-0 z-40 bg-black/60 lg:hidden"
            onClick={() => setMobileOpen(false)}
          />
        )}
        <aside
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex w-[min(19rem,88vw)] flex-col border-r bg-sidebar transition-transform lg:sticky lg:top-0 lg:h-screen lg:w-64 lg:translate-x-0",
            mobileOpen ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="flex h-16 items-center justify-between border-b px-5">
            <Logo className="[&_img]:h-7 [&_img]:w-7" />
            <button
              type="button"
              className="rounded-md p-2 text-muted-foreground hover:bg-secondary lg:hidden"
              aria-label="Close navigation"
              onClick={() => setMobileOpen(false)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="border-b px-5 py-3">
            <div className="flex items-center gap-2 text-xs font-medium text-primary">
              <Wifi className="h-3.5 w-3.5" />
              OPERATIONS CONSOLE
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Employee-authenticated workspace</p>
          </div>
          <nav className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-5" aria-label="Admin">
            {visibleNavigation.map((group) => (
              <section key={group.section} aria-label={group.section}>
                <h2 className="mb-2 px-3 font-mono text-[0.63rem] font-medium tracking-[0.16em] text-muted-foreground">
                  {group.section}
                </h2>
                <ul className="space-y-0.5">
                  {group.links.map((link) => {
                    const linkPath = link.href.split("?")[0];
                    const active =
                      currentHref === link.href ||
                      pathname === link.href ||
                      (link.href !== "/admin/dashboard" &&
                        !link.href.includes("?") &&
                        pathname.startsWith(`${linkPath}/`));
                    return (
                      <li key={link.href}>
                        <a
                          href={link.href}
                          onClick={() => setMobileOpen(false)}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex min-h-9 items-center justify-between rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active
                              ? "bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                          )}
                        >
                          <span>{link.label}</span>
                          {active && <ChevronRight className="h-3.5 w-3.5" />}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </nav>
          <div className="border-t p-4">
            <div className="flex items-center gap-3 rounded-lg bg-secondary/60 p-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
                {employee.fullName
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((part) => part[0]?.toUpperCase())
                  .join("")}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{employee.fullName}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {employee.roles.join(", ") || employee.businessId}
                </div>
              </div>
              <ShieldCheck className="h-4 w-4 text-primary" aria-label="Authenticated employee" />
            </div>
          </div>
        </aside>
        <div className="flex min-h-screen min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur sm:px-6">
            <button
              type="button"
              className="rounded-md border p-2 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
              aria-label="Open admin navigation"
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="hidden min-w-0 items-center gap-2 text-sm text-muted-foreground sm:flex">
              <span>Operations</span>
              <span>/</span>
              <span className="truncate text-foreground">{activeTitle}</span>
            </div>
            <label className="relative ml-auto flex w-full max-w-md items-center">
              <Search
                className="absolute left-3 h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                aria-label="Search current workspace"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search customers, tickets, employees…"
                className="h-10 w-full rounded-md border border-input bg-secondary/50 pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <button
              type="button"
              aria-label="Notifications"
              className="relative rounded-md border p-2 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => window.alert("No new notifications in this demo workspace.")}
            >
              <Bell className="h-4 w-4" />
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
            </button>
            <a
              href="/"
              className="hidden items-center gap-1 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-secondary hover:text-foreground md:flex"
            >
              <FileText className="h-4 w-4" />
              Website
            </a>
            <button
              type="button"
              onClick={() => void logout()}
              disabled={loggingOut}
              className="hidden rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50 sm:block"
            >
              {loggingOut ? "Logging out…" : "Log out"}
            </button>
          </header>
          <main className="min-w-0 flex-1">{children}</main>
          <footer className="border-t px-6 py-3 text-xs text-muted-foreground">
            ALPHINTERNET Operations · Backend access is enforced by employee permissions.
          </footer>
          {logoutError && (
            <div
              role="alert"
              className="fixed bottom-5 right-5 z-[70] rounded-lg border bg-background p-4 text-sm shadow-xl"
            >
              {logoutError}
            </div>
          )}
        </div>
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-5 right-5 z-[70] flex max-w-[calc(100vw-2.5rem)] items-center gap-2 rounded-lg border border-primary/30 bg-popover px-4 py-3 text-sm shadow-xl"
          >
            <ClipboardList className="h-4 w-4 shrink-0 text-primary" />
            {toast}
          </div>
        )}
        <div className="sr-only" aria-live="polite">
          <Activity />
        </div>
      </div>
    </EmployeeSessionContext.Provider>
  );
}

function permissionForAdminLink(href: string): string | null {
  if (href === "/admin/dashboard") return null;
  if (href === "/admin/rosters") return null;
  if (href === "/admin/hrms") return "hrms.attendance.read";
  if (href === "/admin/resellers") return "reseller.read";
  if (href === "/admin/monitoring") return "monitoring.read";
  if (href.includes("/ipam")) return "ipam.read";
  if (href.includes("/ftth")) return "ftth.read";
  if (href.includes("/provisioning")) return "provisioning.read";
  if (href.includes("/incidents")) return "incident.read";
  if (href.includes("/radius")) return "radius.read";
  if (href.includes("/customers") || href.includes("/crm")) return "customers.read";
  if (href.includes("/tickets") || href.includes("/support") || href.includes("/escalations"))
    return "tickets.read";
  if (href.includes("/communication-logs")) return "communication_logs.read";
  if (href.includes("/marketing/leads") || href.includes("/follow-ups")) return "leads.read";
  if (href.includes("/campaigns") || href.includes("/offers") || href.includes("/website"))
    return "website.read";
  if (href.includes("/employees/roles")) return "roles.read";
  if (href.includes("/employees/permissions")) return "permissions.read";
  if (href.includes("/employees")) return "employees.read";
  if (href.includes("/inventory")) return "inventory.read";
  if (href.includes("/billing")) return "billing.read";
  if (href.includes("/audit-logs")) return "audit.read";
  if (href.includes("/reports") || href.includes("/analytics")) return "reports.read";
  if (href.includes("/field")) return "field_jobs.read";
  if (href.includes("/noc")) return "monitoring.read";
  return "website.read";
}

export function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminMockProvider>
      <AdminShell>{children}</AdminShell>
    </AdminMockProvider>
  );
}
