import { AuditAction } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { Resend } from "resend";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { requireEmployeePermission } from "../security/authorization.js";
import {
  buildCustomerInvitationActivationUrl,
  createCustomerInvitationDelivery,
  createInvitationToken,
  hashInvitationToken,
  type ResendEmailClient,
} from "./customer-invitation-delivery.js";
import { networkAccess, requestIsAllowedOrigin } from "../security/network-policy.js";
import {
  createSessionToken,
  CUSTOMER_SESSION_COOKIE_NAME,
  hashSessionToken,
  requireCustomerAuthentication,
} from "./customer-auth-session.js";

const router = Router();
const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();
const acceptInvitationSchema = z
  .object({
    token: z.string().min(32).max(256),
    password: z.string().min(12).max(128),
  })
  .strict();
const accountStateSchema = z.object({ enabled: z.boolean() }).strict();
const invitationRequestSchema = z
  .object({
    customerId: z.string().trim().min(1).max(128),
    identityVerified: z.boolean().optional(),
  })
  .strict();
const dummyPasswordHash = bcrypt.hashSync(randomBytes(32).toString("hex"), env.BCRYPT_ROUNDS);
const resendClient = env.RESEND_API_KEY
  ? (new Resend(env.RESEND_API_KEY) as unknown as ResendEmailClient)
  : null;

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;

export class CustomerLoginRateLimiter {
  private readonly attempts = new Map<string, { windowStartedAt: number; count: number }>();

  consume(identifier: string, address: string, now = Date.now()): boolean {
    const key = createHash("sha256")
      .update(`${identifier.toLowerCase()}\0${address}`)
      .digest("hex");
    const current = this.attempts.get(key);
    if (!current || now - current.windowStartedAt >= LOGIN_WINDOW_MS) {
      this.attempts.set(key, { windowStartedAt: now, count: 1 });
      this.prune(now);
      return true;
    }
    if (current.count >= MAX_LOGIN_ATTEMPTS) return false;
    current.count += 1;
    return true;
  }

  clear(identifier: string, address: string): void {
    const key = createHash("sha256")
      .update(`${identifier.toLowerCase()}\0${address}`)
      .digest("hex");
    this.attempts.delete(key);
  }

  private prune(now: number): void {
    if (this.attempts.size < 10_000) return;
    for (const [key, value] of this.attempts) {
      if (now - value.windowStartedAt >= LOGIN_WINDOW_MS) this.attempts.delete(key);
    }
  }
}

export const customerLoginRateLimiter = new CustomerLoginRateLimiter();

function setCustomerSessionCookie(response: Response, token: string): void {
  response.setHeader(
    "Set-Cookie",
    [
      `${CUSTOMER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${env.SESSION_TTL_HOURS * 60 * 60}`,
      ...(env.NODE_ENV === "production" || env.NODE_ENV === "staging" ? ["Secure"] : []),
    ].join("; "),
  );
}

function clearCustomerSessionCookie(response: Response): void {
  response.setHeader(
    "Set-Cookie",
    [
      `${CUSTOMER_SESSION_COOKIE_NAME}=`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
      ...(env.NODE_ENV === "production" || env.NODE_ENV === "staging" ? ["Secure"] : []),
    ].join("; "),
  );
}

async function writeCustomerAuthAudit(
  request: Request,
  input: {
    entityType: string;
    customerId?: string | null;
    actorName?: string | null;
    actorId?: string | null;
    action?: AuditAction;
    reason?: string | null;
  },
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actor_id: input.actorId ?? null,
      actor_name: input.actorName ?? null,
      action: input.action ?? AuditAction.OTHER,
      module: "customer_auth",
      entity_type: input.entityType,
      entity_id: input.customerId ?? null,
      ip_address: request.ip,
      user_agent: request.get("user-agent")?.slice(0, 1000),
      reason: input.reason,
    },
  });
}

function customerAuthDatabaseMode(response: Response): boolean {
  if (env.CUSTOMER_DATA_SOURCE === "database") return true;
  response.status(503).json({
    error: "customer_auth_database_required",
    message: "Customer authentication requires the database-backed customer module.",
  });
  return false;
}

