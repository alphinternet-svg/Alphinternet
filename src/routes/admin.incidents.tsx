import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, RefreshCw, ShieldAlert, Siren } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/admin/incidents")({
  validateSearch: (search: Record<string, unknown>): { selectedId?: string } =>
    typeof search["selectedId"] === "string" && search["selectedId"].trim()
      ? { selectedId: search["selectedId"] }
      : {},
  component: IncidentsWorkspace,
});

const INPUT_CLASS =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
const BUTTON_SECONDARY =
  "rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50";
const BUTTON_PRIMARY =
  "rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60";

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
const STATUSES = ["OPEN", "INVESTIGATING", "IDENTIFIED", "RESOLVED"] as const;
const PAGE_SIZE = 50;

type IncidentListItem = {
  id: string;
  business_id: string;
  title: string;
  severity: string;
  status: string;
  pop_id: string | null;
  ticket_id: string | null;
  sla_policy_id: string | null;
  started_at: string;
  acknowledged_at: string | null;
  restored_at: string | null;
  resolved_at: string | null;
  sla_breached: boolean;
  root_cause: string | null;
  resolution_summary: string | null;
  createdAt: string;
  updatedAt: string;
  pop: { id: string; name: string; area: string | null } | null;
  ticket: { id: string; business_id: string; status: string } | null;
  sla_policy: {
    id: string;
    name: string;
    priority: string;
    response_time: string | null;
    resolution_time: string | null;
  } | null;
  _count: { monitoring_events: number };
};

type MonitoringEventLink = {
  id: string;
  zabbix_event_id: string | null;
  zabbix_problem_id: string | null;
  severity: string;
  status: string;
  problem_name: string;
  acknowledged: boolean;
  started_at: string | null;
  resolved_at: string | null;
  last_seen_at: string | null;
  createdAt: string;
};

type SlaStatus =
  | { hasPolicy: false }
  | {
      hasPolicy: true;
      policyName: string;
      targetResponseMins: number;
      actualResponseMins: number;
      responseBreached: boolean;
      targetResolutionMins: number;
      actualResolutionMins: number;
      resolutionBreached: boolean;
      isResolved: boolean;
    };

type IncidentDetail = IncidentListItem & {
  monitoring_events: MonitoringEventLink[];
  slaStatus: SlaStatus;
};

type IncidentListResponse = { data?: IncidentListItem[]; total?: number };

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
        ? "You do not have permission to manage incidents."
        : "You do not have permission to view incidents.";
    }
    return error.message;
  }
  return action === "write"
    ? "The incident action could not be completed."
    : "The incidents backend is unavailable.";
}

function statusBadgeClass(status: string): string {
  const normalized = status.toUpperCase();
  if (["RESOLVED", "RESTORED"].includes(normalized)) return "bg-emerald-500/10 text-emerald-700";
  if (["OPEN"].includes(normalized)) return "bg-destructive/10 text-destructive";
  if (["INVESTIGATING", "IDENTIFIED"].includes(normalized)) {
    return "bg-amber-500/10 text-amber-700";
  }
  return "bg-muted text-muted-foreground";
}

function severityBadgeClass(severity: string): string {
  const normalized = severity.toUpperCase();
  if (normalized === "CRITICAL") return "bg-destructive/10 text-destructive";
  if (normalized === "HIGH") return "bg-orange-500/10 text-orange-700";
  if (normalized === "MEDIUM") return "bg-amber-500/10 text-amber-700";
  return "bg-blue-500/10 text-blue-700";
}

