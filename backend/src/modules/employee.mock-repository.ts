import { randomUUID } from "node:crypto";
import { EmployeeStatus } from "@prisma/client";

import { EmployeeRepositoryError } from "./employee.types.js";
import type {
  DelegationInput,
  EmployeeActionInput,
  EmployeeCreateInput,
  EmployeeListQuery,
  EmployeeRepository,
  EmployeeUpdateInput,
  OrganizationItemInput,
  PermissionInput,
  PromotionInput,
  RoleInput,
  TransferInput,
} from "./employee.types.js";

type MockRecord = {
  id?: string;
  businessId?: string;
  code?: string;
  name?: string;
  departmentId?: string | null;
  teamId?: string | null;
  active?: boolean;
  [key: string]: unknown;
};

type MockEmployee = MockRecord & {
  id: string;
  businessId: string;
  fullName: string;
  email: string;
  mobile: string;
  department: string;
  role: string;
  status: EmployeeStatus;
  accessState: string;
  roles: string[];
  permissions: string[];
  history: Array<Record<string, unknown>>;
  roleHistory: Array<Record<string, unknown>>;
  promotions: Array<Record<string, unknown>>;
  transfers: Array<Record<string, unknown>>;
};

type MockRole = MockRecord & {
  id: string;
  code: string;
  name: string;
  scope?: string;
  active: boolean;
  permissionIds: string[];
};

type MockPermission = MockRecord & {
  id: string;
  name: string;
  module?: string;
  action?: string;
  active: boolean;
};

type MockDelegation = MockRecord & {
  id: string;
  employeeId: string;
  permissionId: string;
  permission: string;
  departmentId?: string | null;
  teamId?: string | null;
  expiresAt?: Date | null;
  createdAt: string;
  revokedAt: string | null;
};

const employees: MockEmployee[] = [
  {
    id: "emp-1001",
    businessId: "EMP-1001",
    fullName: "Mabel Ojo",
    email: "mabel.ojo@alphinternet.com",
    mobile: "+2348130001122",
    department: "Operations",
    role: "SUPER_ADMIN",
    status: "ACTIVE",
    accessState: "ACTIVE",
    roles: ["SUPER_ADMIN"],
    permissions: ["rbac.manage", "employees.manage", "hr.status.manage"],
    history: [],
    roleHistory: [],
    promotions: [],
    transfers: [],
  },
  {
    id: "emp-1002",
    businessId: "EMP-1002",
    fullName: "Joseph Eze",
    email: "joseph.eze@alphinternet.com",
    mobile: "+2348140002233",
    department: "Customer Support",
    role: "SUPPORT_L1",
    status: "ACTIVE",
    accessState: "ACTIVE",
    roles: ["SUPPORT_L1"],
    permissions: [],
    history: [],
    roleHistory: [],
    promotions: [],
    transfers: [],
  },
];
const collections: Record<string, MockRecord[]> = {
  departments: [
    { id: "dep-operations", code: "OPERATIONS", name: "Operations", active: true },
    { id: "dep-support", code: "SUPPORT", name: "Customer Support", active: true },
  ],
  teams: [
    {
      id: "team-home",
      code: "HOME_SUPPORT_L1",
      name: "Home Support L1",
      departmentId: "dep-support",
      active: true,
    },
  ],
  designations: [],
  levels: [],
};
const roles: MockRole[] = [
  {
    id: "role-admin",
    code: "SUPER_ADMIN",
    name: "SUPER_ADMIN",
    scope: "GLOBAL",
    active: true,
    permissionIds: ["perm-rbac-manage"],
  },
  {
    id: "role-support",
    code: "SUPPORT_L1",
    name: "SUPPORT_L1",
    scope: "SUPPORT",
    active: true,
    permissionIds: [],
  },
];
const permissions: MockPermission[] = [
  { id: "perm-rbac-manage", name: "rbac.manage", module: "rbac", action: "manage", active: true },
];
const delegations: MockDelegation[] = [];

