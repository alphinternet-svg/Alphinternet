import bcrypt from "bcryptjs";
import { AuditAction } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { requireAuthenticated, requireEmployeePermission } from "../security/authorization.js";
import { requestIsAllowedOrigin } from "../security/network-policy.js";
import { consumeEmployeeLoginRateLimit } from "../security/rate-limits.js";
import {
  authenticateRequest,
  createSessionToken,
  employeeCanAuthenticate,
  hashSessionToken,
  securityAudit,
  SESSION_COOKIE_NAME,
} from "./auth-session.js";

const router = Router();
const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(128),
});
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
});
const setEmployeePasswordSchema = z.object({
  password: z.string().min(12).max(128),
});
const dummyPasswordHash = bcrypt.hashSync(randomBytes(32).toString("hex"), env.BCRYPT_ROUNDS);

function cookieOptions() {
  const secure = env.NODE_ENV === "production" || env.NODE_ENV === "staging";
  return [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
    "Max-Age=0",
  ].join("; ");
}

function setSessionCookie(response: Response, token: string): void {
  const secure = env.NODE_ENV === "production" || env.NODE_ENV === "staging";
  response.setHeader(
    "Set-Cookie",
    [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${env.SESSION_TTL_HOURS * 60 * 60}`,
      ...(secure ? ["Secure"] : []),
    ].join("; "),
  );
}

function safeEmployee(employee: NonNullable<Request["auth"]>) {
  return {
    id: employee.businessId,
    businessId: employee.businessId,
    fullName: employee.fullName,
    email: employee.email,
    departmentId: employee.departmentId,
    teamId: employee.teamId,
    accessState: employee.accessState,
    panelAccessRevoked: employee.panelAccessRevoked,
    vpnAccessRevoked: employee.vpnAccessRevoked,
    externalAccessAllowed: employee.externalAccessAllowed,
    vpnRequired: employee.vpnRequired,
    terminatedAt: employee.terminatedAt,
    roles: employee.roles,
    permissions: employee.permissions,
    permissionSources: employee.permissionSources,
  };
}

router.get("/health", (_request, response) => {
  response.json({ status: "ok", service: "alphinternet-auth" });
});

router.post("/login", async (request: Request, response: Response, next) => {
  try {
    if (!requestIsAllowedOrigin(request)) {
      await securityAudit(request, {
        action: AuditAction.OTHER,
        entityType: "AUTH_ORIGIN_DENIED",
        reason: "Login request origin is not allowed.",
      });
      response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
      return;
    }
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_request", message: "Provide a valid identifier and password." });
      return;
    }
    if (Buffer.byteLength(parsed.data.password, "utf8") > 72) {
      response
        .status(400)
        .json({ error: "invalid_request", message: "Password exceeds the supported length." });
      return;
    }

    const identifier = parsed.data.identifier;
    const address = request.ip ?? request.socket.remoteAddress ?? "unknown";
    const rateLimit = consumeEmployeeLoginRateLimit(identifier, address);
    if (!rateLimit.allowed) {
      response.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      response.status(429).json({
        error: "login_rate_limited",
        message: "Too many sign-in attempts. Try again later.",
      });
      return;
    }
    const candidates = await prisma.employee.findMany({
      where: {
        deletedAt: null,
        OR: [
          { business_id: identifier },
          { email: { equals: identifier, mode: "insensitive" } },
          {
            user: {
              is: {
                OR: [
                  { email: { equals: identifier, mode: "insensitive" } },
                  { username: identifier },
                ],
              },
            },
          },
        ],
      },
      select: {
        id: true,
        business_id: true,
        full_name: true,
        password_hash: true,
        status: true,
        access_state: true,
        session_revoked: true,
        panel_access_revoked: true,
        vpn_access_revoked: true,
        terminated_at: true,
        deletedAt: true,
        user: { select: { is_active: true, deletedAt: true } },
      },
      take: 2,
    });
    const employee = candidates.length === 1 ? candidates[0] : null;
    const passwordValid = await bcrypt.compare(
      parsed.data.password,
      employee?.password_hash ?? dummyPasswordHash,
    );
    const accountActive = employee ? employeeCanAuthenticate(employee) : false;
    if (!employee || !passwordValid || !accountActive) {
      await securityAudit(request, {
        actorId: employee?.id,
        action: AuditAction.OTHER,
        entityType: "AUTH_LOGIN_FAILED",
        entityId: employee?.business_id,
        reason: "Invalid credentials or unavailable employee account.",
      });
      response
        .status(401)
        .json({ error: "invalid_credentials", message: "Invalid identifier or password." });
      return;
    }

    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 60 * 60 * 1000);
    const ipAddress = request.ip || null;
    const userAgent = request.get("user-agent")?.slice(0, 1000) ?? null;
    await prisma.$transaction(async (transaction) => {
      await transaction.employeeSession.create({
        data: {
          employee_id: employee.id,
          token_hash: hashSessionToken(token),
          expires_at: expiresAt,
          ip_address: ipAddress,
          user_agent: userAgent,
        },
      });
      await transaction.employee.update({
        where: { id: employee.id },
        data: { last_login_at: new Date() },
      });
      await transaction.auditLog.create({
        data: {
          actor_id: employee.id,
          actor_name: employee.full_name,
          action: AuditAction.OTHER,
          module: "auth",
          entity_type: "AUTH_LOGIN_SUCCESS",
          entity_id: employee.business_id,
          ip_address: ipAddress,
          user_agent: userAgent,
        },
      });
    });
    setSessionCookie(response, token);
    const authenticated = await authenticateRequest(token);
    if (!authenticated) {
      await prisma.employeeSession.updateMany({
        where: { token_hash: hashSessionToken(token), revoked_at: null },
        data: { revoked_at: new Date() },
      });
      response.setHeader("Set-Cookie", cookieOptions());
      response.status(401).json({
        error: "invalid_credentials",
        message: "Invalid identifier or password.",
      });
      return;
    }
    response.status(200).json({ data: { employee: safeEmployee(authenticated), expiresAt } });
  } catch (error) {
    next(error);
  }
});

router.get("/me", requireAuthenticated, (request: Request, response: Response) => {
  const employee = request.auth;
  if (!employee) {
    response.status(401).json({ error: "unauthorized", message: "Authentication is required." });
    return;
  }
  response.json({
    data: { employee: safeEmployee(employee), expiresAt: employee.sessionExpiresAt },
  });
});

router.post(
  "/employees/:employeeId/password",
  requireEmployeePermission("employees.credentials.manage"),
  async (request: Request, response: Response, next) => {
    try {
      const actor = request.auth;
      const parsed = setEmployeePasswordSchema.safeParse(request.body);
      if (!actor) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }
      if (!parsed.success || Buffer.byteLength(parsed.data?.password ?? "", "utf8") > 72) {
        response.status(400).json({
          error: "invalid_password",
          message: "Password must be at least 12 characters and no more than 72 UTF-8 bytes.",
        });
        return;
      }
      const employeeIdentifier = Array.isArray(request.params.employeeId)
        ? request.params.employeeId[0]
        : request.params.employeeId;
      if (!employeeIdentifier) {
        response
          .status(404)
          .json({ error: "employee_not_found", message: "Employee was not found." });
        return;
      }
      const target = await prisma.employee.findFirst({
        where: {
          deletedAt: null,
          OR: [{ id: employeeIdentifier }, { business_id: employeeIdentifier }],
        },
        select: {
          id: true,
          business_id: true,
          full_name: true,
          status: true,
          access_state: true,
          session_revoked: true,
          panel_access_revoked: true,
          vpn_access_revoked: true,
          terminated_at: true,
          user: { select: { is_active: true, deletedAt: true } },
        },
      });
      if (!target) {
        response
          .status(404)
          .json({ error: "employee_not_found", message: "Employee was not found." });
        return;
      }
      if (
        target.status !== "ACTIVE" ||
        target.access_state !== "ACTIVE" ||
        target.session_revoked ||
        target.panel_access_revoked ||
        target.vpn_access_revoked ||
        target.terminated_at ||
        target.user?.is_active === false ||
        target.user?.deletedAt
      ) {
        response.status(409).json({
          error: "employee_inactive",
          message: "Credentials can only be provisioned for an active employee account.",
        });
        return;
      }

      const passwordHash = await bcrypt.hash(parsed.data.password, env.BCRYPT_ROUNDS);
      const revokedAt = new Date();
      await prisma.$transaction(async (transaction) => {
        await transaction.employee.update({
          where: { id: target.id },
          data: { password_hash: passwordHash },
        });
        await transaction.employeeSession.updateMany({
          where: { employee_id: target.id, revoked_at: null },
          data: { revoked_at: revokedAt },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: actor.employeeId,
            actor_name: actor.fullName,
            action: AuditAction.OTHER,
            module: "auth",
            entity_type: "EMPLOYEE_PASSWORD_SET",
            entity_id: target.business_id,
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
            reason: "Employee credentials were provisioned by an authorized administrator.",
          },
        });
      });
      response.json({
        data: { employeeId: target.business_id, passwordSet: true, sessionsRevoked: true },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.post("/logout", requireAuthenticated, async (request: Request, response: Response, next) => {
  try {
    const employee = request.auth;
    if (!employee) {
      response.status(401).json({ error: "unauthorized", message: "Authentication is required." });
      return;
    }
    const revokedAt = new Date();
    await prisma.employeeSession.updateMany({
      where: { id: employee.sessionId, employee_id: employee.employeeId, revoked_at: null },
      data: { revoked_at: revokedAt },
    });
    await securityAudit(request, {
      actorId: employee.employeeId,
      action: AuditAction.OTHER,
      entityType: "AUTH_LOGOUT",
      entityId: employee.businessId,
    });
    response.setHeader("Set-Cookie", cookieOptions());
    response.json({ data: { loggedOut: true } });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/logout-all",
  requireAuthenticated,
  async (request: Request, response: Response, next) => {
    try {
      const employee = request.auth;
      if (!employee) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }
      const revokedAt = new Date();
      await prisma.$transaction([
        prisma.employeeSession.updateMany({
          where: { employee_id: employee.employeeId, revoked_at: null },
          data: { revoked_at: revokedAt },
        }),
        prisma.auditLog.create({
          data: {
            actor_id: employee.employeeId,
            actor_name: employee.fullName,
            action: AuditAction.OTHER,
            module: "auth",
            entity_type: "AUTH_SESSIONS_REVOKED",
            entity_id: employee.businessId,
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
          },
        }),
      ]);
      response.setHeader("Set-Cookie", cookieOptions());
      response.json({ data: { sessionsRevoked: true } });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/change-password",
  requireAuthenticated,
  async (request: Request, response: Response, next) => {
    try {
      const employee = request.auth;
      const parsed = changePasswordSchema.safeParse(request.body);
      if (!employee) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }
      if (!parsed.success) {
        response.status(400).json({
          error: "invalid_password",
          message: "New password must be at least 12 characters.",
        });
        return;
      }
      if (Buffer.byteLength(parsed.data.newPassword, "utf8") > 72) {
        response.status(400).json({
          error: "invalid_password",
          message: "New password exceeds the supported length.",
        });
        return;
      }
      const account = await prisma.employee.findUnique({
        where: { id: employee.employeeId },
        select: { password_hash: true },
      });
      if (
        !account?.password_hash ||
        !(await bcrypt.compare(parsed.data.currentPassword, account.password_hash))
      ) {
        await securityAudit(request, {
          actorId: employee.employeeId,
          action: AuditAction.OTHER,
          entityType: "AUTH_PASSWORD_CHANGE_FAILED",
          entityId: employee.businessId,
          reason: "Current password verification failed.",
        });
        response
          .status(401)
          .json({ error: "invalid_credentials", message: "Current password is incorrect." });
        return;
      }
      const passwordHash = await bcrypt.hash(parsed.data.newPassword, env.BCRYPT_ROUNDS);
      const revokedAt = new Date();
      await prisma.$transaction(async (transaction) => {
        await transaction.employee.update({
          where: { id: employee.employeeId },
          data: { password_hash: passwordHash, session_revoked: false },
        });
        await transaction.employeeSession.updateMany({
          where: { employee_id: employee.employeeId, revoked_at: null },
          data: { revoked_at: revokedAt },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: employee.employeeId,
            actor_name: employee.fullName,
            action: AuditAction.OTHER,
            module: "auth",
            entity_type: "AUTH_PASSWORD_CHANGED",
            entity_id: employee.businessId,
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
          },
        });
      });
      response.setHeader("Set-Cookie", cookieOptions());
      response.json({ data: { passwordChanged: true, sessionsRevoked: true } });
    } catch (error) {
      next(error);
    }
  },
);

export { router as authRouter };
