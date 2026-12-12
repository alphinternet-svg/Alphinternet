import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useEmployeeSession } from "@/contexts/employee-session";
import { backendApi } from "@/services/backend-api";

type Row = Record<string, unknown>;
type OrganizationKind = "departments" | "teams" | "designations" | "levels";
type Catalogs = Record<OrganizationKind, Row[]> & { roles: Row[] };

const emptyCatalogs: Catalogs = {
  departments: [],
  teams: [],
  designations: [],
  levels: [],
  roles: [],
};

type EmployeeForm = {
  businessId: string;
  fullName: string;
  email: string;
  mobile: string;
  status: string;
  departmentId: string;
  teamId: string;
  designationId: string;
  levelId: string;
  joinedAt: string;
  externalAccessAllowed: boolean;
  vpnRequired: boolean;
  roleIds: string[];
  reason: string;
};

const emptyEmployee: EmployeeForm = {
  businessId: "",
  fullName: "",
  email: "",
  mobile: "",
  status: "NEW",
  departmentId: "",
  teamId: "",
  designationId: "",
  levelId: "",
  joinedAt: "",
  externalAccessAllowed: false,
  vpnRequired: true,
  roleIds: [],
  reason: "",
};

function recordOf(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}

function dataOf(value: unknown): unknown {
  return recordOf(value)["data"];
}

function rowsOf(value: unknown): Row[] {
  const data = dataOf(value);
  if (!Array.isArray(data)) throw new Error("The backend returned an unexpected list response.");
  return data.map(recordOf);
}

function employeeOf(value: unknown): Row {
  const employee = recordOf(dataOf(value));
  if (!Object.keys(employee).length) throw new Error("The backend returned no employee record.");
  return employee;
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map(display).join(", ") || "—";
  if (typeof value === "object") {
    const record = recordOf(value);
    return String(record["name"] ?? record["fullName"] ?? record["businessId"] ?? "—");
  }
  return String(value);
}

function identifier(row: Row): string {
  return String(row["businessId"] ?? row["business_id"] ?? row["id"] ?? "");
}

function selectedRoleIds(employee: Row): string[] {
  const roles = employee["roles"];
  if (!Array.isArray(roles)) return [];
  return roles
    .map((entry) => {
      const item = recordOf(entry);
      return String(recordOf(item["role"])["id"] ?? item["role_id"] ?? "");
    })
    .filter(Boolean);
}

function employeeForm(employee?: Row): EmployeeForm {
  if (!employee) return emptyEmployee;
  const joinedAt = employee["joinedAt"] ?? employee["joined_at"];
  return {
    ...emptyEmployee,
    businessId: String(employee["businessId"] ?? employee["business_id"] ?? ""),
    fullName: String(employee["fullName"] ?? employee["full_name"] ?? ""),
    email: String(employee["email"] ?? ""),
    mobile: String(employee["mobile"] ?? ""),
    status: String(employee["status"] ?? "NEW"),
    departmentId: String(employee["department_id"] ?? ""),
    teamId: String(employee["team_id"] ?? ""),
    designationId: String(employee["designation_id"] ?? ""),
    levelId: String(employee["level_id"] ?? ""),
    joinedAt:
      typeof joinedAt === "string" && joinedAt
        ? joinedAt.slice(0, 10)
        : joinedAt instanceof Date
          ? joinedAt.toISOString().slice(0, 10)
          : "",
    externalAccessAllowed: Boolean(
      employee["externalAccessAllowed"] ?? employee["external_access_allowed"],
    ),
    vpnRequired: Boolean(employee["vpnRequired"] ?? employee["vpn_required"] ?? true),
    roleIds: selectedRoleIds(employee),
  };
}

function activeOptions(records: Row[]) {
  return records.filter((record) => record["active"] !== false);
}