router.post("/login", async (request: Request, response: Response, next) => {
  try {
    if (!customerAuthDatabaseMode(response)) return;
    if (!requestIsAllowedOrigin(request)) {
      response.status(403).json({
        error: "forbidden",
        message: "Request origin is not allowed.",
      });
      return;
    }
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success || Buffer.byteLength(parsed.data?.password ?? "", "utf8") > 72) {
      response.status(400).json({
        error: "invalid_request",
        message: "Provide a valid email and password.",
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const address = request.ip ?? request.socket.remoteAddress ?? "unknown";
    if (!customerLoginRateLimiter.consume(email, address)) {
      await writeCustomerAuthAudit(request, {
        entityType: "CUSTOMER_LOGIN_RATE_LIMITED",
        reason: "Customer login attempts exceeded the rate limit.",
      });
      response.status(429).json({
        error: "login_rate_limited",
        message: "Too many sign-in attempts. Try again later.",
      });
      return;
    }

    const account = await prisma.customerAccount.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        password_hash: true,
        is_active: true,
        customer: {
          select: {
            id: true,
            business_id: true,
            name: true,
            deletedAt: true,
          },
        },
      },
    });
    const passwordValid = await bcrypt.compare(
      parsed.data.password,
      account?.password_hash ?? dummyPasswordHash,
    );
    if (!account || !account.is_active || account.customer.deletedAt || !passwordValid) {
      await writeCustomerAuthAudit(request, {
        entityType: "CUSTOMER_LOGIN_FAILED",
        reason: "Invalid credentials or unavailable customer account.",
      });
      response.status(401).json({
        error: "invalid_credentials",
        message: "Invalid email or password.",
      });
      return;
    }

    const token = createSessionToken();
    const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 60 * 60 * 1000);
    const userAgent = request.get("user-agent")?.slice(0, 1000) ?? null;
    await prisma.$transaction(async (transaction) => {
      await transaction.customerSession.create({
        data: {
          account_id: account.id,
          token_hash: hashSessionToken(token),
          expires_at: expiresAt,
          ip_address: request.ip ?? null,
          user_agent: userAgent,
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_name: account.customer.business_id,
          action: AuditAction.OTHER,
          module: "customer_auth",
          entity_type: "CUSTOMER_LOGIN_SUCCESS",
          entity_id: account.customer.id,
          ip_address: request.ip,
          user_agent: userAgent,
        },
      });
    });
    customerLoginRateLimiter.clear(email, address);
    setCustomerSessionCookie(response, token);
    response.status(200).json({
      data: {
        customer: {
          id: account.customer.business_id,
          name: account.customer.name,
          email: account.email,
        },
        expiresAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/accept-invitation", async (request: Request, response: Response, next) => {
  try {
    if (!customerAuthDatabaseMode(response)) return;
    if (!requestIsAllowedOrigin(request)) {
      response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
      return;
    }
    const parsed = acceptInvitationSchema.safeParse(request.body);
    if (!parsed.success || Buffer.byteLength(parsed.data?.password ?? "", "utf8") > 72) {
      response.status(400).json({
        error: "invalid_invitation",
        message: "The invitation or password is invalid.",
      });
      return;
    }

    const now = new Date();
    const tokenHash = hashInvitationToken(parsed.data.token);
    const passwordHash = await bcrypt.hash(parsed.data.password, env.BCRYPT_ROUNDS);
    const account = await prisma.$transaction(async (transaction) => {
      const invitation = await transaction.customerInvitation.findUnique({
        where: { token_hash: tokenHash },
        select: {
          id: true,
          customer_id: true,
          email: true,
          expires_at: true,
          used_at: true,
          customer: {
            select: {
              id: true,
              business_id: true,
              name: true,
              email: true,
              deletedAt: true,
              contacts: {
                where: { deletedAt: null, is_primary: true },
                select: { email: true },
                take: 1,
              },
            },
          },
        },
      });
      const verifiedEmail =
        invitation?.customer.email?.trim().toLowerCase() ||
        invitation?.customer.contacts[0]?.email?.trim().toLowerCase();
      if (
        !invitation ||
        invitation.used_at ||
        invitation.expires_at <= now ||
        invitation.customer.deletedAt ||
        verifiedEmail !== invitation.email
      ) {
        return null;
      }

      const consumed = await transaction.customerInvitation.updateMany({
        where: { id: invitation.id, used_at: null, expires_at: { gt: now } },
        data: { used_at: now },
      });
      if (consumed.count !== 1) return null;

      const created = await transaction.customerAccount.create({
        data: {
          customer_id: invitation.customer_id,
          email: invitation.email,
          password_hash: passwordHash,
          email_verified_at: now,
        },
        select: { id: true },
      });
      await transaction.auditLog.create({
        data: {
          actor_name: invitation.customer.business_id,
          action: AuditAction.CREATE,
          module: "customer_auth",
          entity_type: "CUSTOMER_ACCOUNT_PROVISIONED",
          entity_id: invitation.customer.id,
          ip_address: request.ip,
          user_agent: request.get("user-agent")?.slice(0, 1000),
        },
      });
      return { accountId: created.id, customer: invitation.customer, email: invitation.email };
    });
    if (!account) {
      response.status(400).json({
        error: "invalid_invitation",
        message: "The invitation is invalid or has expired.",
      });
      return;
    }
    response.status(201).json({
      data: {
        customer: {
          id: account.customer.business_id,
          name: account.customer.name,
          email: account.email,
        },
      },
      message: "Account created. Sign in to continue.",
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/invitations",
  networkAccess,
  requireEmployeePermission("customers.update"),
  async (request: Request, response: Response, next) => {
    try {
      if (!customerAuthDatabaseMode(response)) return;
      if (!requestIsAllowedOrigin(request)) {
        response.status(403).json({
          error: "forbidden",
          message: "Request origin is not allowed.",
        });
        return;
      }

      const parsed = invitationRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: "invalid_invitation_request",
          message: "Provide a valid customer ID.",
        });
        return;
      }
      if (parsed.data.identityVerified === false) {
        response.status(400).json({
          error: "invalid_invitation_request",
          message: "Customer identity verification must be completed before invitation issuance.",
        });
        return;
      }

      const actor = request.auth;
      if (!actor) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }

      const customer = await prisma.customer.findFirst({
        where: {
          OR: [{ id: parsed.data.customerId }, { business_id: parsed.data.customerId }],
        },
        select: {
          id: true,
          business_id: true,
          name: true,
          email: true,
          deletedAt: true,
          contacts: {
            where: { deletedAt: null, is_primary: true },
            select: { email: true },
            take: 1,
          },
          account: {
            select: { id: true },
          },
        },
      });

      if (!customer || customer.deletedAt) {
        response.status(404).json({ error: "customer_not_found", message: "Customer not found." });
        return;
      }
      if (customer.account) {
        response.status(409).json({
          error: "customer_already_has_account",
          message: "This customer already has an active account.",
        });
        return;
      }

      const invitationEmail = (customer.email ?? customer.contacts[0]?.email ?? "")
        .trim()
        .toLowerCase();
      if (!invitationEmail) {
        response.status(422).json({
          error: "customer_email_unavailable",
          message: "This customer does not have a usable email address for an invitation.",
        });
        return;
      }

      const secretsConfigured =
        !!env.RESEND_API_KEY && !!env.RESEND_EMAIL_FROM && !!env.CUSTOMER_INVITATION_BASE_URL;
      if (!secretsConfigured) {
        response.status(503).json({
          error: "customer_invitation_delivery_unavailable",
          message:
            "Customer invitations are disabled until a verified email or SMS delivery provider is configured.",
        });
        return;
      }

      const token = createInvitationToken();
      const expiresAt = new Date(Date.now() + env.CUSTOMER_INVITATION_TTL_HOURS * 60 * 60 * 1000);
      const invitationRecord = await prisma.$transaction(async (transaction) => {
        const existing = await transaction.customerInvitation.findFirst({
          where: {
            customer_id: customer.id,
            used_at: null,
            expires_at: { gt: new Date() },
          },
          select: { id: true },
        });
        if (existing) {
          return null;
        }
        return transaction.customerInvitation.create({
          data: {
            customer_id: customer.id,
            email: invitationEmail,
            token_hash: hashInvitationToken(token),
            expires_at: expiresAt,
            created_by_id: actor.employeeId,
          },
          select: { id: true, customer_id: true, email: true },
        });
      });
      if (!invitationRecord) {
        response.status(409).json({
          error: "customer_invitation_pending",
          message: "An active invitation already exists for this customer.",
        });
        return;
      }

      try {
        const delivery = createCustomerInvitationDelivery({
          client: resendClient,
          from: env.RESEND_EMAIL_FROM,
          baseUrl: env.CUSTOMER_INVITATION_BASE_URL,
        });
        const activationUrl = buildCustomerInvitationActivationUrl(
          env.CUSTOMER_INVITATION_BASE_URL,
          token,
        );
        await delivery.sendInvitation({
          to: invitationEmail,
          customerName: customer.name,
          activationUrl,
          expiresAt,
        });

        await prisma.auditLog.create({
          data: {
            actor_id: actor.employeeId,
            actor_name: actor.fullName,
            action: AuditAction.OTHER,
            module: "customer_auth",
            entity_type: "CUSTOMER_INVITATION_SENT",
            entity_id: customer.id,
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
            reason: "Customer invitation email sent.",
          },
        });

        response.status(201).json({
          data: {
            customerId: customer.business_id,
            email: invitationEmail,
          },
          message: "Invitation sent successfully.",
        });
      } catch (error) {
        await prisma.customerInvitation
          .delete({ where: { id: invitationRecord.id } })
          .catch(() => undefined);
        await prisma.auditLog
          .create({
            data: {
              actor_id: actor.employeeId,
              actor_name: actor.fullName,
              action: AuditAction.OTHER,
              module: "customer_auth",
              entity_type: "CUSTOMER_INVITATION_FAILED",
              entity_id: customer.id,
              ip_address: request.ip,
              user_agent: request.get("user-agent")?.slice(0, 1000),
              reason: "Customer invitation delivery failed; invitation record was removed.",
            },
          })
          .catch(() => undefined);

        if (error instanceof Error && error.name === "CustomerInvitationDeliveryError") {
          response.status(503).json({
            error: "customer_invitation_delivery_unavailable",
            message:
              "Customer invitations are temporarily unavailable because delivery failed. No usable invitation was created.",
          });
          return;
        }
        next(error);
      }
    } catch (error) {
      next(error);
    }
  },
);

router.patch(
  "/accounts/:customerId",
  networkAccess,
  requireEmployeePermission("customers.update"),
  async (request: Request, response: Response, next) => {
    try {
      if (!customerAuthDatabaseMode(response)) return;
      const parsed = accountStateSchema.safeParse(request.body);
      const customerId =
        typeof request.params.customerId === "string" ? request.params.customerId : "";
      const actor = request.auth;
      if (!parsed.success || !customerId) {
        response.status(400).json({ error: "invalid_account_state" });
        return;
      }
      if (!actor) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "Authentication is required." });
        return;
      }
      const account = await prisma.customerAccount.findFirst({
        where: {
          customer: {
            OR: [{ id: customerId }, { business_id: customerId }],
          },
        },
        select: { id: true, customer_id: true, customer: { select: { business_id: true } } },
      });
      if (!account) {
        response.status(404).json({ error: "customer_account_not_found" });
        return;
      }
      await prisma.$transaction(async (transaction) => {
        await transaction.customerAccount.update({
          where: { id: account.id },
          data: { is_active: parsed.data.enabled },
        });
        if (!parsed.data.enabled) {
          await transaction.customerSession.updateMany({
            where: { account_id: account.id, revoked_at: null },
            data: { revoked_at: new Date() },
          });
        }
        await transaction.auditLog.create({
          data: {
            actor_id: actor.employeeId,
            actor_name: actor.fullName,
            action: AuditAction.STATUS_CHANGE,
            module: "customer_auth",
            entity_type: "CUSTOMER_ACCOUNT_STATE_CHANGED",
            entity_id: account.customer_id,
            new_value: { enabled: parsed.data.enabled },
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
          },
        });
      });
      response.json({
        data: { customerId: account.customer.business_id, enabled: parsed.data.enabled },
      });
    } catch (error) {
      next(error);
    }
  },
);

