import { createFileRoute } from "@tanstack/react-router";
import { Activity, CheckCircle2, Radio, Router, ShieldCheck, WifiOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/admin/radius")({
  component: RadiusAdmin,
});

type RadiusProfile = {
  id: string;
  businessId: string;
  name: string;
  serviceClass: string | null;
  bandwidthProfile: string | null;
  sessionTimeout: number | null;
  ipPool: string | null;
  status: string;
  userCount: number;
  entitlementCount: number;
};

type RadiusUser = {
  id: string;
  businessId: string;
  username: string;
  fullName: string | null;
  status: string;
  customerName: string | null;
  radiusProfileName: string | null;
  lastAuthAt: string | null;
  activeSessionCount: number;
};

type NasDevice = {
  id: string;
  businessId: string;
  identifier: string;
  name: string;
  host: string | null;
  vendor: string;
  status: string;
  enabled: boolean;
  sessionCount: number;
};

type RadiusEntitlement = {
  id: string;
  businessId: string;
  customerName: string | null;
  subscriptionPackageName: string | null;
  radiusUsername: string | null;
  radiusProfileName: string | null;
  state: string;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
};

type RadiusSession = {
  id: string;
  sessionId: string;
  radiusUsername: string | null;
  nasDeviceName: string | null;
  framedIp: string | null;
  state: string;
  startedAt: string | null;
  stoppedAt: string | null;
  durationSeconds: number | null;
};

type RadiusAccountingRecord = {
  id: string;
  sessionId: string | null;
  radiusUsername: string | null;
  nasDeviceName: string | null;
  recordType: string;
  startTime: string | null;
  stopTime: string | null;
  bytesIn: number | null;
  bytesOut: number | null;
};

type RadiusIntegrationHealth = {
  ok: boolean;
  source: "mock" | "live";
  configured: boolean;
  message: string;
};

type AuthorizeResult = {
  authorized: boolean;
  profileName: string | null;
  bandwidthProfile: string | null;
  sessionTimeout: number | null;
  ipPool: string | null;
  rejectReason?: string;
};

type NasCommandResult = {
  delivered: boolean;
  simulated: boolean;
  action: string;
  nasIdentifier: string;
  source: "mock" | "live";
  message: string;
};

type TabKey =
  | "dashboard"
  | "profiles"
  | "users"
  | "nas"
  | "entitlements"
  | "sessions"
  | "accounting"
  | "auth"
  | "health";

const TABS: { key: TabKey; label: string }[] = [
  { key: "dashboard", label: "Dashboard" },
  { key: "profiles", label: "Profiles" },
  { key: "users", label: "Subscribers" },
  { key: "nas", label: "NAS devices" },
  { key: "entitlements", label: "Entitlements" },
  { key: "sessions", label: "Active sessions" },
  { key: "accounting", label: "Accounting" },
  { key: "auth", label: "Subscriber auth" },
  { key: "health", label: "Integration health" },
];

const PAGE_SIZE = 20;

function displayDate(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function displayNumber(value?: number | null): string {
  return value === null || value === undefined ? "—" : String(value);
}

function safeErrorMessage(error: unknown, action: "read" | "write"): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired.";
    if (error.status === 403) {
      return action === "write"
        ? "You do not have permission to change RADIUS data."
        : "You do not have permission to view RADIUS data.";
    }
    return error.message;
  }
  return action === "write"
    ? "Unable to complete the RADIUS operation."
    : "RADIUS backend is unavailable.";
}

