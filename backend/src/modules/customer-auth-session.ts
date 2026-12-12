import type { NextFunction, Request, Response } from "express";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { requestIsAllowedOrigin } from "../security/network-policy.js";
import { createSessionToken, hashSessionToken } from "./auth-session.js";

export const CUSTOMER_SESSION_COOKIE_NAME = "alphinternet_customer_session";

export type AuthenticatedCustomer = {
  accountId: string;
  customerId: string;
  customerBusinessId: string;
  customerName: string;
  email: string;
  sessionId: string;
  sessionExpiresAt: Date;
};

function cookieValue(request: Request): string | undefined {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${CUSTOMER_SESSION_COOKIE_NAME}=`));
  if (!cookie) return undefined;
  try {
    return decodeURIComponent(cookie.slice(CUSTOMER_SESSION_COOKIE_NAME.length + 1));
  } catch {
    return undefined;
  }
}

export async function authenticateCustomerToken(
  token: string,
): Promise<AuthenticatedCustomer | null> {
  const now = new Date();
  const session = await prisma.customerSession.findUnique({
    where: { token_hash: hashSessionToken(token) },
    select: {
      id: true,
      expires_at: true,
      revoked_at: true,
      account: {
        select: {
          id: true,
          email: true,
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
      },
    },
  });
  if (
    !session ||
    session.revoked_at ||
    session.expires_at <= now ||
    !session.account.is_active ||
    session.account.customer.deletedAt
  ) {
    return null;
  }

  return {
    accountId: session.account.id,
    customerId: session.account.customer.id,
    customerBusinessId: session.account.customer.business_id,
    customerName: session.account.customer.name,
    email: session.account.email,
    sessionId: session.id,
    sessionExpiresAt: session.expires_at,
  };
}

export function requireCustomerAuthentication(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (request.method === "OPTIONS") {
    next();
    return;
  }
  if (env.CUSTOMER_DATA_SOURCE !== "database") {
    response.status(503).json({
      error: "customer_auth_database_required",
      message: "Customer authentication requires the database-backed customer module.",
    });
    return;
  }
  if (!requestIsAllowedOrigin(request)) {
    response.status(403).json({
      error: "forbidden",
      message: "Request origin is not allowed.",
    });
    return;
  }

  const token = cookieValue(request);
  if (!token) {
    response.status(401).json({
      error: "unauthorized",
      message: "A valid customer session is required.",
    });
    return;
  }

  void authenticateCustomerToken(token)
    .then((customer) => {
      if (!customer) {
        response.status(401).json({
          error: "unauthorized",
          message: "A valid customer session is required.",
        });
        return;
      }
      request.customerAuth = customer;
      next();
    })
    .catch(next);
}

export { createSessionToken, hashSessionToken };
