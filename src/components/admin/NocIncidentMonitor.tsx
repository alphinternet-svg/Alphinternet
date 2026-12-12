import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Clock3,
  GitBranch,
  Link2,
  MapPin,
  Network,
  Plus,
  ShieldCheck,
  Siren,
  UserRound,
} from "lucide-react";
import type { NocMasterIncident } from "@/services/backend-api";
import { cn } from "@/lib/utils";
import {
  NocBadge,
  NocButton,
  NocEmpty,
  NocError,
  NocLoading,
  NocPanel,
  nocMonoClass,
  type NocTone,
} from "@/components/admin/NocUi";
import { formatDateTime, formatSlaCountdown } from "@/components/admin/noc-utils";

type NocIncidentMonitorProps = {
  incidents: NocMasterIncident[];
  loading: boolean;
  error: string | null;
  canManage: boolean;
  canLinkTickets: boolean;
  busyIncidentId: string | null;
  focusOutages: boolean;
  onRetry: () => void;
  onCreate: () => void;
  onLinkTickets: (incident: NocMasterIncident) => void;
  onMitigate: (incident: NocMasterIncident) => void;
};

type IncidentGroup = {
  key: string;
  label: string;
  incidents: NocMasterIncident[];
};

function severityTone(severity: string): NocTone {
  if (severity === "CRITICAL" || severity === "DISASTER") return "rose";
  if (severity === "HIGH") return "amber";
  if (severity === "MEDIUM" || severity === "AVERAGE") return "sky";
  return "slate";
}

function incidentStatusTone(status: string): NocTone {
  if (status === "MITIGATED") return "violet";
  if (status === "IDENTIFIED" || status === "INVESTIGATING") return "amber";
  if (status === "OPEN") return "rose";
  return "slate";
}

function ticketStatusTone(status: string): NocTone {
  if (status === "RESOLVED" || status === "CLOSED") return "emerald";
  if (status === "ESCALATED" || status === "REOPENED") return "rose";
  if (status === "ON_HOLD" || status === "WAITING_MATERIAL") return "amber";
  return "sky";
}