function Badge({ value, tone }: { value: string; tone: "status" | "severity" }) {
  const className = tone === "status" ? statusBadgeClass(value) : severityBadgeClass(value);
  return (
    <span className={`inline-block rounded px-2 py-0.5 text-[11px] font-medium ${className}`}>
      {value.replaceAll("_", " ")}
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

function IncidentsWorkspace() {
  const { selectedId: requestedIncidentId } = Route.useSearch();
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const canRead = permissions.has("incident.read");
  const canManage = permissions.has("incident.manage");

  const [incidents, setIncidents] = useState<IncidentListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState({
    status: "",
    severity: "",
    popId: "",
    slaBreached: "",
  });
  const [applied, setApplied] = useState(filters);

  const [selectedId, setSelectedId] = useState<string>(requestedIncidentId ?? "");
  const [detail, setDetail] = useState<IncidentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<string>("HIGH");
  const [popId, setPopId] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [createRootCause, setCreateRootCause] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [resolveRootCause, setResolveRootCause] = useState("");
  const [resolveSummary, setResolveSummary] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(
    async (nextOffset = 0, nextFilters = applied) => {
      if (!canRead) {
        setLoadError("You do not have permission to view incidents.");
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const response = await backendApi.incidents.list<IncidentListResponse>({
          status: nextFilters.status || undefined,
          severity: nextFilters.severity || undefined,
          popId: nextFilters.popId.trim() || undefined,
          slaBreached:
            nextFilters.slaBreached === "" ? undefined : nextFilters.slaBreached === "true",
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        const payload = (response ?? {}) as IncidentListResponse;
        const rows = payload.data ?? [];
        setIncidents(rows);
        setTotal(payload.total ?? 0);
        setOffset(nextOffset);
        setSelectedId((current) =>
          current && rows.some((row) => row.id === current) ? current : (rows[0]?.id ?? ""),
        );
      } catch (error) {
        setLoadError(errorMessage(error, "read"));
      } finally {
        setLoading(false);
      }
    },
    [canRead, applied],
  );

  useEffect(() => {
    void loadList(0, applied);
  }, [loadList, applied]);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setDetailError(null);
    try {
      const response = await backendApi.incidents.get(id);
      setDetail(unwrapData<IncidentDetail>(response));
    } catch (error) {
      setDetail(null);
      setDetailError(errorMessage(error, "read"));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function runAction(
    operation: () => Promise<unknown>,
    successText: string,
  ): Promise<boolean> {
    if (!canManage) {
      setActionMessage({ kind: "err", text: "You do not have permission for this action." });
      return false;
    }
    setBusy(true);
    setActionMessage(null);
    try {
      await operation();
      setActionMessage({ kind: "ok", text: successText });
      await loadList(offset, applied);
      if (selectedId) await loadDetail(selectedId);
      return true;
    } catch (error) {
      setActionMessage({ kind: "err", text: errorMessage(error, "write") });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function applyFilters() {
    setApplied(filters);
  }

  function submitCreate() {
    const trimmed = title.trim();
    if (trimmed.length < 3) {
      setFormError("Incident title is required.");
      return;
    }
    setFormError(null);
    void runAction(
      () =>
        backendApi.incidents.create({
          title: trimmed,
          severity,
          popId: popId.trim() || null,
          ticketId: ticketId.trim() || null,
          rootCause: createRootCause.trim() || null,
        }),
      `Incident "${trimmed}" created.`,
    ).then((ok) => {
      if (!ok) return;
      setShowCreate(false);
      setTitle("");
      setPopId("");
      setTicketId("");
      setCreateRootCause("");
    });
  }

  if (!canRead) {
    return (
      <div
        role="alert"
        className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive sm:m-6"
      >
        You do not have permission to view the NOC incidents workspace.
      </div>
    );
  }

  const openCount = incidents.filter((row) => row.status !== "RESOLVED").length;
  const breachedCount = incidents.filter((row) => row.sla_breached).length;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="eyebrow">Network operations center</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Incidents</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Track NOC incidents, acknowledge investigations, resolve outages, and review linked
            monitoring events returned by the incidents API.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && (
            <button
              type="button"
              className={BUTTON_SECONDARY}
              onClick={() => setShowCreate((value) => !value)}
            >
              {showCreate ? "Close" : "Create incident"}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadList(offset, applied)}
            disabled={loading || busy}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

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

      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard
          label="In view"
          value={String(incidents.length)}
          hint={`${total} total matching filters`}
          icon={<Siren className="h-4 w-4 text-primary" />}
        />
        <MetricCard
          label="Active on page"
          value={String(openCount)}
          hint="Not resolved"
          icon={<ShieldAlert className="h-4 w-4 text-primary" />}
        />
        <MetricCard
          label="SLA breached"
          value={String(breachedCount)}
          hint="On current page"
          icon={<AlertTriangle className="h-4 w-4 text-primary" />}
        />
      </div>

      {showCreate && canManage && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-3 text-lg font-semibold">Create incident</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Title">
              <input
                className={INPUT_CLASS}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Core switch fiber cut"
              />
            </Field>
            <Field label="Severity">
              <select
                className={INPUT_CLASS}
                value={severity}
                onChange={(event) => setSeverity(event.target.value)}
              >
                {SEVERITIES.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="POP ID (optional)">
              <input
                className={INPUT_CLASS}
                value={popId}
                onChange={(event) => setPopId(event.target.value)}
                placeholder="Existing POP uuid"
              />
            </Field>
            <Field label="Ticket ID (optional)">
              <input
                className={INPUT_CLASS}
                value={ticketId}
                onChange={(event) => setTicketId(event.target.value)}
              />
            </Field>
            <Field label="Initial root cause (optional)">
              <input
                className={INPUT_CLASS}
                value={createRootCause}
                onChange={(event) => setCreateRootCause(event.target.value)}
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
            className={`${BUTTON_PRIMARY} mt-4`}
            disabled={busy}
            onClick={submitCreate}
          >
            Create incident
          </button>
        </section>
      )}

      <section className="rounded-xl border bg-card p-4">
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Status">
            <select
              className={INPUT_CLASS}
              value={filters.status}
              onChange={(event) => setFilters({ ...filters, status: event.target.value })}
            >
              <option value="">All statuses</option>
              {STATUSES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Severity">
            <select
              className={INPUT_CLASS}
              value={filters.severity}
              onChange={(event) => setFilters({ ...filters, severity: event.target.value })}
            >
              <option value="">All severities</option>
              {SEVERITIES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </Field>
          <Field label="POP ID">
            <input
              className={INPUT_CLASS}
              value={filters.popId}
              onChange={(event) => setFilters({ ...filters, popId: event.target.value })}
              placeholder="Optional POP uuid"
            />
          </Field>
          <Field label="SLA breached">
            <select
              className={INPUT_CLASS}
              value={filters.slaBreached}
              onChange={(event) => setFilters({ ...filters, slaBreached: event.target.value })}
            >
              <option value="">Any</option>
              <option value="true">Breached only</option>
              <option value="false">Within SLA</option>
            </select>
          </Field>
          <div className="flex items-end">
            <button type="button" className={BUTTON_PRIMARY} onClick={applyFilters}>
              Apply filters
            </button>
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading incidents…</p>
        ) : incidents.length === 0 ? (
          <p className="text-sm text-muted-foreground">No incidents match these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Incident</th>
                  <th className="px-3 py-2 font-medium">Severity</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">POP / ticket</th>
                  <th className="px-3 py-2 font-medium">Events</th>
                  <th className="px-3 py-2 font-medium">Started</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((incident) => (
                  <tr
                    key={incident.id}
                    className={`cursor-pointer border-b last:border-0 ${
                      selectedId === incident.id ? "bg-primary/5" : "hover:bg-muted/40"
                    }`}
                    onClick={() => setSelectedId(incident.id)}
                  >
                    <td className="px-3 py-3">
                      <div className="font-medium">{incident.title}</div>
                      <div className="text-xs text-muted-foreground">{incident.business_id}</div>
                    </td>
                    <td className="px-3 py-3">
                      <Badge value={incident.severity} tone="severity" />
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge value={incident.status} tone="status" />
                        {incident.sla_breached ? (
                          <span className="text-[11px] text-destructive">SLA breached</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <div>{incident.pop?.name ?? "—"}</div>
                      <div className="text-muted-foreground">
                        {incident.ticket?.business_id ?? "No ticket"}
                      </div>
                    </td>
                    <td className="px-3 py-3">{incident._count.monitoring_events}</td>
                    <td className="px-3 py-3 text-xs">{displayDate(incident.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>{total === 0 ? "No records" : `Showing ${pageStart}–${pageEnd} of ${total}`}</span>
          <div className="flex gap-2">
            <button
              type="button"
              className={BUTTON_SECONDARY}
              disabled={loading || offset === 0}
              onClick={() => void loadList(Math.max(0, offset - PAGE_SIZE), applied)}
            >
              Previous
            </button>
            <button
              type="button"
              className={BUTTON_SECONDARY}
              disabled={loading || pageEnd >= total}
              onClick={() => void loadList(offset + PAGE_SIZE, applied)}
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {selectedId && (
        <section className="rounded-xl border bg-card p-4">
          {detailLoading ? (
            <p className="text-sm text-muted-foreground">Loading incident detail…</p>
          ) : detailError ? (
            <p className="text-sm text-destructive" role="alert">
              {detailError}
            </p>
          ) : !detail ? (
            <p className="text-sm text-muted-foreground">Select an incident to view details.</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">{detail.title}</h2>
                  <p className="text-xs text-muted-foreground">
                    {detail.business_id}
                    {detail.pop ? ` · POP: ${detail.pop.name}` : ""}
                    {detail.ticket ? ` · Ticket: ${detail.ticket.business_id}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge value={detail.severity} tone="severity" />
                  <Badge value={detail.status} tone="status" />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
                <DetailStat label="Started" value={displayDate(detail.started_at)} />
                <DetailStat label="Acknowledged" value={displayDate(detail.acknowledged_at)} />
                <DetailStat label="Resolved" value={displayDate(detail.resolved_at)} />
                <DetailStat
                  label="SLA"
                  value={
                    detail.sla_breached
                      ? "Breached"
                      : detail.sla_policy
                        ? detail.sla_policy.name
                        : "No policy"
                  }
                />
              </div>

              {detail.slaStatus.hasPolicy && (
                <div className="rounded-lg border border-border p-3 text-sm">
                  <div className="mb-1 font-medium">SLA metrics</div>
                  <p className="text-muted-foreground">
                    Response {detail.slaStatus.actualResponseMins}/
                    {detail.slaStatus.targetResponseMins} min
                    {detail.slaStatus.responseBreached ? " (breached)" : ""} · Resolution{" "}
                    {detail.slaStatus.actualResolutionMins}/{detail.slaStatus.targetResolutionMins}{" "}
                    min
                    {detail.slaStatus.resolutionBreached ? " (breached)" : ""}
                  </p>
                </div>
              )}

              {(detail.root_cause || detail.resolution_summary) && (
                <div className="grid gap-3 sm:grid-cols-2 text-sm">
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">Root cause</div>
                    <p>{detail.root_cause ?? "—"}</p>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">
                      Resolution summary
                    </div>
                    <p>{detail.resolution_summary ?? "—"}</p>
                  </div>
                </div>
              )}

              {canManage && detail.status !== "RESOLVED" && (
                <div className="rounded-lg border border-border p-3">
                  <h3 className="mb-3 text-sm font-semibold">Lifecycle actions</h3>
                  <div className="mb-3 flex flex-wrap gap-2">
                    {detail.status === "OPEN" && (
                      <button
                        type="button"
                        className={BUTTON_SECONDARY}
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            () => backendApi.incidents.acknowledge(detail.id),
                            `Incident ${detail.business_id} acknowledged.`,
                          )
                        }
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Root cause">
                      <input
                        className={INPUT_CLASS}
                        value={resolveRootCause}
                        onChange={(event) => setResolveRootCause(event.target.value)}
                        placeholder="Optional"
                      />
                    </Field>
                    <Field label="Resolution summary">
                      <input
                        className={INPUT_CLASS}
                        value={resolveSummary}
                        onChange={(event) => setResolveSummary(event.target.value)}
                        placeholder="Required for clear closure notes"
                      />
                    </Field>
                  </div>
                  <button
                    type="button"
                    className={`${BUTTON_PRIMARY} mt-3`}
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () =>
                          backendApi.incidents.resolve(detail.id, {
                            rootCause: resolveRootCause.trim() || null,
                            resolutionSummary: resolveSummary.trim() || undefined,
                          }),
                        `Incident ${detail.business_id} resolved.`,
                      ).then((ok) => {
                        if (!ok) return;
                        setResolveRootCause("");
                        setResolveSummary("");
                      })
                    }
                  >
                    Resolve incident
                  </button>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-sm font-semibold">Linked monitoring events</h3>
                {detail.monitoring_events.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No monitoring events are linked to this incident.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b text-xs text-muted-foreground">
                          <th className="px-3 py-2 font-medium">Problem</th>
                          <th className="px-3 py-2 font-medium">Severity</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Started</th>
                          <th className="px-3 py-2 font-medium">Zabbix event</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.monitoring_events.map((event) => (
                          <tr key={event.id} className="border-b last:border-0">
                            <td className="px-3 py-3">{event.problem_name}</td>
                            <td className="px-3 py-3">
                              <Badge value={event.severity} tone="severity" />
                            </td>
                            <td className="px-3 py-3">
                              <Badge value={event.status} tone="status" />
                            </td>
                            <td className="px-3 py-3 text-xs">{displayDate(event.started_at)}</td>
                            <td className="px-3 py-3 text-xs">{event.zabbix_event_id ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <p className="text-xs text-muted-foreground">
                Assignment, free-form investigation notes, affected-customer lists, and audit
                timelines are not exposed by the incidents API and are not shown here.
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function DetailStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{label}</span>
        {icon}
      </div>
      <div className="mt-3 text-2xl font-semibold">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
