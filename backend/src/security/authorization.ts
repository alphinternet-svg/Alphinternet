import { AuditAction, Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "../modules/auth.types.js";
import { authenticateRequest, securityAudit } from "../modules/auth-session.js";
import { requestIsAllowedOrigin } from "./network-policy.js";

const ACTOR_FIELDS = new Set([
  "actorId",
  "approvedById",
  "assignedByEmployeeId",
  "changedByEmployeeId",
  "contactedByEmployeeId",
  "createdByEmployeeId",
  "fromEmployeeId",
  "requestedBy",
  "requestedByEmployeeId",
]);

export const API_PERMISSION_CATALOG = [
  "customers.read",
  "customers.create",
  "customers.update",
  "customers.delete",
  "leads.read",
  "leads.create",
  "leads.update",
  "leads.delete",
  "leads.assign",
  "connections.read",
  "connections.manage",
  "connections.approve",
  "connections.install",
  "tickets.read",
  "tickets.create",
  "tickets.update",
  "tickets.delete",
  "tickets.assign",
  "tickets.escalate",
  "tickets.close",
  "tickets.sla.manage",
  "field_jobs.read",
  "field_jobs.create",
  "field_jobs.assign",
  "field_jobs.schedule",
  "field_jobs.dispatch",
  "field_jobs.update",
  "field_jobs.complete",
  "field_jobs.cancel",
  "field_jobs.support_review",
  "field_jobs.manage_all",
  "communication_logs.read",
  "communication_logs.create",
  "employees.read",
  "employees.create",
  "employees.update",
  "employees.manage",
  "hr.status.manage",
  "employees.deactivate",
  "employees.terminate",
  "employees.activate",
  "employees.promote",
  "employees.transfer",
  "employees.org.manage",
  "employees.credentials.manage",
  "hrms.attendance.read",
  "hrms.attendance.create",
  "hrms.attendance.manage",
  "hrms.leave.read",
  "hrms.leave.create",
  "hrms.leave.approve",
  "hrms.leave.manage_all",
  "hrms.payroll.read",
  "hrms.payroll.manage",
  "hrms.expenses.read",
  "hrms.expenses.create",
  "hrms.expenses.approve",
  "hrms.expenses.finance",
  "hrms.expenses.disburse",
  "hrms.expenses.manage_all",
  "hrms.compensation.read",
  "hrms.compensation.manage",
  "hrms.assets.read",
  "hrms.assets.manage",
  "reseller.read",
  "reseller.manage",
  "reseller.wallet.read",
  "reseller.wallet.manage",
  "roles.read",
  "roles.update",
  "roles.assign",
  "permissions.read",
  "permissions.manage",
  "rbac.manage",
  "audit.read",
  "audit.manage",
  "reports.read",
  "inventory.read",
  "inventory.update",
  "inventory.create",
  "inventory.issue",
  "inventory.return",
  "inventory.transfer",
  "inventory.adjust",
  "inventory.manage",
  "billing.read",
  "billing.update",
  "radius.read",
  "radius.update",
  "website.read",
  "website.update",
  "monitoring.read",
  "monitoring.sync",
  "monitoring.manage",
  "ipam.read",
  "ipam.allocate",
  "ipam.manage",
  "ftth.read",
  "ftth.manage",
  "ftth.assign",
  "provisioning.read",
  "provisioning.manage",
  "incident.read",
  "incident.manage",
  "technicians.materials.read",
  "technicians.materials.consume",
  "technicians.materials.issue",
  "technicians.materials.manage",
  "technicians.materials.audit",
] as const;

function inventoryRoutePath(request: Request, path: string): string {
  const baseUrl = request.baseUrl ?? "";
  const mount = baseUrl.match(/\/inventory(?=\/|$)/i);
  if (!mount || mount.index === undefined) return path;
  const nestedMount = baseUrl.slice(mount.index + mount[0].length);
  return `${nestedMount}${path}`.replace(/\/{2,}/g, "/").toLowerCase() || "/";
}

function cookieValue(request: Request, name: string): string | undefined {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!cookie) return undefined;
  try {
    return decodeURIComponent(cookie.slice(name.length + 1));
  } catch {
    return undefined;
  }
}

