import { AuditAction } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { writeRequestAudit } from "../security/request-audit.js";
import {
  CommunicationLogService,
  CommunicationLogServiceError,
} from "./communication-log.service.js";
import { MockCommunicationLogRepository } from "./communication-log.mock-repository.js";
import { PrismaCommunicationLogRepository } from "./communication-log.prisma-repository.js";
import type { CommunicationLogRepository } from "./communication-log.types.js";

const communicationTypes = [
  "PHONE",
  "SMS",
  "EMAIL",
  "WHATSAPP",
  "IN_PERSON",
  "INTERNAL NOTE",
  "OTHER",
] as const;

const communicationResults = [
  "ANSWERED",
  "NO_ANSWER",
  "WRONG_NUMBER",
  "CALLBACK_REQUESTED",
  "RESOLVED",
  "FOLLOW_UP_REQUIRED",
  "RECORDED",
  "OTHER",
] as const;

const listQuerySchema = z
  .object({
    search: z.string().trim().max(120).optional(),
    customerId: z.string().trim().min(1).optional(),
    leadId: z.string().trim().min(1).optional(),
    employeeId: z.string().trim().min(1).optional(),
    ticketId: z.string().trim().min(1).optional(),
    type: z.enum(communicationTypes).optional(),
    direction: z.enum(["INBOUND", "OUTBOUND"]).optional(),
    result: z.enum(communicationResults).optional(),
    dateFrom: z.coerce.date().optional(),
    dateTo: z.coerce.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum(["createdAt", "type", "direction", "result"]).default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  .refine((query) => !query.dateFrom || !query.dateTo || query.dateFrom <= query.dateTo, {
    message: "dateFrom must be before or equal to dateTo.",
    path: ["dateFrom"],
  });

const createSchema = z
  .object({
    customerId: z.string().trim().min(1).optional(),
    leadId: z.string().trim().min(1).optional(),
    employeeId: z.string().trim().min(1).optional(),
    ticketId: z.string().trim().min(1).optional(),
    type: z.enum(communicationTypes),
    direction: z.enum(["INBOUND", "OUTBOUND"]),
    result: z.enum(communicationResults).optional(),
    note: z.string().trim().max(5000).optional(),
    followUpAt: z.coerce.date().optional(),
  })
  .strict();

function identifierFrom(request: Request): string | null {
  const value = request.params.id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof CommunicationLogServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Communication log API request failed.");
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the communication log request.",
  });
}

export function createCommunicationLogsRouter(repository: CommunicationLogRepository): Router {
  const router = Router();
  const service = new CommunicationLogService(repository);

  router.get("/", async (request: Request, response: Response) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({
        error: "invalid_communication_log_query",
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      response.json(await service.list(parsed.data));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_communication_log_id" });
      return;
    }
    try {
      response.json({ data: await service.get(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/", async (request: Request, response: Response) => {
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: "invalid_communication_log",
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const data = await service.create(parsed.data);
      if (repository instanceof PrismaCommunicationLogRepository) {
        await writeRequestAudit(request, {
          action: AuditAction.CREATE,
          module: "communication_logs",
          entityType: "COMMUNICATION_LOG",
          entityId: data.id,
          newValue: { type: data.type, direction: data.direction, result: data.result },
        });
      }
      response.status(201).json({
        data,
        message:
          env.COMMUNICATION_LOG_DATA_SOURCE === "mock"
            ? "Communication log created in mock state."
            : "Communication log created successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  return router;
}

const communicationLogRepository =
  env.COMMUNICATION_LOG_DATA_SOURCE === "mock"
    ? new MockCommunicationLogRepository()
    : new PrismaCommunicationLogRepository();

export const communicationLogsRouter = createCommunicationLogsRouter(communicationLogRepository);
