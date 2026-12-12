import { useCallback, useEffect, useMemo, useState } from "react";
import { useAdminMock } from "@/contexts/AdminMockContext";
import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type JsonRecord = Record<string, unknown>;
export type BackendModule =
  | "customers"
  | "leads"
  | "tickets"
  | "employees"
  | "communication-logs"
  | "billing"
  | "departments"
  | "teams"
  | "designations"
  | "levels"
  | "roles"
  | "permissions";

const moduleLabels: Record<BackendModule, string> = {
  customers: "Customers",
  leads: "Leads",
  tickets: "Tickets",
  employees: "Employees",
  "communication-logs": "Communication logs",
  billing: "Billing",
  departments: "Departments",
  teams: "Teams",
  designations: "Designations",
  levels: "Employee levels",
  roles: "Roles & access",
  permissions: "Permission matrix",
};

const moduleNouns: Record<BackendModule, string> = {
  customers: "Customer",
  leads: "Lead",
  tickets: "Ticket",
  employees: "Employee",
  "communication-logs": "Communication log",
  billing: "Billing",
  departments: "Department",
  teams: "Team",
  designations: "Designation",
  levels: "Employee level",
  roles: "Role",
  permissions: "Permission",
};

function objectFrom(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function responseData(value: unknown): unknown {
  return objectFrom(value)["data"];
}

function responseRows(value: unknown): JsonRecord[] {
  const data = responseData(value);
  if (!Array.isArray(data)) {
    throw new Error("The backend returned an unexpected list response.");
  }
  return data.map(objectFrom);
}

function responseTotal(value: unknown, fallback: number): number {
  const total = objectFrom(value)["total"];
  return typeof total === "number" && Number.isFinite(total) ? total : fallback;
}

function responseRecord(value: unknown): JsonRecord {
  const data = responseData(value);
  const record = objectFrom(data);
  if (!Object.keys(record).length) {
    throw new Error("The backend returned an unexpected record response.");
  }
  return record;
}

function recordId(record: JsonRecord): string {
  return String(record["businessId"] ?? record["id"] ?? "");
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function defaultPayload(module: BackendModule): string {
  const payloads: Record<BackendModule, JsonRecord> = {
    customers: {
      businessId: "",
      customerType: "HOME",
      fullName: "",
      email: "",
      mobile: "",
      packageName: "",
      area: "",
    },
    leads: {
      name: "",
      mobile: "",
      source: "Website",
      customerType: "HOME",
      area: "",
      notes: "",
    },
    tickets: {
      customerId: "",
      category: "GENERAL",
      issueType: "OTHER",
      issue: "",
      priority: "MEDIUM",
    },
    employees: {
      businessId: "",
      fullName: "",
      status: "NEW",
      roleIds: [],
    },
    "communication-logs": {
      type: "PHONE",
      direction: "OUTBOUND",
      result: "RECORDED",
      note: "",
    },
    billing: {
      customerId: "",
      packageName: "",
      billingCycle: "MONTHLY",
      amount: 0,
      dueDate: "",
      status: "DUE",
    },
    departments: { name: "", code: "", description: "", active: true },
    teams: {
      name: "",
      code: "",
      departmentId: "",
      managerId: "",
      description: "",
      active: true,
    },
    designations: {
      name: "",
      code: "",
      departmentId: "",
      levelId: "",
      description: "",
      active: true,
    },
    levels: { name: "", code: "", rank: 0, description: "", active: true },
    roles: { name: "", code: "", scope: "", description: "", active: true },
    permissions: { name: "", module: "", action: "", description: "", active: true },
  };
  return JSON.stringify(payloads[module], null, 2);
}

function updatePayloadFor(module: BackendModule, record: JsonRecord): string {
  const fields: Partial<Record<BackendModule, Array<[string, string[]]>>> = {
    customers: [
      ["customerType", ["customerType"]],
      ["fullName", ["fullName"]],
      ["email", ["email"]],
      ["mobile", ["mobile"]],
      ["status", ["status"]],
      ["packageName", ["packageName"]],
      ["area", ["area"]],
    ],
    leads: [
      ["name", ["name"]],
      ["mobile", ["mobile"]],
      ["email", ["email"]],
      ["source", ["source"]],
      ["customerType", ["customerType"]],
      ["area", ["area"]],
      ["notes", ["notes"]],
      ["followUpAt", ["followUpAt"]],
    ],
    tickets: [
      ["category", ["category"]],
      ["issueType", ["issueType"]],
      ["title", ["title"]],
      ["issue", ["issue"]],
      ["priority", ["priority"]],
      ["area", ["area"]],
      ["diagnosis", ["diagnosis"]],
      ["sla", ["sla"]],
    ],
    employees: [
      ["fullName", ["fullName", "full_name"]],
      ["email", ["email"]],
      ["mobile", ["mobile"]],
      ["departmentId", ["departmentId", "department_id"]],
      ["teamId", ["teamId", "team_id"]],
      ["designationId", ["designationId", "designation_id"]],
      ["levelId", ["levelId", "level_id"]],
      ["status", ["status"]],
      ["joinedAt", ["joinedAt", "joined_at"]],
      ["photoUrl", ["photoUrl", "photo_url"]],
      ["externalAccessAllowed", ["externalAccessAllowed", "external_access_allowed"]],
      ["vpnRequired", ["vpnRequired", "vpn_required"]],
    ],
    departments: [
      ["name", ["name"]],
      ["code", ["code"]],
      ["description", ["description"]],
      ["active", ["active"]],
      ["managerId", ["managerId", "manager_id"]],
    ],
    teams: [
      ["name", ["name"]],
      ["code", ["code"]],
      ["description", ["description"]],
      ["active", ["active"]],
      ["departmentId", ["departmentId", "department_id"]],
      ["managerId", ["managerId", "manager_id"]],
    ],
    designations: [
      ["name", ["name"]],
      ["code", ["code"]],
      ["description", ["description"]],
      ["active", ["active"]],
      ["departmentId", ["departmentId", "department_id"]],
      ["levelId", ["levelId", "level_id"]],
    ],
    levels: [
      ["name", ["name"]],
      ["code", ["code"]],
      ["description", ["description"]],
      ["active", ["active"]],
      ["rank", ["rank"]],
      ["level", ["level"]],
    ],
    roles: [
      ["name", ["name"]],
      ["code", ["code"]],
      ["scope", ["scope"]],
      ["description", ["description"]],
      ["active", ["active"]],
    ],
    permissions: [
      ["name", ["name"]],
      ["module", ["module"]],
      ["action", ["action"]],
      ["description", ["description"]],
      ["active", ["active"]],
    ],
  };
  const payload: JsonRecord = {};
  for (const [key, aliases] of fields[module] ?? []) {
    const matched = aliases.find((alias) => Object.hasOwn(record, alias));
    if (matched) payload[key] = record[matched];
  }
  return JSON.stringify(payload, null, 2);
}

function listRequest(
  module: BackendModule,
  params: Record<string, string | number | boolean | undefined | null>,
): Promise<unknown> {
  if (module === "customers") return backendApi.customers.list(params);
  if (module === "leads") return backendApi.leads.list(params);
  if (module === "tickets") return backendApi.tickets.list(params);
  if (module === "employees") return backendApi.employees.list(params);
  if (module === "communication-logs") return backendApi.communicationLogs.list(params);
  if (module === "billing") return backendApi.billing.invoices(params);
  if (module === "roles") return backendApi.employees.roles();
  if (module === "permissions") return backendApi.employees.permissions();
  return backendApi.employees.organization(module, params);
}

async function detailRequest(module: BackendModule, id: string): Promise<unknown> {
  if (module === "customers") return backendApi.customers.get(id);
  if (module === "leads") return backendApi.leads.get(id);
  if (module === "tickets") return backendApi.tickets.get(id);
  if (module === "employees") return backendApi.employees.get(id);
  if (module === "communication-logs") return backendApi.communicationLogs.get(id);
  if (module === "billing") return backendApi.billing.getInvoice(id);
  if (module === "roles") return backendApi.employees.role(id);
  const records =
    module === "permissions"
      ? await backendApi.employees.permissions()
      : await backendApi.employees.organization(module);
  const record = responseRows(records).find(
    (entry) => recordId(entry) === id || entry["id"] === id,
  );
  return record ? { data: record } : { data: null };
}

function createRequest(module: BackendModule, payload: JsonRecord): Promise<unknown> {
  if (module === "customers") return backendApi.customers.create(payload);
  if (module === "leads") return backendApi.leads.create(payload);
  if (module === "tickets") return backendApi.tickets.create(payload);
  if (module === "employees") return backendApi.employees.create(payload);
  if (module === "communication-logs") return backendApi.communicationLogs.create(payload);
  if (module === "billing") return backendApi.billing.createInvoice(payload);
  if (module === "roles") return backendApi.employees.saveRole(payload);
  if (module === "permissions") return backendApi.employees.savePermission(payload);
  return backendApi.employees.saveOrganization(module, payload);
}

function updateRequest(module: BackendModule, id: string, payload: JsonRecord): Promise<unknown> {
  if (module === "customers") return backendApi.customers.update(id, payload);
  if (module === "leads") return backendApi.leads.update(id, payload);
  if (module === "tickets") return backendApi.tickets.update(id, payload);
  if (module === "employees") return backendApi.employees.update(id, payload);
  if (module === "billing") return backendApi.billing.updateInvoice(id, payload);
  if (module === "roles") return backendApi.employees.saveRole(payload, id);
  if (module === "permissions") return backendApi.employees.savePermission(payload, id);
  if (
    module === "departments" ||
    module === "teams" ||
    module === "designations" ||
    module === "levels"
  ) {
    return backendApi.employees.saveOrganization(module, payload, id);
  }
  throw new Error("Communication logs cannot be edited through the backend API.");
}

function resourcePermission(module: BackendModule, operation: "read" | "create" | "update") {
  if (module === "communication-logs") {
    return operation === "read" ? "communication_logs.read" : "communication_logs.create";
  }
  if (
    module === "departments" ||
    module === "teams" ||
    module === "designations" ||
    module === "levels"
  ) {
    return operation === "read" ? "employees.read" : "employees.org.manage";
  }
  if (module === "roles") {
    return operation === "read" ? "roles.read" : "roles.update";
  }
  if (module === "permissions") {
    return operation === "read" ? "permissions.read" : "permissions.manage";
  }
  return `${module}.${operation}`;
}

function requiresGlobalRbac(module: BackendModule) {
  return (
    module === "departments" ||
    module === "teams" ||
    module === "designations" ||
    module === "levels" ||
    module === "roles" ||
    module === "permissions"
  );
}

function actionPermissions(module: BackendModule): Record<string, string> {
  if (module === "customers") return { deactivate: "customers.delete" };
  if (module === "leads")
    return {
      status: "leads.update",
      assign: "leads.assign",
      convert: "leads.update",
    };
  if (module === "tickets")
    return {
      status: "tickets.update",
      assign: "tickets.assign",
      escalate: "tickets.escalate",
      remark: "tickets.update",
      "field-job": "field_jobs.create",
      "material-request": "inventory.create",
      confirmation: "tickets.close",
      "link-child": "tickets.update",
      "unlink-child": "tickets.update",
    };
  if (module === "employees")
    return {
      deactivate: "employees.deactivate",
      activate: "employees.activate",
      terminate: "employees.terminate",
      promote: "employees.promote",
      transfer: "employees.transfer",
      "assign-roles": "roles.assign",
      "replace-roles": "roles.assign",
      "remove-role": "roles.assign",
      "grant-permissions": "permissions.manage",
      "remove-permission": "permissions.manage",
    };
  if (module === "roles")
    return {
      "grant-permissions": "permissions.manage",
      "remove-permissions": "permissions.manage",
    };
  return {};
}

function TicketSlaPoliciesPanel({ canManage }: { canManage: boolean }) {
  const [policies, setPolicies] = useState<JsonRecord[]>([]);
  const [teams, setTeams] = useState<JsonRecord[]>([]);
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("MEDIUM");
  const [responseTime, setResponseTime] = useState("30m");
  const [resolutionTime, setResolutionTime] = useState("4h");
  const [escalationSteps, setEscalationSteps] = useState([{ afterMinutes: "0", teamId: "" }]);
  const [editingPolicyId, setEditingPolicyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [policyResponse, teamResponse] = await Promise.all([
        backendApi.tickets.slaPolicies(),
        backendApi.tickets.slaTeams(),
      ]);
      setPolicies(responseRows(policyResponse));
      setTeams(responseRows(teamResponse));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load ticket SLA policies.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      const payload = {
        name: name.trim(),
        priority,
        responseTime: responseTime.trim(),
        resolutionTime: resolutionTime.trim(),
        escalationSteps: escalationSteps
          .filter((step) => step.teamId)
          .map((step) => ({ afterMinutes: Number(step.afterMinutes), teamId: step.teamId })),
      };
      if (editingPolicyId) {
        await backendApi.tickets.updateSlaPolicy(editingPolicyId, payload);
      } else {
        await backendApi.tickets.createSlaPolicy({ ...payload, active: true });
      }
      setName("");
      setPriority("MEDIUM");
      setResponseTime("30m");
      setResolutionTime("4h");
      setEscalationSteps([{ afterMinutes: "0", teamId: "" }]);
      setEditingPolicyId(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the SLA policy.");
    }
  }

  async function toggleActive(policy: JsonRecord) {
    const id = String(policy["id"] ?? "");
    if (!id) return;
    setError(null);
    try {
      await backendApi.tickets.updateSlaPolicy(id, { active: !policy["active"] });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the SLA policy.");
    }
  }

  function editPolicy(policy: JsonRecord) {
    const id = String(policy["id"] ?? "");
    if (!id) return;
    setEditingPolicyId(id);
    setName(String(policy["name"] ?? ""));
    setPriority(String(policy["priority"] ?? "MEDIUM"));
    setResponseTime(String(policy["response_time"] ?? "30m"));
    setResolutionTime(String(policy["resolution_time"] ?? "4h"));
    const steps = Array.isArray(policy["escalation_steps"])
      ? (policy["escalation_steps"] as JsonRecord[])
      : [];
    setEscalationSteps(
      steps.length > 0
        ? steps.map((step) => ({
            afterMinutes: String(step["after_minutes"] ?? 0),
            teamId: String(step["team_id"] ?? ""),
          }))
        : [
            {
              afterMinutes: "0",
              teamId: String(policy["escalation_team_id"] ?? ""),
            },
          ],
    );
    setError(null);
  }

  function cancelEdit() {
    setEditingPolicyId(null);
    setName("");
    setPriority("MEDIUM");
    setResponseTime("30m");
    setResolutionTime("4h");
    setEscalationSteps([{ afterMinutes: "0", teamId: "" }]);
  }

  return (
    <section className="surface-card space-y-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Ticket SLA policies</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Targets accept minutes or hours, such as 30m or 2h. Escalation tiers start after the
            first SLA breach.
          </p>
        </div>
        <button
          type="button"
          className="rounded-md border px-3 py-2 text-sm"
          onClick={() => void load()}
        >
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {canManage && (
        <form
          onSubmit={(event) => void submit(event)}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <input
            required
            aria-label="SLA policy name"
            placeholder="Policy name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-10 rounded-md border bg-background px-3 text-sm"
          />
          <select
            aria-label="SLA priority"
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
            className="h-10 rounded-md border bg-background px-3 text-sm"
          >
            {["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <input
            required
            aria-label="Response target"
            value={responseTime}
            onChange={(event) => setResponseTime(event.target.value)}
            className="h-10 rounded-md border bg-background px-3 text-sm"
          />
          <input
            required
            aria-label="Resolution target"
            value={resolutionTime}
            onChange={(event) => setResolutionTime(event.target.value)}
            className="h-10 rounded-md border bg-background px-3 text-sm"
          />
          <div className="space-y-2 sm:col-span-2 lg:col-span-4">
            <p className="text-sm font-medium">
              {editingPolicyId
                ? "Edit SLA policy and escalation tiers"
                : "Automatic escalation tiers"}
            </p>
            {escalationSteps.map((step, index) => (
              <div key={index} className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]">
                <select
                  aria-label={`Escalation tier ${index + 1} team`}
                  value={step.teamId}
                  onChange={(event) =>
                    setEscalationSteps((current) =>
                      current.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, teamId: event.target.value } : item,
                      ),
                    )
                  }
                  className="h-10 rounded-md border bg-background px-3 text-sm"
                >
                  <option value="">No team for this tier</option>
                  {teams.map((team) => (
                    <option key={String(team["id"])} value={String(team["id"])}>
                      {String(team["name"] ?? team["id"])}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Escalation tier ${index + 1} delay in minutes`}
                  type="number"
                  min={index === 0 ? 0 : 1}
                  step={1}
                  value={step.afterMinutes}
                  onChange={(event) =>
                    setEscalationSteps((current) =>
                      current.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, afterMinutes: event.target.value } : item,
                      ),
                    )
                  }
                  className="h-10 rounded-md border bg-background px-3 text-sm"
                />
                <button
                  type="button"
                  className="rounded-md border px-3 py-2 text-sm"
                  onClick={() =>
                    setEscalationSteps((current) =>
                      current.filter((_, itemIndex) => itemIndex !== index),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="rounded-md border px-3 py-2 text-sm"
              onClick={() =>
                setEscalationSteps((current) =>
                  current.length >= 10
                    ? current
                    : [
                        ...current,
                        {
                          afterMinutes: String(
                            current.length
                              ? Number(current[current.length - 1]?.afterMinutes ?? "0") + 15
                              : 0,
                          ),
                          teamId: "",
                        },
                      ],
                )
              }
              disabled={escalationSteps.length >= 10}
            >
              Add escalation tier
            </button>
          </div>
          <div className="flex items-center gap-2 lg:col-start-6">
            <button className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
              {editingPolicyId ? "Update policy" : "Add policy"}
            </button>
            {editingPolicyId && (
              <button
                type="button"
                className="h-10 rounded-md border px-3 text-sm"
                onClick={cancelEdit}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading SLA policies…
        </p>
      ) : policies.length === 0 ? (
        <p className="text-sm text-muted-foreground">No SLA policies configured.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Priority</th>
                <th className="py-2 pr-3">Policy</th>
                <th className="py-2 pr-3">Response</th>
                <th className="py-2 pr-3">Resolution</th>
                <th className="py-2 pr-3">Escalation path</th>
                <th className="py-2 pr-3">State</th>
                {canManage && <th className="py-2">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y">
              {policies.map((policy) => {
                const team = objectFrom(policy["escalation_team"]);
                const steps = Array.isArray(policy["escalation_steps"])
                  ? (policy["escalation_steps"] as JsonRecord[])
                  : [];
                return (
                  <tr key={String(policy["id"])}>
                    <td className="py-2 pr-3">{formatValue(policy["priority"])}</td>
                    <td className="py-2 pr-3">{formatValue(policy["name"])}</td>
                    <td className="py-2 pr-3">{formatValue(policy["response_time"])}</td>
                    <td className="py-2 pr-3">{formatValue(policy["resolution_time"])}</td>
                    <td className="py-2 pr-3">
                      {steps.length > 0
                        ? steps
                            .map((step) => {
                              const stepTeam = objectFrom(step["team"]);
                              return `${formatValue(step["after_minutes"])}m → ${formatValue(stepTeam["name"])}`;
                            })
                            .join(" · ")
                        : formatValue(team["name"])}
                    </td>
                    <td className="py-2 pr-3">{policy["active"] ? "Active" : "Inactive"}</td>
                    {canManage && (
                      <td className="py-2">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className="rounded-md border px-2 py-1 text-xs"
                            onClick={() => editPolicy(policy)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="rounded-md border px-2 py-1 text-xs"
                            onClick={() => void toggleActive(policy)}
                          >
                            {policy["active"] ? "Deactivate" : "Activate"}
                          </button>
                        </div>
                      </td>
                    )}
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

export function AdminBackendWorkspace({
  path,
  module,
  id,
  initialSearch = "",
}: {
  path: string;
  module: BackendModule;
  id?: string;
  initialSearch?: string;
}) {
  const { search, setSearch } = useAdminMock();
  const employee = useEmployeeSession();
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<JsonRecord[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [record, setRecord] = useState<JsonRecord | null>(null);
  const [effectivePermissions, setEffectivePermissions] = useState<JsonRecord[]>([]);
  const [communications, setCommunications] = useState<JsonRecord[]>([]);
  const [createPayload, setCreatePayload] = useState(() => defaultPayload(module));
  const [updatePayload, setUpdatePayload] = useState("{}");
  const [actionPayload, setActionPayload] = useState("{}");
  const [action, setAction] = useState("status");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (initialSearch) setSearch(initialSearch);
  }, [initialSearch, setSearch]);

  const label = moduleLabels[module];
  const permittedActions = useMemo(
    () =>
      Object.entries(actionPermissions(module))
        .filter(([name, permission]) => {
          const permitted =
            module === "tickets" && name === "status"
              ? employee.permissions.includes("tickets.update") ||
                employee.permissions.includes("tickets.close")
              : employee.permissions.includes(permission);
          return permitted && (module !== "roles" || employee.permissions.includes("rbac.manage"));
        })
        .map(([name]) => name)
        .concat(
          module === "tickets" &&
            employee.permissions.includes("tickets.close") &&
            !employee.permissions.includes("tickets.update")
            ? ["status"]
            : [],
        ),
    [employee.permissions, module],
  );
  const hasGlobalRbac = !requiresGlobalRbac(module) || employee.permissions.includes("rbac.manage");
  const canCreate =
    employee.permissions.includes(resourcePermission(module, "create")) && hasGlobalRbac;
  const canUpdate =
    employee.permissions.includes(resourcePermission(module, "update")) && hasGlobalRbac;
  function showError(cause: unknown, fallback: string) {
    setError(cause instanceof Error ? cause.message : fallback);
    setErrorStatus(cause instanceof BackendApiError ? cause.status : null);
  }
  const params = useMemo(
    () => ({
      search: search.trim() || undefined,
      page,
      limit: 100,
      ...Object.fromEntries(
        Object.entries(filters).map(([key, value]) => [key, value.trim() || undefined]),
      ),
    }),
    [filters, page, search],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (id) {
        const result = await detailRequest(module, id);
        const loaded = responseRecord(result);
        setRecord(loaded);
        setUpdatePayload(updatePayloadFor(module, loaded));
        if (module === "employees") {
          const permissions = await backendApi.employees.effectivePermissions(id);
          setEffectivePermissions(responseRows(permissions));
        } else {
          setEffectivePermissions([]);
        }
        if (module === "customers" || module === "leads") {
          const relationshipId = String(loaded["id"] ?? id);
          const history =
            module === "customers"
              ? await backendApi.communicationLogs.list({ customerId: relationshipId, limit: 100 })
              : await backendApi.communicationLogs.list({ leadId: relationshipId, limit: 100 });
          setCommunications(responseRows(history));
        } else {
          setCommunications([]);
        }
      } else {
        const result = await listRequest(module, params);
        const allRows = responseRows(result);
        const localFiltering =
          module === "departments" ||
          module === "teams" ||
          module === "designations" ||
          module === "levels" ||
          module === "roles" ||
          module === "permissions";
        const filteredRows = localFiltering
          ? allRows.filter((row) => {
              const query = search.trim().toLowerCase();
              if (query && !JSON.stringify(row).toLowerCase().includes(query)) return false;
              return Object.entries(filters).every(([key, value]) => {
                const expected = value.trim().toLowerCase();
                return !expected || String(row[key] ?? "").toLowerCase() === expected;
              });
            })
          : allRows;
        const loadedRows = localFiltering
          ? filteredRows.slice((page - 1) * 100, page * 100)
          : filteredRows;
        setRows(loadedRows);
        setTotal(localFiltering ? filteredRows.length : responseTotal(result, loadedRows.length));
        setRecord(null);
        setEffectivePermissions([]);
        setCommunications([]);
      }
    } catch (cause) {
      showError(cause, "Unable to load backend records.");
    } finally {
      setLoading(false);
    }
  }, [filters, id, module, page, params, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [filters, search, module]);

  useEffect(() => {
    if (permittedActions.length > 0 && !permittedActions.includes(action)) {
      setAction(permittedActions[0]!);
    }
  }, [action, permittedActions]);

  async function submitCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const payload: unknown = JSON.parse(createPayload);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("The request body must be a JSON object.");
      }
      const result = await createRequest(module, payload as JsonRecord);
      const created = responseRecord(result);
      setNotice(`Created ${recordId(created) || moduleNouns[module]} in the backend.`);
      setCreatePayload(defaultPayload(module));
      await load();
    } catch (cause) {
      showError(cause, "Unable to create the record.");
    }
  }

  async function submitUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setError(null);
    setNotice(null);
    try {
      const payload: unknown = JSON.parse(updatePayload);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("The request body must be a JSON object.");
      }
      await updateRequest(module, id, payload as JsonRecord);
      setNotice("Changes saved to the backend.");
      await load();
    } catch (cause) {
      showError(cause, "Unable to update the record.");
    }
  }

  async function runAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setError(null);
    setNotice(null);
    try {
      const payload: unknown = JSON.parse(actionPayload);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("The request body must be a JSON object.");
      }
      const body = payload as JsonRecord;
      if (module === "leads") {
        if (action === "assign") await backendApi.leads.assign(id, body);
        else if (action === "convert") await backendApi.leads.convert(id);
        else await backendApi.leads.updateStatus(id, body);
      } else if (module === "tickets") {
        if (action === "assign") await backendApi.tickets.assign(id, body);
        else if (action === "escalate") await backendApi.tickets.escalate(id, body);
        else if (action === "remark") await backendApi.tickets.addRemark(id, body);
        else if (action === "field-job") await backendApi.tickets.createFieldJob(id, body);
        else if (action === "material-request")
          await backendApi.tickets.createMaterialRequest(id, body);
        else if (action === "confirmation") await backendApi.tickets.confirm(id, body);
        else if (action === "link-child" || action === "unlink-child") {
          const childTicketId = String(body["childTicketId"] ?? "").trim();
          if (!childTicketId) throw new Error("Provide childTicketId in the action JSON.");
          if (action === "link-child") await backendApi.tickets.linkChild(id, childTicketId);
          else await backendApi.tickets.unlinkChild(id, childTicketId);
        } else {
          if (body["status"] === "CLOSED" && !employee.permissions.includes("tickets.close")) {
            throw new Error("Closing a ticket requires tickets.close permission.");
          }
          if (body["status"] !== "CLOSED" && !employee.permissions.includes("tickets.update")) {
            throw new Error("Changing ticket status requires tickets.update permission.");
          }
          await backendApi.tickets.updateStatus(id, body);
        }
      } else if (module === "employees") {
        if (action === "promote") await backendApi.employees.promote(id, body);
        else if (action === "transfer") await backendApi.employees.transfer(id, body);
        else if (action === "activate") await backendApi.employees.activate(id, body);
        else if (action === "terminate") await backendApi.employees.terminate(id, body);
        else if (action === "deactivate") await backendApi.employees.deactivate(id, body);
        else if (action === "assign-roles") await backendApi.employees.assignRoles(id, body);
        else if (action === "replace-roles") await backendApi.employees.replaceRoles(id, body);
        else if (action === "remove-role") {
          const roleId = String(body["roleId"] ?? "");
          if (!roleId) throw new Error("Provide roleId in the action JSON.");
          await backendApi.employees.removeRole(id, roleId, {
            ...(typeof body["reason"] === "string" ? { reason: body["reason"] } : {}),
          });
        } else if (action === "grant-permissions") {
          await backendApi.employees.grantPermissions(id, body);
        } else if (action === "remove-permission") {
          const permissionId = String(body["permissionId"] ?? "");
          if (!permissionId) throw new Error("Provide permissionId in the action JSON.");
          await backendApi.employees.removePermission(id, permissionId, {
            ...(typeof body["reason"] === "string" ? { reason: body["reason"] } : {}),
          });
        }
      } else if (module === "customers" && action === "deactivate") {
        await backendApi.customers.deactivate(id);
      } else if (module === "roles" && action === "grant-permissions") {
        await backendApi.employees.changeRolePermissions(id, body, true);
      } else if (module === "roles" && action === "remove-permissions") {
        await backendApi.employees.changeRolePermissions(id, body, false);
      } else {
        throw new Error("This action is not supported for this backend resource.");
      }
      setNotice("The backend accepted the action.");
      await load();
    } catch (cause) {
      showError(cause, "Unable to complete the backend action.");
    }
  }

  const columns =
    module === "customers"
      ? ["businessId", "fullName", "customerType", "mobile", "status"]
      : module === "leads"
        ? ["businessId", "name", "customerType", "assigned", "status", "followUpAt"]
        : module === "tickets"
          ? [
              "id",
              "customer",
              "title",
              "priority",
              "status",
              "responseDueAt",
              "responseBreachedAt",
              "resolutionDueAt",
              "resolutionBreachedAt",
              "masterTicketId",
              "childTicketIds",
            ]
          : module === "employees"
            ? ["businessId", "fullName", "department", "team", "status"]
            : module === "communication-logs"
              ? ["id", "related", "type", "direction", "result", "date"]
              : module === "billing"
                ? ["id", "customerId", "status", "dueDate", "total"]
                : ["id", "name", "code", "active"];
  const filterFields: Record<BackendModule, string[]> = {
    customers: ["customerType", "status", "active"],
    leads: ["customerType", "status", "source", "assigned"],
    tickets: ["status", "priority", "customerId", "teamId", "departmentId", "assignedEmployeeId"],
    employees: ["status", "departmentId", "teamId", "designationId", "levelId"],
    "communication-logs": [
      "customerId",
      "leadId",
      "employeeId",
      "ticketId",
      "type",
      "direction",
      "result",
      "dateFrom",
      "dateTo",
    ],
    billing: ["customerId", "status", "dueDate", "invoiceId", "paymentMethod"],
    departments: ["active"],
    teams: ["departmentId", "active"],
    designations: ["departmentId", "active"],
    levels: ["active"],
    roles: ["active"],
    permissions: ["module", "active"],
  };

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
      <div>
        <p className="eyebrow">Live backend workspace</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">{label}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Data is loaded directly from the authenticated ALPHINTERNET API. Errors are shown without
          falling back to local demo records.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive"
        >
          {error}
          {errorStatus !== null ? ` (HTTP ${errorStatus})` : ""}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-primary/30 p-4 text-sm">
          {notice}
        </div>
      )}
      {module === "tickets" && !id && (
        <TicketSlaPoliciesPanel canManage={employee.permissions.includes("tickets.sla.manage")} />
      )}

      {!id ? (
        <>
          <div className="surface-card flex flex-wrap gap-3 p-4">
            <label className="min-w-56 flex-1 text-sm">
              Search {label.toLowerCase()}
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            {filterFields[module].map((field) => (
              <label key={field} className="w-48 text-sm">
                {field}
                <input
                  type={field === "dateFrom" || field === "dateTo" ? "date" : "text"}
                  value={filters[field] ?? ""}
                  onChange={(event) =>
                    setFilters((previous) => ({ ...previous, [field]: event.target.value }))
                  }
                  className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                />
              </label>
            ))}
          </div>
          {canCreate && (
            <form
              onSubmit={(event) => void submitCreate(event)}
              className="surface-card space-y-3 p-4"
            >
              <h2 className="font-semibold">Create {moduleNouns[module]}</h2>
              <p className="text-sm text-muted-foreground">
                Submit JSON matching the backend contract. The server validates and persists it.
              </p>
              <textarea
                aria-label={`New ${moduleNouns[module]} JSON`}
                value={createPayload}
                onChange={(event) => setCreatePayload(event.target.value)}
                rows={8}
                className="w-full rounded-md border bg-background p-3 font-mono text-xs"
              />
              <button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
                Create through API
              </button>
            </form>
          )}
          <div className="surface-card overflow-x-auto">
            {loading ? (
              <p className="p-6 text-sm text-muted-foreground" role="status">
                Loading from backend…
              </p>
            ) : rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">
                No backend records match these filters.
              </p>
            ) : (
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-secondary/45 text-xs uppercase text-muted-foreground">
                  <tr>
                    {columns.map((column) => (
                      <th key={column} className="px-4 py-3">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((row) => {
                    const key = recordId(row);
                    return (
                      <tr key={key} className="hover:bg-secondary/25">
                        {columns.map((column, index) => (
                          <td key={column} className="max-w-64 truncate px-4 py-3">
                            {index === 0 ? (
                              <a
                                href={`/admin/${path}/${encodeURIComponent(key)}`}
                                className="font-mono text-primary hover:underline"
                              >
                                {formatValue(row[column])}
                              </a>
                            ) : (
                              formatValue(row[column])
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {!loading && total > 100 && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                Page {page} · {total} total records
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                  className="rounded-md border px-3 py-2 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page * 100 >= total}
                  onClick={() => setPage((current) => current + 1)}
                  className="rounded-md border px-3 py-2 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between">
            <a href={`/admin/${path}`} className="text-sm text-primary hover:underline">
              ← Back to {label}
            </a>
            <span className="font-mono text-xs text-muted-foreground">
              {recordId(record ?? {}) || id}
            </span>
          </div>
          {loading ? (
            <p className="p-6 text-sm text-muted-foreground" role="status">
              Loading backend record…
            </p>
          ) : record ? (
            <>
              <section className="surface-card space-y-4 p-5">
                <h2 className="text-lg font-semibold">
                  {String(
                    record["fullName"] ?? record["name"] ?? record["title"] ?? recordId(record),
                  )}
                </h2>
                <pre className="overflow-auto rounded-md bg-secondary/40 p-4 text-xs">
                  {JSON.stringify(record, null, 2)}
                </pre>
              </section>
              {module === "employees" && (
                <section className="surface-card space-y-3 p-5">
                  <h2 className="font-semibold">Effective permissions and sources</h2>
                  {effectivePermissions.length ? (
                    <ul className="space-y-2 text-sm">
                      {effectivePermissions.map((permission) => (
                        <li
                          key={String(permission["id"] ?? permission["name"])}
                          className="rounded-md border p-3"
                        >
                          <div className="font-medium">{formatValue(permission["name"])}</div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {formatValue(permission["sources"])}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      The backend returned no effective permissions for this employee.
                    </p>
                  )}
                </section>
              )}
            </>
          ) : null}
          {module !== "communication-logs" && canUpdate && (
            <form
              onSubmit={(event) => void submitUpdate(event)}
              className="surface-card space-y-3 p-4"
            >
              <h2 className="font-semibold">Update through API</h2>
              <p className="text-sm text-muted-foreground">
                Enter only fields supported by this resource’s update contract.
              </p>
              <textarea
                aria-label={`Update ${moduleNouns[module]} JSON`}
                value={updatePayload}
                onChange={(event) => setUpdatePayload(event.target.value)}
                rows={5}
                className="w-full rounded-md border bg-background p-3 font-mono text-xs"
              />
              <button className="rounded-md border px-4 py-2 text-sm">Save update</button>
            </form>
          )}
          {permittedActions.length > 0 && (
            <form
              onSubmit={(event) => void runAction(event)}
              className="surface-card space-y-3 p-4"
            >
              <h2 className="font-semibold">Backend action</h2>
              <select
                value={action}
                onChange={(event) => setAction(event.target.value)}
                className="h-10 rounded-md border bg-background px-3"
              >
                {permittedActions.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
              {action !== "convert" && action !== "deactivate" && (
                <textarea
                  aria-label="Action request JSON"
                  value={actionPayload}
                  onChange={(event) => setActionPayload(event.target.value)}
                  rows={4}
                  className="w-full rounded-md border bg-background p-3 font-mono text-xs"
                />
              )}
              <button className="rounded-md border px-4 py-2 text-sm">Run backend action</button>
            </form>
          )}
          {(module === "customers" || module === "leads") && (
            <section className="surface-card space-y-3 p-5">
              <h2 className="font-semibold">Communication history</h2>
              {communications.length ? (
                <ul className="divide-y">
                  {communications.map((entry) => (
                    <li key={recordId(entry)} className="py-3">
                      <div className="font-medium">
                        {formatValue(entry["type"])} · {formatValue(entry["result"])}
                      </div>
                      <p className="text-sm text-muted-foreground">{formatValue(entry["note"])}</p>
                      <time className="text-xs text-muted-foreground">
                        {formatValue(entry["createdAt"] ?? entry["date"])}
                      </time>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No communication history returned by the backend.
                </p>
              )}
              <a
                href={`/admin/communication-logs?${module === "customers" ? "customerId" : "leadId"}=${encodeURIComponent(String(record?.["id"] ?? id))}`}
                className="text-sm text-primary hover:underline"
              >
                Open communication log workspace
              </a>
            </section>
          )}
        </>
      )}
    </div>
  );
}