function byId<T extends MockRecord>(records: T[], identifier: string): T | undefined {
  return records.find(
    (record) =>
      record.id === identifier ||
      record.businessId === identifier ||
      record.code === identifier ||
      record.name === identifier,
  );
}

function required<T extends MockRecord>(records: T[], identifier: string, resource: string): T {
  const record = byId(records, identifier);
  if (!record) throw new EmployeeRepositoryError(`${resource}_not_found`, 404);
  return record;
}

export class MockEmployeeRepository implements EmployeeRepository {
  async authorize(
    actorId: string,
    targetId?: string,
    roleIds: string[] = [],
    permissionIds: string[] = [],
    requireGlobal = false,
    requiredPermissions: string[] = [],
  ) {
    const actor = required(employees, actorId, "employee");
    const rolePermissions = actor.roles.flatMap(
      (roleId) =>
        roles
          .find((role) => role.id === roleId || role.code === roleId)
          ?.permissionIds.flatMap(
            (permissionId) =>
              permissions.find((permission) => permission.id === permissionId)?.name ?? [],
          ) ?? [],
    );
    if (
      requiredPermissions.length > 0 &&
      !requiredPermissions.some(
        (permission) => actor.permissions.includes(permission) || rolePermissions.includes(permission),
      )
    ) {
      throw new EmployeeRepositoryError("employee_lifecycle_permission_required", 403);
    }
    const global = actor.roles.some((role) =>
      ["SUPER_ADMIN", "ADMIN", "RBAC_ADMIN"].includes(role),
    );
    if (global) return;
    if (requireGlobal) throw new EmployeeRepositoryError("global_rbac_permission_required", 403);
    const target = targetId ? required(employees, targetId, "employee") : undefined;
    const inScope = Boolean(
      target &&
      actor.department === target.department &&
      actor.id !== target.id &&
      actor.businessId === "EMP-1002",
    );
    if (!inScope) throw new EmployeeRepositoryError("employee_scope_forbidden", 403);
    if (
      roleIds.some(
        (id) =>
          !roles.some(
            (role) =>
              (role.id === id || role.code === id || role.name === id) &&
              role.scope === actor.department.toUpperCase(),
          ),
      )
    ) {
      throw new EmployeeRepositoryError("role_scope_forbidden", 403);
    }
    if (permissionIds.some((id) => !actor.permissions.includes(id) || id === "rbac.manage")) {
      throw new EmployeeRepositoryError("permission_scope_forbidden", 403);
    }
  }

  async listEmployees(query: EmployeeListQuery) {
    const filtered = employees
      .filter(
        (employee) =>
          (!query.search ||
            `${employee.businessId} ${employee.fullName} ${employee.email}`
              .toLowerCase()
              .includes(query.search.toLowerCase())) &&
          (!query.departmentId || employee.department === query.departmentId) &&
          (!query.status || employee.status === query.status) &&
          (query.active === undefined || (employee.status === "ACTIVE") === query.active) &&
          (!query.roleId || employee.roles.includes(query.roleId)),
      )
      .sort(
        (a, b) =>
          String(a[query.sortBy] ?? "").localeCompare(String(b[query.sortBy] ?? "")) *
          (query.sortOrder === "asc" ? 1 : -1),
      );
    const start = (query.page - 1) * query.limit;
    return { data: filtered.slice(start, start + query.limit), total: filtered.length };
  }

  async getEmployee(identifier: string) {
    return byId(employees, identifier) ?? null;
  }

  async createEmployee(input: EmployeeCreateInput) {
    if (employees.some((employee) => employee.businessId === input.businessId))
      throw new EmployeeRepositoryError("duplicate_value", 409);
    const employee: MockEmployee = {
      id: randomUUID(),
      businessId: input.businessId,
      fullName: input.fullName,
      email: input.email ?? "",
      mobile: input.mobile ?? "",
      department: input.departmentId ?? "",
      role: input.roleIds?.[0] ?? "",
      status: input.status ?? "NEW",
      accessState: input.status === "ACTIVE" ? "ACTIVE" : "INACTIVE",
      roles: input.roleIds ?? [],
      permissions: [],
      history: [],
      roleHistory: [],
      promotions: [],
      transfers: [],
    };
    employees.push(employee);
    return employee;
  }