router.get("/me", requireCustomerAuthentication, (request: Request, response: Response) => {
  const customer = request.customerAuth;
  if (!customer) {
    response
      .status(401)
      .json({ error: "unauthorized", message: "A valid customer session is required." });
    return;
  }
  response.json({
    data: {
      customer: {
        id: customer.customerBusinessId,
        name: customer.customerName,
        email: customer.email,
      },
      expiresAt: customer.sessionExpiresAt,
    },
  });
});

router.post(
  "/logout",
  requireCustomerAuthentication,
  async (request: Request, response: Response, next) => {
    try {
      const customer = request.customerAuth;
      if (!customer) {
        response
          .status(401)
          .json({ error: "unauthorized", message: "A valid customer session is required." });
        return;
      }
      const now = new Date();
      await prisma.$transaction(async (transaction) => {
        await transaction.customerSession.updateMany({
          where: { id: customer.sessionId, revoked_at: null },
          data: { revoked_at: now },
        });
        await transaction.auditLog.create({
          data: {
            actor_name: customer.customerBusinessId,
            action: AuditAction.OTHER,
            module: "customer_auth",
            entity_type: "CUSTOMER_LOGOUT",
            entity_id: customer.customerId,
            ip_address: request.ip,
            user_agent: request.get("user-agent")?.slice(0, 1000),
          },
        });
      });
      clearCustomerSessionCookie(response);
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  },
);

router.get("/health", (_request: Request, response: Response) => {
  response.json({ status: "ok", service: "alphinternet-customer-auth" });
});

export const customerAuthRouter = router;
