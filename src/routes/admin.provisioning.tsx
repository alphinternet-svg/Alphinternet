import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, RefreshCw, ShieldCheck, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/admin/provisioning")({
  component: ProvisioningWorkspace,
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

const TASK_STATUSES = [
  "PENDING",
  "PROCESSING",
  "RETRY",
  "COMPLETED",
  "BLOCKED",
  "FAILED",
  "CANCELLED",
] as const;
type TabKey = "tasks" | "inconsistencies" | "actions";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "tasks", label: "Provisioning tasks" },
  { key: "inconsistencies", label: "Reconciliation" },
  { key: "actions", label: "Service actions" },
];

type ProvisioningTask = {
  id: string;
  business_id: string;
  customer_id: string;
  customer_service_id: string | null;
  action: string;
  status: string;
  idempotency_key: string | null;
  payload: Record<string, unknown> | null;
  error_message: string | null;
  result_message: string | null;
  retry_count: number;
  max_retries: number;
  next_retry_at: string | null;
  locked_until: string | null;
  completed_at: string | null;
  createdAt: string;
  updatedAt: string;
};

type ServiceInconsistency = {
  customerId: string;
  customerName: string;
  issue: string;
  details: Record<string, unknown>;
};

function unwrapData<T>(response: unknown): T {
  const payload = response as { data?: T };
  return payload.data as T;
}

function displayDate(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function newIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorMessage(error: unknown, action: "read" | "write"): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) {
      return action === "write"
        ? "You do not have permission to perform this provisioning action."
        : "You do not have permission to view provisioning data.";
    }
    return error.message;
  }
  return action === "write"
    ? "The provisioning action could not be completed."
    : "The provisioning backend is unavailable.";
}