  async updateEmployee(identifier: string, input: EmployeeUpdateInput) {
    const employee = byId(employees, identifier);
    if (!employee) return null;
    if (input.fullName !== undefined) employee.fullName = input.fullName;
    if (input.email !== undefined) employee.email = input.email ?? "";
    if (input.mobile !== undefined) employee.mobile = input.mobile ?? "";
    if (input.departmentId !== undefined) employee.department = input.departmentId ?? "";
    if (input.status !== undefined) employee.status = input.status;
    employee.history.unshift({
      event: "EMPLOYEE_UPDATED",
      at: new Date().toISOString(),
      reason: input.reason,
    });
    return employee;
  }

  async setEmployeeStatus(identifier: string, status: EmployeeStatus, input: EmployeeActionInput) {
    const employee = byId(employees, identifier);
    if (!employee) return null;
    employee.status = status;
    employee.accessState = status === "ACTIVE" ? "ACTIVE" : "INACTIVE";
    if (status !== "ACTIVE") {
      employee.roles = [];
      employee.permissions = [];
    }
    employee.history.unshift({ event: status, at: new Date().toISOString(), reason: input.reason });
    return employee;
  }

  async listOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    departmentId?: string,
  ) {
    return collections[kind].filter(
      (record) => !departmentId || kind !== "teams" || record.departmentId === departmentId,
    );
  }

  async saveOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    input: OrganizationItemInput,
    identifier?: string,
  ) {
    const list = collections[kind];
    const record = identifier
      ? required(list, identifier, kind.slice(0, -1))
      : { id: randomUUID() };
    if (kind === "designations") {
      Object.assign(record, {
        name: input.name,
        level: input.level ?? null,
        department: input.departmentId ?? input.description ?? null,
        active: input.active ?? true,
      });
    } else {
      Object.assign(record, input, { active: input.active ?? true });
    }
    if (!identifier) list.push(record);
    return record;
  }

  async listRoles() {
    return roles;
  }
  async saveRole(input: RoleInput, identifier?: string) {
    const role: MockRole = identifier
      ? required(roles, identifier, "role")
      : {
          id: randomUUID(),
          code: input.code,
          name: input.name,
          scope: input.scope ?? undefined,
          active: input.active ?? true,
          permissionIds: [],
        };
    Object.assign(role, input, { active: input.active ?? true });
    if (!identifier) roles.push(role);
    return role;
  }
  async listPermissions() {
    return permissions;
  }
  async savePermission(input: PermissionInput, identifier?: string) {
    const permission: MockPermission = identifier
      ? required(permissions, identifier, "permission")
      : {
          id: randomUUID(),
          name: input.name,
          module: input.module,
          action: input.action,
          active: input.active ?? true,
        };
    Object.assign(permission, input, { active: input.active ?? true });
    if (!identifier) permissions.push(permission);
    return permission;
  }
  async getRole(identifier: string) {
    return byId(roles, identifier) ?? null;
  }

  async changeRolePermissions(roleId: string, permissionIds: string[], add: boolean) {
    const role = required(roles, roleId, "role");
    for (const permissionId of permissionIds) {
      required(permissions, permissionId, "permission");
      role.permissionIds = add
        ? [...new Set([...role.permissionIds, permissionId])]
        : role.permissionIds.filter((id: string) => id !== permissionId);
    }
    return role.permissionIds.map((id: string) => required(permissions, id, "permission"));
  }

  async changeEmployeeRoles(
    identifier: string,
    roleIds: string[],
    add: boolean,
    _actorId?: string | null,
    reason?: string | null,
  ) {
    const employee = required(employees, identifier, "employee");
    const oldRoles = [...employee.roles];
    for (const id of roleIds) {
      const role = required(roles, id, "role");
      employee.roles = add
        ? [...new Set([...employee.roles, role.code])]
        : employee.roles.filter((code: string) => code !== role.code);
    }

    employee.role = employee.roles[0] ?? "";
    employee.roleHistory.unshift({
      oldRoles,
      newRoles: [...employee.roles],
      reason,
      at: new Date().toISOString(),
    });
    return employee;
  }

  async replaceEmployeeRoles(
    identifier: string,
    roleIds: string[],
    _actorId?: string | null,
    reason?: string | null,
  ) {
    const employee = required(employees, identifier, "employee");
    const oldRoles = [...employee.roles];
    employee.roles = roleIds.map((id) => required(roles, id, "role").code);
    employee.role = employee.roles[0] ?? "";
    employee.roleHistory.unshift({
      oldRoles,
      newRoles: [...employee.roles],
      reason,
      at: new Date().toISOString(),
    });
    return employee;
  }

  async changeEmployeePermissions(
    identifier: string,
    permissionIds: string[],
    add: boolean,
    _actorId?: string | null,
    reason?: string | null,
  ) {
    const employee = required(employees, identifier, "employee");
    for (const id of permissionIds) {
      const permission = required(permissions, id, "permission");
      employee.permissions = add
        ? [...new Set([...employee.permissions, permission.name])]
        : employee.permissions.filter((name: string) => name !== permission.name);
    }
    employee.history.unshift({
      event: add ? "PERMISSION_GRANTED" : "PERMISSION_REVOKED",
      reason,
      at: new Date().toISOString(),
    });
    return employee;
  }

  async promoteEmployee(identifier: string, input: PromotionInput) {
    const employee = byId(employees, identifier);
    if (!employee) return null;
    const old = { department: employee.department, role: [...employee.roles] };
    Object.assign(employee, {
      department: input.departmentId ?? employee.department,
      designationId: input.designationId,
      levelId: input.levelId,
      teamId: input.teamId,
    });
    if (input.roleIds) employee.roles = input.roleIds;
    const record = { ...input, old, newRoles: [...employee.roles], at: new Date().toISOString() };
    employee.promotions.unshift(record);
    employee.history.unshift({ event: "EMPLOYEE_PROMOTED", ...record });
    return employee;
  }

  async transferEmployee(identifier: string, input: TransferInput) {
    const employee = byId(employees, identifier);
    if (!employee) return null;
    const record = {
      fromDepartment: employee.department,
      toDepartment: input.departmentId,
      fromTeam: employee.teamId,
      toTeam: input.teamId,
      ...input,
      at: new Date().toISOString(),
    };
    employee.department = input.departmentId;
    employee.teamId = input.teamId;
    employee.transfers.unshift(record);
    employee.history.unshift({ event: "EMPLOYEE_TRANSFERRED", ...record });
    return employee;
  }

  async createDelegation(input: DelegationInput) {
    const employee = required(employees, input.employeeId, "employee");
    const permission = required(permissions, input.permissionId, "permission");
    const delegation = {
      id: randomUUID(),
      permission: permission.name,
      ...input,
      employeeId: employee.businessId,
      createdAt: new Date().toISOString(),
      revokedAt: null,
    };
    delegations.push(delegation);
    return delegation;
  }
  async revokeDelegation(identifier: string) {
    const delegation = byId(delegations, identifier);
    if (delegation) delegation.revokedAt = new Date().toISOString();
    return delegation ?? null;
  }
  async effectivePermissions(identifier: string) {
    const employee = required(employees, identifier, "employee");
    if (employee.status !== "ACTIVE") return [];
    const names = new Set<string>(employee.permissions);
    for (const assigned of employee.roles) {
      const role = byId(roles, assigned);
      for (const id of role?.permissionIds ?? [])
        names.add(required(permissions, id, "permission").name);
    }
    for (const delegation of delegations.filter(
      (entry) => entry.employeeId === employee.businessId && !entry.revokedAt,
    ))
      names.add(delegation.permission);
    return [...names].map((name) => {
      const permission = required(permissions, name, "permission");
      return { ...permission, sources: [{ type: "MOCK" }] };
    });
  }
}