function RadiusAdmin() {
  const employee = useEmployeeSession();
  const canRead = employee.permissions.includes("radius.read");
  const canUpdate = employee.permissions.includes("radius.update");
  const [tab, setTab] = useState<TabKey>("dashboard");

  if (!canRead) {
    return (
      <div
        role="alert"
        className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive sm:m-6"
      >
        You do not have permission to view RADIUS data.
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <p className="eyebrow">RADIUS / MikroTik AAA</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">RADIUS administration</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Subscriber identity, authentication, authorization, accounting, NAS registry, and
          integration health. CoA/Disconnect dispatch is audited server-side.
        </p>
      </div>

      <nav className="flex flex-wrap gap-2" aria-label="RADIUS sections">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            onClick={() => setTab(entry.key)}
            aria-current={tab === entry.key ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${
              tab === entry.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:text-foreground"
            }`}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {tab === "dashboard" && <DashboardTab onNavigate={setTab} />}
      {tab === "profiles" && <ProfilesTab />}
      {tab === "users" && <UsersTab />}
      {tab === "nas" && <NasTab />}
      {tab === "entitlements" && <EntitlementsTab />}
      {tab === "sessions" && <SessionsTab />}
      {tab === "accounting" && <AccountingTab />}
      {tab === "auth" && <SubscriberAuthTab />}
      {tab === "health" && <IntegrationHealthTab canUpdate={canUpdate} />}
    </div>
  );
}

type ListState<T> = {
  data: T[];
  total: number;
  loading: boolean;
  error: string | null;
};

function useRadiusList<T>(
  fetcher: (params: { page: number; limit: number; search?: string | undefined }) => Promise<{
    data: T[];
    total: number;
  }>,
  deps: unknown[],
) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [state, setState] = useState<ListState<T>>({
    data: [],
    total: 0,
    loading: true,
    error: null,
  });

  const load = useCallback(async () => {
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const result = await fetcher({ page, limit: PAGE_SIZE, search: search || undefined });
      setState({ data: result.data, total: result.total, loading: false, error: null });
    } catch (error) {
      setState({ data: [], total: 0, loading: false, error: safeErrorMessage(error, "read") });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, search, ...deps]);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...state, page, setPage, search, setSearch, reload: load };
}

type DataTableProps<T> = {
  title: string;
  headers: string[];
  rows: T[];
  rowKey: (item: T) => string;
  toCells: (item: T) => string[];
  emptyMessage: string;
  loading: boolean;
  error: string | null;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
};

function DataTable<T>({
  title,
  headers,
  rows,
  rowKey,
  toCells,
  emptyMessage,
  loading,
  error,
  page,
  total,
  onPageChange,
  search,
  onSearchChange,
  searchPlaceholder,
}: DataTableProps<T>) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {onSearchChange && (
          <input
            type="search"
            value={search ?? ""}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder ?? "Search…"}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm sm:w-64"
          />
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p role="status" className="rounded-xl border p-6 text-sm text-muted-foreground">
          Loading…
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          {emptyMessage}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                {headers.map((header) => (
                  <th key={header} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={rowKey(item)} className="border-b last:border-0">
                  {toCells(item).map((value, index) => (
                    <td key={`${rowKey(item)}-${index}`} className="max-w-72 px-3 py-3 align-top">
                      <span className="block whitespace-normal break-words">{value}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && total > PAGE_SIZE && (
        <div className="mt-4 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {page} · {total} total records
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              className="rounded-md border px-3 py-2 disabled:opacity-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page * PAGE_SIZE >= total}
              onClick={() => onPageChange(page + 1)}
              className="rounded-md border px-3 py-2 disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function DashboardTab({ onNavigate }: { onNavigate: (tab: TabKey) => void }) {
  const [counts, setCounts] = useState({
    profiles: 0,
    users: 0,
    nas: 0,
    sessions: 0,
  });
  const [health, setHealth] = useState<RadiusIntegrationHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [profiles, users, nas, sessions, integrationHealth] = await Promise.all([
          backendApi.radius.listProfiles<RadiusProfile>({ page: 1, limit: 1 }),
          backendApi.radius.listUsers<RadiusUser>({ page: 1, limit: 1 }),
          backendApi.radius.listNasDevices<NasDevice>({ page: 1, limit: 1 }),
          backendApi.radius.listSessions<RadiusSession>({ page: 1, limit: 1, state: "STARTED" }),
          backendApi.radius.integrationHealth<RadiusIntegrationHealth>(),
        ]);
        if (!active) return;
        setCounts({
          profiles: profiles.total,
          users: users.total,
          nas: nas.total,
          sessions: sessions.total,
        });
        setHealth(integrationHealth);
      } catch (err) {
        if (active) setError(safeErrorMessage(err, "read"));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <p role="status" className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        Loading RADIUS overview…
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Profiles"
          value={String(counts.profiles)}
          hint="Bandwidth / service classes"
          icon={Activity}
          accent="text-blue-500"
          onClick={() => onNavigate("profiles")}
        />
        <MetricCard
          label="Subscribers"
          value={String(counts.users)}
          hint="RADIUS identities"
          icon={ShieldCheck}
          accent="text-violet-500"
          onClick={() => onNavigate("users")}
        />
        <MetricCard
          label="NAS devices"
          value={String(counts.nas)}
          hint="Registered MikroTik / NAS"
          icon={Router}
          accent="text-emerald-500"
          onClick={() => onNavigate("nas")}
        />
        <MetricCard
          label="Active sessions"
          value={String(counts.sessions)}
          hint="Currently STARTED"
          icon={Radio}
          accent="text-amber-500"
          onClick={() => onNavigate("sessions")}
        />
      </div>

      <section className="rounded-xl border bg-card p-4">
        <h2 className="mb-2 text-lg font-semibold">Integration health</h2>
        {health ? (
          <div className="flex items-start gap-3 text-sm">
            {health.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-500" />
            ) : (
              <WifiOff className="mt-0.5 h-4 w-4 text-destructive" />
            )}
            <div>
              <p>
                Source: <span className="font-medium">{health.source}</span> · Configured:{" "}
                <span className="font-medium">{health.configured ? "yes" : "no"}</span>
              </p>
              <p className="mt-1 text-muted-foreground">{health.message}</p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Integration health is unavailable.</p>
        )}
      </section>
    </div>
  );
}

type MetricCardProps = {
  label: string;
  value: string;
  hint: string;
  icon: typeof CheckCircle2;
  accent: string;
  onClick?: () => void;
};

function MetricCard({ label, value, hint, icon: Icon, accent, onClick }: MetricCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/50"
    >
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{label}</span>
        <Icon className={`h-4 w-4 ${accent}`} />
      </div>
      <div className="mt-3 text-2xl font-semibold">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </button>
  );
}

function ProfilesTab() {
  const list = useRadiusList<RadiusProfile>(
    (params) => backendApi.radius.listProfiles<RadiusProfile>(params),
    [],
  );
  return (
    <DataTable
      title="RADIUS profiles"
      headers={[
        "Business ID",
        "Name",
        "Bandwidth",
        "Service class",
        "Session timeout",
        "IP pool",
        "Status",
        "Users",
      ]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.businessId,
        item.name,
        item.bandwidthProfile ?? "—",
        item.serviceClass ?? "—",
        displayNumber(item.sessionTimeout),
        item.ipPool ?? "—",
        item.status,
        String(item.userCount),
      ]}
      emptyMessage="No RADIUS profiles were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
      search={list.search}
      onSearchChange={list.setSearch}
      searchPlaceholder="Search profiles…"
    />
  );
}

function UsersTab() {
  const list = useRadiusList<RadiusUser>(
    (params) => backendApi.radius.listUsers<RadiusUser>(params),
    [],
  );
  return (
    <DataTable
      title="Subscriber identities"
      headers={[
        "Username",
        "Full name",
        "Customer",
        "Profile",
        "Status",
        "Active sessions",
        "Last auth",
      ]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.username,
        item.fullName ?? "—",
        item.customerName ?? "—",
        item.radiusProfileName ?? "—",
        item.status,
        String(item.activeSessionCount),
        displayDate(item.lastAuthAt),
      ]}
      emptyMessage="No RADIUS subscribers were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
      search={list.search}
      onSearchChange={list.setSearch}
      searchPlaceholder="Search subscribers…"
    />
  );
}

function NasTab() {
  const list = useRadiusList<NasDevice>(
    (params) => backendApi.radius.listNasDevices<NasDevice>(params),
    [],
  );
  return (
    <DataTable
      title="NAS devices"
      headers={["Identifier", "Name", "Host", "Vendor", "Status", "Enabled", "Sessions"]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.identifier,
        item.name,
        item.host ?? "—",
        item.vendor,
        item.status,
        item.enabled ? "Yes" : "No",
        String(item.sessionCount),
      ]}
      emptyMessage="No NAS devices were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
      search={list.search}
      onSearchChange={list.setSearch}
      searchPlaceholder="Search NAS devices…"
    />
  );
}

function EntitlementsTab() {
  const list = useRadiusList<RadiusEntitlement>(
    (params) => backendApi.radius.listEntitlements<RadiusEntitlement>(params),
    [],
  );
  return (
    <DataTable
      title="Entitlements"
      headers={[
        "Customer",
        "Package",
        "Subscriber",
        "Profile",
        "State",
        "Effective from",
        "Effective until",
      ]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.customerName ?? "—",
        item.subscriptionPackageName ?? "—",
        item.radiusUsername ?? "—",
        item.radiusProfileName ?? "—",
        item.state,
        displayDate(item.effectiveFrom),
        displayDate(item.effectiveUntil),
      ]}
      emptyMessage="No entitlements were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
    />
  );
}

function SessionsTab() {
  const list = useRadiusList<RadiusSession>(
    (params) => backendApi.radius.listSessions<RadiusSession>(params),
    [],
  );
  return (
    <DataTable
      title="Accounting sessions"
      headers={[
        "Session ID",
        "Subscriber",
        "NAS",
        "Framed IP",
        "State",
        "Started",
        "Stopped",
        "Duration (s)",
      ]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.sessionId,
        item.radiusUsername ?? "—",
        item.nasDeviceName ?? "—",
        item.framedIp ?? "—",
        item.state,
        displayDate(item.startedAt),
        displayDate(item.stoppedAt),
        displayNumber(item.durationSeconds),
      ]}
      emptyMessage="No sessions were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
    />
  );
}

function AccountingTab() {
  const list = useRadiusList<RadiusAccountingRecord>(
    (params) => backendApi.radius.listAccounting<RadiusAccountingRecord>(params),
    [],
  );
  return (
    <DataTable
      title="Accounting records"
      headers={[
        "Session ID",
        "Subscriber",
        "NAS",
        "Type",
        "Start",
        "Stop",
        "Bytes in",
        "Bytes out",
      ]}
      rows={list.data}
      rowKey={(item) => item.id}
      toCells={(item) => [
        item.sessionId ?? "—",
        item.radiusUsername ?? "—",
        item.nasDeviceName ?? "—",
        item.recordType,
        displayDate(item.startTime),
        displayDate(item.stopTime),
        displayNumber(item.bytesIn),
        displayNumber(item.bytesOut),
      ]}
      emptyMessage="No accounting records were returned by the backend."
      loading={list.loading}
      error={list.error}
      page={list.page}
      total={list.total}
      onPageChange={list.setPage}
    />
  );
}

function SubscriberAuthTab() {
  const [radiusUserId, setRadiusUserId] = useState("");
  const [username, setUsername] = useState("");
  const [result, setResult] = useState<AuthorizeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    if (!radiusUserId.trim()) {
      setError("A RADIUS user ID is required.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await backendApi.radius.authorize<AuthorizeResult>({
        radiusUserId: radiusUserId.trim(),
        username: username.trim(),
      });
      setResult(response);
    } catch (err) {
      setError(safeErrorMessage(err, "read"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <div>
        <h2 className="text-lg font-semibold">Subscriber authorization check</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Simulates a RADIUS authorization decision for a subscriber without transmitting any
          password. Credentials are never handled by this console.
        </p>
      </div>

      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void check();
        }}
      >
        <label className="flex-1 text-sm">
          <span className="mb-1 block text-muted-foreground">RADIUS user ID</span>
          <input
            value={radiusUserId}
            onChange={(event) => setRadiusUserId(event.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2"
            placeholder="uuid-of-radius-user"
          />
        </label>
        <label className="flex-1 text-sm">
          <span className="mb-1 block text-muted-foreground">Username (optional)</span>
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2"
            placeholder="subscriber-username"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          {busy ? "Checking…" : "Run authorization"}
        </button>
      </form>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {result && (
        <div
          role="status"
          className={`rounded-lg border p-4 text-sm ${
            result.authorized
              ? "border-emerald-500/40 text-emerald-700"
              : "border-amber-500/40 text-amber-700"
          }`}
        >
          <p className="font-medium">
            {result.authorized ? "Authorized" : "Rejected"}
            {result.rejectReason ? ` — ${result.rejectReason}` : ""}
          </p>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs opacity-70">Profile</dt>
              <dd>{result.profileName ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs opacity-70">Bandwidth</dt>
              <dd>{result.bandwidthProfile ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs opacity-70">Session timeout</dt>
              <dd>{displayNumber(result.sessionTimeout)}</dd>
            </div>
            <div>
              <dt className="text-xs opacity-70">IP pool</dt>
              <dd>{result.ipPool ?? "—"}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}

function IntegrationHealthTab({ canUpdate }: { canUpdate: boolean }) {
  const [health, setHealth] = useState<RadiusIntegrationHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [nasDeviceId, setNasDeviceId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [commandResult, setCommandResult] = useState<NasCommandResult | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await backendApi.radius.integrationHealth<RadiusIntegrationHealth>();
      setHealth(response);
    } catch (err) {
      setError(safeErrorMessage(err, "read"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function dispatch(action: "coa" | "disconnect") {
    if (!canUpdate) return;
    if (!nasDeviceId.trim()) {
      setCommandError("A NAS device ID is required.");
      return;
    }
    setBusy(true);
    setCommandError(null);
    setCommandResult(null);
    try {
      const payload: Record<string, unknown> = { nasDeviceId: nasDeviceId.trim() };
      if (sessionId.trim()) payload["sessionId"] = sessionId.trim();
      const response =
        action === "coa"
          ? await backendApi.radius.sendCoa<NasCommandResult>(payload)
          : await backendApi.radius.sendDisconnect<NasCommandResult>(payload);
      setCommandResult(response);
    } catch (err) {
      setCommandError(safeErrorMessage(err, "write"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <h2 className="mb-2 text-lg font-semibold">Integration health</h2>
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : health ? (
          <div className="flex items-start gap-3 text-sm">
            {health.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-500" />
            ) : (
              <WifiOff className="mt-0.5 h-4 w-4 text-destructive" />
            )}
            <div>
              <p>
                Source: <span className="font-medium">{health.source}</span> · Configured:{" "}
                <span className="font-medium">{health.configured ? "yes" : "no"}</span>
              </p>
              <p className="mt-1 text-muted-foreground">{health.message}</p>
            </div>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border bg-card p-4">
        <h2 className="text-lg font-semibold">CoA / Disconnect dispatch</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Sends a Change-of-Authorization or Disconnect message to a registered NAS through the
          RADIUS boundary. Every dispatch is audited. Shared secrets are never exposed here.
        </p>

        {!canUpdate ? (
          <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-700">
            You do not have permission to dispatch CoA/Disconnect messages.
          </p>
        ) : (
          <>
            <form
              className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={(event) => event.preventDefault()}
            >
              <label className="flex-1 text-sm">
                <span className="mb-1 block text-muted-foreground">NAS device ID</span>
                <input
                  value={nasDeviceId}
                  onChange={(event) => setNasDeviceId(event.target.value)}
                  className="w-full rounded-md border bg-background px-3 py-2"
                  placeholder="uuid-of-nas-device"
                />
              </label>
              <label className="flex-1 text-sm">
                <span className="mb-1 block text-muted-foreground">Session ID (optional)</span>
                <input
                  value={sessionId}
                  onChange={(event) => setSessionId(event.target.value)}
                  className="w-full rounded-md border bg-background px-3 py-2"
                  placeholder="acct-session-id"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void dispatch("coa")}
                  className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                >
                  Send CoA
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void dispatch("disconnect")}
                  className="rounded-md border px-4 py-2 text-sm font-medium disabled:opacity-60"
                >
                  Disconnect
                </button>
              </div>
            </form>

            {commandError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
              >
                {commandError}
              </div>
            )}

            {commandResult && (
              <div
                role="status"
                className={`mt-3 rounded-lg border p-4 text-sm ${
                  commandResult.delivered
                    ? "border-emerald-500/40 text-emerald-700"
                    : "border-destructive/40 text-destructive"
                }`}
              >
                <p className="font-medium">
                  {commandResult.action.toUpperCase()} to {commandResult.nasIdentifier} ·{" "}
                  {commandResult.delivered ? "delivered" : "not delivered"}
                  {commandResult.simulated ? " (simulated)" : ""} · source: {commandResult.source}
                </p>
                <p className="mt-1">{commandResult.message}</p>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