function statusBadgeClass(status: string): string {
  const normalized = status.toUpperCase();
  if (["COMPLETED", "ACTIVE", "RECONCILED"].includes(normalized)) {
    return "bg-emerald-500/10 text-emerald-700";
  }
  if (["PENDING", "RETRY"].includes(normalized)) return "bg-blue-500/10 text-blue-700";
  if (normalized === "PROCESSING") return "bg-amber-500/10 text-amber-700";
  if (normalized === "BLOCKED") return "bg-orange-500/10 text-orange-700";
  if (["FAILED", "CANCELLED"].includes(normalized)) {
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

function ProvisioningWorkspace() {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const canRead = permissions.has("provisioning.read");
  const canManage = permissions.has("provisioning.manage");

  const [tab, setTab] = useState<TabKey>("tasks");
  const search = Route.useSearch();
  useEffect(() => {
    const requested = search.tab as TabKey | undefined;
    if (requested && TABS.some((entry) => entry.key === requested)) setTab(requested);
  }, [search.tab]);

  const [tasks, setTasks] = useState<ProvisioningTask[]>([]);
  const [issues, setIssues] = useState<ServiceInconsistency[]>([]);
  const [taskStatus, setTaskStatus] = useState("");
  const [taskCustomerId, setTaskCustomerId] = useState("");
  const [issueCustomerId, setIssueCustomerId] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const loadTasks = useCallback(async () => {
    const response = await backendApi.provisioning.listTasks<{ data?: ProvisioningTask[] }>({
      status: taskStatus || undefined,
      customerId: taskCustomerId.trim() || undefined,
      limit: 100,
    });
    setTasks(unwrapData<ProvisioningTask[]>(response) ?? []);
  }, [taskStatus, taskCustomerId]);

  const loadIssues = useCallback(async () => {
    const response = await backendApi.provisioning.listInconsistencies<{
      data?: ServiceInconsistency[];
      total?: number;
    }>({
      customerId: issueCustomerId.trim() || undefined,
    });
    setIssues(unwrapData<ServiceInconsistency[]>(response) ?? []);
  }, [issueCustomerId]);

  const load = useCallback(async () => {
    if (!canRead) {
      setLoadError("You do not have permission to view provisioning data.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      await Promise.all([loadTasks(), loadIssues()]);
    } catch (error) {
      setLoadError(errorMessage(error, "read"));
    } finally {
      setLoading(false);
    }
  }, [canRead, loadTasks, loadIssues]);

  useEffect(() => {
    void load();
  }, [load]);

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
      await load();
      return true;
    } catch (error) {
      setActionMessage({ kind: "err", text: errorMessage(error, "write") });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function retryTask(task: ProvisioningTask) {
    await runAction(
      () => backendApi.provisioning.retryTask(task.id),
      `Task ${task.business_id} is queued for the provisioning worker.`,
    );
  }

  if (!canRead) {
    return (
      <div
        role="alert"
        className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive sm:m-6"
      >
        You do not have permission to view the provisioning workspace.
      </div>
    );
  }

  const attentionCount = tasks.filter((task) =>
    ["FAILED", "BLOCKED"].includes(task.status.toUpperCase()),
  ).length;
  const completedCount = tasks.filter((task) => task.status === "COMPLETED").length;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="eyebrow">Service lifecycle</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Provisioning</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Provisioning tasks run through the backend worker. Retry requeues the existing task; it
            does not repeat local state changes or send RouterOS commands from the browser.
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

      <nav className="flex flex-wrap gap-2" aria-label="Provisioning sections">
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

      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard
          label="Tasks loaded"
          value={String(tasks.length)}
          hint="Current filter result"
          icon={<Workflow className="h-4 w-4 text-primary" />}
        />
        <MetricCard
          label="Completed"
          value={String(completedCount)}
          hint="In current task list"
          icon={<ShieldCheck className="h-4 w-4 text-primary" />}
        />
        <MetricCard
          label="Needs attention"
          value={String(attentionCount)}
          hint="Failed or blocked tasks"
          icon={<AlertTriangle className="h-4 w-4 text-primary" />}
        />
      </div>

      {loading ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Loading provisioning data…
        </div>
      ) : (
        <>
          {tab === "tasks" && (
            <TasksPanel
              tasks={tasks}
              status={taskStatus}
              customerId={taskCustomerId}
              canManage={canManage}
              busy={busy}
              onStatusChange={setTaskStatus}
              onCustomerIdChange={setTaskCustomerId}
              onApply={() =>
                void loadTasks().catch((error) => setLoadError(errorMessage(error, "read")))
              }
              onRetry={(task) => void retryTask(task)}
            />
          )}
          {tab === "inconsistencies" && (
            <InconsistenciesPanel
              issues={issues}
              customerId={issueCustomerId}
              canManage={canManage}
              busy={busy}
              onCustomerIdChange={setIssueCustomerId}
              onApply={() =>
                void loadIssues().catch((error) => setLoadError(errorMessage(error, "read")))
              }
              onReconcile={(customerId) =>
                void runAction(
                  () => backendApi.provisioning.reconcile(customerId),
                  `Customer ${customerId} reconciled.`,
                )
              }
            />
          )}
          {tab === "actions" && (
            <ActionsPanel
              canManage={canManage}
              busy={busy}
              onAction={(operation, successText) => runAction(operation, successText)}
            />
          )}
        </>
      )}
    </div>
  );
}

function TasksPanel({
  tasks,
  status,
  customerId,
  canManage,
  busy,
  onStatusChange,
  onCustomerIdChange,
  onApply,
  onRetry,
}: {
  tasks: ProvisioningTask[];
  status: string;
  customerId: string;
  canManage: boolean;
  busy: boolean;
  onStatusChange: (value: string) => void;
  onCustomerIdChange: (value: string) => void;
  onApply: () => void;
  onRetry: (task: ProvisioningTask) => void;
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Status">
          <select
            className={INPUT_CLASS}
            value={status}
            onChange={(event) => onStatusChange(event.target.value)}
          >
            <option value="">All statuses</option>
            {TASK_STATUSES.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Customer ID">
          <input
            className={INPUT_CLASS}
            value={customerId}
            onChange={(event) => onCustomerIdChange(event.target.value)}
            placeholder="Filter by customer uuid"
          />
        </Field>
        <div className="flex items-end">
          <button type="button" className={BUTTON_PRIMARY} onClick={onApply} disabled={busy}>
            Apply filters
          </button>
        </div>
      </div>

      {tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No provisioning tasks match these filters.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">Task</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Customer / service</th>
                <th className="px-3 py-2 font-medium">Error / retries</th>
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => {
                const retryable = ["FAILED", "BLOCKED"].includes(task.status.toUpperCase());
                return (
                  <tr key={task.id} className="border-b last:border-0 align-top">
                    <td className="px-3 py-3">
                      <div className="font-medium">{task.business_id}</div>
                      <div className="text-xs text-muted-foreground">
                        {task.idempotency_key
                          ? `Key: ${task.idempotency_key}`
                          : "No idempotency key"}
                      </div>
                    </td>
                    <td className="px-3 py-3">{task.action}</td>
                    <td className="px-3 py-3">
                      <StatusBadge status={task.status} />
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <div>{task.customer_id}</div>
                      <div className="text-muted-foreground">{task.customer_service_id ?? "—"}</div>
                    </td>
                    <td className="max-w-64 px-3 py-3 text-xs">
                      <div>{task.error_message ?? task.result_message ?? "—"}</div>
                      <div className="text-muted-foreground">
                        retries {task.retry_count}/{task.max_retries}
                      </div>
                      {task.next_retry_at && (
                        <div className="text-muted-foreground">
                          Next attempt: {displayDate(task.next_retry_at)}
                        </div>
                      )}
                      {task.locked_until && (
                        <div className="text-muted-foreground">
                          Lease ends: {displayDate(task.locked_until)}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-xs">{displayDate(task.createdAt)}</td>
                    <td className="px-3 py-3">
                      {canManage && retryable ? (
                        <button
                          type="button"
                          className={BUTTON_SECONDARY}
                          disabled={busy}
                          onClick={() => onRetry(task)}
                        >
                          Retry safely
                        </button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function InconsistenciesPanel({
  issues,
  customerId,
  canManage,
  busy,
  onCustomerIdChange,
  onApply,
  onReconcile,
}: {
  issues: ServiceInconsistency[];
  customerId: string;
  canManage: boolean;
  busy: boolean;
  onCustomerIdChange: (value: string) => void;
  onApply: () => void;
  onReconcile: (customerId: string) => void;
}) {
  const grouped = useMemo(() => {
    const map = new Map<string, ServiceInconsistency[]>();
    for (const issue of issues) {
      const list = map.get(issue.customerId) ?? [];
      list.push(issue);
      map.set(issue.customerId, list);
    }
    return [...map.entries()];
  }, [issues]);

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Customer ID (optional)">
          <input
            className={INPUT_CLASS}
            value={customerId}
            onChange={(event) => onCustomerIdChange(event.target.value)}
            placeholder="Limit scan to one customer"
          />
        </Field>
        <div className="flex items-end">
          <button type="button" className={BUTTON_PRIMARY} onClick={onApply} disabled={busy}>
            Scan inconsistencies
          </button>
        </div>
      </div>

      {issues.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No entitlement/service inconsistencies detected for the current scope.
        </p>
      ) : (
        <div className="space-y-3">
          {grouped.map(([id, customerIssues]) => (
            <div key={id} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium">{customerIssues[0]?.customerName ?? id}</div>
                  <div className="text-xs text-muted-foreground">{id}</div>
                </div>
                {canManage && (
                  <button
                    type="button"
                    className={BUTTON_SECONDARY}
                    disabled={busy}
                    onClick={() => onReconcile(id)}
                  >
                    Reconcile
                  </button>
                )}
              </div>
              <ul className="space-y-1 text-sm">
                {customerIssues.map((issue, index) => (
                  <li key={`${issue.issue}-${index}`} className="text-muted-foreground">
                    <span className="font-medium text-foreground">{issue.issue}</span>
                    {" · "}
                    {JSON.stringify(issue.details)}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ActionsPanel({
  canManage,
  busy,
  onAction,
}: {
  canManage: boolean;
  busy: boolean;
  onAction: (operation: () => Promise<unknown>, successText: string) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<"activate" | "suspend" | "reactivate" | "change-package">(
    "activate",
  );
  const [customerId, setCustomerId] = useState("");
  const [customerServiceId, setCustomerServiceId] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  const [username, setUsername] = useState("");
  const [radiusProfileId, setRadiusProfileId] = useState("");
  const [packageName, setPackageName] = useState("");
  const [speed, setSpeed] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  if (!canManage) {
    return (
      <section className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
        You can view provisioning state, but service mutations require{" "}
        <code>provisioning.manage</code>.
      </section>
    );
  }

  function submit() {
    const idempotencyKey = newIdempotencyKey(mode);
    if (mode === "activate") {
      if (!customerServiceId.trim()) {
        setFormError("Customer service ID is required to activate.");
        return;
      }
      setFormError(null);
      void onAction(
        () =>
          backendApi.provisioning.activate({
            customerServiceId: customerServiceId.trim(),
            subscriptionId: subscriptionId.trim() || null,
            username: username.trim() || null,
            radiusProfileId: radiusProfileId.trim() || null,
            idempotencyKey,
          }),
        "Service activation submitted.",
      );
      return;
    }

    if (mode === "suspend" || mode === "reactivate") {
      if (!customerId.trim()) {
        setFormError("Customer ID is required.");
        return;
      }
      setFormError(null);
      const payload = {
        customerId: customerId.trim(),
        customerServiceId: customerServiceId.trim() || null,
        reason: reason.trim() || undefined,
        idempotencyKey,
      };
      void onAction(
        () =>
          mode === "suspend"
            ? backendApi.provisioning.suspend(payload)
            : backendApi.provisioning.reactivate(payload),
        mode === "suspend" ? "Service suspension submitted." : "Service reactivation submitted.",
      );
      return;
    }

    if (!customerServiceId.trim() || !packageName.trim()) {
      setFormError("Customer service ID and package name are required.");
      return;
    }
    setFormError(null);
    void onAction(
      () =>
        backendApi.provisioning.changePackage({
          customerServiceId: customerServiceId.trim(),
          packageName: packageName.trim(),
          speed: speed.trim() || null,
          radiusProfileId: radiusProfileId.trim() || null,
          idempotencyKey,
        }),
      "Package change submitted.",
    );
  }

  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-4 flex flex-wrap gap-2">
        {(
          [
            ["activate", "Activate"],
            ["suspend", "Suspend"],
            ["reactivate", "Reactivate"],
            ["change-package", "Change package"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`${BUTTON_SECONDARY} ${mode === key ? "border-primary text-foreground" : ""}`}
            onClick={() => setMode(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(mode === "suspend" || mode === "reactivate") && (
          <Field label="Customer ID">
            <input
              className={INPUT_CLASS}
              value={customerId}
              onChange={(event) => setCustomerId(event.target.value)}
            />
          </Field>
        )}
        <Field label="Customer service ID">
          <input
            className={INPUT_CLASS}
            value={customerServiceId}
            onChange={(event) => setCustomerServiceId(event.target.value)}
          />
        </Field>
        {mode === "activate" && (
          <>
            <Field label="Subscription ID (optional)">
              <input
                className={INPUT_CLASS}
                value={subscriptionId}
                onChange={(event) => setSubscriptionId(event.target.value)}
              />
            </Field>
            <Field label="RADIUS username (must already be configured)">
              <input
                className={INPUT_CLASS}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
              <span className="mt-1 block text-xs text-muted-foreground">
                The account must have a password and an active profile configured in RADIUS.
              </span>
            </Field>
          </>
        )}
        {(mode === "activate" || mode === "change-package") && (
          <Field label="RADIUS profile ID (optional)">
            <input
              className={INPUT_CLASS}
              value={radiusProfileId}
              onChange={(event) => setRadiusProfileId(event.target.value)}
            />
          </Field>
        )}
        {mode === "change-package" && (
          <>
            <Field label="Package name">
              <input
                className={INPUT_CLASS}
                value={packageName}
                onChange={(event) => setPackageName(event.target.value)}
              />
            </Field>
            <Field label="Speed (optional)">
              <input
                className={INPUT_CLASS}
                value={speed}
                onChange={(event) => setSpeed(event.target.value)}
              />
            </Field>
          </>
        )}
        {(mode === "suspend" || mode === "reactivate") && (
          <Field label="Reason">
            <input
              className={INPUT_CLASS}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        )}
      </div>

      {formError && (
        <p className="mt-3 text-sm text-destructive" role="alert">
          {formError}
        </p>
      )}
      <button type="button" className={`${BUTTON_PRIMARY} mt-4`} disabled={busy} onClick={submit}>
        Submit {mode.replace("-", " ")}
      </button>
    </section>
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
