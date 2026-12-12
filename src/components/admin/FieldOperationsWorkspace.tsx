import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, ClipboardList, LoaderCircle, RefreshCw, Truck } from "lucide-react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type FieldJob = {
  id: string;
  businessId: string;
  ticketId: string | null;
  ticketBusinessId: string | null;
  ticketStatus: string | null;
  customerId: string | null;
  customerName: string | null;
  issue: string | null;
  priority: string | null;
  area: string | null;
  popId: string | null;
  popName: string | null;
  engineerId: string | null;
  engineerName: string | null;
  technicianId: string | null;
  technicianName: string | null;
  scheduledAt: string | null;
  status: string;
  notes: string | null;
  work: string | null;
  materialRequests: Array<{
    id: string;
    businessId: string;
    status: string;
    quantity: number;
    item: string;
  }>;
  history: Array<Record<string, unknown>>;
  visits: Array<{
    id: string;
    startedAt: string | null;
    completedAt: string | null;
    outcome: string | null;
    notes: string | null;
  }>;
};

type Envelope<T> = { data: T };
type Page<T> = { data: T[]; total: number };
type Ticket = {
  id: string;
  businessId?: string;
  issueType: string;
  issue: string;
  status: string;
  customer?: string;
};
type MaterialOption = {
  id: string;
  businessId: string;
  name: string;
  sku: string | null;
  unitOfMeasure: string | null;
};
type LocationOption = { id: string; name: string; code: string | null };
type HistoryEntry = {
  createdAt?: string;
  event?: string;
  actor?: string;
  reason?: string | null;
};
type Options = {
  pops: Array<{ id: string; businessId: string; name: string; area: string | null }>;
  employees: Array<{ businessId: string; fullName: string }>;
  technicians: Array<{ id: string; name: string; employeeBusinessId: string | null }>;
};
type Props = { mode: "jobs" | "pop" };

function messageFor(error: unknown): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401)
      return "Your employee session has expired. Sign in again to continue.";
    if (error.status === 403)
      return "You do not have permission to access this field-service operation.";
    return error.message;
  }
  return error instanceof Error ? error.message : "The field-service backend is unavailable.";
}