async function loadAuthenticatedRequest(
  request: Request,
  response: Response,
  addEmployeeActor = false,
): Promise<boolean> {
  if (request.method === "OPTIONS") {
    return false;
  }
  if (!requestIsAllowedOrigin(request)) {
    await securityAudit(request, {
      action: AuditAction.OTHER,
      entityType: "AUTH_ORIGIN_DENIED",
      reason: "Request origin is not allowed.",
    });
    response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
    return false;
  }

  const token = cookieValue(request, "alphinternet_session");
  const employee = token ? await authenticateRequest(token) : null;
  if (!employee) {
    await securityAudit(request, {
      action: AuditAction.OTHER,
      entityType: "UNAUTHENTICATED_API_ACCESS",
      reason: "A valid employee session is required.",
    });
    response.status(401).json({ error: "unauthorized", message: "Authentication is required." });
    return false;
  }
  request.auth = employee;
  replaceActorFields(request.body, employee.employeeId);
  if (
    addEmployeeActor &&
    request.body &&
    typeof request.body === "object" &&
    !Array.isArray(request.body)
  ) {
    (request.body as Record<string, unknown>).actorId = employee.employeeId;
  }
  return true;
}

export function authenticate(request: Request, response: Response, next: NextFunction): void {
  void loadAuthenticatedRequest(request, response)
    .then((authenticated) => {
      if (authenticated || (request.method === "OPTIONS" && !response.headersSent)) next();
    })
    .catch(next);
}

function replaceActorFields(value: unknown, businessId: string): void {
  if (Array.isArray(value)) {
    value.forEach((entry) => replaceActorFields(entry, businessId));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (ACTOR_FIELDS.has(key)) {
      (value as Record<string, unknown>)[key] = businessId;
    } else {
      replaceActorFields(child, businessId);
    }
  }
}

