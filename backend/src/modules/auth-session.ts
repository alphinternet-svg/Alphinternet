import { createHash, randomBytes } from "node:crypto";
import { AuditAction, EmployeeStatus, type Prisma } from "@prisma/client";
import type { Request } from "express";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";

export const SESSION_COOKIE_NAME = "alphinternet_session";

export type EmployeeAuthenticationState = {
  status: EmployeeStatus;
  access_state: string | null;
  session_revoked: boolean;
  panel_access_revoked: boolean;
  vpn_access_revoked: boolean;
  terminated_at: Date | null;
  deletedAt: Date | null;
  user: { is_active: boolean; deletedAt: Date | null } | null;
};

export function employeeCanAuthenticate(employee: EmployeeAuthenticationState): boolean {
  return (
    employee.status === "ACTIVE" &&
    employee.access_state === "ACTIVE" &&
    !employee.session_revoked &&
    !employee.panel_access_revoked &&
    !employee.vpn_access_revoked &&
    !employee.terminated_at &&
    !employee.deletedAt &&
    employee.user?.is_active !== false &&
    !employee.user?.deletedAt
  );
}

export function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function authenticateRequest(token: string): Promise<AuthenticatedEmployee | null> {
  const now = new Date();
  const session = await prisma.employeeSession.findUnique({
    where: { token_hash: hashSessionToken(token) },
    select: {
      id: true,
      expires_at: true,
      revoked_at: true,
      employee: {
        select: {
          id: true,
          business_id: true,
          full_name: true,
          email: true,
          department_id: true,
          team_id: true,
          status: true,
          access_state: true,
          session_revoked: true,
          panel_access_revoked: true,
          vpn_access_revoked: true,
          external_access_allowed: true,
          vpn_required: true,
          terminated_at: true,
          deletedAt: true,
          user: { select: { is_active: true, deletedAt: true } },
          roles: {
            where: { active: true, role: { active: true, deletedAt: null } },
            select: {
              role: {
                select: {
                  id: true,
                  name: true,
                  code: true,
                  permissions: {
                    where: { permission: { active: true, deletedAt: null } },
                    select: { permission: { select: { id: true, name: true } } },
                  },
                },
              },
            },
          },
          permissions: {
            where: { active: true, permission: { active: true, deletedAt: null } },
            select: { permission: { select: { id: true, name: true } } },
          },
          permission_delegations_received: {
            where: {
              revoked_at: null,
              OR: [{ expires_at: null }, { expires_at: { gt: now } }],
              permission: { active: true, deletedAt: null },
            },
            select: {
              department_id: true,
              team_id: true,
              permission: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });
  if (!session || session.revoked_at || session.expires_at <= now) return null;

  const employee = session.employee;
  if (!employeeCanAuthenticate(employee)) return null;

  const permissionSources = new Map<string, Set<string>>();
  const addPermissionSource = (name: string, source: string) => {
    const sources = permissionSources.get(name) ?? new Set<string>();
    sources.add(source);
    permissionSources.set(name, sources);
  };
  for (const assignment of employee.roles) {
    const roleName = assignment.role.code ?? assignment.role.name;
    for (const mapping of assignment.role.permissions) {
      addPermissionSource(mapping.permission.name, `ROLE:${roleName}`);
    }
  }
  for (const assignment of employee.permissions) {
    addPermissionSource(assignment.permission.name, "DIRECT_EMPLOYEE_PERMISSION");
  }
  for (const delegation of employee.permission_delegations_received) {
    const inDelegatedScope =
      (!delegation.department_id || delegation.department_id === employee.department_id) &&
      (!delegation.team_id || delegation.team_id === employee.team_id);
    if (inDelegatedScope) addPermissionSource(delegation.permission.name, "DELEGATION");
  }

  return {
    employeeId: employee.id,
    businessId: employee.business_id,
    fullName: employee.full_name,
    email: employee.email,
    departmentId: employee.department_id,
    teamId: employee.team_id,
    accessState: employee.access_state,
    panelAccessRevoked: employee.panel_access_revoked,
    vpnAccessRevoked: employee.vpn_access_revoked,
    externalAccessAllowed: employee.external_access_allowed,
    vpnRequired: employee.vpn_required,
    terminatedAt: employee.terminated_at,
    sessionId: session.id,
    sessionExpiresAt: session.expires_at,
    roles: employee.roles.map(({ role }) => role.code ?? role.name),
    permissions: [...permissionSources.keys()],
    permissionSources: [...permissionSources].map(([permission, sources]) => ({
      permission,
      sources: [...sources],
    })),
  };
}

export async function securityAudit(
  request: Request,
  input: {
    actorId?: string | null;
    action: AuditAction;
    entityType: string;
    entityId?: string | null;
    reason?: string | null;
    oldValue?: Prisma.InputJsonValue;
    newValue?: Prisma.InputJsonValue;
  },
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actor_id: input.actorId ?? null,
      actor_name: request.auth?.fullName,
      action: input.action,
      module: "auth",
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      ip_address: request.ip,
      user_agent: request.get("user-agent")?.slice(0, 1000),
      reason: input.reason,
      old_value: input.oldValue,
      new_value: input.newValue,
    },
  });
}