export function FieldOperationsWorkspace({ mode }: Props) {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const can = useCallback((permission: string) => permissions.has(permission), [permissions]);
  const manageAll = can("field_jobs.manage_all") || can("field_jobs.support_review");
  const [jobs, setJobs] = useState<FieldJob[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [options, setOptions] = useState<Options>({ pops: [], employees: [], technicians: [] });
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selectedTicket, setSelectedTicket] = useState("");
  const [selectedPop, setSelectedPop] = useState("");
  const [selectedEngineer, setSelectedEngineer] = useState("");
  const [selectedTechnician, setSelectedTechnician] = useState("");
  const [selectedMaterial, setSelectedMaterial] = useState("");
  const [selectedLocation, setSelectedLocation] = useState("");
  const [materialQuantity, setMaterialQuantity] = useState("1");
  const [confirmationOutcome, setConfirmationOutcome] = useState<
    "CONFIRMED" | "NOT_CONFIRMED" | "NO_RESPONSE"
  >("CONFIRMED");
  const [scheduledAt, setScheduledAt] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [work, setWork] = useState("");
  const [outcome, setOutcome] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = {
        limit: 100,
        search: search.trim() || undefined,
        status: status || undefined,
        popId: mode === "pop" ? selectedPop || undefined : undefined,
      };
      const [jobResponse, optionResponse, ticketResponse, materialResponse, locationResponse] =
        await Promise.all([
          backendApi.fieldJobs.list<Envelope<Page<FieldJob>>>(params),
          backendApi.fieldJobs.options<Envelope<Options>>(),
          can("field_jobs.create") && can("tickets.read")
            ? backendApi.tickets.list({ classification: "PHYSICAL", limit: 100 })
            : Promise.resolve({ data: [], total: 0 }),
          can("inventory.read")
            ? backendApi.inventory.listMaterials<Page<MaterialOption>>({ limit: 100 })
            : Promise.resolve({ data: [], total: 0 }),
          can("inventory.read")
            ? backendApi.inventory.listLocations<Envelope<LocationOption[]>>()
            : Promise.resolve({ data: [] }),
        ]);
      const ticketPage = ticketResponse as Page<Ticket>;
      setJobs(jobResponse.data.data);
      setOptions(optionResponse.data);
      setTickets(ticketPage.data);
      setMaterials(materialResponse.data);
      setLocations(locationResponse.data);
      setSelectedId((current) =>
        jobResponse.data.data.some((job) => job.id === current) ? current : "",
      );
    } catch (cause) {
      setError(messageFor(cause));
      setJobs([]);
      setTickets([]);
      setOptions({ pops: [], employees: [], technicians: [] });
      setMaterials([]);
      setLocations([]);
      setSelectedId("");
    } finally {
      setLoading(false);
    }
  }, [can, mode, search, selectedPop, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedJob = jobs.find((job) => job.id === selectedId) ?? null;
  const linkedMaterialRequests = selectedJob?.materialRequests ?? [];
  const resumeBlockedStatuses = ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"];
  const completionBlockedStatuses = [...resumeBlockedStatuses, "ISSUED"];
  const canResumeAfterMaterials =
    linkedMaterialRequests.length > 0 &&
    linkedMaterialRequests.every((request) => !resumeBlockedStatuses.includes(request.status));
  const hasUnresolvedMaterialRequests = linkedMaterialRequests.some((request) =>
    completionBlockedStatuses.includes(request.status),
  );

  async function perform(action: Record<string, unknown>, message: string) {
    if (!selectedJob) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await backendApi.fieldJobs.action(selectedJob.id, action);
      setSuccess(message);
      setReason("");
      setNotes("");
      setWork("");
      setOutcome("");
      await load();
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  }

  async function createForTicket() {
    const ticket = tickets.find((entry) => entry.id === selectedTicket);
    if (!ticket) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await backendApi.tickets.createFieldJob(ticket.id, {
        popId: selectedPop || undefined,
        engineerId: selectedEngineer || undefined,
        technicianId: selectedTechnician || undefined,
        scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : undefined,
        notes: notes.trim() || `Field service for ${ticket.businessId ?? ticket.id}`,
      });
      setSuccess("Field job created and linked to its physical ticket.");
      setSelectedTicket("");
      setNotes("");
      await load();
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  }

  async function requestMaterial() {
    if (!selectedJob?.ticketId) return;
    const material = materials.find((entry) => entry.businessId === selectedMaterial);
    const quantity = Number(materialQuantity);
    if (!material || !Number.isFinite(quantity) || quantity <= 0) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await backendApi.tickets.createMaterialRequest(selectedJob.ticketId, {
        inventoryItemId: material.businessId,
        quantity,
        fieldJobId: selectedJob.id,
        stockLocationId: selectedLocation || undefined,
      });
      setSuccess("Material request submitted for approval and linked to this field job.");
      setSelectedMaterial("");
      setMaterialQuantity("1");
      await load();
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  }

  async function recordCustomerOutcome() {
    if (!selectedJob?.ticketId || !selectedJob.customerId) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const result =
        confirmationOutcome === "CONFIRMED"
          ? "RESOLVED"
          : confirmationOutcome === "NO_RESPONSE"
            ? "NO_ANSWER"
            : "FOLLOW_UP_REQUIRED";
      const communication = await backendApi.communicationLogs.create<Envelope<{ id: string }>>({
        customerId: selectedJob.customerId,
        ticketId: selectedJob.ticketId,
        type: "PHONE",
        direction: "OUTBOUND",
        result,
        note: notes.trim() || `Customer confirmation: ${confirmationOutcome}.`,
      });
      await backendApi.tickets.confirm(selectedJob.ticketId, {
        outcome: confirmationOutcome,
        note: notes.trim() || undefined,
        communicationLogId: communication.data.id,
      });
      setSuccess(
        confirmationOutcome === "CONFIRMED"
          ? "Customer confirmed resolution; the ticket is closed."
          : "Customer outcome recorded; the ticket has been reopened for follow-up.",
      );
      setNotes("");
      await load();
    } catch (cause) {
      setError(messageFor(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Field service
          </p>
          <h1 className="mt-1 text-2xl font-semibold">
            {mode === "pop" ? "POP operations" : "Field jobs"}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Live work queues, assignments, dispatch, visit logs, material status, and Support
            review.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-secondary disabled:opacity-60"
        >
          <RefreshCw className="h-4 w-4" /> Retry / refresh
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-emerald-700"
        >
          <Check className="h-4 w-4" /> {success}
        </div>
      )}

      {can("field_jobs.create") && can("tickets.read") && tickets.length > 0 && (
        <section className="space-y-4 rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Truck className="h-4 w-4" /> Route physical ticket to field service
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-muted-foreground">
              Physical ticket
              <select
                className={inputClass}
                value={selectedTicket}
                onChange={(event) => setSelectedTicket(event.target.value)}
              >
                <option value="">Select ticket</option>
                {tickets.map((ticket) => (
                  <option key={ticket.id} value={ticket.id}>
                    {ticket.businessId ?? ticket.id} · {ticket.issue.slice(0, 80)}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              POP
              <select
                className={inputClass}
                value={selectedPop}
                onChange={(event) => setSelectedPop(event.target.value)}
              >
                <option value="">Select POP</option>
                {options.pops.map((pop) => (
                  <option key={pop.id} value={pop.businessId}>
                    {pop.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              Engineer
              <select
                className={inputClass}
                value={selectedEngineer}
                onChange={(event) => setSelectedEngineer(event.target.value)}
              >
                <option value="">Unassigned</option>
                {options.employees.map((person) => (
                  <option key={person.businessId} value={person.businessId}>
                    {person.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              Technician
              <select
                className={inputClass}
                value={selectedTechnician}
                onChange={(event) => setSelectedTechnician(event.target.value)}
              >
                <option value="">Unassigned</option>
                {options.technicians.map((technician) => (
                  <option key={technician.id} value={technician.id}>
                    {technician.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              Schedule
              <input
                className={inputClass}
                type="datetime-local"
                value={scheduledAt}
                onChange={(event) => setScheduledAt(event.target.value)}
              />
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              Visit notes
              <input
                className={inputClass}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                maxLength={2000}
              />
            </label>
          </div>
          <button
            type="button"
            disabled={busy || !selectedTicket || !selectedPop}
            onClick={() => void createForTicket()}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            Create field job
          </button>
        </section>
      )}

      <section className="space-y-4 rounded-xl border bg-card p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium text-muted-foreground">
            Search work
            <input
              className={inputClass}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Job, ticket, customer, POP"
            />
          </label>
          <label className="text-xs font-medium text-muted-foreground">
            Status
            <select
              className={inputClass}
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">All statuses</option>
              {[
                "PENDING",
                "ASSIGNED",
                "SCHEDULED",
                "IN_PROGRESS",
                "WAITING_MATERIAL",
                "COMPLETED",
                "CANCELLED",
              ].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          {mode === "pop" && (
            <label className="text-xs font-medium text-muted-foreground">
              POP scope
              <select
                className={inputClass}
                value={selectedPop}
                onChange={(event) => setSelectedPop(event.target.value)}
              >
                <option value="">All authorized POPs</option>
                {options.pops.map((pop) => (
                  <option key={pop.id} value={pop.businessId}>
                    {pop.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {loading ? (
          <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" />
            Loading field jobs…
          </p>
        ) : error ? (
          <p className="py-8 text-sm text-destructive">
            Field jobs could not be loaded. Retry after resolving the error above.
          </p>
        ) : jobs.length === 0 ? (
          <p className="py-8 text-sm text-muted-foreground">No field jobs match this queue.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  {[
                    "Job",
                    "Ticket / issue",
                    "Customer",
                    "POP",
                    "Engineer / technician",
                    "Schedule",
                    "Status",
                    "Details",
                  ].map((column) => (
                    <th key={column} className="whitespace-nowrap px-3 py-2 font-medium">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id} className="border-b last:border-0">
                    <td className="px-3 py-3">{job.businessId}</td>
                    <td className="max-w-64 px-3 py-3">
                      <div>{job.ticketBusinessId ?? "—"}</div>
                      <div className="text-xs text-muted-foreground">{job.issue ?? "—"}</div>
                    </td>
                    <td className="px-3 py-3">{job.customerName ?? "—"}</td>
                    <td className="px-3 py-3">{job.popName ?? "—"}</td>
                    <td className="px-3 py-3">
                      {job.engineerName ?? "—"} / {job.technicianName ?? "—"}
                    </td>
                    <td className="px-3 py-3">
                      {job.scheduledAt ? new Date(job.scheduledAt).toLocaleString() : "Unscheduled"}
                    </td>
                    <td className="px-3 py-3">{job.status.replaceAll("_", " ")}</td>
                    <td className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(job.id);
                          setSelectedPop(job.popId ?? "");
                          setSelectedEngineer(job.engineerId ?? "");
                          setSelectedTechnician(job.technicianId ?? "");
                        }}
                        className="rounded border px-2.5 py-1 text-xs hover:bg-secondary"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedJob && (
        <section className="space-y-5 rounded-xl border bg-card p-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <ClipboardList className="h-4 w-4" />
              {selectedJob.businessId} · {selectedJob.status.replaceAll("_", " ")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {selectedJob.ticketBusinessId} · {selectedJob.customerName} · {selectedJob.issue}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {can("field_jobs.assign") &&
              !["COMPLETED", "CANCELLED"].includes(selectedJob.status) && (
                <>
                  <label className="text-xs font-medium text-muted-foreground">
                    Reassign POP
                    <select
                      className={inputClass}
                      value={selectedPop || selectedJob.popId || ""}
                      onChange={(event) => setSelectedPop(event.target.value)}
                    >
                      {options.pops.map((pop) => (
                        <option key={pop.id} value={pop.businessId}>
                          {pop.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Engineer
                    <select
                      className={inputClass}
                      value={selectedEngineer}
                      onChange={(event) => setSelectedEngineer(event.target.value)}
                    >
                      <option value="">Unassigned</option>
                      {options.employees.map((person) => (
                        <option key={person.businessId} value={person.businessId}>
                          {person.fullName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Technician
                    <select
                      className={inputClass}
                      value={selectedTechnician}
                      onChange={(event) => setSelectedTechnician(event.target.value)}
                    >
                      <option value="">Unassigned</option>
                      {options.technicians.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-muted-foreground sm:col-span-2">
                    Assignment reason
                    <input
                      className={inputClass}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !reason.trim()}
                    onClick={() =>
                      void perform(
                        {
                          action: "assign",
                          popId: selectedPop || selectedJob.popId,
                          engineerId: selectedEngineer || null,
                          technicianId: selectedTechnician || null,
                          reason,
                        },
                        "Field-job assignment saved.",
                      )
                    }
                    className="self-end rounded-md border px-4 py-2 text-sm disabled:opacity-50"
                  >
                    Save assignment
                  </button>
                </>
              )}
            {can("field_jobs.schedule") &&
              !["COMPLETED", "CANCELLED"].includes(selectedJob.status) && (
                <>
                  <label className="text-xs font-medium text-muted-foreground">
                    Schedule / reschedule
                    <input
                      className={inputClass}
                      type="datetime-local"
                      value={scheduledAt}
                      onChange={(event) => setScheduledAt(event.target.value)}
                    />
                  </label>
                  <label className="text-xs font-medium text-muted-foreground">
                    Reason
                    <input
                      className={inputClass}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !scheduledAt || reason.trim().length < 3}
                    onClick={() =>
                      void perform(
                        {
                          action: "schedule",
                          scheduledAt: new Date(scheduledAt).toISOString(),
                          reason,
                        },
                        "Schedule updated.",
                      )
                    }
                    className="self-end rounded-md border px-4 py-2 text-sm disabled:opacity-50"
                  >
                    Save schedule
                  </button>
                </>
              )}
          </div>
          <div className="flex flex-wrap gap-2">
            {can("field_jobs.dispatch") &&
              ["ASSIGNED", "SCHEDULED"].includes(selectedJob.status) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      { action: "dispatch", reason: reason || undefined },
                      "Field job dispatched.",
                    )
                  }
                  className="rounded-md border px-3 py-2 text-sm"
                >
                  Dispatch
                </button>
              )}
            {can("field_jobs.update") && ["ASSIGNED", "SCHEDULED"].includes(selectedJob.status) && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform({ action: "start", notes: notes || undefined }, "Work started.")
                }
                className="rounded-md border px-3 py-2 text-sm"
              >
                Start work
              </button>
            )}
            {can("field_jobs.update") &&
              selectedJob.status === "WAITING_MATERIAL" &&
              canResumeAfterMaterials && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void perform({ action: "resume", notes: notes || undefined }, "Work resumed.")
                  }
                  className="rounded-md border px-3 py-2 text-sm"
                >
                  Resume after materials
                </button>
              )}
            {can("field_jobs.update") &&
              selectedJob.status === "WAITING_MATERIAL" &&
              !canResumeAfterMaterials && (
                <p className="w-full text-sm text-muted-foreground" role="note">
                  Resume is available after linked material requests are issued or resolved.
                </p>
              )}
            {can("field_jobs.update") && selectedJob.status === "IN_PROGRESS" && (
              <div className="grid w-full gap-3 sm:grid-cols-2">
                <label className="text-xs font-medium text-muted-foreground">
                  Work log
                  <textarea
                    className={`${inputClass} min-h-24`}
                    value={work}
                    onChange={(event) => setWork(event.target.value)}
                  />
                </label>
                <label className="text-xs font-medium text-muted-foreground">
                  Diagnosis / visit notes
                  <textarea
                    className={`${inputClass} min-h-24`}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !work.trim()}
                  onClick={() =>
                    void perform(
                      { action: "work-log", work, notes: notes || undefined },
                      "Work log recorded.",
                    )
                  }
                  className="rounded-md border px-3 py-2 text-sm"
                >
                  Save work log
                </button>
                {can("field_jobs.complete") && (
                  <>
                    <label className="text-xs font-medium text-muted-foreground">
                      Completion outcome
                      <input
                        className={inputClass}
                        value={outcome}
                        onChange={(event) => setOutcome(event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={
                        busy || !work.trim() || !outcome.trim() || hasUnresolvedMaterialRequests
                      }
                      onClick={() =>
                        void perform(
                          { action: "complete", work, outcome, notes: notes || undefined },
                          "Completion submitted to Support.",
                        )
                      }
                      className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                    >
                      Submit completion
                    </button>
                  </>
                )}
              </div>
            )}
            {can("field_jobs.support_review") && selectedJob.status === "COMPLETED" && (
              <>
                <label className="text-xs font-medium text-muted-foreground">
                  Support review reason
                  <input
                    className={`${inputClass} min-w-64`}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || reason.trim().length < 3 || hasUnresolvedMaterialRequests}
                  onClick={() =>
                    void perform(
                      { action: "review", decision: "ACCEPT", reason },
                      "Field completion accepted; ticket moved to customer confirmation.",
                    )
                  }
                  className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
                >
                  Accept completion
                </button>
                <button
                  type="button"
                  disabled={busy || reason.trim().length < 3 || hasUnresolvedMaterialRequests}
                  onClick={() =>
                    void perform(
                      { action: "review", decision: "REJECT", reason },
                      "Completion rejected; field job returned to work queue.",
                    )
                  }
                  className="rounded-md border px-3 py-2 text-sm"
                >
                  Reject / return to work
                </button>
              </>
            )}
            {can("field_jobs.cancel") &&
              !["COMPLETED", "CANCELLED"].includes(selectedJob.status) && (
                <button
                  type="button"
                  disabled={busy || reason.trim().length < 3}
                  onClick={() => void perform({ action: "cancel", reason }, "Field job cancelled.")}
                  className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
                >
                  Cancel job
                </button>
              )}
          </div>
          {can("inventory.create") &&
            can("inventory.read") &&
            selectedJob.ticketId &&
            !["COMPLETED", "CANCELLED"].includes(selectedJob.status) && (
              <div className="space-y-3 rounded-lg border p-3">
                <h3 className="font-medium">Request material for this field job</h3>
                {materials.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No active inventory materials are available.
                  </p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="text-xs font-medium text-muted-foreground">
                      Material
                      <select
                        className={inputClass}
                        value={selectedMaterial}
                        onChange={(event) => setSelectedMaterial(event.target.value)}
                      >
                        <option value="">Choose material</option>
                        {materials.map((material) => (
                          <option key={material.id} value={material.businessId}>
                            {material.name}
                            {material.sku ? ` · ${material.sku}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs font-medium text-muted-foreground">
                      Quantity
                      <input
                        className={inputClass}
                        type="number"
                        min="0.01"
                        step="any"
                        value={materialQuantity}
                        onChange={(event) => setMaterialQuantity(event.target.value)}
                      />
                    </label>
                    <label className="text-xs font-medium text-muted-foreground">
                      Stock location
                      <select
                        className={inputClass}
                        value={selectedLocation}
                        onChange={(event) => setSelectedLocation(event.target.value)}
                      >
                        <option value="">Select during approval</option>
                        {locations.map((location) => (
                          <option key={location.id} value={location.id}>
                            {location.name}
                            {location.code ? ` · ${location.code}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        !selectedMaterial ||
                        !Number.isFinite(Number(materialQuantity)) ||
                        Number(materialQuantity) <= 0
                      }
                      onClick={() => void requestMaterial()}
                      className="self-end rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50"
                    >
                      Submit request
                    </button>
                  </div>
                )}
              </div>
            )}
          {can("tickets.close") &&
            can("communication_logs.create") &&
            selectedJob.ticketStatus === "CUSTOMER_CONFIRMATION" &&
            selectedJob.ticketId &&
            selectedJob.customerId && (
              <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
                <h3 className="font-medium sm:col-span-2">Record customer confirmation</h3>
                <label className="text-xs font-medium text-muted-foreground">
                  Customer outcome
                  <select
                    className={inputClass}
                    value={confirmationOutcome}
                    onChange={(event) =>
                      setConfirmationOutcome(event.target.value as typeof confirmationOutcome)
                    }
                  >
                    <option value="CONFIRMED">Confirmed resolution</option>
                    <option value="NOT_CONFIRMED">Not confirmed</option>
                    <option value="NO_RESPONSE">No response</option>
                  </select>
                </label>
                <label className="text-xs font-medium text-muted-foreground">
                  Call notes
                  <input
                    className={inputClass}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    maxLength={2000}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void recordCustomerOutcome()}
                  className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground sm:col-span-2"
                >
                  Save customer outcome
                </button>
              </div>
            )}
          {selectedJob.materialRequests.length > 0 && (
            <div>
              <h3 className="mb-2 font-medium">Linked inventory requests</h3>
              <ul className="space-y-1 text-sm">
                {selectedJob.materialRequests.map((request) => (
                  <li key={request.id}>
                    {request.businessId} · {request.quantity} × {request.item} · {request.status}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedJob.work && (
            <div>
              <h3 className="mb-2 font-medium">Recorded work</h3>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {selectedJob.work}
              </p>
            </div>
          )}
          <div>
            <h3 className="mb-2 font-medium">Work visits and audit history</h3>
            {selectedJob.visits.length === 0 && selectedJob.history.length === 0 ? (
              <p className="text-sm text-muted-foreground">No visits or changes recorded.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {selectedJob.visits.map((visit) => (
                  <li key={visit.id} className="rounded-md bg-muted/40 p-2">
                    {visit.startedAt ? new Date(visit.startedAt).toLocaleString() : "Visit"}
                    {visit.completedAt
                      ? ` – ${new Date(visit.completedAt).toLocaleString()}`
                      : " – in progress"}{" "}
                    · {visit.outcome ?? "Work visit"}
                    <div className="text-muted-foreground">{visit.notes}</div>
                  </li>
                ))}
                {selectedJob.history.map((event, index) => {
                  const entry = event as HistoryEntry;
                  return (
                    <li
                      key={`${entry.createdAt ?? "history"}-${index}`}
                      className="text-muted-foreground"
                    >
                      {entry.createdAt ?? ""} · {entry.event ?? "Change"} ·{" "}
                      {entry.actor ?? "Actor unavailable"} · {entry.reason ?? ""}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

const inputClass =
  "mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";
