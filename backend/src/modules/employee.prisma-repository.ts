import { AuditAction, EmployeeStatus, Prisma } from "@prisma/client";

import { prisma } from "../database/prisma.js";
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
import {
  assertEmployeeDestinationManagedBy,
  employeeScopeIsManagedBy,
} from "./employee-scope.js";

const employeeSelect = {
  id: true,
  business_id: true,
  full_name: true,
  email: true,
  mobile: true,
  status: true,
  access_state: true,
  external_access_allowed: true,
  vpn_required: true,
  photo_url: true,
  joined_at: true,
  terminated_at: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, code: true, name: true, active: true } },
  team: { select: { id: true, code: true, name: true, active: true } },
  designation: { select: { id: true, name: true, level: true, active: true } },
  level: { select: { id: true, name: true, rank: true, active: true } },
  roles: {
    where: { active: true, role: { active: true, deletedAt: null } },
    select: {
      id: true,
      active: true,
      createdAt: true,
      role: { select: { id: true, name: true, code: true, scope: true } },
    },
  },
  permissions: {
    where: { active: true, permission: { active: true, deletedAt: null } },
    select: {
      id: true,
      createdAt: true,
      permission: { select: { id: true, name: true, module: true, action: true } },
      grantor: { select: { business_id: true, full_name: true } },
    },
  },
  history: { orderBy: { createdAt: "desc" as const }, take: 100 },
  role_history: { orderBy: { createdAt: "desc" as const }, take: 100 },
  promotions: { orderBy: { createdAt: "desc" as const }, take: 50 },
  transfers: { orderBy: { createdAt: "desc" as const }, take: 50 },
  permission_delegations_received: {
    where: { revoked_at: null },
    include: { permission: { select: { id: true, name: true } } },
  },
} satisfies Prisma.EmployeeSelect;

type Tx = Prisma.TransactionClient;
type DbClient = typeof prisma | Tx;
type EmployeeDetail = Prisma.EmployeeGetPayload<{ select: typeof employeeSelect }>;

function employeeView(employee: EmployeeDetail): Record<string, unknown> {
  const primaryRole = employee.roles[0]?.role;
  return {
    ...employee,
    id: employee.business_id,
    businessId: employee.business_id,
    fullName: employee.full_name,
    accessState: employee.access_state,
    externalAccessAllowed: employee.external_access_allowed,
    vpnRequired: employee.vpn_required,
    photoUrl: employee.photo_url,
    joinedAt: employee.joined_at,
    terminatedAt: employee.terminated_at,
    department: employee.department?.name ?? "",
    teamName: employee.team?.name ?? "",
    designationName: employee.designation?.name ?? "",
    levelName: employee.level?.name ?? "",
    role: primaryRole?.code ?? primaryRole?.name ?? "",
    effectiveRoleNames: employee.roles.map(({ role }) => role.code ?? role.name),
    permissionNames: employee.permissions.map(({ permission }) => permission.name),
  };
}

function identify(identifier: string) {
  return { OR: [{ id: identifier }, { business_id: identifier }] };
}

function namedIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { name: identifier }] };
}

function codedIdentifier(identifier: string) {
  return { OR: [{ id: identifier }, { code: identifier }, { name: identifier }] };
}

async function employeeRef(client: DbClient, identifier?: string | null, required = false) {
  if (!identifier) {
    if (required) throw new EmployeeRepositoryError("employee_reference_required", 400);
    return null;
  }
  const employee = await client.employee.findFirst({
    where: { ...identify(identifier), deletedAt: null },
    select: {
      id: true,
      business_id: true,
      full_name: true,
      department_id: true,
      team_id: true,
      status: true,
    },
  });
  if (!employee)
    throw new EmployeeRepositoryError("employee_not_found", 404, "Employee was not found.");
  return employee;
}

async function actorRef(client: DbClient, identifier?: string | null) {
  const actor = await employeeRef(client, identifier);
  if (actor && actor.status !== "ACTIVE") {
    throw new EmployeeRepositoryError("actor_inactive", 403, "The acting employee is not active.");
  }
  return actor;
}

async function roleRefs(client: DbClient, identifiers: string[]) {
  if (identifiers.length !== new Set(identifiers).size) {
    throw new EmployeeRepositoryError(
      "duplicate_role_assignment",
      409,
      "Duplicate role IDs are not allowed.",
    );
  }
  const roles = await client.role.findMany({
    where: {
      OR: identifiers.flatMap((value) => [{ id: value }, { code: value }, { name: value }]),
      active: true,
      deletedAt: null,
    },
    select: { id: true, code: true, name: true, scope: true },
  });
  if (roles.length !== new Set(identifiers).size) {
    throw new EmployeeRepositoryError(
      "invalid_role_reference",
      400,
      "One or more active roles were not found.",
    );
  }
  return roles;
}

async function permissionRefs(client: DbClient, identifiers: string[]) {
  if (identifiers.length !== new Set(identifiers).size) {
    throw new EmployeeRepositoryError(
      "duplicate_permission_assignment",
      409,
      "Duplicate permission IDs are not allowed.",
    );
  }
  const permissions = await client.permission.findMany({
    where: {
      OR: identifiers.flatMap((value) => [{ id: value }, { name: value }]),
      active: true,
      deletedAt: null,
    },
    select: { id: true, name: true, module: true, action: true },
  });
  if (permissions.length !== new Set(identifiers).size) {
    throw new EmployeeRepositoryError(
      "invalid_permission_reference",
      400,
      "One or more active permissions were not found.",
    );
  }
  return permissions;
}

async function audit(
  tx: Tx,
  input: {
    actorId?: string | null;
    action: AuditAction;
    module: string;
    entityType: string;
    entityId?: string | null;
    oldValue?: Prisma.InputJsonValue;
    newValue?: Prisma.InputJsonValue;
    reason?: string | null;
  },
) {
  const actor = await actorRef(tx, input.actorId);
  await tx.auditLog.create({
    data: {
      actor_id: actor?.id,
      actor_name: actor?.full_name,
      action: input.action,
      module: input.module,
      entity_type: input.entityType,
      entity_id: input.entityId,
      old_value: input.oldValue,
      new_value: input.newValue,
      reason: input.reason,
    },
  });
}

