import { createFileRoute } from "@tanstack/react-router";
import { Cable, History, Network, RefreshCw, Router, Split } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/admin/ftth")({
  component: FtthWorkspace,
  validateSearch: (search: Record<string, unknown>): { tab?: string | undefined } => ({
    tab: typeof search["tab"] === "string" ? (search["tab"] as string) : undefined,
  }),
});

const INPUT_CLASS =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
const BUTTON_SECONDARY =
  "rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50";
const BUTTON_PRIMARY =
  "rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60";

const OLT_STATUSES = ["ACTIVE", "INACTIVE", "MAINTENANCE", "OFFLINE"] as const;
const ONU_STATUSES = [
  "IN_STOCK",
  "ASSIGNED",
  "PROVISIONED",
  "FAULTY",
  "SUSPENDED",
  "DECOMMISSIONED",
] as const;
const RELEASE_TARGETS = ["IN_STOCK", "DECOMMISSIONED", "FAULTY"] as const;
const SPLITTER_RATIOS = ["1:4", "1:8", "1:16", "1:32", "1:64"] as const;
const ONU_PAGE_SIZE = 50;

type TabKey = "olts" | "onus" | "splitters";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "olts", label: "OLTs & PON ports" },
  { key: "onus", label: "ONU / ONT inventory" },
  { key: "splitters", label: "Splitters (FDP)" },
];

type OltRecord = {
  id: string;
  business_id: string;
  name: string;
  pop_id: string | null;
  pop: { id: string; name: string; area: string | null } | null;
  ip_address: string | null;
  model: string | null;
  vendor: string | null;
  status: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { pon_ports: number; onus: number };
};

type PonPortRecord = {
  id: string;
  olt_id: string;
  name: string;
  port_index: number;
  capacity: number;
  status: string;
  description: string | null;
  onuCount: number;
  availableCapacity: number;
  isFull: boolean;
};

type SplitterRecord = {
  id: string;
  business_id: string;
  name: string;
  pop_id: string | null;
  pon_port_id: string | null;
  ratio: string;
  capacity: number;
  location: string | null;
  status: string;
  pop: { id: string; name: string } | null;
  pon_port: { id: string; name: string; olt: { id: string; name: string } | null } | null;
  onuCount: number;
  availableCapacity: number;
  isFull: boolean;
  createdAt: string;
  updatedAt: string;
};

type OnuRecord = {
  id: string;
  business_id: string;
  serial_number: string;
  mac_address: string | null;
  model: string | null;
  vendor: string | null;
  status: string;
  olt_id: string | null;
  pon_port_id: string | null;
  splitter_id: string | null;
  splitter_port: number | null;
  customer_id: string | null;
  customer_service_id: string | null;
  installed_at: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  customer: { id: string; business_id: string; name: string; status: string } | null;
  customer_service: { id: string; service_type: string; package_name: string | null } | null;
  olt: { id: string; name: string; model: string | null } | null;
  pon_port: { id: string; name: string; port_index: number } | null;
  splitter: { id: string; name: string; ratio: string } | null;
};

type OnuHistoryEntry = {
  id: string;
  onu_id: string;
  customer_id: string | null;
  customer_service_id: string | null;
  olt_id: string | null;
  pon_port_id: string | null;
  action: string;
  from_status: string | null;
  to_status: string | null;
  reason: string | null;
  replaced_onu_id: string | null;
  performed_by_id: string | null;
  createdAt: string;
};

type OnuDetail = OnuRecord & { assignment_history: OnuHistoryEntry[] };

type CustomerOption = { id: string; businessId: string; fullName: string };
type CustomerServiceOption = {
  id: string;
  serviceType: string;
  packageName: string | null;
  status: string | null;
};

type OnuListResponse = { data?: OnuRecord[]; total?: number; limit?: number; offset?: number };

function unwrapData<T>(response: unknown): T {
  const payload = response as { data?: T };
  return payload.data as T;
}

function displayDate(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function errorMessage(error: unknown, action: "read" | "write"): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) {
      return action === "write"
        ? "You do not have permission to perform this FTTH action."
        : "You do not have permission to view FTTH data.";
    }
    return error.message;
  }
  return action === "write"
    ? "The FTTH action could not be completed."
    : "The FTTH backend is unavailable.";
}

function statusBadgeClass(status: string): string {
  const normalized = status.toUpperCase();
  if (["ACTIVE", "ASSIGNED", "PROVISIONED", "OPERATIONAL"].includes(normalized)) {
    return "bg-emerald-500/10 text-emerald-700";
  }
  if (["IN_STOCK", "AVAILABLE"].includes(normalized)) return "bg-blue-500/10 text-blue-700";
  if (["MAINTENANCE", "DEGRADED", "SUSPENDED", "RESERVED"].includes(normalized)) {
    return "bg-amber-500/10 text-amber-700";
  }
  if (["FULL", "FAULTY", "OFFLINE", "DECOMMISSIONED", "INACTIVE"].includes(normalized)) {
    return "bg-destructive/10 text-destructive";
  }
  return "bg-muted text-muted-foreground";
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(status)}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function CapacityBar({ used, capacity }: { used: number; capacity: number }) {
  const percentage = capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full ${percentage >= 100 ? "bg-destructive" : "bg-primary"}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
      <span className="text-xs text-muted-foreground">
        {used}/{capacity}
      </span>
    </div>
  );
}

