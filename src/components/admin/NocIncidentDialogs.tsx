import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  Check,
  Link2,
  LoaderCircle,
  Search,
  ShieldCheck,
  Siren,
  X,
} from "lucide-react";

import {
  backendApi,
  type BackendEnvelope,
  type NocMasterIncident,
  type NocTicketOption,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import {
  NocBadge,
  NocButton,
  NocEmpty,
  NocError,
  NocLoading,
  nocControlClass,
  nocMonoClass,
} from "@/components/admin/NocUi";

export type NocPopOption = { id: string; name: string };

const OPEN_TICKET_STATUSES = new Set([
  "NEW",
  "OPEN",
  "DIAGNOSING",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_MATERIAL",
  "REOPENED",
  "ESCALATED",
  "ON_HOLD",
]);

type TicketListRecord = {
  id: string;
  business_id: string;
  title?: string | null;
  status: string;
  customer_name?: string | null;
  customer?: { id: string; name: string } | null;
  master_ticket_id?: string | null;
  child_tickets?: Array<{ id: string }>;
};

type TicketListResponse = BackendEnvelope<TicketListRecord[]> & { total?: number };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function mapTicket(ticket: TicketListRecord): NocTicketOption {
  const customer = ticket.customer?.name ?? ticket.customer_name ?? "Unassigned customer";
  return {
    id: ticket.id,
    businessId: ticket.business_id,
    title: ticket.title?.trim() || customer,
    status: ticket.status,
    customer,
    customerRecord: ticket.customer ?? null,
    masterTicketId: ticket.master_ticket_id ?? null,
    childTicketIds: (ticket.child_tickets ?? []).map((child) => child.id),
  };
}

async function fetchOpenTickets(popId?: string): Promise<NocTicketOption[]> {
  const response = await backendApi.tickets.list<TicketListResponse>({
    limit: 100,
    ...(popId ? { popId } : {}),
  });
  return (response.data ?? [])
    .filter((ticket) => OPEN_TICKET_STATUSES.has(ticket.status))
    .map(mapTicket);
}

function NocDialog({
  open,
  onOpenChange,
  title,
  description,
  icon,
  children,
  busy = false,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  icon: ReactNode;
  children: ReactNode;
  busy?: boolean;
  className?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-[#020617]/80 backdrop-blur-sm" />
        <Dialog.Content
          className={cn(
            "fixed left-1/2 top-1/2 z-[90] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-[#334155] bg-[#1E293B] shadow-2xl outline-none",
            className,
          )}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <header className="flex items-start justify-between gap-4 border-b border-[#334155] px-5 py-4">
            <div className="flex min-w-0 items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[#334155] bg-[#0F172A] text-[#38BDF8]">
                {icon}
              </span>
              <div className="min-w-0">
                <Dialog.Title className="text-sm font-semibold text-slate-100">
                  {title}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-xs leading-5 text-slate-400">
                  {description}
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                disabled={busy}
                className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md border border-transparent text-slate-500 transition hover:border-[#334155] hover:bg-[#0F172A] hover:text-slate-200 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-[0.68rem] font-medium text-slate-400">
      {children}
    </label>
  );
}

export function CreateMasterOutageDialog({
  open,
  onClose,
  popOptions,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  popOptions: NocPopOption[];
  onCompleted: (message: string) => Promise<void> | void;
}) {
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("CRITICAL");
  const [popId, setPopId] = useState("");
  const [primaryTicketId, setPrimaryTicketId] = useState("");
  const [rootCause, setRootCause] = useState("");
  const [tickets, setTickets] = useState<NocTicketOption[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadTickets = useCallback(async () => {
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      setTickets(await fetchOpenTickets(popId || undefined));
    } catch (error) {
      setTickets([]);
      setTicketsError(errorMessage(error, "Unable to load open tickets."));
    } finally {
      setTicketsLoading(false);
    }
  }, [popId]);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setPrimaryTicketId("");
    void loadTickets();
  }, [open, loadTickets]);

  const primaryCandidates = useMemo(
    () => tickets.filter((ticket) => !ticket.masterTicketId && ticket.childTicketIds.length === 0),
    [tickets],
  );

  async function submit() {
    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 3) {
      setFormError("Enter a descriptive outage title with at least 3 characters.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await backendApi.incidents.create({
        title: trimmedTitle,
        severity,
        popId: popId || null,
        ticketId: primaryTicketId || null,
        rootCause: rootCause.trim() || null,
      });
      onClose();
      setTitle("");
      setRootCause("");
      setPrimaryTicketId("");
      await onCompleted(`Master outage “${trimmedTitle}” created.`);
    } catch (error) {
      setFormError(errorMessage(error, "Unable to create the master outage."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <NocDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy && !next) onClose();
      }}
      title="Create Master Outage"
      description="Open a shared NOC incident for a PoP-level outage and optionally attach its primary customer ticket."
      icon={<Siren className="h-4 w-4" />}
      busy={busy}
    >
      <div className="space-y-4 px-5 py-4">
        <div>
          <FieldLabel htmlFor="noc-master-title">Outage title</FieldLabel>
          <input
            id="noc-master-title"
            autoFocus
            className={nocControlClass}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="PoP fiber cut affecting multiple customers"
            maxLength={200}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="noc-master-severity">Severity</FieldLabel>
            <select
              id="noc-master-severity"
              className={cn(nocControlClass, "w-full")}
              value={severity}
              onChange={(event) => setSeverity(event.target.value)}
            >
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="noc-master-pop">PoP scope</FieldLabel>
            <select
              id="noc-master-pop"
              className={cn(nocControlClass, "w-full")}
              value={popId}
              onChange={(event) => setPopId(event.target.value)}
            >
              <option value="">Unmapped / select later</option>
              {popOptions.map((pop) => (
                <option key={pop.id} value={pop.id}>
                  {pop.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <FieldLabel htmlFor="noc-master-ticket">Primary ticket (optional)</FieldLabel>
          <select
            id="noc-master-ticket"
            className={cn(nocControlClass, "w-full")}
            value={primaryTicketId}
            onChange={(event) => setPrimaryTicketId(event.target.value)}
            disabled={ticketsLoading || Boolean(ticketsError)}
          >
            <option value="">No primary ticket — child linking disabled</option>
            {primaryCandidates.map((ticket) => (
              <option key={ticket.id} value={ticket.id}>
                {ticket.businessId} · {ticket.customer} · {ticket.title}
              </option>
            ))}
          </select>
          {ticketsLoading && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[0.65rem] text-slate-500">
              <LoaderCircle className="h-3 w-3 animate-spin" /> Loading open tickets…
            </p>
          )}
          {ticketsError && <NocError message={ticketsError} onRetry={() => void loadTickets()} />}
          {!ticketsLoading && !ticketsError && primaryCandidates.length === 0 && (
            <p className="mt-1.5 text-[0.65rem] text-amber-300">
              No unlinked open tickets are available for this scope.
            </p>
          )}
        </div>
        <div>
          <FieldLabel htmlFor="noc-master-root-cause">Initial root cause (optional)</FieldLabel>
          <textarea
            id="noc-master-root-cause"
            className={cn(nocControlClass, "h-20 w-full resize-none py-2 leading-5")}
            value={rootCause}
            onChange={(event) => setRootCause(event.target.value)}
            placeholder="Observed fiber cut, OLT uplink loss, power event…"
            maxLength={2_000}
          />
        </div>
        {formError && <NocError message={formError} />}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[#334155] px-5 py-3">
        <NocButton onClick={onClose} disabled={busy}>
          Cancel
        </NocButton>
        <NocButton variant="primary" onClick={() => void submit()} disabled={busy}>
          {busy ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Siren className="h-3.5 w-3.5" />
          )}
          Create Master Outage
        </NocButton>
      </footer>
    </NocDialog>
  );
}

export function BulkLinkTicketsDialog({
  incident,
  onClose,
  onCompleted,
}: {
  incident: NocMasterIncident | null;
  onClose: () => void;
  onCompleted: (message: string) => Promise<void> | void;
}) {
  const open = incident !== null;
  const [tickets, setTickets] = useState<NocTicketOption[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadTickets = useCallback(async () => {
    if (!incident) return;
    setLoading(true);
    setError(null);
    try {
      const loaded = await fetchOpenTickets(incident.popId ?? undefined);
      setTickets(loaded);
      const linkedIds = new Set(incident.childTickets.map((ticket) => ticket.id));
      setSelected(
        new Set(
          loaded
            .filter(
              (ticket) =>
                ticket.id !== incident.primaryTicketId &&
                !linkedIds.has(ticket.id) &&
                !ticket.masterTicketId &&
                ticket.childTicketIds.length === 0,
            )
            .map((ticket) => ticket.id),
        ),
      );
    } catch (requestError) {
      setTickets([]);
      setSelected(new Set());
      setError(errorMessage(requestError, "Unable to load open PoP tickets."));
    } finally {
      setLoading(false);
    }
  }, [incident]);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    void loadTickets();
  }, [open, loadTickets]);

  const eligibleTickets = useMemo(() => {
    if (!incident) return [];
    const linkedIds = new Set(incident.childTickets.map((ticket) => ticket.id));
    return tickets.filter(
      (ticket) =>
        ticket.id !== incident.primaryTicketId &&
        !linkedIds.has(ticket.id) &&
        !ticket.masterTicketId &&
        ticket.childTicketIds.length === 0,
    );
  }, [incident, tickets]);

  const visibleTickets = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return eligibleTickets;
    return eligibleTickets.filter((ticket) =>
      `${ticket.businessId} ${ticket.customer} ${ticket.title}`.toLowerCase().includes(query),
    );
  }, [eligibleTickets, search]);

  function toggleTicket(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function confirm() {
    if (!incident || selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await backendApi.monitoring.linkChildTicketsToIncident(incident.id, [
        ...selected,
      ]);
      const linked = result.data?.linkedTicketIds.length ?? selected.size;
      const alreadyLinked = result.data?.alreadyLinkedTicketIds.length ?? 0;
      onClose();
      await onCompleted(
        `${linked} customer ticket${linked === 1 ? "" : "s"} linked to ${incident.incidentNumber}${
          alreadyLinked ? `; ${alreadyLinked} already linked` : ""
        }. Ticket statuses were not changed.`,
      );
    } catch (requestError) {
      setError(errorMessage(requestError, "Unable to link the selected tickets."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <NocDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy && !next) onClose();
      }}
      title="Bulk-Link Open PoP Tickets"
      description={
        incident
          ? `Attach unresolved customer tickets to ${incident.incidentNumber} under its primary ticket ${incident.primaryTicketNumber ?? "—"}.`
          : "Attach unresolved customer tickets to the master outage."
      }
      icon={<Link2 className="h-4 w-4" />}
      busy={busy}
      className="max-w-3xl"
    >
      <div className="space-y-3 px-5 py-4">
        <div className="rounded-md border border-[#0EA5E9]/25 bg-[#0EA5E9]/5 px-3 py-2 text-[0.7rem] leading-5 text-[#7DD3FC]">
          Linking changes ticket hierarchy only. It does not resolve, close, or otherwise alter
          customer ticket status.
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              aria-label="Search open tickets"
              className={cn(nocControlClass, "w-full pl-8")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Ticket, customer, or issue"
            />
          </div>
          <NocButton
            size="sm"
            onClick={() => setSelected(new Set(visibleTickets.map((ticket) => ticket.id)))}
            disabled={loading || visibleTickets.length === 0}
          >
            Select visible
          </NocButton>
          <NocButton size="sm" onClick={() => setSelected(new Set())} disabled={busy}>
            Clear
          </NocButton>
        </div>
        {loading ? (
          <NocLoading label="Loading unresolved PoP tickets…" />
        ) : error ? (
          <NocError message={error} onRetry={() => void loadTickets()} />
        ) : eligibleTickets.length === 0 ? (
          <NocEmpty
            title="No linkable open tickets"
            description="There are no unresolved, unlinked tickets in this PoP scope. Existing child tickets and primary tickets are excluded."
          />
        ) : (
          <div className="max-h-80 overflow-y-auto rounded-md border border-[#334155]">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead className="sticky top-0 bg-[#0F172A]">
                <tr className="border-b border-[#334155] text-[0.6rem] uppercase tracking-[0.08em] text-slate-500">
                  <th className="w-10 px-3 py-2" />
                  <th className="px-3 py-2 font-medium">Ticket</th>
                  <th className="px-3 py-2 font-medium">Customer</th>
                  <th className="px-3 py-2 font-medium">Issue</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155]">
                {visibleTickets.map((ticket) => (
                  <tr key={ticket.id} className="text-[0.7rem] text-slate-300">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${ticket.businessId}`}
                        checked={selected.has(ticket.id)}
                        onChange={() => toggleTicket(ticket.id)}
                        className="h-3.5 w-3.5 accent-[#0EA5E9]"
                      />
                    </td>
                    <td className={cn("px-3 py-2 text-[#38BDF8]", nocMonoClass)}>
                      {ticket.businessId}
                    </td>
                    <td className="px-3 py-2">{ticket.customer}</td>
                    <td className="max-w-64 truncate px-3 py-2 text-slate-400">{ticket.title}</td>
                    <td className="px-3 py-2">
                      <NocBadge tone="sky">{ticket.status}</NocBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleTickets.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-slate-500">
                No tickets match this search.
              </p>
            )}
          </div>
        )}
        {error && loading === false && eligibleTickets.length > 0 && <NocError message={error} />}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] px-5 py-3">
        <span className={cn("font-mono text-[0.68rem] text-slate-400", nocMonoClass)}>
          {selected.size} selected
        </span>
        <div className="flex items-center gap-2">
          <NocButton onClick={onClose} disabled={busy}>
            Cancel
          </NocButton>
          <NocButton
            variant="primary"
            onClick={() => void confirm()}
            disabled={busy || selected.size === 0}
          >
            {busy ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            Link {selected.size || ""} Ticket{selected.size === 1 ? "" : "s"}
          </NocButton>
        </div>
      </footer>
    </NocDialog>
  );
}

export function MitigateIncidentDialog({
  incident,
  onClose,
  onCompleted,
}: {
  incident: NocMasterIncident | null;
  onClose: () => void;
  onCompleted: (message: string) => Promise<void> | void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (incident) {
      setAcknowledged(false);
      setError(null);
    }
  }, [incident]);

  async function confirm() {
    if (!incident || !acknowledged) return;
    setBusy(true);
    setError(null);
    try {
      await backendApi.monitoring.updateIncidentStatus(incident.id, "MITIGATED");
      onClose();
      await onCompleted(
        `${incident.incidentNumber} marked mitigated. Support verification is still required; customer tickets remain open.`,
      );
    } catch (requestError) {
      setError(errorMessage(requestError, "Unable to mark the incident mitigated."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <NocDialog
      open={incident !== null}
      onOpenChange={(next) => {
        if (!busy && !next) onClose();
      }}
      title="Mark Mitigated (Pending Support Verification)"
      description="Record that NOC has contained the service impact without closing the outage or its customer tickets."
      icon={<ShieldCheck className="h-4 w-4" />}
      busy={busy}
      className="max-w-xl"
    >
      <div className="space-y-4 px-5 py-4">
        {incident && (
          <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3">
            <p className={cn("font-mono text-[0.65rem] text-[#38BDF8]", nocMonoClass)}>
              {incident.incidentNumber}
            </p>
            <p className="mt-1 text-sm font-medium text-slate-100">{incident.title}</p>
            <p className="mt-1 text-[0.7rem] text-slate-500">
              {incident.popName ?? incident.oltName ?? "Unmapped scope"} ·{" "}
              {incident.childTickets.length} child tickets
            </p>
          </div>
        )}
        <div className="flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-[0.72rem] leading-5 text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            This action sets only the master incident to MITIGATED. It does not resolve Zabbix
            events, close the incident, or close any customer ticket.
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-[#334155] p-3 text-[0.72rem] leading-5 text-slate-300">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            className="mt-1 h-3.5 w-3.5 shrink-0 accent-[#0EA5E9]"
          />
          <span>
            I understand that Support must verify recovery with affected customers before any ticket
            or incident closure.
          </span>
        </label>
        {error && <NocError message={error} />}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[#334155] px-5 py-3">
        <NocButton onClick={onClose} disabled={busy}>
          Cancel
        </NocButton>
        <NocButton
          variant="primary"
          onClick={() => void confirm()}
          disabled={busy || !acknowledged}
        >
          {busy ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Check className="h-3.5 w-3.5" />
          )}
          Mark Mitigated
        </NocButton>
      </footer>
    </NocDialog>
  );
}
