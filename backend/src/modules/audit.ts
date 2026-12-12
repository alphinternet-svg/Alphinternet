import { AuditAction } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { prisma } from "../database/prisma.js";

const router = Router();

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  module: z.string().trim().min(1).max(100).optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
  actorId: z.string().trim().min(1).max(100).optional(),
});

const createSchema = z
  .object({
    action: z.nativeEnum(AuditAction),
    module: z.string().trim().min(2).max(100),
    entityType: z.string().trim().min(2).max(100),
    entityId: z.string().trim().min(1).max(200).optional(),
    reason: z.string().trim().max(2000).optional(),
    oldValue: z.unknown().optional(),
    newValue: z.unknown().optional(),
  })
  .strict();

function sendError(response: Response, error: unknown): void {
  if (error instanceof z.ZodError) {
    response.status(400).json({ error: "invalid_audit_request", issues: error.issues });
    return;
  }
  console.error("Audit log request failed.", error);
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the audit log request.",
  });
}

router.get("/", async (request: Request, response: Response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_audit_query", issues: parsed.error.issues });
    return;
  }
  const { page, limit, module, entityType, actorId } = parsed.data;
  const where = {
    ...(module ? { module } : {}),
    ...(entityType ? { entity_type: entityType } : {}),
    ...(actorId ? { actor_id: actorId } : {}),
  };
  try {
    const [data, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);
    response.json({ data, pagination: { page, limit, total } });
  } catch (error) {
    sendError(response, error);
  }
});

router.post("/", async (request: Request, response: Response) => {
  const actor = request.auth;
  if (!actor) {
    response.status(401).json({ error: "unauthorized", message: "Authentication is required." });
    return;
  }
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_audit_log", issues: parsed.error.issues });
    return;
  }
  try {
    const { action, module, entityType, entityId, reason, oldValue, newValue } = parsed.data;
    const record = await prisma.auditLog.create({
      data: {
        actor_id: actor.employeeId,
        actor_name: actor.fullName,
        action,
        module,
        entity_type: entityType,
        entity_id: entityId,
        reason,
        ip_address: request.ip,
        user_agent: request.get("user-agent") ?? null,
        ...(oldValue === undefined ? {} : { old_value: oldValue as never }),
        ...(newValue === undefined ? {} : { new_value: newValue as never }),
      },
    });
    response.status(201).json({ data: record });
  } catch (error) {
    sendError(response, error);
  }
});

export { router as auditRouter };
