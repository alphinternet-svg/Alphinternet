import { EmployeeStatus } from "@prisma/client";

import { EmployeeRepositoryError } from "./employee.types.js";
import type {
  DelegationInput,
  EmployeeActionInput,
  EmployeeCreateInput,
  EmployeeDestinationScope,
  EmployeeListQuery,
  EmployeePermissionInput,
  EmployeeRepository,
  EmployeeRoleInput,
  EmployeeUpdateInput,
  OrganizationItemInput,
  PermissionInput,
  PromotionInput,
  RoleInput,
  TransferInput,
} from "./employee.types.js";

export class EmployeeServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "EmployeeServiceError";
  }
}

function translate(error: unknown): never {
  if (error instanceof EmployeeRepositoryError) {
    throw new EmployeeServiceError(error.code, error.message, error.statusCode);
  }
  throw error;
}

const allowedTransitions: Record<EmployeeStatus, readonly EmployeeStatus[]> = {
  NEW: ["ACTIVE", "INACTIVE", "SUSPENDED", "TERMINATED"],
  ACTIVE: ["INACTIVE", "ON_LEAVE", "SUSPENDED", "TERMINATED"],
  ON_LEAVE: ["ACTIVE", "INACTIVE", "SUSPENDED", "TERMINATED"],
  SUSPENDED: ["ACTIVE", "INACTIVE", "TERMINATED"],
  INACTIVE: ["ACTIVE", "TERMINATED"],
  TERMINATED: ["ACTIVE"],
};

export class EmployeeService {
  constructor(private readonly repository: EmployeeRepository) {}

  list(query: EmployeeListQuery) {
    return this.repository.listEmployees(query);
  }

