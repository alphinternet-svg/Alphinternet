import { AuditAction, CustomerType, LeadStatus } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { writeRequestAudit } from "../security/request-audit.js";
import { consumePublicLeadRateLimit } from "../security/rate-limits.js";
import { MockLeadRepository } from "./lead.mock-repository.js";
import { PrismaLeadRepository } from "./lead.prisma-repository.js";
import { LeadService, LeadServiceError } from "./lead.service.js";
import type { LeadRepository } from "./lead.types.js";

const leadSources = [
  "Website",
  "Phone",
  "Referral",
  "Facebook",
  "Social Media",
  "Marketing Campaign",
  "Field / Offline",
  "Other",
] as const;

const leadInputSchema = z
  .object({
    businessId: z.string().trim().min(3).optional(),
    name: z.string().trim().min(2),
    mobile: z.string().trim().min(8).optional(),
    email: z.string().trim().email().optional(),
    source: z.enum(leadSources),
    customerType: z.nativeEnum(CustomerType),
    area: z.string().trim().min(2).optional(),
    notes: z.string().trim().max(5000).optional(),
    followUpAt: z.coerce.date().optional(),
    status: z.nativeEnum(LeadStatus).optional(),
  })
  .strict()
  .refine((value) => value.mobile || value.email, {
    message: "At least one valid mobile number or email address is required.",
    path: ["mobile"],
  });

const leadUpdateSchema = z
  .object({
    name: z.string().trim().min(2).optional(),
    mobile: z.string().trim().min(8).optional(),
    email: z.string().trim().email().optional(),
    source: z.enum(leadSources).optional(),
    customerType: z.nativeEnum(CustomerType).optional(),
    area: z.string().trim().min(2).optional(),
    notes: z.string().trim().max(5000).optional(),
    followUpAt: z.coerce.date().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field must be provided.");

const querySchema = z
  .object({
    search: z.string().trim().max(120).optional(),
    status: z
      .string()
      .transform((value) => value.replaceAll("-", "_").toUpperCase())
      .pipe(z.nativeEnum(LeadStatus))
      .optional(),
    customerType: z.nativeEnum(CustomerType).optional(),
    source: z.enum(leadSources).optional(),
    assigned: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    createdFrom: z.coerce.date().optional(),
    createdTo: z.coerce.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum(["createdAt", "name", "status", "followUpAt"]).default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  .refine(
    (query) => !query.createdFrom || !query.createdTo || query.createdFrom <= query.createdTo,
    { message: "createdFrom must be before or equal to createdTo.", path: ["createdFrom"] },
  );

const statusSchema = z
  .object({
    status: z
      .string()
      .transform((value) => value.replaceAll("-", "_").toUpperCase())
      .pipe(z.nativeEnum(LeadStatus)),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();

const assignmentSchema = z
  .object({
    employeeId: z.string().trim().min(1),
    followUpAt: z.coerce.date().optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();

function identifierFrom(request: Request): string | null {
  const value = request.params.id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof LeadServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Lead API request failed.");
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the lead request.",
  });
}

export function createLeadsRouter(repository: LeadRepository): Router {
  const router = Router();
  const service = new LeadService(repository);

  router.get("/", async (request: Request, response: Response) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_lead_query", issues: parsed.error.issues });
      return;
    }
    try {
      response.json(await service.list(parsed.data));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/", async (request: Request, response: Response) => {
    const address = request.ip ?? request.socket.remoteAddress ?? "unknown";
    const rateLimit = consumePublicLeadRateLimit(address);
    if (!rateLimit.allowed) {
      response.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      response.status(429).json({
        error: "lead_rate_limited",
        message: "Too many lead submissions. Please try again later.",
      });
      return;
    }
    const parsed = leadInputSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_lead", issues: parsed.error.issues });
      return;
    }
    try {
      const data = await service.create(parsed.data);
      if (repository instanceof PrismaLeadRepository) {
        await writeRequestAudit(request, {
          action: AuditAction.CREATE,
          module: "leads",
          entityType: "LEAD",
          entityId: data.id,
          newValue: { status: data.status, source: data.source },
        });
      }
      response.status(201).json({
        data,
        message:
          env.LEAD_DATA_SOURCE === "mock"
            ? "Lead created in mock state."
            : "Lead created successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_lead_id" });
      return;
    }
    try {
      response.json({ data: await service.get(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch("/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    const parsed = leadUpdateSchema.safeParse(request.body);
    if (!identifier || !parsed.success) {
      response.status(400).json({
        error: "invalid_lead_update",
        ...(parsed.success ? {} : { issues: parsed.error.issues }),
      });
      return;
    }
    try {
      const data = await service.update(identifier, parsed.data);
      if (repository instanceof PrismaLeadRepository && data) {
        await writeRequestAudit(request, {
          action: AuditAction.UPDATE,
          module: "leads",
          entityType: "LEAD",
          entityId: data.id,
          newValue: { updatedFields: Object.keys(parsed.data) },
        });
      }
      response.json({
        data,
        message: "Lead updated successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/:id/assign", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    const parsed = assignmentSchema.safeParse(request.body);
    if (!identifier || !parsed.success) {
      response.status(400).json({
        error: "invalid_lead_assignment",
        ...(parsed.success ? {} : { issues: parsed.error.issues }),
      });
      return;
    }
    try {
      const data = await service.assign(identifier, parsed.data);
      if (repository instanceof PrismaLeadRepository && data) {
        await writeRequestAudit(request, {
          action: AuditAction.ASSIGN,
          module: "leads",
          entityType: "LEAD",
          entityId: data.id,
          newValue: { assignedEmployeeId: data.assignedEmployeeId },
        });
      }
      response.json({ data });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch("/:id/status", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    const parsed = statusSchema.safeParse(request.body);
    if (!identifier || !parsed.success) {
      response.status(400).json({
        error: "invalid_lead_status",
        ...(parsed.success ? {} : { issues: parsed.error.issues }),
      });
      return;
    }
    try {
      const data = await service.updateStatus(identifier, parsed.data.status, parsed.data.note);
      if (repository instanceof PrismaLeadRepository && data) {
        await writeRequestAudit(request, {
          action: AuditAction.STATUS_CHANGE,
          module: "leads",
          entityType: "LEAD",
          entityId: data.id,
          newValue: { status: data.status },
        });
      }
      response.json({
        data,
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/:id/convert", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_lead_id" });
      return;
    }
    try {
      const data = await service.convert(identifier);
      if (repository instanceof PrismaLeadRepository && data) {
        await writeRequestAudit(request, {
          action: AuditAction.UPDATE,
          module: "leads",
          entityType: "LEAD_CONVERSION",
          entityId: data.lead.id,
          newValue: { customerId: data.customer.id },
        });
      }
      response.json({ data });
    } catch (error) {
      sendError(response, error);
    }
  });

  return router;
}

const leadRepository =
  env.LEAD_DATA_SOURCE === "mock" ? new MockLeadRepository() : new PrismaLeadRepository();

export const leadsRouter = createLeadsRouter(leadRepository);
