import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { backendApi } from "@/services/backend-api";

type Row = Record<string, unknown>;
type Department = Row & { canManage?: boolean };
type RosterDraft = {
  employeeId: string;
  workDate: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  notes: string;
  reason: string;
};

const emptyDraft: RosterDraft = {
  employeeId: "",
  workDate: "",
  shiftName: "Day",
  startTime: "09:00",
  endTime: "17:00",
  notes: "",
  reason: "",
};

function recordOf(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function rowsOf(value: unknown): Row[] {
  const rows = recordOf(value)["data"];
  if (!Array.isArray(rows)) throw new Error("The roster API returned an unexpected list response.");
  return rows.map(recordOf);
}

function dateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function thisWeek() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const dayOffset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - dayOffset);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return { from: dateString(start), to: dateString(end) };
}

function shiftWeek(value: string, amount: number) {
  const date = new Date(`${value}T00:00:00`);
  date.setDate(date.getDate() + amount * 7);
  return dateString(date);
}

function dateOf(value: unknown) {
  return typeof value === "string" ? value.slice(0, 10) : "—";
}

function personName(person: unknown) {
  const record = recordOf(person);
  return String(record["full_name"] ?? record["fullName"] ?? record["name"] ?? "Unknown employee");
}

function personId(person: unknown) {
  const record = recordOf(person);
  return String(record["id"] ?? record["employee_id"] ?? "");
}

function departmentName(department: Department) {
  return String(department["name"] ?? department["code"] ?? "Department");
}

function toDraft(entry?: Row, initialDate = ""): RosterDraft {
  const employee = recordOf(entry?.["employee"]);
  return entry
    ? {
        employeeId: String(employee["id"] ?? ""),
        workDate: dateOf(entry["work_date"]),
        shiftName: String(entry["shift_name"] ?? "Day"),
        startTime: String(entry["start_time"] ?? ""),
        endTime: String(entry["end_time"] ?? ""),
        notes: String(entry["notes"] ?? ""),
        reason: "",
      }
    : { ...emptyDraft, workDate: initialDate };
}

