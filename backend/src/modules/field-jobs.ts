import { FieldJobStatus } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { authenticatedEmployee } from "../security/authorization.js";
import { ticketService } from "./tickets.js";
import { TicketServiceError } from "./ticket.service.js";

const router = Router();
const statuses = Object.values(FieldJobStatus) as [FieldJobStatus, ...FieldJobStatus[]];
const idSchema = z.object({ id: z.string().trim().min(1).max(100) });
const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(statuses).optional(),
  popId: z.string().trim().min(1).max(100).optional(),
  ticketId: z.string().trim().min(1).max(100).optional(),
  search: z.string().trim().max(200).optional(),
});
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("assign"),
    popId: z.string().trim().min(1).max(100).optional().nullable(),
    engineerId: z.string().trim().min(1).max(100).optional().nullable(),
    technicianId: z.string().trim().min(1).max(100).optional().nullable(),
    reason: z.string().trim().min(3).max(2000),
  }),
  z.object({
    action: z.literal("schedule"),
    scheduledAt: z.coerce.date(),
    reason: z.string().trim().min(3).max(2000),
  }),
  z.object({
    action: z.literal("dispatch"),
    reason: z.string().trim().max(2000).optional().nullable(),
  }),
  z.object({
    action: z.literal("start"),
    notes: z.string().trim().max(5000).optional().nullable(),
  }),
  z.object({
    action: z.literal("resume"),
    notes: z.string().trim().max(5000).optional().nullable(),
  }),
  z.object({
    action: z.literal("work-log"),
    work: z.string().trim().min(1).max(5000),
    outcome: z.string().trim().max(2000).optional().nullable(),
    notes: z.string().trim().max(5000).optional().nullable(),
  }),
  z.object({
    action: z.literal("complete"),
    work: z.string().trim().min(1).max(5000),
    outcome: z.string().trim().min(1).max(2000),
    notes: z.string().trim().max(5000).optional().nullable(),
  }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().min(3).max(2000) }),
  z.object({
    action: z.literal("review"),
    decision: z.enum(["ACCEPT", "REJECT"]),
    reason: z.string().trim().min(3).max(2000),
  }),
]);

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new TicketServiceError(
      "invalid_request",
      parsed.error.issues.map((issue) => issue.message).join("; "),
      400,
    );
  }
  return parsed.data;
}

function route(handler: (request: Request) => Promise<unknown>, successStatus = 200) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      const result = await handler(request);
      response.status(successStatus).json({ data: result });
    } catch (error) {
      next(error);
    }
  };
}

router.get(
  "/",
  route(async (request) => {
    const actor = authenticatedEmployee(request);
    const query = parse(querySchema, request.query);
    const manageAll =
      actor.permissions.includes("field_jobs.manage_all") ||
      actor.permissions.includes("field_jobs.support_review");
    return ticketService.listFieldJobs({
      ...query,
      actorId: actor.employeeId,
      manageAll,
    });
  }),
);

router.get(
  "/options",
  route(async (request) => {
    const actor = authenticatedEmployee(request);
    const manageAll =
      actor.permissions.includes("field_jobs.manage_all") ||
      actor.permissions.includes("field_jobs.support_review");
    return ticketService.getFieldJobOptions(actor.employeeId, manageAll);
  }),
);

router.get(
  "/:id",
  route(async (request) => {
    const actor = authenticatedEmployee(request);
    const { id } = parse(idSchema, request.params);
    return ticketService.getFieldJob(
      id,
      actor.employeeId,
      actor.permissions.includes("field_jobs.manage_all") ||
        actor.permissions.includes("field_jobs.support_review"),
    );
  }),
);

router.patch(
  "/:id",
  route(async (request) => {
    const actor = authenticatedEmployee(request);
    const { id } = parse(idSchema, request.params);
    const input = parse(actionSchema, request.body);
    return ticketService.updateFieldJob(
      id,
      input,
      actor.employeeId,
      actor.permissions.includes("field_jobs.manage_all") ||
        (input.action === "review" && actor.permissions.includes("field_jobs.support_review")),
    );
  }),
);

router.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof TicketServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Field job request failed", error);
  response.status(500).json({ error: "field_job_error", message: "Unable to process field job." });
});

export const fieldJobsRouter = router;