  async get(identifier: string) {
    try {
      const employee = await this.repository.getEmployee(identifier);
      if (!employee)
        throw new EmployeeServiceError("employee_not_found", "Employee was not found.", 404);
      return employee;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  async create(input: EmployeeCreateInput) {
    try {
      if (input.roleIds?.length && input.actorId) {
        await this.repository.authorize(input.actorId, undefined, input.roleIds, [], true);
      }
      return await this.repository.createEmployee(input);
    } catch (error) {
      translate(error);
    }
  }

  async update(identifier: string, input: EmployeeUpdateInput) {
    try {
      if (input.actorId) await this.repository.authorize(input.actorId, identifier);
      const employee = await this.repository.updateEmployee(identifier, input);
      if (!employee)
        throw new EmployeeServiceError("employee_not_found", "Employee was not found.", 404);
      return employee;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  async setStatus(identifier: string, status: EmployeeStatus, input: EmployeeActionInput) {
    try {
      if (!input.actorId) {
        throw new EmployeeServiceError(
          "actor_required",
          "An authenticated employee is required to change employee status.",
          401,
        );
      }
      await this.repository.authorize(
        input.actorId,
        identifier,
        [],
        [],
        false,
        ["employees.manage", "hr.status.manage"],
      );
      const current = await this.get(identifier);
      if (current.status === status) return current;
      if (!allowedTransitions[current.status as EmployeeStatus].includes(status)) {
        throw new EmployeeServiceError(
          "invalid_status_transition",
          `An employee cannot move from ${current.status} to ${status}.`,
          409,
        );
      }
      const employee = await this.repository.setEmployeeStatus(identifier, status, input);
      if (!employee)
        throw new EmployeeServiceError("employee_not_found", "Employee was not found.", 404);
      return employee;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  organization(kind: "departments" | "teams" | "designations" | "levels", departmentId?: string) {
    return this.repository.listOrganization(kind, departmentId);
  }

  async saveOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    input: OrganizationItemInput,
    identifier?: string,
  ) {
    try {
      await this.repository.authorize(input.actorId ?? "", undefined, [], [], true);
      return await this.repository.saveOrganization(kind, input, identifier);
    } catch (error) {
      translate(error);
    }
  }

  roles() {
    return this.repository.listRoles();
  }

  async saveRole(input: RoleInput, identifier?: string) {
    try {
      await this.repository.authorize(input.actorId ?? "", undefined, [], [], true);
      return await this.repository.saveRole(input, identifier);
    } catch (error) {
      translate(error);
    }
  }

  permissions() {
    return this.repository.listPermissions();
  }

  async savePermission(input: PermissionInput, identifier?: string) {
    try {
      await this.repository.authorize(input.actorId ?? "", undefined, [], [], true);
      return await this.repository.savePermission(input, identifier);
    } catch (error) {
      translate(error);
    }
  }

  async role(identifier: string) {
    const role = await this.repository.getRole(identifier);
    if (!role) throw new EmployeeServiceError("role_not_found", "Role was not found.", 404);
    return role;
  }

  async changeRolePermissions(
    roleId: string,
    permissionIds: string[],
    add: boolean,
    input: EmployeeActionInput,
  ) {
    try {
      await this.repository.authorize(input.actorId ?? "", undefined, [], [], true);
      return await this.repository.changeRolePermissions(
        roleId,
        permissionIds,
        add,
        input.actorId,
        input.reason,
      );
    } catch (error) {
      translate(error);
    }
  }

  async changeEmployeeRoles(identifier: string, input: EmployeeRoleInput, add: boolean) {
    try {
      await this.repository.authorize(input.actorId ?? "", identifier, input.roleIds);
      return await this.repository.changeEmployeeRoles(
        identifier,
        input.roleIds,
        add,
        input.actorId,
        input.reason,
      );
    } catch (error) {
      translate(error);
    }
  }

  async replaceEmployeeRoles(identifier: string, input: EmployeeRoleInput) {
    try {
      await this.repository.authorize(input.actorId ?? "", identifier, input.roleIds);
      return await this.repository.replaceEmployeeRoles(
        identifier,
        input.roleIds,
        input.actorId,
        input.reason,
      );
    } catch (error) {
      translate(error);
    }
  }

  async changeEmployeePermissions(
    identifier: string,
    input: EmployeePermissionInput,
    add: boolean,
  ) {
    try {
      await this.repository.authorize(input.actorId ?? "", identifier, [], input.permissionIds);
      return await this.repository.changeEmployeePermissions(
        identifier,
        input.permissionIds,
        add,
        input.actorId,
        input.reason,
      );
    } catch (error) {
      translate(error);
    }
  }

  async promote(identifier: string, input: PromotionInput) {
    try {
      const destinationScope: EmployeeDestinationScope = {
        departmentId: input.departmentId,
        teamId: input.teamId,
      };
      await this.repository.authorize(
        input.actorId ?? "",
        identifier,
        input.roleIds ?? [],
        [],
        false,
        [],
        destinationScope,
      );
      const employee = await this.repository.promoteEmployee(identifier, input);
      if (!employee)
        throw new EmployeeServiceError("employee_not_found", "Employee was not found.", 404);
      return employee;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  async transfer(identifier: string, input: TransferInput) {
    try {
      await this.repository.authorize(
        input.actorId ?? "",
        identifier,
        [],
        [],
        false,
        [],
        { departmentId: input.departmentId, teamId: input.teamId },
      );
      const employee = await this.repository.transferEmployee(identifier, input);
      if (!employee)
        throw new EmployeeServiceError("employee_not_found", "Employee was not found.", 404);
      return employee;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  async delegate(input: DelegationInput) {
    try {
      await this.repository.authorize(
        input.actorId ?? "",
        input.employeeId,
        [],
        [input.permissionId],
      );
      return await this.repository.createDelegation(input);
    } catch (error) {
      translate(error);
    }
  }

  async revokeDelegation(identifier: string, input: EmployeeActionInput) {
    try {
      await this.repository.authorize(input.actorId ?? "", undefined, [], [], true);
      const delegation = await this.repository.revokeDelegation(
        identifier,
        input.actorId,
        input.reason,
      );
      if (!delegation)
        throw new EmployeeServiceError(
          "delegation_not_found",
          "Permission delegation was not found.",
          404,
        );
      return delegation;
    } catch (error) {
      if (error instanceof EmployeeServiceError) throw error;
      translate(error);
    }
  }

  async effectivePermissions(identifier: string) {
    try {
      return await this.repository.effectivePermissions(identifier);
    } catch (error) {
      translate(error);
    }
  }
}