export function NocIncidentMonitor({
  incidents,
  loading,
  error,
  canManage,
  canLinkTickets,
  busyIncidentId,
  focusOutages,
  onRetry,
  onCreate,
  onLinkTickets,
  onMitigate,
}: NocIncidentMonitorProps) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const groups = useMemo<IncidentGroup[]>(() => {
    const grouped = new Map<string, IncidentGroup>();
    for (const incident of incidents) {
      const key = incident.popId ?? incident.oltId ?? `unassigned:${incident.id}`;
      const label = incident.popName ?? incident.oltName ?? "Unmapped network scope";
      const existing = grouped.get(key);
      if (existing) {
        existing.incidents.push(incident);
      } else {
        grouped.set(key, { key, label, incidents: [incident] });
      }
    }
    return [...grouped.values()].sort((left, right) => left.label.localeCompare(right.label));
  }, [incidents]);

  return (
    <NocPanel
      id="master-incidents"
      eyebrow="Panel A · outage command"
      title="Master / Child Outage Incident Monitor"
      icon={<Siren className="h-4 w-4" />}
      className={cn(focusOutages && "border-[#0EA5E9]/60 ring-1 ring-[#0EA5E9]/20")}
      actions={
        canManage ? (
          <NocButton variant="primary" size="sm" onClick={onCreate}>
            <Plus className="h-3.5 w-3.5" />
            Create Master Outage
          </NocButton>
        ) : undefined
      }
    >
      <div className="border-b border-[#334155] px-4 py-2.5 text-[0.68rem] leading-5 text-slate-400">
        NOC mitigation never closes customer tickets. Support verification remains mandatory before
        closure.
      </div>
      {loading ? (
        <NocLoading label="Loading active master outages…" />
      ) : error ? (
        <NocError message={error} onRetry={onRetry} />
      ) : incidents.length === 0 ? (
        <NocEmpty
          title="No active master outages"
          description="Create a master outage to group affected PoP tickets and track a shared SLA countdown."
        />
      ) : (
        <div className="space-y-3 p-3">
          {groups.map((group) => (
            <section
              key={group.key}
              className="overflow-hidden rounded-lg border border-[#334155] bg-[#0F172A]"
            >
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#334155] bg-[#1E293B]/60 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                  <h3 className="truncate text-xs font-semibold text-slate-200">{group.label}</h3>
                  <NocBadge tone="slate">{group.incidents.length} active</NocBadge>
                </div>
                <span className={cn("font-mono text-[0.6rem] text-slate-500", nocMonoClass)}>
                  PoP / OLT incident group
                </span>
              </header>
              <div className="divide-y divide-[#334155]">
                {group.incidents.map((incident) => (
                  <IncidentCard
                    key={incident.id}
                    incident={incident}
                    now={now}
                    canManage={canManage}
                    canLinkTickets={canLinkTickets}
                    busy={busyIncidentId === incident.id}
                    onLinkTickets={() => onLinkTickets(incident)}
                    onMitigate={() => onMitigate(incident)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </NocPanel>
  );
}

function IncidentCard({
  incident,
  now,
  canManage,
  canLinkTickets,
  busy,
  onLinkTickets,
  onMitigate,
}: {
  incident: NocMasterIncident;
  now: number | null;
  canManage: boolean;
  canLinkTickets: boolean;
  busy: boolean;
  onLinkTickets: () => void;
  onMitigate: () => void;
}) {
  const sla = now
    ? formatSlaCountdown(incident.slaDueAt, now)
    : { label: "Live SLA", breached: incident.slaBreached };
  const mitigated = incident.status === "MITIGATED";

  return (
    <article className="px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-full sm:basis-auto">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn("font-mono text-[0.65rem] tracking-wide text-[#38BDF8]", nocMonoClass)}
            >
              {incident.incidentNumber}
            </span>
            <NocBadge tone={severityTone(incident.severity)}>{incident.severity}</NocBadge>
            <NocBadge tone={incidentStatusTone(incident.status)}>{incident.status}</NocBadge>
            {sla.breached && (
              <NocBadge tone="rose" pulse>
                SLA breached
              </NocBadge>
            )}
          </div>
          <h4 className="mt-1.5 break-words text-sm font-semibold text-slate-100">
            {incident.title}
          </h4>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.68rem] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Network className="h-3 w-3" />
              {incident.popName ?? incident.oltName ?? "Unmapped"}
              {incident.popName && incident.oltName ? ` · ${incident.oltName}` : ""}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="h-3 w-3" />
              Started {formatDateTime(incident.startedAt)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="h-3 w-3" />
              {incident.childTickets.length} child tickets
            </span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <NocBadge tone={sla.breached ? "rose" : "sky"} className="px-2.5 py-1">
            <Clock3 className="h-3 w-3" />
            <span className={nocMonoClass}>{sla.label}</span>
          </NocBadge>
          {canManage && (
            <div className="flex flex-wrap justify-end gap-1.5">
              {canLinkTickets && (
                <NocButton
                  size="sm"
                  onClick={onLinkTickets}
                  disabled={busy || !incident.primaryTicketId || mitigated}
                  title={
                    incident.primaryTicketId
                      ? "Link unresolved customer tickets without closing them"
                      : "A primary ticket is required before child tickets can be linked"
                  }
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Bulk-Link Open PoP Tickets
                </NocButton>
              )}
              <NocButton
                size="sm"
                variant={mitigated ? "ghost" : "primary"}
                onClick={onMitigate}
                disabled={busy || mitigated}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {mitigated ? "Mitigated · Support verification pending" : "Mark Mitigated"}
              </NocButton>
            </div>
          )}
        </div>
      </div>

      {mitigated && (
        <p className="mt-3 rounded-md border border-[#8B5CF6]/30 bg-[#8B5CF6]/5 px-3 py-2 text-[0.68rem] leading-5 text-[#C4B5FD]">
          Service impact is mitigated. Customer tickets remain open until Support verifies recovery
          with the customer.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2 text-[0.68rem] text-slate-500">
        <span>Primary ticket</span>
        {incident.primaryTicketId && incident.primaryTicketNumber ? (
          <a
            href={`/admin/tickets?search=${encodeURIComponent(incident.primaryTicketNumber)}`}
            className={cn(
              "inline-flex items-center gap-1 rounded border border-[#334155] bg-[#1E293B] px-2 py-1 text-[#38BDF8] transition hover:border-[#0EA5E9]/50",
              nocMonoClass,
            )}
          >
            {incident.primaryTicketNumber}
            <ChevronRight className="h-3 w-3" />
          </a>
        ) : (
          <NocBadge tone="amber">No primary ticket</NocBadge>
        )}
      </div>

      <details className="group mt-3 overflow-hidden rounded-md border border-[#334155]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 bg-[#1E293B]/50 px-3 py-2 text-[0.7rem] font-medium text-slate-300 outline-none transition hover:bg-[#1E293B] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0EA5E9]/40">
          <span className="inline-flex items-center gap-2">
            <UserRound className="h-3.5 w-3.5 text-slate-500" />
            Affected customer tickets
            <NocBadge tone="slate">{incident.childTickets.length}</NocBadge>
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-slate-500 transition group-open:rotate-90" />
        </summary>
        {incident.childTickets.length === 0 ? (
          <p className="px-3 py-4 text-[0.7rem] text-slate-500">
            No customer tickets are linked to this outage yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead>
                <tr className="border-y border-[#334155] text-[0.6rem] uppercase tracking-[0.08em] text-slate-500">
                  <th className="px-3 py-2 font-medium">Ticket</th>
                  <th className="px-3 py-2 font-medium">Customer</th>
                  <th className="px-3 py-2 font-medium">ONU serial</th>
                  <th className="px-3 py-2 font-medium">Service</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155]">
                {incident.childTickets.map((ticket) => (
                  <tr key={ticket.id} className="text-[0.7rem] text-slate-300">
                    <td className="px-3 py-2">
                      <a
                        href={`/admin/tickets?search=${encodeURIComponent(ticket.ticketNumber)}`}
                        className={cn("text-[#38BDF8] hover:underline", nocMonoClass)}
                      >
                        {ticket.ticketNumber}
                      </a>
                    </td>
                    <td className="px-3 py-2">{ticket.customerName}</td>
                    <td className={cn("px-3 py-2 text-slate-400", nocMonoClass)}>
                      {ticket.onuSerial ?? "—"}
                    </td>
                    <td className={cn("max-w-40 truncate px-3 py-2 text-slate-500", nocMonoClass)}>
                      {ticket.serviceId ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      <NocBadge tone={ticketStatusTone(ticket.status)}>{ticket.status}</NocBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </article>
  );
}