export function DepartmentRosterWorkspace() {
  const week = useMemo(() => thisWeek(), []);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [employees, setEmployees] = useState<Row[]>([]);
  const [entries, setEntries] = useState<Row[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [from, setFrom] = useState(week.from);
  const [to, setTo] = useState(week.to);
  const [draft, setDraft] = useState<RosterDraft>(() => toDraft(undefined, week.from));
  const [editing, setEditing] = useState<Row | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [loadingDepartments, setLoadingDepartments] = useState(true);
  const [loadingRoster, setLoadingRoster] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedDepartment = departments.find((department) => department["id"] === departmentId);
  const canManage = selectedDepartment?.canManage === true;

  const loadDepartments = useCallback(async () => {
    setLoadingDepartments(true);
    try {
      const loaded = rowsOf(await backendApi.employeeRosters.departments()) as Department[];
      setDepartments(loaded);
      setDepartmentId((current) =>
        current && loaded.some((department) => department["id"] === current)
          ? current
          : String(loaded.find((department) => department.canManage)?.["id"] ?? loaded[0]?.["id"] ?? ""),
      );
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load departments.");
    } finally {
      setLoadingDepartments(false);
    }
  }, []);

  const loadRoster = useCallback(async () => {
    if (!departmentId) {
      setEntries([]);
      setLoadingRoster(false);
      return;
    }
    setLoadingRoster(true);
    try {
      const params = { departmentId, from: from || undefined, to: to || undefined };
      setEntries(rowsOf(await backendApi.employeeRosters.list(params)));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load the department roster.");
    } finally {
      setLoadingRoster(false);
    }
  }, [departmentId, from, to]);

  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  useEffect(() => {
    let cancelled = false;
    if (!departmentId) {
      setEmployees([]);
      return;
    }
    void backendApi.employeeRosters
      .employees(departmentId)
      .then((result) => {
        if (!cancelled) setEmployees(rowsOf(result));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setEmployees([]);
          setError(cause instanceof Error ? cause.message : "Unable to load department employees.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [departmentId]);

  function startNewEntry() {
    setEditing(null);
    setDraft(toDraft(undefined, from));
    setFormOpen(true);
    setNotice(null);
  }

  function editEntry(entry: Row) {
    setEditing(entry);
    setDraft(toDraft(entry));
    setFormOpen(true);
    setNotice(null);
  }

  function cancelForm() {
    setEditing(null);
    setDraft(toDraft(undefined, from));
    setFormOpen(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!departmentId || !canManage) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        employeeId: draft.employeeId,
        workDate: draft.workDate,
        shiftName: draft.shiftName.trim(),
        startTime: draft.startTime || null,
        endTime: draft.endTime || null,
        notes: draft.notes.trim() || null,
        reason: draft.reason.trim() || null,
      };
      if (editing) {
        const originalEmployeeId = personId(editing["employee"]);
        if (draft.employeeId === originalEmployeeId) delete payload["employeeId"];
        await backendApi.employeeRosters.update(String(editing["id"]), payload);
        setNotice("Roster entry updated and audited.");
      } else {
        await backendApi.employeeRosters.create({ ...payload, departmentId });
        setNotice("Roster entry created and audited.");
      }
      cancelForm();
      await loadRoster();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the roster entry.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteEntry(entry: Row) {
    if (
      !canManage ||
      !window.confirm(`Remove ${personName(entry["employee"])} from this roster date?`)
    )
      return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await backendApi.employeeRosters.delete(
        String(entry["id"]),
        "Removed by the department manager.",
      );
      if (editing?.["id"] === entry["id"]) cancelForm();
      setNotice("Roster entry removed and audited.");
      await loadRoster();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to remove the roster entry.");
    } finally {
      setSaving(false);
    }
  }

  const employeeOptions = useMemo(() => {
    if (!editing) return employees;
    const current = recordOf(editing["employee"]);
    if (!current["id"] || employees.some((employee) => employee["id"] === current["id"])) return employees;
    return [current, ...employees];
  }, [editing, employees]);

  return (
    <div className="mx-auto max-w-[1500px] space-y-6 p-4 sm:p-6 xl:p-8">
      <header>
        <p className="eyebrow">Employee scheduling</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Department rosters</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Every signed-in employee can view the roster across departments. Only the manager assigned
          to a department can add, change, or remove its shifts.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-primary/30 p-4 text-sm">
          {notice}
        </div>
      )}

      <section className="surface-card grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">
          Department
          <select
            value={departmentId}
            onChange={(event) => {
              setDepartmentId(event.target.value);
              setEditing(null);
              setFormOpen(false);
              setDraft(toDraft(undefined, from));
            }}
            disabled={loadingDepartments}
            className="mt-1 h-10 w-full rounded-md border bg-background px-3"
          >
            <option value="">Choose a department</option>
            {departments.map((department) => (
              <option key={String(department["id"])} value={String(department["id"])}>
                {departmentName(department)}
                {department.canManage ? " · Manager" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          From
          <input
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="mt-1 h-10 w-full rounded-md border bg-background px-3"
          />
        </label>
        <label className="text-sm">
          Through
          <input
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="mt-1 h-10 w-full rounded-md border bg-background px-3"
          />
        </label>
        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={() => {
              setFrom(shiftWeek(from, -1));
              setTo(shiftWeek(to, -1));
            }}
            className="h-10 flex-1 rounded-md border px-3 text-sm"
          >
            Previous week
          </button>
          <button
            type="button"
            onClick={() => {
              setFrom(shiftWeek(from, 1));
              setTo(shiftWeek(to, 1));
            }}
            className="h-10 flex-1 rounded-md border px-3 text-sm"
          >
            Next week
          </button>
        </div>
      </section>

      {selectedDepartment && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground">
            {canManage
              ? "You are the assigned department manager and can edit this roster."
              : "Read only · roster changes are reserved for this department’s assigned manager."}
          </p>
          {canManage && !formOpen && (
            <button
              type="button"
              onClick={startNewEntry}
              className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground"
            >
              Add roster entry
            </button>
          )}
        </div>
      )}

      {canManage && formOpen && selectedDepartment && (
        <form onSubmit={(event) => void submit(event)} className="surface-card space-y-4 p-5">
          <div>
            <h2 className="font-semibold">{editing ? "Edit roster entry" : "Add a shift"}</h2>
            <p className="text-sm text-muted-foreground">
              One shift assignment per employee per day. Leave the times blank for an off day or
              on-call entry.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-sm">
              Employee
              <select
                required
                value={draft.employeeId}
                onChange={(event) => setDraft({ ...draft, employeeId: event.target.value })}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              >
                <option value="">Choose an employee</option>
                {employeeOptions.map((employee) => (
                  <option key={String(employee["id"])} value={String(employee["id"])}>
                    {personName(employee)} ·{" "}
                    {String(employee["business_id"] ?? employee["businessId"] ?? "")}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Work date
              <input
                required
                type="date"
                value={draft.workDate}
                onChange={(event) => setDraft({ ...draft, workDate: event.target.value })}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            <label className="text-sm">
              Shift
              <input
                required
                maxLength={80}
                value={draft.shiftName}
                onChange={(event) => setDraft({ ...draft, shiftName: event.target.value })}
                placeholder="Day, Evening, Night, Off"
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            <label className="text-sm">
              Start time
              <input
                type="time"
                value={draft.startTime}
                onChange={(event) => setDraft({ ...draft, startTime: event.target.value })}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            <label className="text-sm">
              End time
              <input
                type="time"
                value={draft.endTime}
                onChange={(event) => setDraft({ ...draft, endTime: event.target.value })}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              Notes
              <textarea
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                maxLength={2000}
                rows={2}
                className="mt-1 w-full rounded-md border bg-background p-3"
              />
            </label>
            <label className="text-sm">
              Change reason
              <textarea
                value={draft.reason}
                onChange={(event) => setDraft({ ...draft, reason: event.target.value })}
                maxLength={2000}
                rows={2}
                className="mt-1 w-full rounded-md border bg-background p-3"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              disabled={saving || !employees.length}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {saving ? "Saving…" : editing ? "Save changes" : "Add to roster"}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={cancelForm}
              className="rounded-md border px-4 py-2 text-sm"
            >
              Cancel
            </button>
          </div>
          {!employees.length && (
            <p className="text-xs text-muted-foreground">
              This department has no active employees available to schedule.
            </p>
          )}
        </form>
      )}

      <section className="surface-card overflow-x-auto">
        {loadingDepartments || loadingRoster ? (
          <p role="status" className="p-6 text-sm text-muted-foreground">
            Loading department roster…
          </p>
        ) : !departmentId ? (
          <p className="p-6 text-sm text-muted-foreground">No active departments are available.</p>
        ) : entries.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">
            No shifts are scheduled for this department and date range.
          </p>
        ) : (
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-secondary/45 text-xs uppercase text-muted-foreground">
              <tr>
                {["Date", "Employee", "Shift", "Time", "Notes", ""].map((label, index) => (
                  <th key={`${label}-${index}`} className="px-4 py-3">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {entries.map((entry) => (
                <tr key={String(entry["id"])} className="hover:bg-secondary/25">
                  <td className="whitespace-nowrap px-4 py-3">{dateOf(entry["work_date"])}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{personName(entry["employee"])}</div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {String(recordOf(entry["employee"])["business_id"] ?? "")}
                    </div>
                  </td>
                  <td className="px-4 py-3">{String(entry["shift_name"] ?? "—")}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {entry["start_time"] && entry["end_time"]
                      ? `${entry["start_time"]}–${entry["end_time"]}`
                      : "—"}
                  </td>
                  <td className="max-w-72 truncate px-4 py-3">{String(entry["notes"] ?? "—")}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {canManage && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => editEntry(entry)}
                          className="rounded-md border px-3 py-1.5 text-xs"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void deleteEntry(entry)}
                          className="rounded-md border border-destructive/40 px-3 py-1.5 text-xs text-destructive"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
