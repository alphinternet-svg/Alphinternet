import { useMemo } from "react";
import {
  Activity,
  ArrowUpRight,
  BellRing,
  ExternalLink,
  Filter,
  MapPin,
  Network,
  Server,
} from "lucide-react";
import { Link } from "@tanstack/react-router";

import type { NocZabbixAlert, NocZabbixAlertQuery } from "@/services/backend-api";
import { cn } from "@/lib/utils";
import {
  NocBadge,
  NocEmpty,
  NocError,
  NocLoading,
  NocPanel,
  nocControlClass,
  nocMonoClass,
  type NocTone,
} from "@/components/admin/NocUi";
import { formatDateTime } from "@/components/admin/noc-utils";

type NocZabbixAlertFeedProps = {
  alerts: NocZabbixAlert[];
  loading: boolean;
  error: string | null;
  filters: NocZabbixAlertQuery;
  onFiltersChange: (filters: NocZabbixAlertQuery) => void;
  onRetry: () => void;
};

const severityTones: Record<string, NocTone> = {
  DISASTER: "rose",
  HIGH: "rose",
  AVERAGE: "amber",
  WARNING: "amber",
  INFO: "sky",
};

export function NocZabbixAlertFeed({
  alerts,
  loading,
  error,
  filters,
  onFiltersChange,
  onRetry,
}: NocZabbixAlertFeedProps) {
  const deduplicatedAlerts = useMemo(() => {
    const seen = new Set<string>();
    return alerts.filter((alert) => {
      if (seen.has(alert.eventId)) return false;
      seen.add(alert.eventId);
      return true;
    });
  }, [alerts]);

  const problemCount = deduplicatedAlerts.filter((alert) => alert.state === "PROBLEM").length;

  return (
    <NocPanel
      id="zabbix-alerts"
      eyebrow="Panel B · event stream"
      title="Zabbix Live Alert Feed"
      icon={<BellRing className="h-4 w-4" />}
      actions={
        <NocBadge tone={problemCount > 0 ? "rose" : "emerald"} pulse={problemCount > 0}>
          {problemCount} problems
        </NocBadge>
      }
      bodyClassName="flex h-full flex-col"
    >
      <div className="flex flex-wrap items-end gap-2 border-b border-[#334155] px-3 py-3">
        <div className="min-w-32 flex-1">
          <label
            htmlFor="noc-alert-severity"
            className="mb-1 block text-[0.6rem] uppercase tracking-[0.08em] text-slate-500"
          >
            Severity
          </label>
          <select
            id="noc-alert-severity"
            className={cn(nocControlClass, "w-full")}
            value={filters.severity ?? ""}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                severity: (event.target.value || undefined) as NocZabbixAlertQuery["severity"],
              })
            }
          >
            <option value="">All severities</option>
            <option value="DISASTER">Disaster</option>
            <option value="HIGH">High</option>
            <option value="AVERAGE">Average</option>
            <option value="WARNING">Warning</option>
            <option value="INFO">Info</option>
          </select>
        </div>
        <div className="min-w-32 flex-1">
          <label
            htmlFor="noc-alert-state"
            className="mb-1 block text-[0.6rem] uppercase tracking-[0.08em] text-slate-500"
          >
            State
          </label>
          <select
            id="noc-alert-state"
            className={cn(nocControlClass, "w-full")}
            value={filters.state ?? ""}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                state: (event.target.value || undefined) as NocZabbixAlertQuery["state"],
              })
            }
          >
            <option value="">All states</option>
            <option value="PROBLEM">Problem</option>
            <option value="RESOLVED">Resolved</option>
          </select>
        </div>
        <div className="min-w-24">
          <label
            htmlFor="noc-alert-limit"
            className="mb-1 block text-[0.6rem] uppercase tracking-[0.08em] text-slate-500"
          >
            Limit
          </label>
          <select
            id="noc-alert-limit"
            className={cn(nocControlClass, "w-full")}
            value={filters.limit ?? 50}
            onChange={(event) => onFiltersChange({ ...filters, limit: Number(event.target.value) })}
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
        <span className="mb-2 hidden items-center gap-1 text-[0.62rem] text-slate-500 sm:flex">
          <Filter className="h-3 w-3" />
          Deduplicated
        </span>
      </div>

      {loading ? (
        <NocLoading label="Loading Zabbix events…" />
      ) : error ? (
        <NocError message={error} onRetry={onRetry} />
      ) : deduplicatedAlerts.length === 0 ? (
        <NocEmpty
          title="No Zabbix alerts in this view"
          description="Adjust the severity or state filter, or wait for the next webhook ingestion."
        />
      ) : (
        <ol className="max-h-[34rem] flex-1 divide-y divide-[#334155] overflow-y-auto">
          {deduplicatedAlerts.map((alert) => (
            <li key={alert.id} className="relative px-3 py-3 pl-5">
              <span
                aria-hidden="true"
                className={cn(
                  "absolute left-2 top-4 h-2 w-2 rounded-full border-2 border-[#1E293B]",
                  alert.state === "PROBLEM"
                    ? alert.severity === "DISASTER" || alert.severity === "HIGH"
                      ? "bg-[#EF4444]"
                      : "bg-[#F59E0B]"
                    : "bg-[#10B981]",
                )}
              />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <NocBadge
                      tone={severityTones[alert.severity] ?? "slate"}
                      pulse={alert.severity === "DISASTER" && alert.state === "PROBLEM"}
                    >
                      {alert.severity}
                    </NocBadge>
                    <NocBadge tone={alert.state === "PROBLEM" ? "rose" : "emerald"}>
                      {alert.state}
                    </NocBadge>
                    {alert.acknowledged && <NocBadge tone="sky">Acknowledged</NocBadge>}
                  </div>
                  <p className="mt-1.5 break-words text-xs font-medium text-slate-200">
                    {alert.triggerName}
                  </p>
                  <p
                    className={cn("mt-1 truncate text-[0.62rem] text-slate-500", nocMonoClass)}
                    title={alert.triggerKey}
                  >
                    {alert.triggerKey}
                  </p>
                </div>
                <time
                  className={cn("shrink-0 text-[0.62rem] text-slate-500", nocMonoClass)}
                  dateTime={alert.processedAt}
                >
                  {formatDateTime(alert.processedAt)}
                </time>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.66rem] text-slate-400">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Server className="h-3 w-3 shrink-0 text-slate-500" />
                  <span className="truncate">{alert.hostName}</span>
                  {alert.hostIp && (
                    <span className={cn("text-slate-500", nocMonoClass)}>{alert.hostIp}</span>
                  )}
                </span>
                {(alert.popName || alert.oltName) && (
                  <span className="inline-flex items-center gap-1.5">
                    {alert.oltName ? (
                      <Network className="h-3 w-3 text-slate-500" />
                    ) : (
                      <MapPin className="h-3 w-3 text-slate-500" />
                    )}
                    {alert.popName ?? alert.oltName}
                    {alert.popName && alert.oltName ? ` · ${alert.oltName}` : ""}
                  </span>
                )}
                <span className={cn("text-slate-500", nocMonoClass)}>
                  event_id: {alert.eventId}
                </span>
              </div>

              {(alert.incidentId || alert.ticketId) && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {alert.incidentId && (
                    <Link
                      to="/admin/incidents"
                      search={{ selectedId: alert.incidentId }}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#0EA5E9]/35 bg-[#0EA5E9]/5 px-2 text-[0.65rem] font-medium text-[#38BDF8] transition hover:bg-[#0EA5E9]/10"
                    >
                      Open incident {alert.incidentNumber ?? ""}
                      <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  )}
                  {alert.ticketId && (
                    <a
                      href={`/admin/tickets?search=${encodeURIComponent(alert.ticketNumber ?? alert.ticketId)}`}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-2 text-[0.65rem] font-medium text-slate-300 transition hover:border-[#475569] hover:text-white"
                    >
                      Open ticket {alert.ticketNumber ?? ""}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <footer className="flex items-center justify-between gap-2 border-t border-[#334155] px-3 py-2 text-[0.6rem] text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <Activity className="h-3 w-3" />
          Newest first · webhook processed time
        </span>
        <span className={nocMonoClass}>{deduplicatedAlerts.length} unique events</span>
      </footer>
    </NocPanel>
  );
}