function SelectField({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Row[];
  disabled?: boolean;
}) {
  return (
    <label className="block text-sm">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="mt-1 h-10 w-full rounded-md border bg-background px-3 disabled:opacity-60"
      >
        <option value="">Unassigned</option>
        {options.map((option) => (
          <option key={identifier(option)} value={identifier(option)}>
            {String(option["name"] ?? option["fullName"] ?? option["code"] ?? identifier(option))}
          </option>
        ))}
      </select>
    </label>
  );
}

export function EmployeeManagementWorkspace({
  id,
  initialSearch = "",
}: {
  id?: string;
  initialSearch?: string;
}) {
  const session = useEmployeeSession();
  const [catalogs, setCatalogs] = useState<Catalogs>(emptyCatalogs);
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [employee, setEmployee] = useState<Row | null>(null);
  const [effectivePermissions, setEffectivePermissions] = useState<Row[]>([]);
  const [createForm, setCreateForm] = useState<EmployeeForm>(emptyEmployee);
  const [editForm, setEditForm] = useState<EmployeeForm>(emptyEmployee);
  const [roleSelection, setRoleSelection] = useState<string[]>([]);
  const [promotion, setPromotion] = useState({
    departmentId: "",
    teamId: "",
    designationId: "",
    levelId: "",
    effectiveAt: new Date().toISOString().slice(0, 10),
    reason: "",
  });
  const [transfer, setTransfer] = useState({
    departmentId: "",
    teamId: "",
    designationId: "",
    effectiveAt: new Date().toISOString().slice(0, 10),
    reason: "",
  });
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const permissions = session.permissions;
  const canCreate = permissions.includes("employees.create");
  const canUpdate = permissions.includes("employees.update");
  const canAssignRoles = permissions.includes("roles.assign");
  const canManageStatus =
    permissions.includes("employees.manage") || permissions.includes("hr.status.manage");
  const canTerminate = canManageStatus && permissions.includes("employees.terminate");
  const canPromote = permissions.includes("employees.promote");
  const canTransfer = permissions.includes("employees.transfer");
  const lifecycleButtonsAvailable = canManageStatus || canTerminate;

  useEffect(() => {
    setSearch(initialSearch);
  }, [initialSearch]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      backendApi.employees.organization("departments"),
      backendApi.employees.organization("teams"),
      backendApi.employees.organization("designations"),
      backendApi.employees.organization("levels"),
      backendApi.employees.roles(),
    ]).then((results) => {
      if (cancelled) return;
      const next = { ...emptyCatalogs };
      const names: Array<OrganizationKind | "roles"> = [
        "departments",
        "teams",
        "designations",
        "levels",
        "roles",
      ];
      const failures: string[] = [];
      results.forEach((result, index) => {
        if (result.status === "fulfilled") next[names[index]!] = rowsOf(result.value);
        else failures.push(names[index]!);
      });
      setCatalogs(next);
      setCatalogError(
        failures.length
          ? `Some assignment options could not be loaded (${failures.join(", ")}); the API will still enforce your access.`
          : null,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const listParams = useMemo(
    () => ({
      search: search.trim() || undefined,
      status: statusFilter || undefined,
      departmentId: departmentFilter || undefined,
      roleId: roleFilter || undefined,
      page,
      limit: 50,
      sortBy: "full_name",
      sortOrder: "asc",
    }),
    [departmentFilter, page, roleFilter, search, statusFilter],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (id) {
        const result = await backendApi.employees.get(id);
        const loaded = employeeOf(result);
        setEmployee(loaded);
        setEditForm(employeeForm(loaded));
        setRoleSelection(selectedRoleIds(loaded));
        setPromotion({
          departmentId: String(loaded["department_id"] ?? ""),
          teamId: String(loaded["team_id"] ?? ""),
          designationId: String(loaded["designation_id"] ?? ""),
          levelId: String(loaded["level_id"] ?? ""),
          effectiveAt: new Date().toISOString().slice(0, 10),
          reason: "",
        });
        setTransfer({
          departmentId: String(loaded["department_id"] ?? ""),
          teamId: String(loaded["team_id"] ?? ""),
          designationId: String(loaded["designation_id"] ?? ""),
          effectiveAt: new Date().toISOString().slice(0, 10),
          reason: "",
        });
        try {
          setEffectivePermissions(rowsOf(await backendApi.employees.effectivePermissions(id)));
        } catch {
          setEffectivePermissions([]);
        }
      } else {
        const result = recordOf(await backendApi.employees.list(listParams));
        const loadedRows = rowsOf(result);
        setRows(loadedRows);
        setTotal(typeof result["total"] === "number" ? result["total"] : loadedRows.length);
        setEmployee(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load employee records.");
    } finally {
      setLoading(false);
    }
  }, [id, listParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), id ? 0 : 250);
    return () => window.clearTimeout(timer);
  }, [load, id]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, departmentFilter, roleFilter]);

  const activeDepartments = useMemo(
    () => activeOptions(catalogs.departments),
    [catalogs.departments],
  );
  const activeTeams = useMemo(() => activeOptions(catalogs.teams), [catalogs.teams]);
  const activeDesignations = useMemo(
    () => activeOptions(catalogs.designations),
    [catalogs.designations],
  );
  const activeLevels = useMemo(() => activeOptions(catalogs.levels), [catalogs.levels]);
  const activeRoles = useMemo(() => activeOptions(catalogs.roles), [catalogs.roles]);
  const currentRoleIds = selectedRoleIds(employee ?? {});
  const rolesChanged =
    roleSelection.length !== currentRoleIds.length ||
    roleSelection.some((roleId) => !currentRoleIds.includes(roleId));

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        businessId: createForm.businessId.trim(),
        fullName: createForm.fullName.trim(),
        email: createForm.email.trim() || null,
        mobile: createForm.mobile.trim() || null,
        status: createForm.status,
        departmentId: createForm.departmentId || null,
        teamId: createForm.teamId || null,
        designationId: createForm.designationId || null,
        levelId: createForm.levelId || null,
        joinedAt: createForm.joinedAt ? new Date(createForm.joinedAt).toISOString() : null,
        externalAccessAllowed: createForm.externalAccessAllowed,
        vpnRequired: createForm.vpnRequired,
        roleIds: createForm.roleIds,
        reason: createForm.reason.trim() || null,
      };
      const created = employeeOf(await backendApi.employees.create(payload));
      setCreateForm(emptyEmployee);
      setNotice(`Employee ${display(created["fullName"] ?? created["businessId"])} was created.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create the employee.");
    } finally {
      setSaving(false);
    }
  }

  async function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await backendApi.employees.update(id, {
        fullName: editForm.fullName.trim(),
        email: editForm.email.trim() || null,
        mobile: editForm.mobile.trim() || null,
        joinedAt: editForm.joinedAt ? new Date(editForm.joinedAt).toISOString() : null,
        reason: editForm.reason.trim() || null,
      });
      setNotice("Employee profile was updated and recorded in the audit history.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the employee.");
    } finally {
      setSaving(false);
    }
  }

  async function saveRoles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const reason = editForm.reason.trim() || "Role assignment updated from employee workspace.";
      const currentRoles = selectedRoleIds(employee ?? {});
      if (employee?.["status"] !== "ACTIVE") {
        await Promise.all(
          currentRoles
            .filter((roleId) => !roleSelection.includes(roleId))
            .map((roleId) => backendApi.employees.removeRole(id, roleId, { reason })),
        );
      } else if (roleSelection.length) {
        await backendApi.employees.replaceRoles(id, { roleIds: roleSelection, reason });
      } else {
        await Promise.all(
          currentRoles.map((roleId) => backendApi.employees.removeRole(id, roleId, { reason })),
        );
      }
      setNotice("Employee roles were updated. Effective access has been recalculated.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update employee roles.");
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(nextStatus: "ACTIVE" | "INACTIVE" | "TERMINATED") {
    if (!id || !employee) return;
    if (
      nextStatus === "TERMINATED" &&
      !window.confirm("Terminate this employee and revoke access?")
    )
      return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = { reason: lifecycleReason.trim() || `Status changed to ${nextStatus}.` };
      if (nextStatus === "ACTIVE") await backendApi.employees.activate(id, payload);
      else if (nextStatus === "INACTIVE") await backendApi.employees.deactivate(id, payload);
      else await backendApi.employees.terminate(id, payload);
      setLifecycleReason("");
      setNotice(`Employee status changed to ${nextStatus}.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change employee status.");
    } finally {
      setSaving(false);
    }
  }

  async function submitPromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await backendApi.employees.promote(id, {
        departmentId: promotion.departmentId || null,
        teamId: promotion.teamId || null,
        designationId: promotion.designationId || null,
        levelId: promotion.levelId || null,
        effectiveAt: new Date(promotion.effectiveAt).toISOString(),
        reason: promotion.reason.trim(),
      });
      setNotice("Employee role and organization level were updated with a promotion record.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record the promotion.");
    } finally {
      setSaving(false);
    }
  }

  async function submitTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await backendApi.employees.transfer(id, {
        departmentId: transfer.departmentId,
        teamId: transfer.teamId,
        designationId: transfer.designationId || null,
        effectiveAt: new Date(transfer.effectiveAt).toISOString(),
        reason: transfer.reason.trim(),
      });
      setNotice("Employee transfer was recorded in the organization history.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record the transfer.");
    } finally {
      setSaving(false);
    }
  }

  function toggleRole(roleId: string) {
    setRoleSelection((current) =>
      current.includes(roleId) ? current.filter((value) => value !== roleId) : [...current, roleId],
    );
  }

  const roleNames = (record: Row) => {
    const names = record["effectiveRoleNames"];
    if (Array.isArray(names) && names.length) return names.map(String).join(", ");
    const roles = record["roles"];
    if (!Array.isArray(roles) || !roles.length) return "No roles assigned";
    return roles.map((item) => display(recordOf(item)["role"])).join(", ");
  };

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 p-4 sm:p-6 xl:p-8">
      <header>
        <p className="eyebrow">Live employee directory · role based access</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Employee management</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Manage employee profiles, organization assignments, lifecycle, and role-derived access.
          Every change is sent to the authenticated API and checked against your assigned
          permissions and scope.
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
      {catalogError && (
        <div role="status" className="rounded-lg border p-3 text-xs text-muted-foreground">
          {catalogError}
        </div>
      )}

      {!id ? (
        <>
          <section className="surface-card grid gap-3 p-4 md:grid-cols-4">
            <label className="text-sm md:col-span-2">
              Search employees
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Name, employee ID, email, or mobile"
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            <label className="text-sm">
              Status
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              >
                <option value="">All statuses</option>
                {(
                  ["NEW", "ACTIVE", "ON_LEAVE", "INACTIVE", "SUSPENDED", "TERMINATED"] as const
                ).map((status) => (
                  <option key={status}>{status}</option>
                ))}
              </select>
            </label>
            <SelectField
              label="Department"
              value={departmentFilter}
              onChange={setDepartmentFilter}
              options={activeDepartments}
            />
            <SelectField
              label="Role"
              value={roleFilter}
              onChange={setRoleFilter}
              options={activeRoles}
            />
          </section>

          {canCreate && (
            <details className="surface-card group p-4" open>
              <summary className="cursor-pointer list-none font-semibold">Add employee</summary>
              <form onSubmit={(event) => void submitCreate(event)} className="mt-4 space-y-5">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="text-sm">
                    Employee ID
                    <input
                      required
                      value={createForm.businessId}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, businessId: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <label className="text-sm">
                    Full name
                    <input
                      required
                      value={createForm.fullName}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, fullName: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <label className="text-sm">
                    Email
                    <input
                      type="email"
                      value={createForm.email}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, email: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <label className="text-sm">
                    Mobile
                    <input
                      value={createForm.mobile}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, mobile: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <label className="text-sm">
                    Employment status
                    <select
                      value={createForm.status}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, status: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    >
                      {["NEW", "ACTIVE", "ON_LEAVE", "INACTIVE", "SUSPENDED"].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm">
                    Joining date
                    <input
                      type="date"
                      value={createForm.joinedAt}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, joinedAt: event.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <SelectField
                    label="Department"
                    value={createForm.departmentId}
                    onChange={(value) =>
                      setCreateForm({ ...createForm, departmentId: value, teamId: "" })
                    }
                    options={activeDepartments}
                  />
                  <SelectField
                    label="Team"
                    value={createForm.teamId}
                    onChange={(value) => setCreateForm({ ...createForm, teamId: value })}
                    options={activeOptions(catalogs.teams).filter(
                      (team) =>
                        !createForm.departmentId ||
                        String(team["department_id"] ?? recordOf(team["department"])["id"] ?? "") ===
                          createForm.departmentId,
                    )}
                    disabled={!createForm.departmentId}
                  />
                  <SelectField
                    label="Designation"
                    value={createForm.designationId}
                    onChange={(value) => setCreateForm({ ...createForm, designationId: value })}
                    options={activeDesignations}
                  />
                  <SelectField
                    label="Level"
                    value={createForm.levelId}
                    onChange={(value) => setCreateForm({ ...createForm, levelId: value })}
                    options={activeLevels}
                  />
                </div>
                <fieldset className="rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium">Initial roles</legend>
                  {activeRoles.length ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {activeRoles.map((role) => (
                        <label key={identifier(role)} className="flex items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={createForm.roleIds.includes(identifier(role))}
                            onChange={() =>
                              setCreateForm({
                                ...createForm,
                                roleIds: createForm.roleIds.includes(identifier(role))
                                  ? createForm.roleIds.filter((value) => value !== identifier(role))
                                  : [...createForm.roleIds, identifier(role)],
                              })
                            }
                            disabled={!canAssignRoles}
                            className="mt-1"
                          />
                          <span>
                            {String(role["name"] ?? role["code"])}
                            {role["scope"] ? (
                              <span className="block text-xs text-muted-foreground">
                                Scope: {display(role["scope"])}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No role choices are available. You can create the employee without a role and
                      assign access later when authorized.
                    </p>
                  )}
                  {!canAssignRoles && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Your account cannot assign roles; selections are disabled.
                    </p>
                  )}
                </fieldset>
                <div className="flex flex-wrap gap-4 text-sm">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={createForm.externalAccessAllowed}
                      onChange={(event) =>
                        setCreateForm({
                          ...createForm,
                          externalAccessAllowed: event.target.checked,
                        })
                      }
                    />
                    Allow external access
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={createForm.vpnRequired}
                      onChange={(event) =>
                        setCreateForm({ ...createForm, vpnRequired: event.target.checked })
                      }
                    />
                    VPN required
                  </label>
                </div>
                <label className="block text-sm">
                  Reason / onboarding note
                  <textarea
                    value={createForm.reason}
                    onChange={(event) =>
                      setCreateForm({ ...createForm, reason: event.target.value })
                    }
                    rows={2}
                    className="mt-1 w-full rounded-md border bg-background p-3"
                  />
                </label>
                <button
                  disabled={saving}
                  className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                >
                  {saving ? "Saving…" : "Create employee"}
                </button>
              </form>
            </details>
          )}

          <section className="surface-card overflow-x-auto">
            {loading ? (
              <p role="status" className="p-6 text-sm text-muted-foreground">
                Loading employees from the backend…
              </p>
            ) : rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">No employees match these filters.</p>
            ) : (
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead className="bg-secondary/45 text-xs uppercase text-muted-foreground">
                  <tr>
                    {[
                      "Employee",
                      "Employee ID",
                      "Department",
                      "Team",
                      "Roles",
                      "Status",
                      "Access",
                    ].map((column) => (
                      <th key={column} className="px-4 py-3">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((row) => {
                    const rowId = identifier(row);
                    return (
                      <tr key={rowId} className="hover:bg-secondary/25">
                        <td className="px-4 py-3">
                          <a
                            href={`/admin/employees/${encodeURIComponent(rowId)}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {display(row["fullName"] ?? row["full_name"])}
                          </a>
                          <div className="text-xs text-muted-foreground">{display(row["email"])}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs">{rowId}</td>
                        <td className="px-4 py-3">{display(row["department"])}</td>
                        <td className="px-4 py-3">{display(row["teamName"] ?? row["team"])}</td>
                        <td className="px-4 py-3">{roleNames(row)}</td>
                        <td className="px-4 py-3">{display(row["status"])}</td>
                        <td className="px-4 py-3">
                          {display(row["accessState"] ?? row["access_state"])}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
          {!loading && total > 50 && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                Page {page} · {total} employees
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
                  disabled={page * 50 >= total}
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
          <a href="/admin/employees" className="text-sm text-primary hover:underline">
            ← Back to employees
          </a>
          {loading ? (
            <p role="status" className="p-6 text-sm text-muted-foreground">
              Loading employee profile…
            </p>
          ) : employee ? (
            <>
              <section className="surface-card flex flex-wrap items-start justify-between gap-4 p-5">
                <div>
                  <h2 className="text-2xl font-semibold">
                    {display(employee["fullName"] ?? employee["full_name"])}
                  </h2>
                  <p className="mt-1 font-mono text-sm text-muted-foreground">
                    {display(employee["businessId"] ?? employee["business_id"])}
                  </p>
                  <p className="mt-2 text-sm">
                    {display(employee["email"])} · {display(employee["mobile"])}
                  </p>
                  <p className="mt-2 text-sm">
                    <span className="font-medium">Assigned roles:</span> {roleNames(employee)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="rounded-full border px-3 py-1 text-sm font-medium">
                    {display(employee["status"])}
                  </span>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Access: {display(employee["accessState"] ?? employee["access_state"])}
                  </p>
                </div>
              </section>

              {canUpdate && (
                <form
                  onSubmit={(event) => void submitProfile(event)}
                  className="surface-card space-y-4 p-5"
                >
                  <div>
                    <h2 className="font-semibold">Employee profile</h2>
                    <p className="text-sm text-muted-foreground">
                      Update contact details and joining date. Organization changes use promotion
                      and transfer records below.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="text-sm">
                      Full name
                      <input
                        required
                        value={editForm.fullName}
                        onChange={(event) =>
                          setEditForm({ ...editForm, fullName: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                    <label className="text-sm">
                      Email
                      <input
                        type="email"
                        value={editForm.email}
                        onChange={(event) =>
                          setEditForm({ ...editForm, email: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                    <label className="text-sm">
                      Mobile
                      <input
                        value={editForm.mobile}
                        onChange={(event) =>
                          setEditForm({ ...editForm, mobile: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                    <label className="text-sm">
                      Joining date
                      <input
                        type="date"
                        value={editForm.joinedAt}
                        onChange={(event) =>
                          setEditForm({ ...editForm, joinedAt: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                  </div>
                  <label className="block text-sm">
                    Change reason
                    <textarea
                      value={editForm.reason}
                      onChange={(event) => setEditForm({ ...editForm, reason: event.target.value })}
                      rows={2}
                      className="mt-1 w-full rounded-md border bg-background p-3"
                    />
                  </label>
                  <button
                    disabled={saving}
                    className="rounded-md border px-4 py-2 text-sm disabled:opacity-60"
                  >
                    Save profile
                  </button>
                </form>
              )}

              {canAssignRoles && (
                <form
                  onSubmit={(event) => void saveRoles(event)}
                  className="surface-card space-y-4 p-5"
                >
                  <div>
                    <h2 className="font-semibold">Role based access</h2>
                    <p className="text-sm text-muted-foreground">
                      Assign the roles this employee needs. Effective permissions are recalculated
                      from active roles and scoped by the backend.
                      {employee["status"] !== "ACTIVE"
                        ? " Inactive employees cannot receive operational roles; you may revoke existing roles here."
                        : ""}
                    </p>
                  </div>
                  {activeRoles.length ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {activeRoles.map((role) => (
                        <label
                          key={identifier(role)}
                          className="flex items-start gap-2 rounded-md border p-3 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={roleSelection.includes(identifier(role))}
                            onChange={() => toggleRole(identifier(role))}
                            disabled={
                              employee["status"] !== "ACTIVE" &&
                              !roleSelection.includes(identifier(role))
                            }
                            className="mt-1"
                          />
                          <span className="font-medium">
                            {String(role["name"] ?? role["code"])}
                            <span className="block text-xs font-normal text-muted-foreground">
                              {display(role["code"])}
                              {role["scope"] ? ` · ${display(role["scope"])}` : ""}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No role choices are available. Check the roles catalog access or create roles
                      under Employees → Roles & access.
                    </p>
                  )}
                  <button
                    disabled={
                      saving || !rolesChanged || (!activeRoles.length && !currentRoleIds.length)
                    }
                    className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
                  >
                    Save role assignments
                  </button>
                </form>
              )}

              <section className="surface-card space-y-3 p-5">
                <div>
                  <h2 className="font-semibold">Effective permissions</h2>
                  <p className="text-sm text-muted-foreground">
                    Permissions inherited from roles and any approved direct grants.
                  </p>
                </div>
                {effectivePermissions.length ? (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {effectivePermissions.map((permission) => (
                      <article
                        key={String(permission["id"] ?? permission["name"])}
                        className="rounded-md border p-3"
                      >
                        <div className="font-medium">{display(permission["name"])}</div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Source:{" "}
                          {display(
                            permission["sources"] ?? permission["source"] ?? "role/direct assignment",
                          )}
                        </p>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No effective permissions were returned for this employee.
                  </p>
                )}
              </section>

              {lifecycleButtonsAvailable && (
                <section className="surface-card space-y-3 p-5">
                  <div>
                    <h2 className="font-semibold">Employment lifecycle</h2>
                    <p className="text-sm text-muted-foreground">
                      Lifecycle actions are audited. Termination revokes active employee access.
                    </p>
                  </div>
                  <label className="block text-sm">
                    Reason
                    <input
                      value={lifecycleReason}
                      onChange={(event) => setLifecycleReason(event.target.value)}
                      className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {employee["status"] !== "ACTIVE" && canManageStatus && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void changeStatus("ACTIVE")}
                        className="rounded-md border px-3 py-2 text-sm"
                      >
                        Activate
                      </button>
                    )}
                    {["ACTIVE", "ON_LEAVE", "NEW", "SUSPENDED"].includes(String(employee["status"])) &&
                      canManageStatus && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void changeStatus("INACTIVE")}
                          className="rounded-md border px-3 py-2 text-sm"
                        >
                          Deactivate
                        </button>
                      )}
                    {employee["status"] !== "TERMINATED" && canTerminate && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void changeStatus("TERMINATED")}
                        className="rounded-md border border-destructive/50 px-3 py-2 text-sm text-destructive"
                      >
                        Terminate
                      </button>
                    )}
                  </div>
                </section>
              )}

              {canPromote && employee["status"] === "ACTIVE" && (
                <form
                  onSubmit={(event) => void submitPromotion(event)}
                  className="surface-card space-y-4 p-5"
                >
                  <div>
                    <h2 className="font-semibold">Promotion and organization assignment</h2>
                    <p className="text-sm text-muted-foreground">
                      Record a promotion with an effective date and reason. Role assignment is
                      managed separately above.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <SelectField
                      label="Department"
                      value={promotion.departmentId}
                      onChange={(value) =>
                        setPromotion({ ...promotion, departmentId: value, teamId: "" })
                      }
                      options={activeDepartments}
                    />
                    <SelectField
                      label="Team"
                      value={promotion.teamId}
                      onChange={(value) => setPromotion({ ...promotion, teamId: value })}
                      options={activeTeams.filter(
                        (team) =>
                          !promotion.departmentId ||
                          String(team["department_id"] ?? recordOf(team["department"])["id"] ?? "") ===
                            promotion.departmentId,
                      )}
                      disabled={!promotion.departmentId}
                    />
                    <SelectField
                      label="Designation"
                      value={promotion.designationId}
                      onChange={(value) => setPromotion({ ...promotion, designationId: value })}
                      options={activeDesignations}
                    />
                    <SelectField
                      label="Level"
                      value={promotion.levelId}
                      onChange={(value) => setPromotion({ ...promotion, levelId: value })}
                      options={activeLevels}
                    />
                    <label className="text-sm">
                      Effective date
                      <input
                        required
                        type="date"
                        value={promotion.effectiveAt}
                        onChange={(event) =>
                          setPromotion({ ...promotion, effectiveAt: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                  </div>
                  <label className="block text-sm">
                    Reason
                    <textarea
                      required
                      value={promotion.reason}
                      onChange={(event) =>
                        setPromotion({ ...promotion, reason: event.target.value })
                      }
                      rows={2}
                      className="mt-1 w-full rounded-md border bg-background p-3"
                    />
                  </label>
                  <button disabled={saving} className="rounded-md border px-4 py-2 text-sm">
                    Record promotion
                  </button>
                </form>
              )}

              {canTransfer && employee["status"] === "ACTIVE" && (
                <form
                  onSubmit={(event) => void submitTransfer(event)}
                  className="surface-card space-y-4 p-5"
                >
                  <div>
                    <h2 className="font-semibold">Transfer employee</h2>
                    <p className="text-sm text-muted-foreground">
                      A transfer requires a department, a team in that department, an effective
                      date, and a reason.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <SelectField
                      label="Department"
                      value={transfer.departmentId}
                      onChange={(value) =>
                        setTransfer({ ...transfer, departmentId: value, teamId: "" })
                      }
                      options={activeDepartments}
                    />
                    <SelectField
                      label="Team"
                      value={transfer.teamId}
                      onChange={(value) => setTransfer({ ...transfer, teamId: value })}
                      options={activeTeams.filter(
                        (team) =>
                          !transfer.departmentId ||
                          String(team["department_id"] ?? recordOf(team["department"])["id"] ?? "") ===
                            transfer.departmentId,
                      )}
                      disabled={!transfer.departmentId}
                    />
                    <SelectField
                      label="Designation"
                      value={transfer.designationId}
                      onChange={(value) => setTransfer({ ...transfer, designationId: value })}
                      options={activeDesignations}
                    />
                    <label className="text-sm">
                      Effective date
                      <input
                        required
                        type="date"
                        value={transfer.effectiveAt}
                        onChange={(event) =>
                          setTransfer({ ...transfer, effectiveAt: event.target.value })
                        }
                        className="mt-1 h-10 w-full rounded-md border bg-background px-3"
                      />
                    </label>
                  </div>
                  <label className="block text-sm">
                    Reason
                    <textarea
                      required
                      value={transfer.reason}
                      onChange={(event) => setTransfer({ ...transfer, reason: event.target.value })}
                      rows={2}
                      className="mt-1 w-full rounded-md border bg-background p-3"
                    />
                  </label>
                  <button disabled={saving} className="rounded-md border px-4 py-2 text-sm">
                    Record transfer
                  </button>
                </form>
              )}

              <details className="surface-card p-5">
                <summary className="cursor-pointer font-semibold">
                  Organization and access record
                </summary>
                <pre className="mt-3 overflow-auto rounded-md bg-secondary/40 p-4 text-xs">
                  {JSON.stringify(
                    {
                      department: employee["department"],
                      team: employee["teamName"] ?? employee["team"],
                      designation: employee["designationName"] ?? employee["designation"],
                      level: employee["levelName"] ?? employee["level"],
                      accessState: employee["accessState"] ?? employee["access_state"],
                      externalAccessAllowed:
                        employee["externalAccessAllowed"] ?? employee["external_access_allowed"],
                      vpnRequired: employee["vpnRequired"] ?? employee["vpn_required"],
                      accessHistory: employee["accessHistory"],
                      history: employee["history"],
                      roleHistory: employee["role_history"],
                      promotions: employee["promotions"],
                      transfers: employee["transfers"],
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