export function requiredPermission(module: string, request: Request): string | string[] {
  const method = request.method.toUpperCase();
  const requestPath = request.path.replace(/\/+$/, "").toLowerCase() || "/";
  const path = module === "inventory" ? inventoryRoutePath(request, requestPath) : requestPath;

  if (module === "employees") {
    if (path === "/roles" || path.startsWith("/roles/"))
      return path.includes("/permissions")
        ? "permissions.manage"
        : method === "GET"
          ? "roles.read"
          : "roles.update";
    if (path === "/permissions" || path.startsWith("/permissions/"))
      return method === "GET" ? "permissions.read" : "permissions.manage";
    if (path.startsWith("/delegations")) return "permissions.manage";
    if (path.endsWith("/permissions/effective")) return "employees.read";
    if (path.includes("/promotions")) return "employees.promote";
    if (path.includes("/transfers")) return "employees.transfer";
    if (path.endsWith("/terminate")) return "employees.terminate";
    if (path.endsWith("/activate")) return ["employees.manage", "hr.status.manage"];
    if (path.endsWith("/deactivate")) return ["employees.manage", "hr.status.manage"];
    if (path.endsWith("/status")) {
      const status = (request.body as { status?: unknown } | undefined)?.status;
      if (status === "TERMINATED") return "employees.terminate";
      if (status === "ACTIVE" || status === "INACTIVE" || status === "SUSPENDED") {
        return ["employees.manage", "hr.status.manage"];
      }
    }
    if (path.endsWith("/password")) return "employees.credentials.manage";
    if (path.includes("/roles/") || path.endsWith("/roles"))
      return method === "GET" ? "employees.read" : "roles.assign";
    if (path.includes("/permissions/") || path.endsWith("/permissions"))
      return method === "GET" ? "employees.read" : "permissions.manage";
    if (["/departments", "/teams", "/designations", "/levels"].includes(path))
      return method === "GET" ? "employees.read" : "employees.org.manage";
    return method === "GET"
      ? "employees.read"
      : method === "POST"
        ? "employees.create"
        : "employees.update";
  }

  if (module === "leads" && path.endsWith("/assign")) return "leads.assign";
  if (module === "connection_requests") {
    if (method === "GET") return "connections.read";
    const status = (request.body as { workflowStatus?: unknown } | undefined)?.workflowStatus;
    if (status === "APPROVED" || status === "REJECTED") return "connections.approve";
    if (status === "SCHEDULED" || status === "INSTALLING" || status === "COMPLETED") {
      return "connections.install";
    }
    return "connections.manage";
  }
  if (module === "tickets") {
    if (path.startsWith("/sla-policies")) {
      return method === "GET" ? "tickets.read" : "tickets.sla.manage";
    }
    if (path.endsWith("/messages")) return "tickets.update";
    if (path.includes("/children")) return "tickets.update";
    if (path.endsWith("/field-jobs")) return "field_jobs.create";
    if (path.endsWith("/material-requests")) return "inventory.create";
    if (path.endsWith("/assignments")) return "tickets.assign";
    if (path.endsWith("/escalations")) return "tickets.escalate";
    if (path.endsWith("/confirmations")) return "tickets.close";
    if (
      path.endsWith("/status") &&
      (request.body as { status?: unknown } | undefined)?.status === "CLOSED"
    )
      return "tickets.close";
  }
  if (module === "field_jobs") {
    if (method === "GET") return "field_jobs.read";
    const action = (request.body as { action?: unknown } | undefined)?.action;
    if (action === "assign") return "field_jobs.assign";
    if (action === "schedule") return "field_jobs.schedule";
    if (action === "dispatch") return "field_jobs.dispatch";
    if (action === "complete") return "field_jobs.complete";
    if (action === "cancel") return "field_jobs.cancel";
    if (action === "review") return "field_jobs.support_review";
    return "field_jobs.update";
  }

  if (module === "audit") return method === "GET" ? "audit.read" : "audit.manage";
  if (module === "reports") return "reports.read";
  if (module === "communication_logs") {
    if (method === "GET") return "communication_logs.read";
    return "communication_logs.create";
  }
  if (module === "customers" || module === "leads" || module === "tickets") {
    if (method === "GET") return `${module}.read`;
    if (method === "POST") return `${module}.create`;
    if (method === "DELETE") return `${module}.delete`;
    return `${module}.update`;
  }
  if (module === "inventory") {
    if (method === "GET") return "inventory.read";
    if (path.startsWith("/procurement/purchase-orders/") && (path.endsWith("/approve") || path.endsWith("/receive"))) return "inventory.manage";
    if (path === "/procurement/suppliers" && method === "POST") return "inventory.create";
    if (path.endsWith("/adjust")) return "inventory.adjust";
    if (path.endsWith("/transfer")) return "inventory.transfer";
    if (path.endsWith("/issue")) return "inventory.issue";
    if (path.endsWith("/return")) return "inventory.return";
    if (method === "POST" && (path === "/materials" || path === "/locations")) {
      return "inventory.create";
    }
    return "inventory.update";
  }
  if (module === "billing" || module === "website") {
    return method === "GET" ? `${module}.read` : `${module}.update`;
  }
  if (module === "radius") {
    return method === "GET" ? "radius.read" : "radius.update";
  }
  if (module === "monitoring") {
    if (method === "GET") return "monitoring.read";
    if (path.endsWith("/sync") || path.includes("/sync")) return "monitoring.sync";
    return "monitoring.manage";
  }
  if (module === "ipam") {
    if (method === "GET") return "ipam.read";
    if (
      path.endsWith("/allocate") ||
      path.endsWith("/delegate") ||
      path.endsWith("/release") ||
      path.endsWith("/reassign") ||
      path.endsWith("/reserve")
    ) {
      return "ipam.allocate";
    }
    return "ipam.manage";
  }
  if (module === "ftth") {
    if (method === "GET") return "ftth.read";
    if (path.endsWith("/assign") || path.endsWith("/replace") || path.endsWith("/release")) {
      return "ftth.assign";
    }
    return "ftth.manage";
  }
  if (module === "provisioning") {
    if (method === "GET") return "provisioning.read";
    return "provisioning.manage";
  }
  if (module === "incidents") {
    if (method === "GET") return "incident.read";
    return "incident.manage";
  }
  if (module === "hrms") {
    if (path.startsWith("/attendance")) {
      if (method === "GET") return "hrms.attendance.read";
      if (path.endsWith("/check-in") || path.endsWith("/check-out")) {
        return "hrms.attendance.create";
      }
      return "hrms.attendance.manage";
    }
    if (path.startsWith("/leave-requests")) {
      if (path.endsWith("/decision")) return "hrms.leave.approve";
      if (method === "GET") return "hrms.leave.read";
      return "hrms.leave.create";
    }
    if (path.startsWith("/payroll")) {
      if (path.startsWith("/payroll/compensations")) {
        return method === "GET" ? "hrms.compensation.read" : "hrms.compensation.manage";
      }
      if (path === "/payroll/policy") return "hrms.payroll.manage";
      return method === "GET" ? "hrms.payroll.read" : "hrms.payroll.manage";
    }
    if (path.startsWith("/expenses")) {
      if (method === "GET") return "hrms.expenses.read";
      if (path.endsWith("/team-lead-approval")) return "hrms.expenses.approve";
      if (path.endsWith("/finance-approval")) return "hrms.expenses.finance";
      if (path.endsWith("/disburse")) return "hrms.expenses.disburse";
      if (path === "/expenses") return "hrms.expenses.create";
      return "hrms.expenses.manage_all";
    }
    if (path.startsWith("/assets")) {
      return method === "GET" ? "hrms.assets.read" : "hrms.assets.manage";
    }
  }
  if (module === "technicians") {
    if (method === "GET") return "technicians.materials.read";
    if (path.endsWith("/issue") || path.endsWith("/custody")) {
      return "technicians.materials.issue";
    }
    if (path.endsWith("/consumption")) return "technicians.materials.consume";
    return "technicians.materials.manage";
  }
  if (module === "resellers") {
    if (path.endsWith("/transfers")) return "reseller.wallet.manage";
    if (path.includes("/rates")) return method === "GET" ? "reseller.read" : "reseller.manage";
    if (path.includes("/wallet")) {
      return method === "GET" ? "reseller.wallet.read" : "reseller.wallet.manage";
    }
    if (method === "GET") return "reseller.read";
    return "reseller.manage";
  }
  return `${module}.read`;
}

