import { ConnectionRequestStatus, CustomerType } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { requestIsAllowedOrigin } from "../security/network-policy.js";
import {
  ConnectionRequestService,
  ConnectionRequestServiceError,
} from "./connection-request.service.js";

const service = new ConnectionRequestService();
const publicRouter = Router();
const staffRouter = Router();
const WINDOW_MS = 15 * 60 * 1000;
const REQUESTS_PER_WINDOW = 5;
const buckets = new Map<string, { count: number; resetAt: number }>();

const publicRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    mobile: z
      .string()
      .trim()
      .min(8)
      .max(30)
      .regex(/^[+0-9\s()-]+$/)
      .refine((value) => {
        const digitCount = value.replace(/\D/g, "").length;
        return digitCount >= 10 && digitCount <= 15;
      }),
    email: z.string().trim().email().max(254).optional(),
    customerType: z.nativeEnum(CustomerType),
    area: z.string().trim().min(2).max(200),
    address: z.string().trim().min(6).max(1000),
    packageId: z.string().trim().min(1).max(100).optional(),
    packageName: z.string().trim().max(150).optional(),
    preferredInstallationAt: z.coerce.date().optional(),
    message: z.string().trim().max(500).optional(),
  })
  .strict();

const updateSchema = z
  .object({
    workflowStatus: z.nativeEnum(ConnectionRequestStatus).optional(),
    assignedPopId: z.string().trim().min(1).max(100).nullable().optional(),
    assignedTechnicianId: z.string().trim().min(1).max(100).nullable().optional(),
    preferredInstallationAt: z.coerce.date().nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field must be provided.");

function rateLimit(request: Request, response: Response): boolean {
  const now = Date.now();
  const key = request.ip ?? "unknown";
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + WINDOW_MS };
    buckets.set(key, bucket);
  }
  bucket.count += 1;

  if (buckets.size > 10_000) {
    for (const [address, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(address);
    }
    if (buckets.size > 10_000) {
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
  }
  if (bucket.count <= REQUESTS_PER_WINDOW) return true;

  response.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
  response.status(429).json({
    error: "connection_request_rate_limited",
    message: "Too many connection requests. Please try again later.",
  });
  return false;
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof ConnectionRequestServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Connection request API failed.", error);
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the connection request.",
  });
}

publicRouter.post("/", async (request: Request, response: Response) => {
  if (!request.get("origin") || !requestIsAllowedOrigin(request)) {
    response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
    return;
  }
  if (!rateLimit(request, response)) return;

  const parsed = publicRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_connection_request", issues: parsed.error.issues });
    return;
  }
  if (
    parsed.data.preferredInstallationAt &&
    parsed.data.preferredInstallationAt.getTime() < Date.now()
  ) {
    response.status(400).json({
      error: "invalid_connection_request",
      message: "Preferred installation date must not be in the past.",
    });
    return;
  }

  try {
    const result = await service.create(parsed.data);
    response.status(201).json({
      data: {
        id: result.id,
        businessId: result.business_id,
        leadBusinessId: result.lead_business_id,
        status: result.workflow_status,
      },
      message: "Connection request received.",
    });
  } catch (error) {
    sendError(response, error);
  }
});

staffRouter.get("/", async (_request: Request, response: Response) => {
  try {
    response.json({ data: await service.list() });
  } catch (error) {
    sendError(response, error);
  }
});

staffRouter.patch("/:id", async (request: Request, response: Response) => {
  const identifier = request.params.id;
  const parsed = updateSchema.safeParse(request.body);
  if (typeof identifier !== "string" || !identifier || !parsed.success) {
    response.status(400).json({
      error: "invalid_connection_request_update",
      ...(parsed.success ? {} : { issues: parsed.error.issues }),
    });
    return;
  }
  try {
    response.json({
      data: await service.update(identifier, parsed.data, request.auth ?? undefined),
    });
  } catch (error) {
    sendError(response, error);
  }
});

export { publicRouter as publicConnectionRequestsRouter, staffRouter as connectionRequestsRouter };
