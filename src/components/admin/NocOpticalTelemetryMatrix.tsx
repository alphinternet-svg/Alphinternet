import {
  Activity,
  Cable,
  ChevronLeft,
  ChevronRight,
  CircleGauge,
  ExternalLink,
  FilterX,
  MapPin,
  RefreshCw,
  Search,
  Server,
} from "lucide-react";
import type {
  NocOpticalTelemetry,
  NocOpticalTelemetryQuery,
  OpticalSignalStatus,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import type { NocPopOption } from "@/components/admin/NocIncidentDialogs";
import {
  NocBadge,
  NocButton,
  NocEmpty,
  NocError,
  NocLoading,
  NocPanel,
  nocControlClass,
  nocMonoClass,
} from "@/components/admin/NocUi";
import {
  formatDateTime,
  formatPower,
  getOpticalSignalStatus,
  opticalStatusMeta,
} from "@/components/admin/noc-utils";

export type NocOltOption = {
  id: string;
  name: string;
  popId: string | null;
  popName: string | null;
};

type NocOpticalTelemetryMatrixProps = {
  rows: NocOpticalTelemetry[];
  total: number;
  loading: boolean;
  error: string | null;
  filters: NocOpticalTelemetryQuery;
  oltOptions: NocOltOption[];
  popOptions: NocPopOption[];
  canPoll: boolean;
  pollingOltId: string | null;
  activeKpiFilter: "critical" | "warning" | "power" | null;
  onFiltersChange: (patch: Partial<NocOpticalTelemetryQuery>) => void;
  onRetry: () => void;
  onRepoll: (oltId: string, oltName: string) => void;
};

const statusOptions: Array<{ value: OpticalSignalStatus; label: string }> = [
  { value: "HEALTHY", label: "Healthy (> -27 dBm)" },
  { value: "WARNING_HIGH_ATTENUATION", label: "High attenuation (-27 to -31.9)" },
  { value: "CRITICAL_LOS", label: "Critical LOS (≤ -32 dBm)" },
  { value: "DYING_GASP_POWER_OFF", label: "Dying gasp / power off" },
  { value: "UNREACHABLE", label: "Unreachable" },
];

const gaugeColors: Record<OpticalSignalStatus, string> = {
  HEALTHY: "bg-[#10B981]",
  WARNING_HIGH_ATTENUATION: "bg-[#F59E0B]",
  CRITICAL_LOS: "bg-[#EF4444]",
  DYING_GASP_POWER_OFF: "bg-[#8B5CF6]",
  UNREACHABLE: "bg-slate-500",
};

export function NocOpticalTelemetryMatrix({
  rows,
  total,
  loading,
  error,
  filters,
  oltOptions,
  popOptions,
  canPoll,
  pollingOltId,
  activeKpiFilter,
  onFiltersChange,
  onRetry,
  onRepoll,
}: NocOpticalTelemetryMatrixProps) {
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 25;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + rows.length, total);
  const hasFilters = Boolean(
    filters.search || filters.status || filters.oltId || filters.popId || activeKpiFilter,
  );

  function clearFilters() {
    onFiltersChange({
      search: "",
      status: undefined,
      oltId: undefined,
      popId: undefined,
      offset: 0,
    });
  }

  return (
    <NocPanel
      id="optical-telemetry"
      eyebrow="Panel C · live optical matrix"
      title="ONU Optical Power Telemetry"
      icon={<CircleGauge className="h-4 w-4" />}
      className={cn(activeKpiFilter && "border-[#0EA5E9]/60 ring-1 ring-[#0EA5E9]/20")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <NocBadge tone="emerald">Healthy &gt; -27</NocBadge>
          <NocBadge tone="amber">Warning ≤ -27</NocBadge>
          <NocBadge
            tone="rose"
            pulse={rows.some((row) => getOpticalSignalStatus(row) === "CRITICAL_LOS")}
          >
            LOS ≤ -32
          </NocBadge>
          <NocBadge tone="violet">Dying gasp</NocBadge>
        </div>
      }
    >
      <div className="grid gap-2 border-b border-[#334155] px-3 py-3 sm:grid-cols-2 xl:grid-cols-[minmax(14rem,1.6fr)_minmax(11rem,1fr)_minmax(10rem,1fr)_minmax(10rem,1fr)_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            aria-label="Search ONU optical telemetry"
            className={cn(nocControlClass, "w-full pl-8")}
            value={filters.search ?? ""}
            onChange={(event) => onFiltersChange({ search: event.target.value, offset: 0 })}
            placeholder="ONU serial, customer, service…"
            maxLength={200}
          />
        </div>
        <select
          aria-label="Filter by optical status"
          className={cn(nocControlClass, "w-full")}
          value={filters.status ?? ""}
          onChange={(event) =>
            onFiltersChange({
              status: (event.target.value || undefined) as OpticalSignalStatus | undefined,
              offset: 0,
            })
          }
        >
          <option value="">All signal states</option>
          {statusOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by OLT"
          className={cn(nocControlClass, "w-full")}
          value={filters.oltId ?? ""}
          onChange={(event) =>
            onFiltersChange({ oltId: event.target.value || undefined, offset: 0 })
          }
        >
          <option value="">All OLTs</option>
          {oltOptions.map((olt) => (
            <option key={olt.id} value={olt.id}>
              {olt.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by PoP"
          className={cn(nocControlClass, "w-full")}
          value={filters.popId ?? ""}
          onChange={(event) =>
            onFiltersChange({ popId: event.target.value || undefined, oltId: undefined, offset: 0 })
          }
        >
          <option value="">All PoPs</option>
          {popOptions.map((pop) => (
            <option key={pop.id} value={pop.id}>
              {pop.name}
            </option>
          ))}
        </select>
        <NocButton size="sm" onClick={clearFilters} disabled={!hasFilters} className="h-9">
          <FilterX className="h-3.5 w-3.5" />
          Clear
        </NocButton>
      </div>

      {activeKpiFilter && (
        <div className="flex items-center gap-2 border-b border-[#0EA5E9]/20 bg-[#0EA5E9]/5 px-3 py-2 text-[0.68rem] text-[#7DD3FC]">
          <Activity className="h-3.5 w-3.5" />
          KPI filter applied:{" "}
          {activeKpiFilter === "critical"
            ? "critical fiber cuts"
            : activeKpiFilter === "warning"
              ? "high attenuation warnings"
              : "dying gasp / customer power off"}
          .
        </div>
      )}

      {loading ? (
        <NocLoading label="Loading ONU optical readings…" />
      ) : error ? (
        <NocError message={error} onRetry={onRetry} />
      ) : rows.length === 0 ? (
        <NocEmpty
          title="No ONUs match these filters"
          description="Try a different serial, customer, OLT, PoP, or signal state. Optical readings appear after the telemetry worker polls an OLT."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[#334155] text-[0.6rem] uppercase tracking-[0.08em] text-slate-500">
                <th className="px-3 py-2 font-medium">ONU / customer</th>
                <th className="px-3 py-2 font-medium">OLT / PoP / PON</th>
                <th className="w-56 px-3 py-2 font-medium">Rx power gauge</th>
                <th className="px-3 py-2 font-medium">Tx power</th>
                <th className="px-3 py-2 font-medium">Signal state</th>
                <th className="px-3 py-2 font-medium">Last polled</th>
                <th className="px-3 py-2 font-medium">Auto-ticket</th>
                <th className="px-3 py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#334155]">
              {rows.map((row) => {
                const status = getOpticalSignalStatus(row);
                const meta = opticalStatusMeta(status);
                const polling = pollingOltId === row.oltId;
                return (
                  <tr
                    key={row.id}
                    className={cn(
                      "align-top transition hover:bg-[#0F172A]/60",
                      status === "CRITICAL_LOS" && "bg-[#EF4444]/[0.025]",
                      status === "DYING_GASP_POWER_OFF" && "bg-[#8B5CF6]/[0.035]",
                    )}
                  >
                    <td className="px-3 py-3">
                      <p className={cn("text-[0.72rem] font-medium text-slate-200", nocMonoClass)}>
                        {row.onuSerial}
                      </p>
                      <p className="mt-1 text-[0.68rem] text-slate-400">{row.customerName}</p>
                      <p
                        className={cn(
                          "mt-0.5 max-w-44 truncate text-[0.6rem] text-slate-500",
                          nocMonoClass,
                        )}
                        title={row.serviceId ?? undefined}
                      >
                        {row.serviceId ?? row.onuBusinessId}
                      </p>
                    </td>
                    <td className="px-3 py-3 text-[0.68rem] text-slate-300">
                      <p className="flex items-center gap-1.5">
                        <Server className="h-3 w-3 text-slate-500" />
                        {row.oltName}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-slate-500">
                        <MapPin className="h-3 w-3" />
                        {row.popName ?? "Unmapped PoP"}
                      </p>
                      <p
                        className={cn(
                          "mt-1 flex items-center gap-1.5 text-slate-500",
                          nocMonoClass,
                        )}
                      >
                        <Cable className="h-3 w-3" />
                        {row.ponPortName}
                      </p>
                    </td>
                    <td className="px-3 py-3">
                      <PowerGauge rxPowerDbm={row.rxPowerDbm} status={status} />
                    </td>
                    <td className={cn("px-3 py-2 text-[0.7rem] text-slate-300", nocMonoClass)}>
                      {formatPower(row.txPowerDbm)}
                    </td>
                    <td className="px-3 py-3">
                      <NocBadge tone={meta.tone} pulse={status === "CRITICAL_LOS"}>
                        {meta.label}
                      </NocBadge>
                      <p className="mt-1 max-w-40 text-[0.6rem] leading-4 text-slate-500">
                        {meta.description}
                      </p>
                    </td>
                    <td className={cn("px-3 py-2 text-[0.64rem] text-slate-400", nocMonoClass)}>
                      {formatDateTime(row.lastPolledAt)}
                    </td>
                    <td className="px-3 py-2">
                      {row.ticketId && row.ticketNumber ? (
                        <a
                          href={`/admin/tickets?search=${encodeURIComponent(row.ticketNumber)}`}
                          className={cn(
                            "inline-flex items-center gap-1 text-[0.66rem] text-[#38BDF8] hover:underline",
                            nocMonoClass,
                          )}
                        >
                          {row.ticketNumber}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-[0.64rem] text-slate-600">None</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <NocButton
                        size="sm"
                        onClick={() => row.oltId && onRepoll(row.oltId, row.oltName)}
                        disabled={!canPoll || !row.oltId || pollingOltId !== null}
                        title={
                          row.oltId
                            ? `Poll every ONU on ${row.oltName}`
                            : "This ONU is not assigned to an OLT"
                        }
                      >
                        <RefreshCw className={cn("h-3.5 w-3.5", polling && "animate-spin")} />
                        {polling ? "Polling…" : "Re-Poll OLT"}
                      </NocButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#334155] px-3 py-2.5">
        <span className={cn("text-[0.64rem] text-slate-500", nocMonoClass)}>
          {total === 0 ? "No records" : `Showing ${pageStart}–${pageEnd} of ${total}`}
        </span>
        <div className="flex items-center gap-2">
          <NocButton
            size="sm"
            onClick={() => onFiltersChange({ offset: Math.max(0, offset - limit) })}
            disabled={loading || offset === 0}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Previous
          </NocButton>
          <NocButton
            size="sm"
            onClick={() => onFiltersChange({ offset: offset + limit })}
            disabled={loading || pageEnd >= total}
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </NocButton>
        </div>
      </footer>
    </NocPanel>
  );
}

function PowerGauge({
  rxPowerDbm,
  status,
}: {
  rxPowerDbm: number | null;
  status: OpticalSignalStatus;
}) {
  const hasReading = rxPowerDbm !== null && Number.isFinite(rxPowerDbm);
  const position = hasReading ? Math.min(100, Math.max(0, ((rxPowerDbm + 40) / 20) * 100)) : 0;
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className={cn("text-[0.7rem] font-medium text-slate-200", nocMonoClass)}>
          {formatPower(rxPowerDbm)}
        </span>
        {!hasReading && <span className="text-[0.58rem] text-slate-600">No reading</span>}
      </div>
      <div
        role="img"
        aria-label={
          hasReading
            ? `Rx power ${rxPowerDbm.toFixed(1)} dBm; ${opticalStatusMeta(status).label}`
            : "No Rx power reading"
        }
        className="relative mt-2 h-2 overflow-visible rounded-full bg-[#334155]"
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[40%] rounded-l-full bg-[#EF4444]/20"
        />
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-[40%] w-[25%] bg-[#F59E0B]/20"
        />
        <span
          aria-hidden="true"
          className="absolute inset-y-0 right-0 w-[35%] rounded-r-full bg-[#10B981]/20"
        />
        {hasReading && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 h-3 w-1 -translate-x-1/2 rounded-full shadow-[0_0_8px_currentColor]",
              gaugeColors[status],
            )}
            style={{ left: `${position}%` }}
          />
        )}
        <span
          aria-hidden="true"
          className="absolute -top-1 left-[40%] h-4 w-px bg-[#F87171]/80"
          title="Critical threshold: -32 dBm"
        />
        <span
          aria-hidden="true"
          className="absolute -top-1 left-[65%] h-4 w-px bg-[#FBBF24]/80"
          title="Warning threshold: -27 dBm"
        />
      </div>
      <div className={cn("mt-1 flex justify-between text-[0.52rem] text-slate-600", nocMonoClass)}>
        <span>-40</span>
        <span className="text-[#F87171]">-32</span>
        <span className="text-[#FBBF24]">-27</span>
        <span>-20 dBm</span>
      </div>
    </div>
  );
}