export function authorizeModule(module: string) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    try {
      if (
        module === "leads" &&
        request.method.toUpperCase() === "POST" &&
        (request.path.replace(/\/+$/, "") || "/") === "/"
      ) {
        if (!requestIsAllowedOrigin(request)) {
          await securityAudit(request, {
            action: AuditAction.OTHER,
            entityType: "PUBLIC_LEAD_ORIGIN_DENIED",
            reason: "Public lead creation request origin is not allowed.",
          });
          response
            .status(403)
            .json({ error: "forbidden", message: "Request origin is not allowed." });
          return;
        }
        next();
        return;
      }
      const authenticated = await loadAuthenticatedRequest(
        request,
        response,
        module === "employees",
      );
      if (!authenticated) {
        if (request.method === "OPTIONS" && !response.headersSent) next();
        return;
      }
      const employee = request.auth;
      if (!employee) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }
      const permission = requiredPermission(module, request);
      const permissions = Array.isArray(permission) ? permission : [permission];
      if (permissions.some((entry) => employee.permissions.includes(entry))) {
        if (
          module === "communication_logs" &&
          request.method.toUpperCase() === "POST" &&
          request.body &&
          typeof request.body === "object" &&
          !Array.isArray(request.body)
        ) {
          (request.body as Record<string, unknown>).employeeId = employee.employeeId;
        }
        next();
        return;
      }

      await securityAudit(request, {
        actorId: employee.employeeId,
        action: AuditAction.OTHER,
        entityType: "UNAUTHORIZED_API_ACCESS",
        reason: `Required permission: ${permissions.join(" or ")}`,
      });
      response.status(403).json({
        error: "forbidden",
        message: "You do not have permission to perform this action.",
      });
    } catch (error) {
      next(error);
    }
  };
}

export function requireAuthenticated(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  authenticate(request, response, next);
}

export function requireEmployeePermission(permission: string) {
  return (request: Request, response: Response, next: NextFunction): void => {
    authenticate(request, response, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      const employee = request.auth;
      if (!employee) return;
      if (employee.permissions.includes(permission)) {
        next();
        return;
      }
      void securityAudit(request, {
        actorId: employee.employeeId,
        action: AuditAction.OTHER,
        entityType: "UNAUTHORIZED_API_ACCESS",
        reason: `Required permission: ${permission}`,
      })
        .then(() => {
          response.status(403).json({
            error: "forbidden",
            message: "You do not have permission to perform this action.",
          });
        })
        .catch(next);
    });
  };
}

export function authenticatedEmployee(request: Request): AuthenticatedEmployee {
  if (!request.auth) throw new Error("The authenticated employee is not available.");
  return request.auth;
}

export async function recordSecurityAudit(
  request: Request,
  data: {
    actorId?: string | null;
    action: AuditAction;
    entityType: string;
    entityId?: string | null;
    reason?: string | null;
    oldValue?: Prisma.InputJsonValue;
    newValue?: Prisma.InputJsonValue;
  },
): Promise<void> {
  await securityAudit(request, data);
}