function FtthWorkspace() {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const can = useCallback((permission: string) => permissions.has(permission), [permissions]);

  const canRead = can("ftth.read");
  const canManage = can("ftth.manage");
  const canAssign = can("ftth.assign");

  const [tab, setTab] = useState<TabKey>("olts");
  const search = Route.useSearch();
  useEffect(() => {
    const requested = search.tab as TabKey | undefined;
    if (requested && TABS.some((entry) => entry.key === requested)) {
      setTab(requested);
    }
  }, [search.tab]);

  const [olts, setOlts] = useState<OltRecord[]>([]);
  const [splitters, setSplitters] = useState<SplitterRecord[]>([]);
  const [onus, setOnus] = useState<OnuRecord[]>([]);
  const [onuTotal, setOnuTotal] = useState(0);
  const [onuOffset, setOnuOffset] = useState(0);
  const [onuFilters, setOnuFilters] = useState<{ status: string; oltId: string; search: string }>({
    status: "",
    oltId: "",
    search: "",
  });
  const [appliedFilters, setAppliedFilters] = useState(onuFilters);

  const [selectedOltId, setSelectedOltId] = useState<string>("");

  const [loading, setLoading] = useState(true);
  const [onusLoading, setOnusLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const loadOlts = useCallback(async () => {
    const response = await backendApi.ftth.listOlts();
    const rows = unwrapData<OltRecord[]>(response) ?? [];
    setOlts(rows);
    setSelectedOltId((current) =>
      current && rows.some((row) => row.id === current) ? current : (rows[0]?.id ?? ""),
    );
    return rows;
  }, []);

  const loadSplitters = useCallback(async () => {
    const response = await backendApi.ftth.listSplitters();
    setSplitters(unwrapData<SplitterRecord[]>(response) ?? []);
  }, []);

  const loadOnus = useCallback(
    async (filters: { status: string; oltId: string; search: string }, offset: number) => {
      setOnusLoading(true);
      try {
        const response = await backendApi.ftth.listOnus<OnuListResponse>({
          status: filters.status || undefined,
          oltId: filters.oltId || undefined,
          search: filters.search.trim() || undefined,
          limit: ONU_PAGE_SIZE,
          offset,
        });
        const payload = (response ?? {}) as OnuListResponse;
        setOnus(payload.data ?? []);
        setOnuTotal(payload.total ?? 0);
        setOnuOffset(payload.offset ?? offset);
      } catch (error) {
        setLoadError(errorMessage(error, "read"));
      } finally {
        setOnusLoading(false);
      }
    },
    [],
  );

  const load = useCallback(async () => {
    if (!canRead) {
      setLoadError("You do not have permission to view FTTH data.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      await Promise.all([loadOlts(), loadSplitters()]);
      await loadOnus(appliedFilters, 0);
    } catch (error) {
      setLoadError(errorMessage(error, "read"));
    } finally {
      setLoading(false);
    }
  }, [canRead, loadOlts, loadSplitters, loadOnus, appliedFilters]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshOnus = useCallback(
    (offset?: number) => loadOnus(appliedFilters, offset ?? onuOffset),
    [loadOnus, appliedFilters, onuOffset],
  );

  async function runAction(
    permission: string,
    operation: () => Promise<unknown>,
    successText: string,
  ): Promise<boolean> {
    if (!can(permission)) {
      setActionMessage({ kind: "err", text: "You do not have permission for this action." });
      return false;
    }
    setBusy(true);
    setActionMessage(null);
    try {
      await operation();
      setActionMessage({ kind: "ok", text: successText });
      await load();
      return true;
    } catch (error) {
      setActionMessage({ kind: "err", text: errorMessage(error, "write") });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function applyOnuFilters() {
    setAppliedFilters(onuFilters);
    void loadOnus(onuFilters, 0);
  }

  if (!canRead) {
    return (
      <div
        role="alert"
        className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive sm:m-6"
      >
        You do not have permission to view the FTTH workspace.
      </div>
    );
  }

  const totalPorts = olts.reduce((sum, olt) => sum + olt._count.pon_ports, 0);
  const totalOnus = olts.reduce((sum, olt) => sum + olt._count.onus, 0);
  const assignedOnus = onus.filter((onu) => onu.customer_id !== null).length;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="eyebrow">Fiber access network</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">FTTH management</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            OLT inventory, PON port capacity, splitter distribution and ONU/ONT lifecycle with
            customer-service mapping.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || busy}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <nav className="flex flex-wrap gap-2" aria-label="FTTH sections">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            onClick={() => setTab(entry.key)}
            aria-current={tab === entry.key ? "page" : undefined}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === entry.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
            }`}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {loadError}
        </div>
      )}
      {actionMessage && (
        <div
          role="status"
          className={`rounded-lg border p-3 text-sm ${
            actionMessage.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-700"
              : "border-destructive/40 bg-destructive/5 text-destructive"
          }`}
        >
          {actionMessage.text}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="OLTs" value={String(olts.length)} hint="Optical line terminals" />
        <MetricCard label="PON ports" value={String(totalPorts)} hint="Across all OLTs" />
        <MetricCard label="ONUs" value={String(totalOnus)} hint="Registered ONU/ONT units" />
        <MetricCard
          label="In current view"
          value={String(assignedOnus)}
          hint="Customer-mapped ONUs in loaded page"
        />
      </div>

      {loading ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Loading FTTH data…
        </div>
      ) : (
        <>
          {tab === "olts" && (
            <OltsTab
              olts={olts}
              selectedOltId={selectedOltId}
              onSelectOlt={setSelectedOltId}
              canManage={canManage}
              busy={busy}
              onAction={(permission, operation, successText) =>
                runAction(permission, operation, successText)
              }
            />
          )}
          {tab === "onus" && (
            <OnusTab
              onus={onus}
              total={onuTotal}
              offset={onuOffset}
              pageSize={ONU_PAGE_SIZE}
              loading={onusLoading}
              filters={onuFilters}
              onFiltersChange={setOnuFilters}
              onApplyFilters={applyOnuFilters}
              onPageChange={(nextOffset) => void refreshOnus(nextOffset)}
              olts={olts}
              canManage={canManage}
              canAssign={canAssign}
              busy={busy}
              onAction={(permission, operation, successText) =>
                runAction(permission, operation, successText)
              }
            />
          )}
          {tab === "splitters" && (
            <SplittersTab
              splitters={splitters}
              olts={olts}
              canManage={canManage}
              busy={busy}
              onAction={(permission, operation, successText) =>
                runAction(permission, operation, successText)
              }
            />
          )}
        </>
      )}
    </div>
  );
}

type ActionRunner = (
  permission: string,
  operation: () => Promise<unknown>,
  successText: string,
) => Promise<boolean>;

function OltsTab({
  olts,
  selectedOltId,
  onSelectOlt,
  canManage,
  busy,
  onAction,
}: {
  olts: OltRecord[];
  selectedOltId: string;
  onSelectOlt: (id: string) => void;
  canManage: boolean;
  busy: boolean;
  onAction: ActionRunner;
}) {
  const selectedOlt = olts.find((olt) => olt.id === selectedOltId) ?? null;

  const [ports, setPorts] = useState<PonPortRecord[]>([]);
  const [portsLoading, setPortsLoading] = useState(false);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [portsVersion, setPortsVersion] = useState(0);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [vendor, setVendor] = useState("");
  const [model, setModel] = useState("");
  const [ipAddress, setIpAddress] = useState("");
  const [popId, setPopId] = useState("");
  const [portCount, setPortCount] = useState("8");

  const [statusDraft, setStatusDraft] = useState("");
  const [showAddPort, setShowAddPort] = useState(false);
  const [portName, setPortName] = useState("");
  const [portIndex, setPortIndex] = useState("");
  const [portCapacity, setPortCapacity] = useState("64");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedOltId) {
      setPorts([]);
      return;
    }
    let active = true;
    setPortsLoading(true);
    setPortsError(null);
    backendApi.ftth
      .listOltPonPorts(selectedOltId)
      .then((response) => {
        if (!active) return;
        setPorts(unwrapData<PonPortRecord[]>(response) ?? []);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setPortsError(errorMessage(error, "read"));
      })
      .finally(() => {
        if (active) setPortsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedOltId, portsVersion]);

  useEffect(() => {
    setStatusDraft(selectedOlt?.status ?? "");
  }, [selectedOltId, selectedOlt?.status]);

  function resetCreateForm() {
    setName("");
    setVendor("");
    setModel("");
    setIpAddress("");
    setPopId("");
    setPortCount("8");
    setFormError(null);
  }

  function submitCreate() {
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setFormError("OLT name is required.");
      return;
    }
    const parsedPortCount = Number(portCount);
    if (!Number.isInteger(parsedPortCount) || parsedPortCount < 0 || parsedPortCount > 32) {
      setFormError("Port count must be an integer between 0 and 32.");
      return;
    }
    setFormError(null);
    void onAction(
      "ftth.manage",
      () =>
        backendApi.ftth.createOlt({
          name: trimmedName,
          vendor: vendor.trim() || null,
          model: model.trim() || null,
          ipAddress: ipAddress.trim() || null,
          popId: popId.trim() || null,
          portCount: parsedPortCount,
        }),
      `OLT "${trimmedName}" created.`,
    ).then((ok) => {
      if (!ok) return;
      setShowCreate(false);
      resetCreateForm();
    });
  }

  function submitStatusUpdate() {
    if (!selectedOlt || !statusDraft || statusDraft === selectedOlt.status) return;
    void onAction(
      "ftth.manage",
      () => backendApi.ftth.updateOlt(selectedOlt.id, { status: statusDraft }),
      `OLT "${selectedOlt.name}" status updated to ${statusDraft}.`,
    );
  }

  function submitAddPort() {
    if (!selectedOlt) return;
    const trimmedPortName = portName.trim();
    const parsedIndex = Number(portIndex);
    const parsedCapacity = Number(portCapacity);
    if (!trimmedPortName) {
      setFormError("PON port name is required.");
      return;
    }
    if (!Number.isInteger(parsedIndex) || parsedIndex < 1) {
      setFormError("Port index must be a positive integer.");
      return;
    }
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1) {
      setFormError("Capacity must be a positive integer.");
      return;
    }
    setFormError(null);
    void onAction(
      "ftth.manage",
      () =>
        backendApi.ftth.createPonPort({
          oltId: selectedOlt.id,
          name: trimmedPortName,
          portIndex: parsedIndex,
          capacity: parsedCapacity,
        }),
      `PON port "${trimmedPortName}" added to ${selectedOlt.name}.`,
    ).then((ok) => {
      if (!ok) return;
      setShowAddPort(false);
      setPortName("");
      setPortIndex("");
      setPortCapacity("64");
      setPortsVersion((version) => version + 1);
    });
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">OLT inventory</h2>
          {canManage && (
            <button
              type="button"
              className={BUTTON_PRIMARY}
              onClick={() => setShowCreate((v) => !v)}
            >
              {showCreate ? "Close" : "Add OLT"}
            </button>
          )}
        </div>

        {showCreate && (
          <section className="mb-4 rounded-lg border border-border p-4">
            <h3 className="mb-3 text-sm font-semibold">Register OLT</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Name">
                <input
                  className={INPUT_CLASS}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="OLT-GULSHAN-01"
                />
              </Field>
              <Field label="Vendor">
                <input
                  className={INPUT_CLASS}
                  value={vendor}
                  onChange={(event) => setVendor(event.target.value)}
                  placeholder="ZTE / Huawei / Nokia"
                />
              </Field>
              <Field label="Model">
                <input
                  className={INPUT_CLASS}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="C600"
                />
              </Field>
              <Field label="Management IP">
                <input
                  className={INPUT_CLASS}
                  value={ipAddress}
                  onChange={(event) => setIpAddress(event.target.value)}
                  placeholder="10.10.0.11"
                />
              </Field>
              <Field label="POP ID (optional)">
                <input
                  className={INPUT_CLASS}
                  value={popId}
                  onChange={(event) => setPopId(event.target.value)}
                  placeholder="Existing POP uuid"
                />
              </Field>
              <Field label="Initial PON ports (0–32)">
                <input
                  className={INPUT_CLASS}
                  type="number"
                  min={0}
                  max={32}
                  value={portCount}
                  onChange={(event) => setPortCount(event.target.value)}
                />
              </Field>
            </div>
            {formError && (
              <p className="mt-3 text-sm text-destructive" role="alert">
                {formError}
              </p>
            )}
            <button
              type="button"
              onClick={submitCreate}
              disabled={busy}
              className={`${BUTTON_PRIMARY} mt-4`}
            >
              Create OLT
            </button>
          </section>
        )}

        {olts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No OLT devices registered yet. Add the first OLT to start building the access network.
          </p>
        ) : (
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {olts.map((olt) => (
              <button
                key={olt.id}
                type="button"
                onClick={() => onSelectOlt(olt.id)}
                className={`rounded-lg border p-3 text-left transition-colors ${
                  selectedOltId === olt.id
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-primary/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium">{olt.name}</div>
                  <StatusBadge status={olt.status} />
                </div>
                <div className="mt-2 text-xs text-muted-foreground">{olt.business_id}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {[olt.vendor, olt.model, olt.ip_address].filter(Boolean).join(" · ") || "—"}
                </div>
                <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground">
                  <span>{olt._count.pon_ports} PON ports</span>
                  <span>{olt._count.onus} ONUs</span>
                  {olt.pop ? <span>POP: {olt.pop.name}</span> : null}
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {selectedOlt && (
        <section className="rounded-xl border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">{selectedOlt.name}</h2>
              <p className="text-xs text-muted-foreground">
                {[selectedOlt.vendor, selectedOlt.model, selectedOlt.ip_address]
                  .filter(Boolean)
                  .join(" · ") || "No hardware details"}
                {selectedOlt.pop ? ` · POP: ${selectedOlt.pop.name}` : ""}
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  className={`${INPUT_CLASS} w-auto`}
                  value={statusDraft}
                  onChange={(event) => setStatusDraft(event.target.value)}
                  aria-label="OLT status"
                >
                  {OLT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !statusDraft || statusDraft === selectedOlt.status}
                  className={BUTTON_SECONDARY}
                  onClick={submitStatusUpdate}
                >
                  Update status
                </button>
                <button
                  type="button"
                  className={BUTTON_SECONDARY}
                  onClick={() => setShowAddPort((v) => !v)}
                >
                  {showAddPort ? "Close" : "Add PON port"}
                </button>
              </div>
            )}
          </div>

          {showAddPort && canManage && (
            <div className="mb-4 rounded-lg border border-border p-4">
              <h3 className="mb-3 text-sm font-semibold">Add PON port</h3>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Port name">
                  <input
                    className={INPUT_CLASS}
                    value={portName}
                    onChange={(event) => setPortName(event.target.value)}
                    placeholder="PON 1/1/9"
                  />
                </Field>
                <Field label="Port index">
                  <input
                    className={INPUT_CLASS}
                    type="number"
                    min={1}
                    value={portIndex}
                    onChange={(event) => setPortIndex(event.target.value)}
                  />
                </Field>
                <Field label="ONU capacity">
                  <input
                    className={INPUT_CLASS}
                    type="number"
                    min={1}
                    value={portCapacity}
                    onChange={(event) => setPortCapacity(event.target.value)}
                  />
                </Field>
              </div>
              <button
                type="button"
                onClick={submitAddPort}
                disabled={busy}
                className={`${BUTTON_PRIMARY} mt-4`}
              >
                Add port
              </button>
            </div>
          )}

          {portsError && (
            <p className="mb-3 text-sm text-destructive" role="alert">
              {portsError}
            </p>
          )}
          {portsLoading ? (
            <p className="text-sm text-muted-foreground">Loading PON ports…</p>
          ) : ports.length === 0 ? (
            <p className="text-sm text-muted-foreground">No PON ports on this OLT yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Port</th>
                    <th className="px-3 py-2 font-medium">Index</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Utilization</th>
                    <th className="px-3 py-2 font-medium">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {ports.map((port) => (
                    <tr key={port.id} className="border-b last:border-0">
                      <td className="px-3 py-3">{port.name}</td>
                      <td className="px-3 py-3">{port.port_index}</td>
                      <td className="px-3 py-3">
                        <StatusBadge status={port.isFull ? "FULL" : port.status} />
                      </td>
                      <td className="px-3 py-3">
                        <CapacityBar used={port.onuCount} capacity={port.capacity} />
                      </td>
                      <td className="px-3 py-3">{port.availableCapacity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function OnusTab({
  onus,
  total,
  offset,
  pageSize,
  loading,
  filters,
  onFiltersChange,
  onApplyFilters,
  onPageChange,
  olts,
  canManage,
  canAssign,
  busy,
  onAction,
}: {
  onus: OnuRecord[];
  total: number;
  offset: number;
  pageSize: number;
  loading: boolean;
  filters: { status: string; oltId: string; search: string };
  onFiltersChange: (filters: { status: string; oltId: string; search: string }) => void;
  onApplyFilters: () => void;
  onPageChange: (offset: number) => void;
  olts: OltRecord[];
  canManage: boolean;
  canAssign: boolean;
  busy: boolean;
  onAction: ActionRunner;
}) {
  const [showRegister, setShowRegister] = useState(false);
  const [serial, setSerial] = useState("");
  const [macAddress, setMacAddress] = useState("");
  const [model, setModel] = useState("");
  const [vendor, setVendor] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [expandedOnuId, setExpandedOnuId] = useState<string | null>(null);
  const [expandMode, setExpandMode] = useState<"assign" | "replace" | "release" | "history" | null>(
    null,
  );

  // Assign form state
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerOptions, setCustomerOptions] = useState<CustomerOption[]>([]);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [customerServices, setCustomerServices] = useState<CustomerServiceOption[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [topologyOltId, setTopologyOltId] = useState("");
  const [topologyPorts, setTopologyPorts] = useState<PonPortRecord[]>([]);
  const [topologyPortsLoading, setTopologyPortsLoading] = useState(false);
  const [ponPortId, setPonPortId] = useState("");
  const [portSplitters, setPortSplitters] = useState<SplitterRecord[]>([]);
  const [splitterId, setSplitterId] = useState("");
  const [splitterPort, setSplitterPort] = useState("");
  const [assignReason, setAssignReason] = useState("");

  // Replace/release state
  const [replacementId, setReplacementId] = useState("");
  const [replacementSearch, setReplacementSearch] = useState("");
  const [replacementCandidates, setReplacementCandidates] = useState<OnuRecord[]>([]);
  const [replacementLoading, setReplacementLoading] = useState(false);
  const [replacementError, setReplacementError] = useState<string | null>(null);
  const [releaseTarget, setReleaseTarget] = useState<string>("IN_STOCK");
  const [actionReason, setActionReason] = useState("");

  // History state
  const [historyEntries, setHistoryEntries] = useState<OnuHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const expandedOnu = onus.find((onu) => onu.id === expandedOnuId) ?? null;

  useEffect(() => {
    if (!topologyOltId) {
      setTopologyPorts([]);
      return;
    }
    let active = true;
    setTopologyPortsLoading(true);
    backendApi.ftth
      .listOltPonPorts(topologyOltId)
      .then((response) => {
        if (!active) return;
        setTopologyPorts(unwrapData<PonPortRecord[]>(response) ?? []);
      })
      .catch(() => {
        if (active) setTopologyPorts([]);
      })
      .finally(() => {
        if (active) setTopologyPortsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [topologyOltId]);

  useEffect(() => {
    if (!ponPortId) {
      setPortSplitters([]);
      return;
    }
    let active = true;
    backendApi.ftth
      .listSplitters({ ponPortId })
      .then((response) => {
        if (!active) return;
        setPortSplitters(unwrapData<SplitterRecord[]>(response) ?? []);
      })
      .catch(() => {
        if (active) setPortSplitters([]);
      });
    return () => {
      active = false;
    };
  }, [ponPortId]);

  useEffect(() => {
    if (!selectedCustomerId) {
      setCustomerServices([]);
      setServiceId("");
      return;
    }
    let active = true;
    setServicesLoading(true);
    backendApi.customers
      .get(selectedCustomerId)
      .then((response) => {
        if (!active) return;
        const detail = unwrapData<{ services?: CustomerServiceOption[] }>(response);
        setCustomerServices(detail?.services ?? []);
      })
      .catch(() => {
        if (active) setCustomerServices([]);
      })
      .finally(() => {
        if (active) setServicesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCustomerId]);

  function resetExpansion() {
    setExpandedOnuId(null);
    setExpandMode(null);
    setCustomerQuery("");
    setCustomerOptions([]);
    setSelectedCustomerId("");
    setCustomerServices([]);
    setServiceId("");
    setTopologyOltId("");
    setPonPortId("");
    setSplitterId("");
    setSplitterPort("");
    setAssignReason("");
    setReplacementId("");
    setReleaseTarget("IN_STOCK");
    setActionReason("");
    setHistoryEntries([]);
    setHistoryError(null);
    setFormError(null);
  }

  function openExpansion(onu: OnuRecord, mode: "assign" | "replace" | "release" | "history") {
    resetExpansion();
    setExpandedOnuId(onu.id);
    setExpandMode(mode);
    if (mode === "history") {
      setHistoryLoading(true);
      backendApi.ftth
        .getOnu(onu.id)
        .then((response) => {
          const detail = unwrapData<OnuDetail>(response);
          setHistoryEntries(detail?.assignment_history ?? []);
        })
        .catch((error: unknown) => {
          setHistoryError(errorMessage(error, "read"));
        })
        .finally(() => setHistoryLoading(false));
    }
  }

  function searchCustomers() {
    const query = customerQuery.trim();
    if (query.length < 2) {
      setFormError("Enter at least 2 characters to search customers.");
      return;
    }
    setFormError(null);
    setCustomerSearching(true);
    backendApi.customers
      .list({ search: query, limit: 10 })
      .then((response) => {
        const payload = response as { data?: CustomerOption[] };
        setCustomerOptions(payload.data ?? []);
        if ((payload.data ?? []).length === 0) {
          setFormError("No customers matched that search.");
        }
      })
      .catch((error: unknown) => {
        setFormError(errorMessage(error, "read"));
      })
      .finally(() => setCustomerSearching(false));
  }

  function submitAssign(onu: OnuRecord) {
    if (!selectedCustomerId) {
      setFormError("Select a customer before assigning this ONU.");
      return;
    }
    const parsedSplitterPort = splitterPort.trim() === "" ? null : Number(splitterPort);
    if (
      parsedSplitterPort !== null &&
      (!Number.isInteger(parsedSplitterPort) || parsedSplitterPort < 1)
    ) {
      setFormError("Splitter port must be a positive integer.");
      return;
    }
    setFormError(null);
    const chosenPort = topologyPorts.find((port) => port.id === ponPortId) ?? null;
    void onAction(
      "ftth.assign",
      () =>
        backendApi.ftth.assignOnu(onu.id, {
          customerId: selectedCustomerId,
          customerServiceId: serviceId.trim() || null,
          oltId: chosenPort?.olt_id ?? (topologyOltId || null),
          ponPortId: ponPortId || null,
          splitterId: splitterId || null,
          splitterPort: parsedSplitterPort,
          reason: assignReason.trim() || undefined,
        }),
      `ONU ${onu.serial_number} assigned.`,
    ).then((ok) => {
      if (ok) resetExpansion();
    });
  }

  function submitReplace(onu: OnuRecord) {
    if (!replacementId) {
      setFormError("Select a replacement ONU from stock.");
      return;
    }
    setFormError(null);
    void onAction(
      "ftth.assign",
      () =>
        backendApi.ftth.replaceOnu(onu.id, {
          replacementOnuId: replacementId,
          reason: actionReason.trim() || undefined,
        }),
      `ONU ${onu.serial_number} replaced.`,
    ).then((ok) => {
      if (ok) resetExpansion();
    });
  }

  function submitRelease(onu: OnuRecord) {
    setFormError(null);
    void onAction(
      "ftth.assign",
      () =>
        backendApi.ftth.releaseOnu(onu.id, {
          targetStatus: releaseTarget,
          reason: actionReason.trim() || undefined,
        }),
      `ONU ${onu.serial_number} released.`,
    ).then((ok) => {
      if (ok) resetExpansion();
    });
  }

  function resetRegisterForm() {
    setSerial("");
    setMacAddress("");
    setModel("");
    setVendor("");
    setNotes("");
    setFormError(null);
  }

  function submitRegister() {
    const trimmedSerial = serial.trim();
    if (!trimmedSerial) {
      setFormError("Serial number is required.");
      return;
    }
    setFormError(null);
    void onAction(
      "ftth.manage",
      () =>
        backendApi.ftth.createOnu({
          serialNumber: trimmedSerial,
          macAddress: macAddress.trim() || null,
          model: model.trim() || null,
          vendor: vendor.trim() || null,
          notes: notes.trim() || null,
        }),
      `ONU ${trimmedSerial.toUpperCase()} registered.`,
    ).then((ok) => {
      if (!ok) return;
      setShowRegister(false);
      resetRegisterForm();
    });
  }

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + pageSize, total);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Search ONU">
            <input
              className={INPUT_CLASS}
              value={filters.search}
              onChange={(event) => onFiltersChange({ ...filters, search: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter") onApplyFilters();
              }}
              placeholder="Serial, model or MAC"
            />
          </Field>
          <Field label="Status">
            <select
              className={INPUT_CLASS}
              value={filters.status}
              onChange={(event) => onFiltersChange({ ...filters, status: event.target.value })}
            >
              <option value="">All statuses</option>
              {ONU_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </Field>
          <Field label="OLT">
            <select
              className={INPUT_CLASS}
              value={filters.oltId}
              onChange={(event) => onFiltersChange({ ...filters, oltId: event.target.value })}
            >
              <option value="">All OLTs</option>
              {olts.map((olt) => (
                <option key={olt.id} value={olt.id}>
                  {olt.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={onApplyFilters}
              disabled={loading}
              className={BUTTON_PRIMARY}
            >
              Apply filters
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => setShowRegister((v) => !v)}
                className={BUTTON_SECONDARY}
              >
                {showRegister ? "Close" : "Register ONU"}
              </button>
            )}
          </div>
        </div>

        {showRegister && canManage && (
          <section className="mb-4 rounded-lg border border-border p-4">
            <h3 className="mb-3 text-sm font-semibold">Register ONU / ONT</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Serial number">
                <input
                  className={INPUT_CLASS}
                  value={serial}
                  onChange={(event) => setSerial(event.target.value)}
                  placeholder="ZTEGC12345678"
                />
              </Field>
              <Field label="MAC address">
                <input
                  className={INPUT_CLASS}
                  value={macAddress}
                  onChange={(event) => setMacAddress(event.target.value)}
                  placeholder="AA:BB:CC:DD:EE:FF"
                />
              </Field>
              <Field label="Model">
                <input
                  className={INPUT_CLASS}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="F601"
                />
              </Field>
              <Field label="Vendor">
                <input
                  className={INPUT_CLASS}
                  value={vendor}
                  onChange={(event) => setVendor(event.target.value)}
                  placeholder="ZTE"
                />
              </Field>
              <Field label="Notes">
                <input
                  className={INPUT_CLASS}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Warehouse shelf, condition…"
                />
              </Field>
            </div>
            {formError && expandMode === null && (
              <p className="mt-3 text-sm text-destructive" role="alert">
                {formError}
              </p>
            )}
            <button
              type="button"
              onClick={submitRegister}
              disabled={busy}
              className={`${BUTTON_PRIMARY} mt-4`}
            >
              Register ONU
            </button>
          </section>
        )}

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading ONUs…</p>
        ) : onus.length === 0 ? (
          <p className="text-sm text-muted-foreground">No ONU/ONT records match these filters.</p>
        ) : (
          <div className="space-y-2">
            {onus.map((onu) => (
              <OnuRow
                key={onu.id}
                onu={onu}
                canAssign={canAssign}
                busy={busy}
                expanded={expandedOnuId === onu.id}
                onExpand={(mode) =>
                  expandedOnuId === onu.id && expandMode === mode
                    ? resetExpansion()
                    : openExpansion(onu, mode)
                }
              />
            ))}
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>{total === 0 ? "No records" : `Showing ${pageStart}–${pageEnd} of ${total}`}</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={loading || offset === 0}
              onClick={() => onPageChange(Math.max(0, offset - pageSize))}
              className={BUTTON_SECONDARY}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={loading || pageEnd >= total}
              onClick={() => onPageChange(offset + pageSize)}
              className={BUTTON_SECONDARY}
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {expandedOnu && expandMode === "assign" && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-1 text-lg font-semibold">Assign {expandedOnu.serial_number}</h2>
          <p className="mb-4 text-xs text-muted-foreground">
            Customer selection is required. Network topology (OLT → PON port → splitter) is optional
            and validated for capacity on the server.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Customer search">
              <div className="flex gap-2">
                <input
                  className={INPUT_CLASS}
                  value={customerQuery}
                  onChange={(event) => setCustomerQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") searchCustomers();
                  }}
                  placeholder="Name, business ID or email"
                />
                <button
                  type="button"
                  onClick={searchCustomers}
                  disabled={customerSearching}
                  className={`${BUTTON_SECONDARY} shrink-0`}
                >
                  {customerSearching ? "…" : "Search"}
                </button>
              </div>
            </Field>
            <Field label="Customer">
              <select
                className={INPUT_CLASS}
                value={selectedCustomerId}
                onChange={(event) => {
                  setSelectedCustomerId(event.target.value);
                  setServiceId("");
                }}
              >
                <option value="">— select customer —</option>
                {customerOptions.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.fullName} ({customer.businessId})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Customer service (optional)">
              <select
                className={INPUT_CLASS}
                value={serviceId}
                onChange={(event) => setServiceId(event.target.value)}
                disabled={!selectedCustomerId || servicesLoading}
              >
                <option value="">
                  {servicesLoading
                    ? "Loading services…"
                    : selectedCustomerId
                      ? "— none —"
                      : "Select a customer first"}
                </option>
                {customerServices.map((service) => (
                  <option key={service.id} value={service.id}>
                    {service.packageName ?? service.serviceType}
                    {service.status ? ` · ${service.status}` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="OLT (optional)">
              <select
                className={INPUT_CLASS}
                value={topologyOltId}
                onChange={(event) => {
                  setTopologyOltId(event.target.value);
                  setPonPortId("");
                  setSplitterId("");
                }}
              >
                <option value="">— none —</option>
                {olts.map((olt) => (
                  <option key={olt.id} value={olt.id}>
                    {olt.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="PON port (optional)">
              <select
                className={INPUT_CLASS}
                value={ponPortId}
                onChange={(event) => {
                  setPonPortId(event.target.value);
                  setSplitterId("");
                }}
                disabled={!topologyOltId || topologyPortsLoading}
              >
                <option value="">{topologyPortsLoading ? "Loading ports…" : "— none —"}</option>
                {topologyPorts.map((port) => (
                  <option key={port.id} value={port.id}>
                    {port.name} ({port.onuCount}/{port.capacity})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Splitter (optional)">
              <select
                className={INPUT_CLASS}
                value={splitterId}
                onChange={(event) => setSplitterId(event.target.value)}
                disabled={!ponPortId}
              >
                <option value="">— none —</option>
                {portSplitters.map((splitter) => (
                  <option key={splitter.id} value={splitter.id}>
                    {splitter.name} {splitter.ratio} ({splitter.onuCount}/{splitter.capacity})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Splitter port (optional)">
              <input
                className={INPUT_CLASS}
                type="number"
                min={1}
                value={splitterPort}
                onChange={(event) => setSplitterPort(event.target.value)}
              />
            </Field>
            <Field label="Reason">
              <input
                className={INPUT_CLASS}
                value={assignReason}
                onChange={(event) => setAssignReason(event.target.value)}
                placeholder="New installation"
              />
            </Field>
          </div>
          {formError && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {formError}
            </p>
          )}
          <button
            type="button"
            onClick={() => submitAssign(expandedOnu)}
            disabled={busy}
            className={`${BUTTON_PRIMARY} mt-4`}
          >
            Assign ONU
          </button>
        </section>
      )}

      {expandedOnu && expandMode === "replace" && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-1 text-lg font-semibold">Replace {expandedOnu.serial_number}</h2>
          <p className="mb-4 text-xs text-muted-foreground">
            The current ONU is marked faulty and detached; the replacement inherits the customer,
            service and network topology. Options listed from the currently loaded page.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Replacement ONU (in stock)">
              <select
                className={INPUT_CLASS}
                value={replacementId}
                onChange={(event) => setReplacementId(event.target.value)}
              >
                <option value="">— select replacement —</option>
                {replacementCandidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.serial_number}
                    {candidate.model ? ` (${candidate.model})` : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reason">
              <input
                className={INPUT_CLASS}
                value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
                placeholder="Hardware fault"
              />
            </Field>
          </div>
          {formError && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {formError}
            </p>
          )}
          <button
            type="button"
            onClick={() => submitReplace(expandedOnu)}
            disabled={busy}
            className={`${BUTTON_PRIMARY} mt-4`}
          >
            Replace ONU
          </button>
        </section>
      )}

      {expandedOnu && expandMode === "release" && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-1 text-lg font-semibold">Release {expandedOnu.serial_number}</h2>
          <p className="mb-4 text-xs text-muted-foreground">
            Detaches the ONU from its customer and service. The release is recorded in the
            assignment history.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Target status">
              <select
                className={INPUT_CLASS}
                value={releaseTarget}
                onChange={(event) => setReleaseTarget(event.target.value)}
              >
                {RELEASE_TARGETS.map((status) => (
                  <option key={status} value={status}>
                    {status.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reason">
              <input
                className={INPUT_CLASS}
                value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
                placeholder="Customer churn, recovery…"
              />
            </Field>
          </div>
          <button
            type="button"
            onClick={() => submitRelease(expandedOnu)}
            disabled={busy}
            className={`${BUTTON_PRIMARY} mt-4`}
          >
            Release ONU
          </button>
        </section>
      )}

      {expandedOnu && expandMode === "history" && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 text-lg font-semibold">
            Assignment history — {expandedOnu.serial_number}
          </h2>
          {historyError && (
            <p className="mb-3 text-sm text-destructive" role="alert">
              {historyError}
            </p>
          )}
          {historyLoading ? (
            <p className="text-sm text-muted-foreground">Loading history…</p>
          ) : historyEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No assignment history for this ONU.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">When</th>
                    <th className="px-3 py-2 font-medium">Action</th>
                    <th className="px-3 py-2 font-medium">Status change</th>
                    <th className="px-3 py-2 font-medium">Customer</th>
                    <th className="px-3 py-2 font-medium">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {historyEntries.map((entry) => (
                    <tr key={entry.id} className="border-b last:border-0">
                      <td className="px-3 py-3">{displayDate(entry.createdAt)}</td>
                      <td className="px-3 py-3">{entry.action}</td>
                      <td className="px-3 py-3">
                        {entry.from_status ?? "—"} → {entry.to_status ?? "—"}
                      </td>
                      <td className="px-3 py-3">{entry.customer_id ?? "—"}</td>
                      <td className="max-w-72 px-3 py-3">{entry.reason ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function OnuRow({
  onu,
  canAssign,
  busy,
  expanded,
  onExpand,
}: {
  onu: OnuRecord;
  canAssign: boolean;
  busy: boolean;
  expanded: boolean;
  onExpand: (mode: "assign" | "replace" | "release" | "history") => void;
}) {
  const assignable = onu.status === "IN_STOCK" && !onu.customer_id;
  const releasable = Boolean(onu.customer_id);
  const replaceable = releasable && ["ASSIGNED", "PROVISIONED", "SUSPENDED"].includes(onu.status);

  return (
    <div
      className={`rounded-lg border p-3 ${expanded ? "border-primary bg-primary/5" : "border-border"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-medium">{onu.serial_number}</span>
            <StatusBadge status={onu.status} />
            <span className="text-xs text-muted-foreground">{onu.business_id}</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {[onu.vendor, onu.model, onu.mac_address].filter(Boolean).join(" · ") ||
              "No hardware details"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {onu.customer
              ? `Customer: ${onu.customer.name} (${onu.customer.business_id})`
              : "Not assigned to a customer"}
            {onu.customer_service?.package_name ? ` · ${onu.customer_service.package_name}` : ""}
            {onu.olt ? ` · ${onu.olt.name}` : ""}
            {onu.pon_port ? ` / ${onu.pon_port.name}` : ""}
            {onu.splitter ? ` / ${onu.splitter.name}` : ""}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            type="button"
            className={`${BUTTON_SECONDARY} inline-flex items-center gap-1`}
            onClick={() => onExpand("history")}
            disabled={busy}
          >
            <History className="h-3.5 w-3.5" />
            History
          </button>
          {canAssign && assignable && (
            <button
              type="button"
              className={BUTTON_SECONDARY}
              onClick={() => onExpand("assign")}
              disabled={busy}
            >
              Assign
            </button>
          )}
          {canAssign && replaceable && (
            <button
              type="button"
              className={BUTTON_SECONDARY}
              onClick={() => onExpand("replace")}
              disabled={busy}
            >
              Replace
            </button>
          )}
          {canAssign && releasable && (
            <button
              type="button"
              className={BUTTON_SECONDARY}
              onClick={() => onExpand("release")}
              disabled={busy}
            >
              Release
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SplittersTab({
  splitters,
  olts,
  canManage,
  busy,
  onAction,
}: {
  splitters: SplitterRecord[];
  olts: OltRecord[];
  canManage: boolean;
  busy: boolean;
  onAction: ActionRunner;
}) {
  const [filterOltId, setFilterOltId] = useState("");
  const [filterPortId, setFilterPortId] = useState("");
  const [filterPorts, setFilterPorts] = useState<PonPortRecord[]>([]);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [ratio, setRatio] = useState<string>("1:8");
  const [capacity, setCapacity] = useState("8");
  const [location, setLocation] = useState("");
  const [popId, setPopId] = useState("");
  const [topologyOltId, setTopologyOltId] = useState("");
  const [topologyPorts, setTopologyPorts] = useState<PonPortRecord[]>([]);
  const [ponPortId, setPonPortId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!filterOltId) {
      setFilterPorts([]);
      return;
    }
    let active = true;
    backendApi.ftth
      .listOltPonPorts(filterOltId)
      .then((response) => {
        if (active) setFilterPorts(unwrapData<PonPortRecord[]>(response) ?? []);
      })
      .catch(() => {
        if (active) setFilterPorts([]);
      });
    return () => {
      active = false;
    };
  }, [filterOltId]);

  useEffect(() => {
    if (!topologyOltId) {
      setTopologyPorts([]);
      return;
    }
    let active = true;
    backendApi.ftth
      .listOltPonPorts(topologyOltId)
      .then((response) => {
        if (active) setTopologyPorts(unwrapData<PonPortRecord[]>(response) ?? []);
      })
      .catch(() => {
        if (active) setTopologyPorts([]);
      });
    return () => {
      active = false;
    };
  }, [topologyOltId]);

  const visibleSplitters = useMemo(() => {
    return splitters.filter((splitter) => {
      if (filterPortId && splitter.pon_port_id !== filterPortId) return false;
      if (filterOltId && !filterPortId && splitter.pon_port?.olt?.id !== filterOltId) {
        return false;
      }
      return true;
    });
  }, [splitters, filterOltId, filterPortId]);

  function resetForm() {
    setName("");
    setRatio("1:8");
    setCapacity("8");
    setLocation("");
    setPopId("");
    setTopologyOltId("");
    setPonPortId("");
    setFormError(null);
  }

  function submitCreate() {
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setFormError("Splitter name is required.");
      return;
    }
    const parsedCapacity = Number(capacity);
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1) {
      setFormError("Capacity must be a positive integer.");
      return;
    }
    setFormError(null);
    void onAction(
      "ftth.manage",
      () =>
        backendApi.ftth.createSplitter({
          name: trimmedName,
          ratio,
          capacity: parsedCapacity,
          location: location.trim() || null,
          popId: popId.trim() || null,
          ponPortId: ponPortId || null,
        }),
      `Splitter "${trimmedName}" created.`,
    ).then((ok) => {
      if (!ok) return;
      setShowCreate(false);
      resetForm();
    });
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Filter by OLT">
              <select
                className={INPUT_CLASS}
                value={filterOltId}
                onChange={(event) => {
                  setFilterOltId(event.target.value);
                  setFilterPortId("");
                }}
              >
                <option value="">All OLTs</option>
                {olts.map((olt) => (
                  <option key={olt.id} value={olt.id}>
                    {olt.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Filter by PON port">
              <select
                className={INPUT_CLASS}
                value={filterPortId}
                onChange={(event) => setFilterPortId(event.target.value)}
                disabled={!filterOltId}
              >
                <option value="">All ports</option>
                {filterPorts.map((port) => (
                  <option key={port.id} value={port.id}>
                    {port.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {canManage && (
            <button
              type="button"
              className={BUTTON_PRIMARY}
              onClick={() => setShowCreate((v) => !v)}
            >
              {showCreate ? "Close" : "Add splitter"}
            </button>
          )}
        </div>

        {showCreate && canManage && (
          <section className="mb-4 rounded-lg border border-border p-4">
            <h3 className="mb-3 text-sm font-semibold">Register fiber splitter (FDP)</h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Name">
                <input
                  className={INPUT_CLASS}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="FDP-BANANI-12"
                />
              </Field>
              <Field label="Ratio">
                <select
                  className={INPUT_CLASS}
                  value={ratio}
                  onChange={(event) => setRatio(event.target.value)}
                >
                  {SPLITTER_RATIOS.map((entry) => (
                    <option key={entry} value={entry}>
                      {entry}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Port capacity">
                <input
                  className={INPUT_CLASS}
                  type="number"
                  min={1}
                  value={capacity}
                  onChange={(event) => setCapacity(event.target.value)}
                />
              </Field>
              <Field label="Location">
                <input
                  className={INPUT_CLASS}
                  value={location}
                  onChange={(event) => setLocation(event.target.value)}
                  placeholder="Road, pillar, cabinet…"
                />
              </Field>
              <Field label="POP ID (optional)">
                <input
                  className={INPUT_CLASS}
                  value={popId}
                  onChange={(event) => setPopId(event.target.value)}
                  placeholder="Existing POP uuid"
                />
              </Field>
              <Field label="OLT (optional)">
                <select
                  className={INPUT_CLASS}
                  value={topologyOltId}
                  onChange={(event) => {
                    setTopologyOltId(event.target.value);
                    setPonPortId("");
                  }}
                >
                  <option value="">— none —</option>
                  {olts.map((olt) => (
                    <option key={olt.id} value={olt.id}>
                      {olt.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="PON port (optional)">
                <select
                  className={INPUT_CLASS}
                  value={ponPortId}
                  onChange={(event) => setPonPortId(event.target.value)}
                  disabled={!topologyOltId}
                >
                  <option value="">— none —</option>
                  {topologyPorts.map((port) => (
                    <option key={port.id} value={port.id}>
                      {port.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {formError && (
              <p className="mt-3 text-sm text-destructive" role="alert">
                {formError}
              </p>
            )}
            <button
              type="button"
              onClick={submitCreate}
              disabled={busy}
              className={`${BUTTON_PRIMARY} mt-4`}
            >
              Create splitter
            </button>
          </section>
        )}

        {visibleSplitters.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No splitters match these filters. Splitters model the fiber distribution points between
            PON ports and customer ONUs.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Splitter</th>
                  <th className="px-3 py-2 font-medium">Ratio</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">PON link</th>
                  <th className="px-3 py-2 font-medium">Utilization</th>
                  <th className="px-3 py-2 font-medium">Location</th>
                </tr>
              </thead>
              <tbody>
                {visibleSplitters.map((splitter) => (
                  <tr key={splitter.id} className="border-b last:border-0">
                    <td className="px-3 py-3">
                      <div className="font-medium">{splitter.name}</div>
                      <div className="text-xs text-muted-foreground">{splitter.business_id}</div>
                    </td>
                    <td className="px-3 py-3">{splitter.ratio}</td>
                    <td className="px-3 py-3">
                      <StatusBadge status={splitter.isFull ? "FULL" : splitter.status} />
                    </td>
                    <td className="px-3 py-3">
                      {splitter.pon_port
                        ? `${splitter.pon_port.name}${splitter.pon_port.olt ? ` · ${splitter.pon_port.olt.name}` : ""}`
                        : "—"}
                    </td>
                    <td className="px-3 py-3">
                      <CapacityBar used={splitter.onuCount} capacity={splitter.capacity} />
                    </td>
                    <td className="max-w-56 px-3 py-3">
                      {splitter.location ?? (splitter.pop ? `POP: ${splitter.pop.name}` : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function MetricCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{label}</span>
        {label === "OLTs" ? (
          <Network className="h-4 w-4 text-primary" />
        ) : label === "PON ports" ? (
          <Cable className="h-4 w-4 text-primary" />
        ) : label === "ONUs" ? (
          <Router className="h-4 w-4 text-primary" />
        ) : (
          <Split className="h-4 w-4 text-primary" />
        )}
      </div>
      <div className="mt-3 text-2xl font-semibold">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