async function history(
  tx: Tx,
  employeeId: string,
  event: string,
  details: unknown,
  actorId?: string | null,
) {
  const actor = await actorRef(tx, actorId);
  await tx.employeeHistory.create({
    data: {
      employee_id: employeeId,
      actor_id: actor?.id,
      event,
      details: JSON.stringify(details),
    },
  });
}

function conflict(error: unknown): never {
  if (error instanceof EmployeeRepositoryError) throw error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      throw new EmployeeRepositoryError(
        "duplicate_value",
        409,
        "A record with one of these unique values already exists.",
      );
    }
    if (error.code === "P2003" || error.code === "P2025") {
      throw new EmployeeRepositoryError(
        "invalid_reference",
        400,
        "One or more referenced records are invalid.",
      );
    }
  }
  throw error;
}

export class PrismaEmployeeRepository implements EmployeeRepository {
  async authorize(
    actorIdentifier: string,
    targetIdentifier?: string,
    roleIds: string[] = [],
    permissionIds: string[] = [],
    requireGlobal = false,
    requiredPermissions: string[] = [],
    destinationScope?: EmployeeDestinationScope,
  ): Promise<void> {
    const actor = await prisma.employee.findFirst({
      where: { ...identify(actorIdentifier), status: "ACTIVE", deletedAt: null },
      select: { id: true, department_id: true, team_id: true },
    });
    if (!actor)
      throw new EmployeeRepositoryError(
        "active_actor_required",
        403,
        "An active acting employee is required.",
      );

    const [roles, direct] = await Promise.all([
      prisma.employeeRole.findMany({
        where: { employee_id: actor.id, active: true, role: { active: true, deletedAt: null } },
        select: {
          role: {
            select: {
              id: true,
              code: true,
              name: true,
              permissions: { select: { permission: { select: { id: true, name: true } } } },
            },
          },
        },
      }),
      prisma.employeePermission.findMany({
        where: {
          employee_id: actor.id,
          active: true,
          permission: { active: true, deletedAt: null },
        },
        select: { permission: { select: { id: true, name: true } } },
      }),
    ]);
    const roleCodes = roles.map(({ role }) => (role.code ?? role.name).toUpperCase());
    const effectivePermissions = new Set([
      ...roles.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.name)),
      ...direct.map(({ permission }) => permission.name),
    ]);
    if (
      requiredPermissions.length > 0 &&
      !requiredPermissions.some((permission) => effectivePermissions.has(permission))
    ) {
      throw new EmployeeRepositoryError(
        "employee_lifecycle_permission_required",
        403,
        "Employee lifecycle changes require employees.manage or hr.status.manage permission.",
      );
    }
    const global =
      roleCodes.some((code) =>
        ["SUPER_ADMIN", "SYSTEM_ADMIN", "ADMIN", "RBAC_ADMIN"].includes(code),
      ) ||
      roles.some(({ role }) =>
        role.permissions.some(({ permission }) => permission.name === "rbac.manage"),
      ) ||
      direct.some(({ permission }) => permission.name === "rbac.manage");
    if (global) return;
    if (requireGlobal)
      throw new EmployeeRepositoryError(
        "global_rbac_permission_required",
        403,
        "Global RBAC administrator permission is required.",
      );
    if (!targetIdentifier)
      throw new EmployeeRepositoryError(
        "manager_scope_required",
        403,
        "A managed employee scope is required.",
      );

    const target = await prisma.employee.findFirst({
      where: { ...identify(targetIdentifier), deletedAt: null },
      select: {
        id: true,
        department_id: true,
        team_id: true,
        team: { select: { id: true, code: true, name: true, manager_id: true, department_id: true } },
        department: { select: { id: true, code: true, name: true, manager_id: true } },
      },
    });
    if (!target)
      throw new EmployeeRepositoryError("employee_not_found", 404, "Employee was not found.");
    const managerIdentity = {
      employeeId: actor.id,
      departmentId: actor.department_id,
      teamId: actor.team_id,
    };
    const inScope = employeeScopeIsManagedBy(managerIdentity, {
      departmentId: target.department_id,
      departmentManagerId: target.department?.manager_id ?? null,
      teamId: target.team_id,
      teamManagerId: target.team?.manager_id ?? null,
      teamDepartmentId: target.team?.department_id ?? null,
    });
    if (!inScope)
      throw new EmployeeRepositoryError(
        "employee_scope_forbidden",
        403,
        "The employee is outside the acting manager's scope.",
      );

    if (destinationScope) {
      const [requestedDepartment, requestedTeam] = await Promise.all([
        destinationScope.departmentId
          ? prisma.department.findFirst({
              where: { ...codedIdentifier(destinationScope.departmentId), active: true, deletedAt: null },
              select: { id: true, manager_id: true },
            })
          : Promise.resolve(null),
        destinationScope.teamId
          ? prisma.team.findFirst({
              where: { ...codedIdentifier(destinationScope.teamId), active: true, deletedAt: null },
              select: { id: true, department_id: true, manager_id: true },
            })
          : Promise.resolve(null),
      ]);
      if (destinationScope.departmentId && !requestedDepartment) {
        throw new EmployeeRepositoryError("department_not_found", 404, "Department was not found.");
      }
      if (destinationScope.teamId && !requestedTeam) {
        throw new EmployeeRepositoryError("team_not_found", 404, "Team was not found.");
      }

      const destinationDepartmentId =
        requestedDepartment?.id ?? requestedTeam?.department_id ?? target.department_id;
      const destinationTeam = requestedTeam ?? (target.team ? {
        id: target.team.id,
        department_id: target.team.department_id,
        manager_id: target.team.manager_id,
      } : null);
      const destinationDepartment = requestedDepartment ?? (destinationTeam && destinationDepartmentId
        ? await prisma.department.findUnique({
            where: { id: destinationDepartmentId },
            select: { id: true, manager_id: true },
          })
        : null);
      if (destinationTeam && destinationTeam.department_id !== destinationDepartmentId) {
        throw new EmployeeRepositoryError(
          "employee_destination_scope_forbidden",
          403,
          "The destination team does not belong to the destination department.",
        );
      }
      assertEmployeeDestinationManagedBy(managerIdentity, {
        departmentId: destinationDepartmentId,
        departmentManagerId: destinationDepartment?.manager_id ?? null,
        teamId: destinationTeam?.id ?? null,
        teamManagerId: destinationTeam?.manager_id ?? null,
        teamDepartmentId: destinationTeam?.department_id ?? null,
      });
    }

    const allowedScopeNames = new Set(
      [target.team?.code, target.team?.name, target.department?.code, target.department?.name]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.toUpperCase()),
    );
    if (roleIds.length) {
      const requestedRoles = await roleRefs(prisma, roleIds);
      for (const role of requestedRoles) {
        const code = (role.code ?? role.name).toUpperCase();
        if (
          ["SUPER_ADMIN", "SYSTEM_ADMIN", "ADMIN", "RBAC_ADMIN"].includes(code) ||
          !role.scope ||
          !allowedScopeNames.has(role.scope.toUpperCase())
        ) {
          throw new EmployeeRepositoryError(
            "role_scope_forbidden",
            403,
            "The role is outside the acting manager's grantable scope.",
          );
        }
      }
    }
    if (permissionIds.length) {
      const requested = await permissionRefs(prisma, permissionIds);
      const available = new Set([
        ...roles.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.id)),
        ...direct.map(({ permission }) => permission.id),
      ]);
      for (const permission of requested) {
        if (
          !available.has(permission.id) ||
          permission.name === "rbac.manage" ||
          permission.name.startsWith("rbac.") ||
          permission.name.startsWith("employees.roles.")
        ) {
          throw new EmployeeRepositoryError(
            "permission_scope_forbidden",
            403,
            "The permission is outside the acting manager's grantable scope.",
          );
        }
      }
    }
  }

  async listEmployees(query: EmployeeListQuery) {
    const where: Prisma.EmployeeWhereInput = {
      deletedAt: null,
      ...(query.search
        ? {
            OR: [
              { business_id: { contains: query.search, mode: "insensitive" } },
              { full_name: { contains: query.search, mode: "insensitive" } },
              { email: { contains: query.search, mode: "insensitive" } },
              { mobile: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(query.departmentId ? { department: { is: codedIdentifier(query.departmentId) } } : {}),
      ...(query.teamId ? { team: { is: codedIdentifier(query.teamId) } } : {}),
      ...(query.designationId ? { designation: { is: { id: query.designationId } } } : {}),
      ...(query.levelId ? { level: { is: { id: query.levelId } } } : {}),
      AND: [
        ...(query.status ? [{ status: query.status }] : []),
        ...(query.active === undefined
          ? []
          : [{ status: query.active ? ("ACTIVE" as const) : { not: "ACTIVE" as const } }]),
      ],
      ...(query.roleId
        ? { roles: { some: { active: true, role: { is: codedIdentifier(query.roleId) } } } }
        : {}),
    };
    const [data, total] = await prisma.$transaction([
      prisma.employee.findMany({
        where,
        select: employeeSelect,
        orderBy: { [query.sortBy]: query.sortOrder },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.employee.count({ where }),
    ]);
    return { data: data.map(employeeView), total };
  }

  async getEmployee(identifier: string) {
    const employee = await prisma.employee.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: employeeSelect,
    });
    if (!employee) return null;
    const accessHistory = await prisma.auditLog.findMany({
      where: {
        module: { in: ["employees", "rbac"] },
        entity_id: { in: [employee.id, employee.business_id] },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        action: true,
        module: true,
        entity_type: true,
        old_value: true,
        new_value: true,
        reason: true,
        createdAt: true,
        actor: { select: { business_id: true, full_name: true } },
      },
    });
    return {
      ...employeeView(employee),
      accessHistory,
      effectivePermissions: await this.effectivePermissions(identifier),
    };
  }

  async createEmployee(input: EmployeeCreateInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const actor = await actorRef(tx, input.actorId);
        const refs = await this.resolveOrgRefs(tx, input);
        const roles = await roleRefs(tx, input.roleIds ?? []);
        const employee = await tx.employee.create({
          data: {
            business_id: input.businessId,
            full_name: input.fullName,
            email: input.email,
            mobile: input.mobile,
            department_id: refs.department?.id,
            team_id: refs.team?.id,
            designation_id: refs.designation?.id,
            level_id: refs.level?.id,
            status: input.status ?? "NEW",
            joined_at: input.joinedAt,
            photo_url: input.photoUrl,
            external_access_allowed: input.externalAccessAllowed ?? false,
            vpn_required: input.vpnRequired ?? true,
            access_state: input.status === "ACTIVE" ? "ACTIVE" : "INACTIVE",
            roles: {
              create: roles.map((role) => ({
                role_id: role.id,
                assigned_by_id: actor?.id,
                reason: input.reason,
              })),
            },
          },
          select: { id: true, business_id: true, full_name: true, status: true },
        });
        await history(
          tx,
          employee.id,
          "EMPLOYEE_CREATED",
          { businessId: employee.business_id },
          actor?.id,
        );
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.CREATE,
          module: "employees",
          entityType: "Employee",
          entityId: employee.business_id,
          newValue: {
            businessId: employee.business_id,
            fullName: employee.full_name,
            status: employee.status,
          },
          reason: input.reason,
        });
        return this.getEmployeeInTransaction(tx, employee.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async updateEmployee(identifier: string, input: EmployeeUpdateInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, identifier);
        if (!employee) return null;
        const actor = await actorRef(tx, input.actorId);
        const refs = await this.resolveOrgRefs(tx, input);
        const resultingTeamId = refs.team?.id ?? employee.team_id;
        const resultingDepartmentId = refs.department?.id ?? employee.department_id;
        if (resultingTeamId) {
          const resultingTeam = await tx.team.findUnique({
            where: { id: resultingTeamId },
            select: { department_id: true },
          });
          if (resultingTeam && resultingDepartmentId !== resultingTeam.department_id) {
            throw new EmployeeRepositoryError(
              "team_department_mismatch",
              400,
              "The employee's team must belong to the selected department.",
            );
          }
        }
        const oldValue = {
          fullName: employee.full_name,
          email: employee.email,
          mobile: employee.mobile,
          departmentId: employee.department_id,
          teamId: employee.team_id,
          designationId: employee.designation_id,
          levelId: employee.level_id,
          status: employee.status,
        };
        const updated = await tx.employee.update({
          where: { id: employee.id },
          data: {
            ...(input.fullName !== undefined ? { full_name: input.fullName } : {}),
            ...(input.email !== undefined ? { email: input.email } : {}),
            ...(input.mobile !== undefined ? { mobile: input.mobile } : {}),
            ...(input.departmentId !== undefined
              ? { department_id: refs.department?.id ?? null }
              : {}),
            ...(input.teamId !== undefined ? { team_id: refs.team?.id ?? null } : {}),
            ...(input.designationId !== undefined
              ? { designation_id: refs.designation?.id ?? null }
              : {}),
            ...(input.levelId !== undefined ? { level_id: refs.level?.id ?? null } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.joinedAt !== undefined ? { joined_at: input.joinedAt } : {}),
            ...(input.photoUrl !== undefined ? { photo_url: input.photoUrl } : {}),
            ...(input.externalAccessAllowed !== undefined
              ? { external_access_allowed: input.externalAccessAllowed }
              : {}),
            ...(input.vpnRequired !== undefined ? { vpn_required: input.vpnRequired } : {}),
          },
          select: { id: true, business_id: true, full_name: true },
        });
        await history(tx, employee.id, "EMPLOYEE_UPDATED", { oldValue, changes: input }, actor?.id);
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.UPDATE,
          module: "employees",
          entityType: "Employee",
          entityId: employee.business_id,
          oldValue: oldValue as Prisma.InputJsonValue,
          newValue: input as Prisma.InputJsonValue,
          reason: input.reason,
        });
        return this.getEmployeeInTransaction(tx, updated.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async setEmployeeStatus(identifier: string, status: EmployeeStatus, input: EmployeeActionInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, identifier);
        if (!employee) return null;
        if (employee.status === "TERMINATED" && status !== "ACTIVE") {
          throw new EmployeeRepositoryError(
            "invalid_status_transition",
            409,
            "A terminated employee must be explicitly reactivated before status changes.",
          );
        }
        const actor = await actorRef(tx, input.actorId);
        const deactivating = status !== "ACTIVE";
        const changed = await tx.employee.update({
          where: { id: employee.id },
          data: {
            status,
            access_state: deactivating ? "INACTIVE" : "ACTIVE",
            terminated_at:
              status === "TERMINATED"
                ? new Date()
                : status === "ACTIVE"
                  ? null
                  : employee.terminated_at,
            panel_access_revoked: deactivating,
            vpn_access_revoked: deactivating,
            session_revoked: deactivating,
          },
          select: { id: true, business_id: true, status: true },
        });
        if (deactivating) {
          await tx.employeeSession.updateMany({
            where: { employee_id: employee.id, revoked_at: null },
            data: { revoked_at: new Date() },
          });
          if (status !== "ON_LEAVE") {
            await tx.employeeRole.updateMany({
              where: { employee_id: employee.id, active: true },
              data: { active: false, revoked_at: new Date() },
            });
            await tx.employeePermission.updateMany({
              where: { employee_id: employee.id, active: true },
              data: { active: false, revoked_at: new Date() },
            });
          }
          await tx.ticketAssignment.updateMany({
            where: { employee_id: employee.id, unassigned_at: null },
            data: { unassigned_at: new Date(), status: "EMPLOYEE_INACTIVE" },
          });
          await tx.leadAssignment.updateMany({
            where: { employee_id: employee.id, status: { in: ["ASSIGNED", "ACTIVE"] } },
            data: { status: "EMPLOYEE_INACTIVE" },
          });
          await tx.lead.updateMany({
            where: { assigned_employee_id: employee.id, deletedAt: null },
            data: { assigned_employee_id: null },
          });
          await tx.permissionDelegation.updateMany({
            where: {
              OR: [{ delegated_to_id: employee.id }, { delegated_by_id: employee.id }],
              revoked_at: null,
            },
            data: { revoked_at: new Date() },
          });
        }
        await history(
          tx,
          employee.id,
          status === "TERMINATED" ? "EMPLOYEE_TERMINATED" : "EMPLOYEE_STATUS_CHANGED",
          { from: employee.status, to: status },
          actor?.id,
        );
        await audit(tx, {
          actorId: actor?.id,
          action:
            status === "TERMINATED" ? AuditAction.EMPLOYEE_TERMINATION : AuditAction.STATUS_CHANGE,
          module: "employees",
          entityType: "Employee",
          entityId: employee.business_id,
          oldValue: { status: employee.status, accessState: employee.access_state },
          newValue: {
            status,
            accessState: changed.status === "ACTIVE" ? "ACTIVE" : "INACTIVE",
            panelAccessRevoked: deactivating,
            vpnAccessRevoked: deactivating,
          },
          reason: input.reason,
        });
        return this.getEmployeeInTransaction(tx, changed.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async listOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    departmentId?: string,
  ) {
    if (kind === "departments") {
      return prisma.department.findMany({
        where: { deletedAt: null },
        include: { _count: { select: { employees: true, teams: true } } },
        orderBy: { name: "asc" },
      }) as unknown as Record<string, unknown>[];
    }
    if (kind === "teams") {
      const departments = departmentId ? { is: codedIdentifier(departmentId) } : undefined;
      return prisma.team.findMany({
        where: { deletedAt: null, ...(departments ? { department: departments } : {}) },
        include: {
          department: { select: { id: true, code: true, name: true } },
          manager: { select: { id: true, business_id: true, full_name: true } },
          _count: { select: { members: true } },
        },
        orderBy: { name: "asc" },
      }) as unknown as Record<string, unknown>[];
    }
    if (kind === "designations")
      return prisma.designation.findMany({
        where: { deletedAt: null },
        orderBy: { name: "asc" },
      }) as unknown as Record<string, unknown>[];
    return prisma.level.findMany({
      where: { deletedAt: null },
      orderBy: { rank: "asc" },
    }) as unknown as Record<string, unknown>[];
  }

  async saveOrganization(
    kind: "departments" | "teams" | "designations" | "levels",
    input: OrganizationItemInput,
    identifier?: string,
  ) {
    try {
      return await prisma.$transaction(async (tx) => {
        const actor = await actorRef(tx, input.actorId);
        if (kind === "departments") {
          const manager = await employeeRef(tx, input.managerId);
          const data = {
            name: input.name,
            code: input.code,
            manager_id: manager?.id ?? null,
            description: input.description,
            active: input.active ?? true,
          };
          const record = identifier
            ? await tx.department.update({ where: { id: identifier }, data })
            : await tx.department.create({ data });
          await audit(tx, {
            actorId: actor?.id,
            action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
            module: "employees",
            entityType: "Department",
            entityId: record.code ?? record.id,
            newValue: data as Prisma.InputJsonValue,
          });
          return record as unknown as Record<string, unknown>;
        }
        if (kind === "teams") {
          if (!input.departmentId)
            throw new EmployeeRepositoryError(
              "team_department_required",
              400,
              "Teams must belong to a department.",
            );
          const department = await tx.department.findFirst({
            where: { ...codedIdentifier(input.departmentId), active: true, deletedAt: null },
            select: { id: true },
          });
          if (!department) throw new EmployeeRepositoryError("department_not_found", 404);
          const manager = await employeeRef(tx, input.managerId);
          const data = {
            name: input.name,
            code: input.code,
            department_id: department.id,
            manager_id: manager?.id,
            active: input.active ?? true,
          };
          const record = identifier
            ? await tx.team.update({ where: { id: identifier }, data })
            : await tx.team.create({ data });
          await audit(tx, {
            actorId: actor?.id,
            action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
            module: "employees",
            entityType: "Team",
            entityId: record.code ?? record.id,
            newValue: data as Prisma.InputJsonValue,
          });
          return record as unknown as Record<string, unknown>;
        }
        if (kind === "designations") {
          const resolvedDepartment = input.departmentId
            ? await tx.department.findFirst({
                where: { ...codedIdentifier(input.departmentId), active: true, deletedAt: null },
                select: { id: true, name: true, code: true },
              })
            : null;
          const data = {
            name: input.name,
            level: input.level ?? null,
            department: resolvedDepartment?.name ?? input.departmentId ?? input.description ?? null,
            active: input.active ?? true,
          };
          const record = identifier
            ? await tx.designation.update({ where: { id: identifier }, data })
            : await tx.designation.create({ data });
          await audit(tx, {
            actorId: actor?.id,
            action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
            module: "employees",
            entityType: "Designation",
            entityId: record.id,
            newValue: data as Prisma.InputJsonValue,
          });
          return record as unknown as Record<string, unknown>;
        }
        const data = {
          name: input.name,
          rank: input.rank ?? 1,
          description: input.description,
          active: input.active ?? true,
        };
        const record = identifier
          ? await tx.level.update({ where: { id: identifier }, data })
          : await tx.level.create({ data });
        await audit(tx, {
          actorId: actor?.id,
          action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
          module: "employees",
          entityType: "Level",
          entityId: record.id,
          newValue: data as Prisma.InputJsonValue,
        });
        return record as unknown as Record<string, unknown>;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async listRoles() {
    return prisma.role.findMany({
      where: { deletedAt: null },
      include: {
        permissions: {
          where: { permission: { active: true, deletedAt: null } },
          include: { permission: true },
        },
        _count: { select: { employee_roles: true } },
      },
      orderBy: { name: "asc" },
    }) as unknown as Record<string, unknown>[];
  }

  async saveRole(input: RoleInput, identifier?: string) {
    try {
      return await prisma.$transaction(async (tx) => {
        const data = {
          name: input.name,
          code: input.code,
          scope: input.scope,
          description: input.description,
          active: input.active ?? true,
        };
        const record = identifier
          ? await tx.role.update({ where: { id: identifier }, data })
          : await tx.role.create({ data });
        await audit(tx, {
          actorId: input.actorId,
          action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
          module: "rbac",
          entityType: "Role",
          entityId: record.code ?? record.id,
          newValue: data as Prisma.InputJsonValue,
          reason: input.reason,
        });
        return record as unknown as Record<string, unknown>;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async listPermissions() {
    return prisma.permission.findMany({
      where: { deletedAt: null },
      include: { _count: { select: { roles: true, employee_permissions: true } } },
      orderBy: { name: "asc" },
    }) as unknown as Record<string, unknown>[];
  }

  async savePermission(input: PermissionInput, identifier?: string) {
    try {
      return await prisma.$transaction(async (tx) => {
        const data = {
          name: input.name,
          module: input.module,
          action: input.action,
          area: input.module,
          description: input.description,
          active: input.active ?? true,
        };
        const record = identifier
          ? await tx.permission.update({ where: { id: identifier }, data })
          : await tx.permission.create({ data });
        await audit(tx, {
          actorId: input.actorId,
          action: identifier ? AuditAction.UPDATE : AuditAction.CREATE,
          module: "rbac",
          entityType: "Permission",
          entityId: record.name,
          newValue: data as Prisma.InputJsonValue,
          reason: input.reason,
        });
        return record as unknown as Record<string, unknown>;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async getRole(identifier: string) {
    const role = await prisma.role.findFirst({
      where: { ...codedIdentifier(identifier), deletedAt: null },
      include: {
        permissions: { include: { permission: true } },
        employee_roles: {
          where: { active: true },
          include: { employee: { select: { business_id: true, full_name: true } } },
        },
      },
    });
    return role as unknown as Record<string, unknown> | null;
  }

  async changeRolePermissions(
    roleId: string,
    permissionIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ) {
    try {
      return await prisma.$transaction(async (tx) => {
        const role = await tx.role.findFirst({
          where: { ...codedIdentifier(roleId), active: true, deletedAt: null },
          select: { id: true, code: true, name: true },
        });
        if (!role) throw new EmployeeRepositoryError("role_not_found", 404);
        const permissions = await permissionRefs(tx, permissionIds);
        const actor = await actorRef(tx, actorId);
        for (const permission of permissions) {
          if (add) {
            await tx.rolePermission.upsert({
              where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
              create: { role_id: role.id, permission_id: permission.id },
              update: {},
            });
          } else {
            await tx.rolePermission.deleteMany({
              where: { role_id: role.id, permission_id: permission.id },
            });
          }
          await audit(tx, {
            actorId: actor?.id,
            action: AuditAction.RBAC_CHANGE,
            module: "rbac",
            entityType: "RolePermission",
            entityId: role.code ?? role.name,
            oldValue: { permission: permission.name, assigned: !add },
            newValue: { permission: permission.name, assigned: add },
            reason,
          });
        }
        const changed = await tx.rolePermission.findMany({
          where: { role_id: role.id },
          include: { permission: true },
        });
        return changed as unknown as Record<string, unknown>[];
      });
    } catch (error) {
      conflict(error);
    }
  }

  async changeEmployeeRoles(
    employeeId: string,
    roleIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, employeeId);
        if (!employee) throw new EmployeeRepositoryError("employee_not_found", 404);
        if (employee.status !== "ACTIVE" && add)
          throw new EmployeeRepositoryError(
            "employee_inactive",
            409,
            "Inactive employees cannot receive operational roles.",
          );
        const roles = await roleRefs(tx, roleIds);
        const actor = await actorRef(tx, actorId);
        const oldRoles = await tx.employeeRole.findMany({
          where: { employee_id: employee.id, active: true },
          include: { role: { select: { id: true, code: true, name: true } } },
        });
        for (const role of roles) {
          if (add) {
            await tx.employeeRole.upsert({
              where: { employee_id_role_id: { employee_id: employee.id, role_id: role.id } },
              create: {
                employee_id: employee.id,
                role_id: role.id,
                assigned_by_id: actor?.id,
                reason,
              },
              update: { active: true, revoked_at: null, assigned_by_id: actor?.id, reason },
            });
          } else {
            await tx.employeeRole.updateMany({
              where: { employee_id: employee.id, role_id: role.id, active: true },
              data: { active: false, revoked_at: new Date(), reason },
            });
          }
        }
        const newRoles = await tx.employeeRole.findMany({
          where: { employee_id: employee.id, active: true },
          include: { role: { select: { id: true, code: true, name: true } } },
        });
        await tx.employeeRoleHistory.create({
          data: {
            employee_id: employee.id,
            actor_id: actor?.id,
            old_roles: oldRoles.map(({ role }) => ({
              id: role.id,
              code: role.code,
              name: role.name,
            })),
            new_roles: newRoles.map(({ role }) => ({
              id: role.id,
              code: role.code,
              name: role.name,
            })),
            reason,
          },
        });
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.RBAC_CHANGE,
          module: "rbac",
          entityType: "EmployeeRole",
          entityId: employee.business_id,
          oldValue: oldRoles.map(({ role }) => role.code ?? role.name),
          newValue: newRoles.map(({ role }) => role.code ?? role.name),
          reason,
        });
        return this.getEmployeeInTransaction(tx, employee.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async replaceEmployeeRoles(
    employeeId: string,
    roleIds: string[],
    actorId?: string | null,
    reason?: string | null,
  ) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, employeeId);
        if (!employee) throw new EmployeeRepositoryError("employee_not_found", 404);
        if (employee.status !== "ACTIVE")
          throw new EmployeeRepositoryError(
            "employee_inactive",
            409,
            "Inactive employees cannot receive operational roles.",
          );
        const roles = await roleRefs(tx, roleIds);
        const actor = await actorRef(tx, actorId);
        const oldRoles = await tx.employeeRole.findMany({
          where: { employee_id: employee.id, active: true },
          include: { role: { select: { id: true, code: true, name: true } } },
        });
        const nextIds = new Set(roles.map(({ id }) => id));
        await tx.employeeRole.updateMany({
          where: { employee_id: employee.id, active: true, role_id: { notIn: [...nextIds] } },
          data: { active: false, revoked_at: new Date(), reason },
        });
        for (const role of roles) {
          await tx.employeeRole.upsert({
            where: { employee_id_role_id: { employee_id: employee.id, role_id: role.id } },
            create: {
              employee_id: employee.id,
              role_id: role.id,
              assigned_by_id: actor?.id,
              reason,
            },
            update: { active: true, revoked_at: null, assigned_by_id: actor?.id, reason },
          });
        }
        const newRoles = await tx.employeeRole.findMany({
          where: { employee_id: employee.id, active: true },
          include: { role: { select: { id: true, code: true, name: true } } },
        });
        await tx.employeeRoleHistory.create({
          data: {
            employee_id: employee.id,
            actor_id: actor?.id,
            old_roles: oldRoles.map(({ role }) => ({
              id: role.id,
              code: role.code,
              name: role.name,
            })),
            new_roles: newRoles.map(({ role }) => ({
              id: role.id,
              code: role.code,
              name: role.name,
            })),
            reason,
          },
        });
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.RBAC_CHANGE,
          module: "rbac",
          entityType: "EmployeeRole",
          entityId: employee.business_id,
          oldValue: oldRoles.map(({ role }) => role.code ?? role.name),
          newValue: newRoles.map(({ role }) => role.code ?? role.name),
          reason,
        });
        return this.getEmployeeInTransaction(tx, employee.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async changeEmployeePermissions(
    employeeId: string,
    permissionIds: string[],
    add: boolean,
    actorId?: string | null,
    reason?: string | null,
  ) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, employeeId);
        if (!employee) throw new EmployeeRepositoryError("employee_not_found", 404);
        if (employee.status !== "ACTIVE" && add)
          throw new EmployeeRepositoryError(
            "employee_inactive",
            409,
            "Inactive employees cannot receive permissions.",
          );
        const permissions = await permissionRefs(tx, permissionIds);
        const actor = await actorRef(tx, actorId);
        for (const permission of permissions) {
          if (add) {
            await tx.employeePermission.upsert({
              where: {
                employee_id_permission_id: {
                  employee_id: employee.id,
                  permission_id: permission.id,
                },
              },
              create: {
                employee_id: employee.id,
                permission_id: permission.id,
                granted_by_id: actor?.id,
                reason,
              },
              update: { active: true, revoked_at: null, granted_by_id: actor?.id, reason },
            });
          } else {
            await tx.employeePermission.updateMany({
              where: { employee_id: employee.id, permission_id: permission.id, active: true },
              data: { active: false, revoked_at: new Date(), reason },
            });
          }
          await audit(tx, {
            actorId: actor?.id,
            action: AuditAction.RBAC_CHANGE,
            module: "rbac",
            entityType: "EmployeePermission",
            entityId: employee.business_id,
            oldValue: { permission: permission.name, assigned: !add },
            newValue: { permission: permission.name, assigned: add },
            reason,
          });
        }
        return this.getEmployeeInTransaction(tx, employee.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async promoteEmployee(identifier: string, input: PromotionInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, identifier);
        if (!employee) return null;
        if (employee.status !== "ACTIVE")
          throw new EmployeeRepositoryError(
            "employee_inactive",
            409,
            "Only active employees can be promoted.",
          );
        const actor = await actorRef(tx, input.actorId);
        const approvedBy = await employeeRef(tx, input.approvedById);
        const refs = await this.resolveOrgRefs(tx, input);
        const previousRoles = await tx.employeeRole.findMany({
          where: { employee_id: employee.id, active: true },
          select: { role_id: true },
        });
        const roles = input.roleIds
          ? await roleRefs(tx, input.roleIds)
          : previousRoles.map(({ role_id }) => ({ id: role_id }));
        await tx.employeePromotion.create({
          data: {
            employee_id: employee.id,
            previous_designation_id: employee.designation_id,
            new_designation_id: refs.designation?.id ?? employee.designation_id,
            previous_level_id: employee.level_id,
            new_level_id: refs.level?.id ?? employee.level_id,
            previous_team_id: employee.team_id,
            new_team_id: refs.team?.id ?? employee.team_id,
            previous_department_id: employee.department_id,
            new_department_id: refs.department?.id ?? employee.department_id,
            previous_role_ids: previousRoles.map(({ role_id }) => role_id),
            new_role_ids: roles.map(({ id }) => id),
            effective_at: input.effectiveAt,
            reason: input.reason ?? "Promotion",
            approved_by_id: approvedBy?.id,
            created_by_id: actor?.id,
          },
        });
        await tx.employee.update({
          where: { id: employee.id },
          data: {
            designation_id: refs.designation?.id ?? employee.designation_id,
            level_id: refs.level?.id ?? employee.level_id,
            team_id: refs.team?.id ?? employee.team_id,
            department_id: refs.department?.id ?? employee.department_id,
          },
        });
        if (input.roleIds) {
          await tx.employeeRole.updateMany({
            where: { employee_id: employee.id, active: true },
            data: { active: false, revoked_at: new Date(), reason: input.reason },
          });
          for (const role of roles) {
            await tx.employeeRole.upsert({
              where: { employee_id_role_id: { employee_id: employee.id, role_id: role.id } },
              create: {
                employee_id: employee.id,
                role_id: role.id,
                assigned_by_id: actor?.id,
                reason: input.reason,
              },
              update: {
                active: true,
                revoked_at: null,
                assigned_by_id: actor?.id,
                reason: input.reason,
              },
            });
          }
          await tx.employeeRoleHistory.create({
            data: {
              employee_id: employee.id,
              actor_id: actor?.id,
              old_roles: previousRoles.map(({ role_id }) => role_id),
              new_roles: roles.map(({ id }) => id),
              reason: input.reason,
            },
          });
        }
        await history(tx, employee.id, "EMPLOYEE_PROMOTED", input, actor?.id);
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.EMPLOYEE_PROMOTION,
          module: "employees",
          entityType: "Employee",
          entityId: employee.business_id,
          oldValue: {
            departmentId: employee.department_id,
            teamId: employee.team_id,
            designationId: employee.designation_id,
            levelId: employee.level_id,
            roleIds: previousRoles.map(({ role_id }) => role_id),
          },
          newValue: input as Prisma.InputJsonValue,
          reason: input.reason,
        });
        return this.getEmployeeInTransaction(tx, employee.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async transferEmployee(identifier: string, input: TransferInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const employee = await this.findEmployee(tx, identifier);
        if (!employee) return null;
        if (employee.status !== "ACTIVE")
          throw new EmployeeRepositoryError(
            "employee_inactive",
            409,
            "Only active employees can be transferred.",
          );
        const actor = await actorRef(tx, input.actorId);
        const approvedBy = await employeeRef(tx, input.approvedById);
        const refs = await this.resolveOrgRefs(tx, input);
        if (!refs.department || !refs.team || refs.team.department_id !== refs.department.id) {
          throw new EmployeeRepositoryError(
            "transfer_team_department_mismatch",
            400,
            "The transfer team must belong to the selected department.",
          );
        }
        await tx.employeeTransfer.create({
          data: {
            employee_id: employee.id,
            previous_department_id: employee.department_id,
            new_department_id: refs.department.id,
            previous_team_id: employee.team_id,
            new_team_id: refs.team.id,
            previous_designation_id: employee.designation_id,
            new_designation_id: refs.designation?.id ?? employee.designation_id,
            effective_at: input.effectiveAt,
            reason: input.reason ?? "Transfer",
            approved_by_id: approvedBy?.id,
            created_by_id: actor?.id,
          },
        });
        const updated = await tx.employee.update({
          where: { id: employee.id },
          data: {
            department_id: refs.department.id,
            team_id: refs.team.id,
            ...(input.designationId !== undefined
              ? { designation_id: refs.designation?.id ?? null }
              : {}),
          },
        });
        await history(tx, employee.id, "EMPLOYEE_TRANSFERRED", input, actor?.id);
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.EMPLOYEE_TRANSFER,
          module: "employees",
          entityType: "Employee",
          entityId: employee.business_id,
          oldValue: {
            departmentId: employee.department_id,
            teamId: employee.team_id,
            designationId: employee.designation_id,
          },
          newValue: input as Prisma.InputJsonValue,
          reason: input.reason,
        });
        return this.getEmployeeInTransaction(tx, updated.id);
      });
    } catch (error) {
      conflict(error);
    }
  }

  async createDelegation(input: DelegationInput) {
    try {
      return await prisma.$transaction(async (tx) => {
        const recipient = await employeeRef(tx, input.employeeId, true);
        const grantor = await actorRef(tx, input.actorId);
        const permissions = await permissionRefs(tx, [input.permissionId]);
        const scope = await this.resolveOrgRefs(tx, input);
        if (scope.team && scope.department && scope.team.department_id !== scope.department.id) {
          throw new EmployeeRepositoryError("delegation_scope_mismatch", 400);
        }
        const delegation = await tx.permissionDelegation.create({
          data: {
            delegated_to_id: recipient!.id,
            delegated_by_id: grantor!.id,
            permission_id: permissions[0]!.id,
            department_id: scope.department?.id,
            team_id: scope.team?.id,
            expires_at: input.expiresAt,
            reason: input.reason,
          },
          include: { permission: true, recipient: { select: { business_id: true } } },
        });
        await audit(tx, {
          actorId: grantor?.id,
          action: AuditAction.RBAC_CHANGE,
          module: "rbac",
          entityType: "PermissionDelegation",
          entityId: delegation.id,
          newValue: {
            employee: recipient?.business_id,
            permission: permissions[0]?.name,
            departmentId: scope.department?.id,
            teamId: scope.team?.id,
          },
          reason: input.reason,
        });
        return delegation as unknown as Record<string, unknown>;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async revokeDelegation(identifier: string, actorId?: string | null, reason?: string | null) {
    try {
      return await prisma.$transaction(async (tx) => {
        const delegation = await tx.permissionDelegation.findUnique({
          where: { id: identifier },
          include: { permission: true },
        });
        if (!delegation) return null;
        if (delegation.revoked_at) return delegation as unknown as Record<string, unknown>;
        const actor = await actorRef(tx, actorId);
        const revoked = await tx.permissionDelegation.update({
          where: { id: identifier },
          data: { revoked_at: new Date(), reason: reason ?? delegation.reason },
        });
        await audit(tx, {
          actorId: actor?.id,
          action: AuditAction.RBAC_CHANGE,
          module: "rbac",
          entityType: "PermissionDelegation",
          entityId: identifier,
          oldValue: { permission: delegation.permission.name, revoked: false },
          newValue: { permission: delegation.permission.name, revoked: true },
          reason,
        });
        return revoked as unknown as Record<string, unknown>;
      });
    } catch (error) {
      conflict(error);
    }
  }

  async effectivePermissions(identifier: string) {
    const employee = await prisma.employee.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: { id: true, status: true },
    });
    if (!employee) throw new EmployeeRepositoryError("employee_not_found", 404);
    if (employee.status !== "ACTIVE") return [];
    const [roles, direct, delegated] = await Promise.all([
      prisma.rolePermission.findMany({
        where: {
          role: {
            employee_roles: { some: { employee_id: employee.id, active: true } },
            active: true,
            deletedAt: null,
          },
          permission: { active: true, deletedAt: null },
        },
        select: {
          permission: { select: { id: true, name: true, module: true, action: true } },
          role: { select: { id: true, code: true, name: true } },
        },
      }),
      prisma.employeePermission.findMany({
        where: {
          employee_id: employee.id,
          active: true,
          permission: { active: true, deletedAt: null },
        },
        select: { permission: { select: { id: true, name: true, module: true, action: true } } },
      }),
      prisma.permissionDelegation.findMany({
        where: {
          delegated_to_id: employee.id,
          revoked_at: null,
          OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
          permission: { active: true, deletedAt: null },
        },
        select: { permission: { select: { id: true, name: true, module: true, action: true } } },
      }),
    ]);
    const effective = new Map<string, Record<string, unknown>>();
    for (const entry of roles)
      effective.set(entry.permission.id, {
        ...entry.permission,
        sources: [{ type: "ROLE", role: entry.role }],
      });
    for (const entry of direct) {
      const current = effective.get(entry.permission.id);
      effective.set(entry.permission.id, {
        ...entry.permission,
        sources: [
          ...((current?.sources as unknown[]) ?? []),
          { type: "DIRECT_EMPLOYEE_PERMISSION" },
        ],
      });
    }
    for (const entry of delegated) {
      const current = effective.get(entry.permission.id);
      effective.set(entry.permission.id, {
        ...entry.permission,
        sources: [...((current?.sources as unknown[]) ?? []), { type: "DELEGATION" }],
      });
    }
    return [...effective.values()];
  }

  private async findEmployee(client: DbClient, identifier: string) {
    return client.employee.findFirst({
      where: { ...identify(identifier), deletedAt: null },
      select: {
        id: true,
        business_id: true,
        full_name: true,
        email: true,
        mobile: true,
        status: true,
        access_state: true,
        department_id: true,
        team_id: true,
        designation_id: true,
        level_id: true,
        terminated_at: true,
      },
    });
  }

  private async getEmployeeInTransaction(tx: Tx, identifier: string) {
    const employee = await tx.employee.findFirst({
      where: { ...identify(identifier) },
      select: employeeSelect,
    });
    if (!employee) throw new EmployeeRepositoryError("employee_not_found", 404);
    return employeeView(employee);
  }

  private async resolveOrgRefs(
    client: DbClient,
    input: {
      departmentId?: string | null;
      teamId?: string | null;
      designationId?: string | null;
      levelId?: string | null;
    },
  ) {
    const [department, team, designation, level] = await Promise.all([
      input.departmentId
        ? client.department.findFirst({
            where: { ...codedIdentifier(input.departmentId), active: true, deletedAt: null },
          })
        : null,
      input.teamId
        ? client.team.findFirst({
            where: { ...codedIdentifier(input.teamId), active: true, deletedAt: null },
          })
        : null,
      input.designationId
        ? client.designation.findFirst({
            where: { ...namedIdentifier(input.designationId), active: true, deletedAt: null },
          })
        : null,
      input.levelId
        ? client.level.findFirst({
            where: { ...namedIdentifier(input.levelId), active: true, deletedAt: null },
          })
        : null,
    ]);
    if (input.departmentId && !department)
      throw new EmployeeRepositoryError("department_not_found", 404);
    if (input.teamId && !team) throw new EmployeeRepositoryError("team_not_found", 404);
    if (input.designationId && !designation)
      throw new EmployeeRepositoryError("designation_not_found", 404);
    if (input.levelId && !level) throw new EmployeeRepositoryError("level_not_found", 404);
    const resolvedDepartment =
      department ??
      (team ? await client.department.findUnique({ where: { id: team.department_id } }) : null);
    if (team && resolvedDepartment && team.department_id !== resolvedDepartment.id) {
      throw new EmployeeRepositoryError(
        "team_department_mismatch",
        400,
        "The selected team does not belong to the selected department.",
      );
    }
    return { department: resolvedDepartment, team, designation, level };
  }
}
