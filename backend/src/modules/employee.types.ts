import type { EmployeeStatus } from "@prisma/client";

export type EmployeeListQuery = {
  page: number;
  limit: number;
  search?: string;
  departmentId?: string | null;
  teamId?: string;
  designationId?: string;
  levelId?: string;
  status?: EmployeeStatus;
  roleId?: string;
  active?: boolean;
  sortBy: "createdAt" | "updatedAt" | "full_name" | "business_id";
  sortOrder: "asc" | "desc";
};

export type EmployeeCreateInput = {
  businessId: string;
  fullName: string;
  email?: string | null;
  mobile?: string | null;
  departmentId?: string | null;
  teamId?: string | null;
  designationId?: string | null;
  levelId?: string | null;
  status?: EmployeeStatus;
  joinedAt?: Date | null;
  photoUrl?: string | null;
  externalAccessAllowed?: boolean;
  vpnRequired?: boolean;
  actorId?: string | null;
  reason?: string | null;
  roleIds?: string[];
};

export type EmployeeUpdateInput = Partial<Omit<EmployeeCreateInput, "businessId" | "roleIds">>;

export type OrganizationItemInput = {
  name: string;
  code?: string | null;
  description?: string | null;
  active?: boolean;
  departmentId?: string | null;
  managerId?: string | null;
  rank?: number;
  level?: string | null;
  actorId?: string | null;
  reason?: string | null;
};

export type RoleInput = {
  name: string;
  code: string;
  scope?: string | null;
  description?: string | null;
  active?: boolean;
  actorId?: string | null;
  reason?: string | null;
};

export type PermissionInput = {
  name: string;
  module: string;
  action: string;
  description?: string | null;
  active?: boolean;
  actorId?: string | null;
  reason?: string | null;
};

export type EmployeeActionInput = {
  actorId?: string | null;
  reason?: string | null;
};

export type EmployeeDestinationScope = {
  departmentId?: string | null;
  teamId?: string | null;
};

export type EmployeeRoleInput = EmployeeActionInput & { roleIds: string[] };
export type EmployeePermissionInput = EmployeeActionInput & { permissionIds: string[] };

export type PromotionInput = EmployeeActionInput & {
  designationId?: string | null;
  levelId?: string | null;
  teamId?: string | null;
  departmentId?: string | null;
  roleIds?: string[];
  effectiveAt: Date;
  approvedById?: string | null;
};

export type TransferInput = EmployeeActionInput & {
  departmentId: string;
  teamId: string;
  designationId?: string | null;
  effectiveAt: Date;
  approvedById?: string | null;
};

export type DelegationInput = EmployeeActionInput & {
  employeeId: string;
  permissionId: string;
  departmentId?: string | null;
  teamId?: string | null;
  expiresAt?: Date | null;
};

export interface EmployeeRepository {
  authorize(
    actorId: string,
    targetEmployeeId?: string,
    roleIds?: string[],
    permissionIds?: string[],
    requireGlobal?: boolean,
    requiredPermissions?: string[],
    destinationScope?: EmployeeDestinationScope,
  ): Promise<void>;
  listEmployees(
    query: EmployeeListQuery,
  ): Promise<{ data: Record<string, unknown>[]; total: number }>;
  getEmployee(identifier: string): Promise<Record<string, unknown> | null>;
  createEmployee(input: EmployeeCreateInput): Promise<Record<string, unknown>>;
  updateEmployee(
    identifier: string,
    input: EmployeeUpdateInput,
  ): Promise<Record<string, unknown> | null>;
  setEmployeeStatus(
    identifier: string,
    status: EmployeeStatus,
    input: EmployeeActionInput,
  ): Promise<Record<string, unknown> | null>;
  listOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    departmentId?: string,
  ): Promise<Record<string, unknown>[]>;
  saveOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    input: OrganizationItemInput,
    identifier?: string,
  ): Promise<Record<string, unknown>>;
  listRoles(): Promise<Record<string, unknown>[]>;
  saveRole(input: RoleInput, identifier?: string): Promise<Record<string, unknown>>;
  listPermissions(): Promise<Record<string, unknown>[]>;
  savePermission(input: PermissionInput, identifier?: string): Promise<Record<string, unknown>>;
  getRole(identifier: string): Promise<Record<string, unknown> | null>;
  changeRolePermissions(
    roleId: string,
    permissionIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ): Promise<Record<string, unknown>[]>;
  changeEmployeeRoles(
    employeeId: string,
    roleIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ): Promise<Record<string, unknown>>;
  replaceEmployeeRoles(
    employeeId: string,
    roleIds: string[],
    actorId?: string | null,
    reason?: string | null,
  ): Promise<Record<string, unknown>>;
  changeEmployeePermissions(
    employeeId: string,
    permissionIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ): Promise<Record<string, unknown>>;
  promoteEmployee(
    identifier: string,
    input: PromotionInput,
  ): Promise<Record<string, unknown> | null>;
  transferEmployee(
    identifier: string,
    input: TransferInput,
  ): Promise<Record<string, unknown> | null>;
  createDelegation(input: DelegationInput): Promise<Record<string, unknown>>;
  revokeDelegation(
    identifier: string,
    actorId?: string | null,
    reason?: string | null,
  ): Promise<Record<string, unknown> | null>;
  effectivePermissions(identifier: string): Promise<Record<string, unknown>[]>;
}

export class EmployeeRepositoryError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message = code,
  ) {
    super(message);
    this.name = "EmployeeRepositoryError";
  }
}
