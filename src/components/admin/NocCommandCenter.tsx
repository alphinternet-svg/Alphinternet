import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  CloudCog,
  RadioTower,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";

import { useEmployeeSession } from "@/contexts/employee-session";
import {
  BackendApiError,
  backendApi,
  type BackendEnvelope,
  type NocMasterIncident,
  type NocOpticalTelemetry,
  type NocOpticalTelemetryQuery,
  type NocOverviewMetrics,
  type NocZabbixAlert,
  type NocZabbixAlertQuery,
  type OpticalSignalStatus,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import { NocKpiStrip, type KpiFilter } from "@/components/admin/NocKpiStrip";
import { NocIncidentMonitor } from "@/components/admin/NocIncidentMonitor";
import {
  BulkLinkTicketsDialog,
  CreateMasterOutageDialog,
  MitigateIncidentDialog,
  type NocPopOption,
} from "@/components/admin/NocIncidentDialogs";
import { NocZabbixAlertFeed } from "@/components/admin/NocZabbixAlertFeed";
import {
  NocOpticalTelemetryMatrix,
  type NocOltOption,
} from "@/components/admin/NocOpticalTelemetryMatrix";
import { NocBadge, NocButton, nocMonoClass } from "@/components/admin/NocUi";
import { formatDateTime } from "@/components/admin/noc-utils";

type Notice = { tone: "emerald" | "rose" | "amber" | "sky"; text: string };

type OltListRecord = {
  id: string;
  name: string;
  pop_id: string | null;
  pop: { id: string; name: string } | null;
};

type MonitoringSyncSummary = {
  hostsProcessed: number;
  problemsProcessed: number;
  created: number;
  updated: number;
  resolved: number;
  failed: number;
};

const EMPTY_METRICS: NocOverviewMetrics = {
  activeMasterIncidents: 0,
  criticalLosOnus: 0,
  highAttenuationWarningOnus: 0,
  dyingGaspOnus: 0,
  unacknowledgedZabbixAlerts: 0,
};

const KPI_STATUS: Record<Exclude<KpiFilter, "outages" | null>, OpticalSignalStatus> = {
  critical: "CRITICAL_LOS",
  warning: "WARNING_HIGH_ATTENUATION",
  power: "DYING_GASP_POWER_OFF",
};

function unwrap<T>(response: BackendEnvelope<T>): T {
  if (response.data === undefined) {
    throw new Error("The NOC API response did not contain data.");
  }
  return response.data;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) return "You do not have permission to access this NOC feed.";
    if (error.message) return error.message;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

export function NocCommandCenter() {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const canRead =
    permissions.has("monitoring.read") &&
    permissions.has("incident.read") &&
    permissions.has("ftth.read");
  const canManage = permissions.has("incident.manage");
  const canLinkTickets = canManage && permissions.has("tickets.update");
  const canPoll = permissions.has("ftth.manage");
  const canSync = permissions.has("monitoring.sync");

  const [metrics, setMetrics] = useState<NocOverviewMetrics | null>(null);
  const [incidents, setIncidents] = useState<NocMasterIncident[]>([]);
  const [alerts, setAlerts] = useState<NocZabbixAlert[]>([]);
  const [telemetry, setTelemetry] = useState<NocOpticalTelemetry[]>([]);
  const [telemetryTotal, setTelemetryTotal] = useState(0);
  const [oltOptions, setOltOptions] = useState<NocOltOption[]>([]);

  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [incidentsError, setIncidentsError] = useState<string | null>(null);
  const [alertsError, setAlertsError] = useState<string | null>(null);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);

  const [summaryLoading, setSummaryLoading] = useState(true);
  const [alertsLoading, setAlertsLoading] = useState(true);
  const [telemetryLoading, setTelemetryLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshSeconds, setRefreshSeconds] = useState(15);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const [selectedKpi, setSelectedKpi] = useState<KpiFilter>(null);
  const [alertFilters, setAlertFilters] = useState<NocZabbixAlertQuery>({ limit: 50 });
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [telemetryFilters, setTelemetryFilters] = useState<NocOpticalTelemetryQuery>({
    limit: 25,
    offset: 0,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [linkIncident, setLinkIncident] = useState<NocMasterIncident | null>(null);
  const [mitigateIncident, setMitigateIncident] = useState<NocMasterIncident | null>(null);
  const [busyIncidentId, setBusyIncidentId] = useState<string | null>(null);
  const [pollingOltId, setPollingOltId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const refreshSummary = useCallback(
    async (background = false) => {
      if (!canRead) return;
      if (!background) setSummaryLoading(true);
      const [metricsResult, incidentsResult] = await Promise.allSettled([
        backendApi.monitoring.fetchNocOverviewMetrics(),
        backendApi.monitoring.fetchMasterIncidents(),
      ]);
      let succeeded = false;
      if (metricsResult.status === "fulfilled") {
        setMetrics(unwrap(metricsResult.value));
        setMetricsError(null);
        succeeded = true;
      } else {
        setMetricsError(errorMessage(metricsResult.reason, "Unable to load NOC metrics."));
      }
      if (incidentsResult.status === "fulfilled") {
        setIncidents(unwrap(incidentsResult.value));
        setIncidentsError(null);
        succeeded = true;
      } else {
        setIncidentsError(errorMessage(incidentsResult.reason, "Unable to load master incidents."));
      }
      if (!background) setSummaryLoading(false);
      if (succeeded) setLastSyncedAt(new Date());
    },
    [canRead],
  );

  const refreshAlerts = useCallback(
    async (background = false) => {
      if (!canRead) return;
      if (!background) setAlertsLoading(true);
      try {
        setAlerts(unwrap(await backendApi.monitoring.fetchZabbixAlertFeed(alertFilters)));
        setAlertsError(null);
        setLastSyncedAt(new Date());
      } catch (error) {
        setAlertsError(errorMessage(error, "Unable to load the Zabbix alert feed."));
      } finally {
        if (!background) setAlertsLoading(false);
      }
    },
    [alertFilters, canRead],
  );

  const refreshTelemetry = useCallback(
    async (background = false) => {
      if (!canRead) return;
      if (!background) setTelemetryLoading(true);
      try {
        const response = await backendApi.monitoring.fetchOnuOpticalTelemetry({
          ...telemetryFilters,
          search: debouncedSearch || undefined,
        });
        setTelemetry(unwrap(response));
        setTelemetryTotal(response.total);
        setTelemetryError(null);
        setLastSyncedAt(new Date());
      } catch (error) {
        setTelemetryError(errorMessage(error, "Unable to load ONU optical telemetry."));
      } finally {
        if (!background) setTelemetryLoading(false);
      }
    },
    [canRead, debouncedSearch, telemetryFilters],
  );

  useEffect(() => {
    if (!canRead) {
      setSummaryLoading(false);
      setAlertsLoading(false);
      setTelemetryLoading(false);
      return;
    }
    void refreshSummary();
  }, [canRead, refreshSummary]);

  useEffect(() => {
    if (canRead) void refreshAlerts();
  }, [canRead, refreshAlerts]);

  useEffect(() => {
    if (!canRead) return;
    const timer = window.setTimeout(() => void refreshTelemetry(), debouncedSearch ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [canRead, debouncedSearch, refreshTelemetry]);

  useEffect(() => {
    if (!canRead || !autoRefresh) return;
    const timer = window.setInterval(() => {
      void refreshSummary(true);
      void refreshAlerts(true);
      void refreshTelemetry(true);
    }, refreshSeconds * 1_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, canRead, refreshAlerts, refreshSeconds, refreshSummary, refreshTelemetry]);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    void backendApi.ftth
      .listOlts<BackendEnvelope<OltListRecord[]>>()
      .then((response) => {
        if (cancelled) return;
        setOltOptions(
          (response.data ?? []).map((olt) => ({
            id: olt.id,
            name: olt.name,
            popId: olt.pop_id,
            popName: olt.pop?.name ?? null,
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setOltOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [canRead]);

  const refreshAll = useCallback(
    async (background = false) => {
      await Promise.all([
        refreshSummary(background),
        refreshAlerts(background),
        refreshTelemetry(background),
      ]);
    },
    [refreshAlerts, refreshSummary, refreshTelemetry],
  );

  async function manualRefresh() {
    setRefreshing(true);
    try {
      await refreshAll(true);
    } finally {
      setRefreshing(false);
    }
  }

  function updateTelemetryFilters(patch: Partial<NocOpticalTelemetryQuery>) {
    setTelemetryFilters((current) => ({ ...current, ...patch }));
    if (patch.search !== undefined) setSearchInput(patch.search);
    if (Object.hasOwn(patch, "status") && selectedKpi !== "outages") {
      const matchingKpi = (
        Object.entries(KPI_STATUS) as Array<
          [Exclude<KpiFilter, "outages" | null>, OpticalSignalStatus]
        >
      ).find(([, status]) => status === patch.status)?.[0];
      setSelectedKpi(matchingKpi ?? null);
    }
  }

  function selectKpi(filter: KpiFilter) {
    setSelectedKpi(filter);
    setTelemetryFilters((current) => ({
      ...current,
      status: filter && filter !== "outages" ? KPI_STATUS[filter] : undefined,
      offset: 0,
    }));
  }

  const popOptions = useMemo<NocPopOption[]>(() => {
    const pops = new Map<string, string>();
    for (const olt of oltOptions) {
      if (olt.popId) pops.set(olt.popId, olt.popName ?? olt.popId);
    }
    for (const incident of incidents) {
      if (incident.popId) pops.set(incident.popId, incident.popName ?? incident.popId);
    }
    for (const row of telemetry) {
      if (row.popId) pops.set(row.popId, row.popName ?? row.popId);
    }
    for (const alert of alerts) {
      if (alert.popId) pops.set(alert.popId, alert.popName ?? alert.popId);
    }
    return [...pops.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [alerts, incidents, oltOptions, telemetry]);

  const mergedOltOptions = useMemo<NocOltOption[]>(() => {
    const olts = new Map<string, NocOltOption>();
    for (const olt of oltOptions) olts.set(olt.id, olt);
    for (const incident of incidents) {
      if (incident.oltId) {
        olts.set(incident.oltId, {
          id: incident.oltId,
          name: incident.oltName ?? incident.oltId,
          popId: incident.popId,
          popName: incident.popName,
        });
      }
    }
    for (const row of telemetry) {
      if (row.oltId) {
        olts.set(row.oltId, {
          id: row.oltId,
          name: row.oltName,
          popId: row.popId,
          popName: row.popName,
        });
      }
    }
    return [...olts.values()].sort((left, right) => left.name.localeCompare(right.name));
  }, [incidents, oltOptions, telemetry]);

  const counts = {
    outages: metrics?.activeMasterIncidents ?? incidents.length,
    critical: metrics?.criticalLosOnus ?? 0,
    warning: metrics?.highAttenuationWarningOnus ?? 0,
    power: metrics?.dyingGaspOnus ?? 0,
  };

  const partialErrors = [metricsError, incidentsError, alertsError, telemetryError].filter(
    (message): message is string => Boolean(message),
  );

  async function handleCompleted(message: string) {
    setNotice({ tone: "emerald", text: message });
    setBusyIncidentId(null);
    await refreshAll(true);
  }

  async function repollOlt(oltId: string, oltName: string) {
    if (!canPoll || pollingOltId) return;
    setPollingOltId(oltId);
    setNotice(null);
    try {
      const result = unwrap(await backendApi.monitoring.triggerManualOpticalPoll(oltId));
      setNotice({
        tone: result.unreachable > 0 ? "amber" : "emerald",
        text: `${oltName}: ${result.polled} ONUs polled, ${result.unreachable} unreachable, ${result.alertsCreated} alerts created, ${result.recoveries} recoveries recorded.`,
      });
      await Promise.all([refreshSummary(true), refreshTelemetry(true)]);
    } catch (error) {
      setNotice({ tone: "rose", text: errorMessage(error, `Unable to re-poll ${oltName}.`) });
    } finally {
      setPollingOltId(null);
    }
  }

  async function syncZabbix() {
    if (!canSync || syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const response =
        (await backendApi.monitoring.sync()) as BackendEnvelope<MonitoringSyncSummary>;
      const summary = unwrap(response);
      setNotice({
        tone: summary.failed > 0 ? "amber" : "emerald",
        text: `Zabbix sync completed: ${summary.hostsProcessed} hosts, ${summary.problemsProcessed} problems, ${summary.created} created, ${summary.updated} updated, ${summary.resolved} resolved${summary.failed ? `, ${summary.failed} failed` : ""}.`,
      });
      await Promise.all([refreshSummary(true), refreshAlerts(true)]);
    } catch (error) {
      setNotice({
        tone: "rose",
        text: errorMessage(error, "Unable to synchronize Zabbix monitoring."),
      });
    } finally {
      setSyncing(false);
    }
  }

  if (!canRead) {
    const missing = [
      !permissions.has("monitoring.read") ? "monitoring.read" : null,
      !permissions.has("incident.read") ? "incident.read" : null,
      !permissions.has("ftth.read") ? "ftth.read" : null,
    ].filter(Boolean);
    return (
      <div className="m-4 rounded-xl border border-[#EF4444]/35 bg-[#1E293B] p-4 text-sm text-[#FCA5A5] sm:m-6">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">NOC command center access required</p>
            <p className="mt-1 text-xs leading-5 text-slate-400">
              This dashboard combines monitoring, incident, and FTTH feeds. Missing permissions:{" "}
              {missing.join(", ")}.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen space-y-4 bg-[#0F172A] p-4 text-slate-100 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono text-[0.62rem] uppercase tracking-[0.2em] text-[#38BDF8]">
              Network operations center
            </p>
            <NocBadge tone={autoRefresh ? "emerald" : "slate"} pulse={autoRefresh}>
              {autoRefresh ? `Live · ${refreshSeconds}s` : "Paused"}
            </NocBadge>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
            Live Optical &amp; Outage Command
          </h1>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">
            Correlate ONU optical power, Zabbix events, and master outage tickets. Dying gasp
            indicates customer power loss; critical LOS indicates a physical fiber investigation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={autoRefresh}
            aria-label="Toggle automatic NOC refresh"
            onClick={() => setAutoRefresh((current) => !current)}
            className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-[#334155] bg-[#1E293B] px-2.5 text-[0.68rem] text-slate-300 transition hover:border-[#475569]"
          >
            <span
              className={cn(
                "relative h-4 w-7 rounded-full transition",
                autoRefresh ? "bg-[#0EA5E9]" : "bg-[#475569]",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 h-3 w-3 rounded-full bg-white transition",
                  autoRefresh ? "left-3.5" : "left-0.5",
                )}
              />
            </span>
            Auto-refresh
          </button>
          <select
            aria-label="Auto-refresh interval"
            value={refreshSeconds}
            onChange={(event) => setRefreshSeconds(Number(event.target.value))}
            disabled={!autoRefresh}
            className={cn(
              "h-9 rounded-md border border-[#334155] bg-[#1E293B] px-2 font-mono text-[0.68rem] text-slate-300 outline-none focus:border-[#0EA5E9] disabled:opacity-40",
              nocMonoClass,
            )}
          >
            <option value={15}>15 sec</option>
            <option value={30}>30 sec</option>
          </select>
          {canSync && (
            <NocButton onClick={() => void syncZabbix()} disabled={syncing || refreshing}>
              <CloudCog className={cn("h-3.5 w-3.5", syncing && "animate-pulse")} />
              {syncing ? "Syncing…" : "Sync Zabbix"}
            </NocButton>
          )}
          <NocButton
            variant="primary"
            onClick={() => void manualRefresh()}
            disabled={refreshing || syncing}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            {refreshing ? "Refreshing…" : "Refresh Now"}
          </NocButton>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#334155] bg-[#1E293B]/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-[0.66rem] text-slate-400">
          <RadioTower className="h-3.5 w-3.5 text-[#38BDF8]" />
          <span>Last synced</span>
          <span className={cn("text-slate-200", nocMonoClass)}>
            {lastSyncedAt
              ? formatDateTime(lastSyncedAt.toISOString())
              : "Waiting for first response"}
          </span>
          <span className="text-slate-600">·</span>
          <span>{metrics?.unacknowledgedZabbixAlerts ?? 0} Zabbix problems ingested</span>
        </div>
        <span className="font-mono text-[0.58rem] uppercase tracking-[0.12em] text-slate-500">
          Employee RBAC enforced
        </span>
      </div>

      {partialErrors.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/5 px-3 py-2 text-[0.7rem] leading-5 text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p className="flex-1">Partial NOC data: {partialErrors.join(" · ")}</p>
          <NocButton
            size="sm"
            variant="ghost"
            onClick={() => void manualRefresh()}
            disabled={refreshing}
          >
            Retry all
          </NocButton>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className={cn(
            "flex items-start gap-2 rounded-lg border px-3 py-2 text-[0.72rem] leading-5",
            notice.tone === "emerald" && "border-[#10B981]/30 bg-[#10B981]/5 text-[#6EE7B7]",
            notice.tone === "rose" && "border-[#EF4444]/30 bg-[#EF4444]/5 text-[#FCA5A5]",
            notice.tone === "amber" && "border-[#F59E0B]/30 bg-[#F59E0B]/5 text-amber-200",
            notice.tone === "sky" && "border-[#0EA5E9]/30 bg-[#0EA5E9]/5 text-[#7DD3FC]",
          )}
        >
          {notice.tone === "emerald" ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <p className="flex-1">{notice.text}</p>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setNotice(null)}
            className="cursor-pointer text-current opacity-60 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <NocKpiStrip counts={counts} selected={selectedKpi} onSelect={selectKpi} />

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(22rem,0.85fr)]">
        <NocIncidentMonitor
          incidents={incidents}
          loading={summaryLoading && incidents.length === 0}
          error={incidentsError}
          canManage={canManage}
          canLinkTickets={canLinkTickets}
          busyIncidentId={busyIncidentId}
          focusOutages={selectedKpi === "outages"}
          onRetry={() => void refreshSummary()}
          onCreate={() => setCreateOpen(true)}
          onLinkTickets={(incident) => {
            setBusyIncidentId(incident.id);
            setLinkIncident(incident);
          }}
          onMitigate={(incident) => {
            setBusyIncidentId(incident.id);
            setMitigateIncident(incident);
          }}
        />
        <NocZabbixAlertFeed
          alerts={alerts}
          loading={alertsLoading && alerts.length === 0}
          error={alertsError}
          filters={alertFilters}
          onFiltersChange={setAlertFilters}
          onRetry={() => void refreshAlerts()}
        />
      </div>

      <NocOpticalTelemetryMatrix
        rows={telemetry}
        total={telemetryTotal}
        loading={telemetryLoading && telemetry.length === 0}
        error={telemetryError}
        filters={telemetryFilters}
        oltOptions={mergedOltOptions}
        popOptions={popOptions}
        canPoll={canPoll}
        pollingOltId={pollingOltId}
        activeKpiFilter={
          selectedKpi === "critical" || selectedKpi === "warning" || selectedKpi === "power"
            ? selectedKpi
            : null
        }
        onFiltersChange={updateTelemetryFilters}
        onRetry={() => void refreshTelemetry()}
        onRepoll={(oltId, oltName) => void repollOlt(oltId, oltName)}
      />

      <footer className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1 text-[0.6rem] text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <Clock3 className="h-3 w-3" />
          SLA timers update every second · feeds refresh every {refreshSeconds} seconds when enabled
        </span>
        <span className={nocMonoClass}>
          Rx thresholds: healthy &gt; -27 · warning ≤ -27 · critical ≤ -32 dBm
        </span>
      </footer>

      <CreateMasterOutageDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        popOptions={popOptions}
        onCompleted={handleCompleted}
      />
      <BulkLinkTicketsDialog
        incident={linkIncident}
        onClose={() => {
          setLinkIncident(null);
          setBusyIncidentId(null);
        }}
        onCompleted={handleCompleted}
      />
      <MitigateIncidentDialog
        incident={mitigateIncident}
        onClose={() => {
          setMitigateIncident(null);
          setBusyIncidentId(null);
        }}
        onCompleted={handleCompleted}
      />
    </div>
  );
}
