import { AuditAction, TicketStatus } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { MockTicketRepository } from "./ticket.mock-repository.js";
import { PrismaTicketRepository } from "./ticket.prisma-repository.js";
import { TicketService, TicketServiceError } from "./ticket.service.js";
import type { TicketInput, TicketListQuery } from "./ticket.types.js";
import {
  authenticatedEmployee,
  requireEmployeePermission,
} from "../security/authorization.js";
import { prisma } from "../database/prisma.js";
import { parseSlaDurationMinutes } from "./ticket-sla-policy.js";

const router = Router();
const repository =
  env.TICKET_DATA_SOURCE === "mock" ? new MockTicketRepository() : new PrismaTicketRepository();
export const ticketService = new TicketService(repository);
const service = ticketService;

const ticketStatuses = Object.values(TicketStatus) as [TicketStatus, ...TicketStatus[]];
const ticketTypes = ["HOME", "SME", "CORPORATE"] as const;
const issueTypes = [
  "HOME_SUPPORT",
  "SME_LOGICAL",
  "PHYSICAL",
  "BILLING",
  "LOGICAL",
  "INTERNET_DOWN",
  "SLOW_SPEED",
  "HIGH_LATENCY",
  "PACKET_LOSS",
  "ROUTER_ISSUE",
  "ONU_ISSUE",
  "OLT_ISSUE",
  "LINK_DOWN",
  "CONFIGURATION",
  "BILLING_RELATED",
  "NEW_CONNECTION_SUPPORT",
  "PHYSICAL_LINE",
  "CABLE_DAMAGE",
  "POWER_ISSUE",
  "OTHER",
] as const;
const supportStages = [
  "HOME_SUPPORT_L1",
  "CORPORATE_SME_L1_SYSTEM_ENGINEER",
  "NOC_L2",
  "CORE_L3",
  "POP_ENGINEER",
  "TECHNICIAN",
] as const;
const nonEmpty = z.string().trim().min(1);
const optionalId = z.string().trim().min(1).max(100).optional().nullable();
const optionalActor = z.string().trim().min(1).max(100).optional().nullable();

const idParamSchema = z.object({ id: nonEmpty.max(100) });
const slaPolicyIdParamSchema = z.object({ policyId: nonEmpty.max(100) });
const childIdParamSchema = z.object({ childId: nonEmpty.max(100) });
const childTicketSchema = z.object({ childTicketId: nonEmpty.max(100) });
const listQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(200).optional(),
    businessId: z.string().trim().max(100).optional(),
    status: z.enum(ticketStatuses).optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
    customerType: z.enum(ticketTypes).optional(),
    customerId: z.string().trim().max(100).optional(),
    teamId: z.string().trim().max(100).optional(),
    departmentId: z.string().trim().max(100).optional(),
    assignedTo: z.string().trim().max(100).optional(),
    assignedEmployeeId: z.string().trim().max(100).optional(),
    assigned: z.enum(["assigned", "unassigned"]).optional(),
    popId: z.string().trim().max(100).optional(),
    classification: z.enum(["LOGICAL", "PHYSICAL"]).optional(),
    category: z.string().trim().max(100).optional(),
    issueType: z.enum(issueTypes).optional(),
    dateFrom: z.coerce.date().optional(),
    dateTo: z.coerce.date().optional(),
    sortBy: z.enum(["createdAt", "updatedAt", "priority", "status"]).default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  .transform(({ assigned, assignedTo, ...query }) => ({
    ...query,
    assigned: assigned === undefined ? undefined : assigned === "assigned",
    assignedEmployeeId: query.assignedEmployeeId ?? assignedTo,
  }));

const createSchema = z
  .object({
    id: z.string().trim().min(1).max(100).optional(),
    businessId: z.string().trim().min(1).max(100).optional(),
    customerId: nonEmpty.max(100),
    leadId: optionalId,
    customerType: z.enum(ticketTypes).optional(),
    category: nonEmpty.max(100).default("GENERAL"),
    issueType: z.enum(issueTypes).default("OTHER"),
    title: z.string().trim().max(200).optional(),
    issue: z.string().trim().max(5000).optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
    status: z.enum(ticketStatuses).default("NEW"),
    assignedTo: optionalId,
    assignedEmployeeId: optionalId,
    teamId: optionalId,
    departmentId: optionalId,
    area: z.string().trim().max(200).optional().nullable(),
    sla: z.string().trim().max(200).optional().nullable(),
    changedByEmployeeId: optionalActor,
  })
  .refine((value) => Boolean(value.issue?.trim() || value.title?.trim()), {
    message: "A ticket issue or title is required.",
    path: ["issue"],
  });

const updateSchema = z
  .object({
    category: z.string().trim().min(1).max(100).optional(),
    issueType: z.enum(issueTypes).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    issue: z.string().trim().min(1).max(5000).optional(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
    area: z.string().trim().max(200).optional().nullable(),
    diagnosis: z.string().trim().max(5000).optional().nullable(),
    sla: z.string().trim().max(200).optional().nullable(),
  })
  .transform(({ title, ...input }) => ({
    ...input,
    issue: input.issue ?? title,
  }));

const assignmentSchema = z.object({
  employeeId: optionalId,
  teamId: optionalId,
  departmentId: optionalId,
  popId: optionalId,
  assignedByEmployeeId: optionalActor,
  reason: z.string().trim().max(2000).optional().nullable(),
});

const statusSchema = z.object({
  status: z.enum(ticketStatuses),
  changedByEmployeeId: optionalActor,
  note: z.string().trim().max(2000).optional().nullable(),
});

const escalationSchema = z
  .object({
    fromTeamId: optionalId,
    fromEmployeeId: optionalActor,
    toTeamId: optionalId,
    toEmployeeId: optionalId,
    level: z.enum(supportStages),
    reason: nonEmpty.max(2000),
  })
  .refine((value) => value.toTeamId || value.toEmployeeId, {
    message: "An escalation target team or employee is required.",
  });

const remarkSchema = z.object({
  body: nonEmpty.max(5000),
  createdByEmployeeId: optionalActor,
});
const messageSchema = z
  .object({
    body: nonEmpty.max(5000),
    customerVisible: z.boolean().default(false),
  })
  .strict();

const fieldJobSchema = z.object({
  notes: nonEmpty.max(2000),
  scheduledAt: z.coerce.date().optional().nullable(),
  engineerId: optionalId,
  technicianId: optionalId,
  popId: optionalId,
});

const materialRequestSchema = z.object({
  inventoryItemId: nonEmpty.max(100),
  quantity: z.number().int().positive(),
  requestedByEmployeeId: optionalActor,
  fieldJobId: optionalId,
  stockLocationId: optionalId,
});

const confirmationSchema = z.object({
  outcome: z.enum(["CONFIRMED", "NOT_CONFIRMED", "NO_RESPONSE"]),
  note: z.string().trim().max(2000).optional().nullable(),
  contactedByEmployeeId: optionalActor,
  communicationLogId: optionalId,
});
const slaPriority = z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const slaDuration = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .refine((value) => {
    try {
      parseSlaDurationMinutes(value);
      return true;
    } catch {
      return false;
    }
  }, "Use a valid SLA duration such as 30m or 2h.");
const slaEscalationSteps = z
  .array(
    z.object({
      afterMinutes: z.number().int().min(0).max(525600),
      teamId: nonEmpty.max(100),
      supportStage: z.enum(supportStages).optional(),
    }),
  )
  .max(10)
  .superRefine((steps, context) => {
    for (let index = 1; index < steps.length; index += 1) {
      if (steps[index]!.afterMinutes <= steps[index - 1]!.afterMinutes) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, "afterMinutes"],
          message: "Escalation delays must increase at every step.",
        });
      }
    }
  });
const createSlaPolicySchema = z.object({
  name: nonEmpty.max(120),
  priority: slaPriority,
  responseTime: slaDuration,
  resolutionTime: slaDuration,
  escalationTeamId: optionalId,
  escalationSteps: slaEscalationSteps.optional(),
  active: z.boolean().default(true),
});
const updateSlaPolicySchema = createSlaPolicySchema
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    "At least one SLA policy field must be provided.",
  );

function parse<TInput, TOutput>(
  schema: z.ZodType<TOutput, TInput>,
  value: unknown,
): TOutput {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new TicketServiceError(
      "invalid_request",
      result.error.issues.map((issue) => issue.message).join("; "),
      400,
    );
  }
  return result.data;
}

function requireTicketPermission(request: Request, permission: string): void {
  if (!request.auth?.permissions.includes(permission)) {
    throw new TicketServiceError(
      "forbidden",
      "You are not authorized for this ticket operation.",
      403,
    );
  }
}

function getId(request: Request): string {
  return parse(idParamSchema, request.params).id;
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

router.get("/", async (request, response, next) => {
  try {
    const query: TicketListQuery = parse(listQuerySchema, request.query);
    const result = await service.list(query);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

router.post(
  "/",
  route(async (request) => {
    const body = parse(createSchema, request.body);
    const assignedEmployeeId = body.assignedEmployeeId ?? body.assignedTo ?? undefined;
    if (assignedEmployeeId || body.teamId || body.departmentId) {
      requireTicketPermission(request, "tickets.assign");
    }
    if (body.status !== "NEW") {
      requireTicketPermission(request, body.status === "CLOSED" ? "tickets.close" : "tickets.update");
    }
    const input: TicketInput = {
      businessId: body.businessId ?? body.id,
      customerId: body.customerId,
      leadId: body.leadId ?? undefined,
      title: body.title,
      category: body.category,
      issueType: body.issueType,
      issue: body.issue?.trim() || body.title?.trim() || "",
      customerType: body.customerType,
      priority: body.priority,
      status: body.status,
      assignedEmployeeId,
      teamId: body.teamId ?? undefined,
      departmentId: body.departmentId ?? undefined,
      area: body.area ?? undefined,
      sla: body.sla ?? undefined,
      changedByEmployeeId: authenticatedEmployee(request).employeeId,
    };
    return service.create(input);
  }, 201),
);

router.get(
  "/sla-policies/teams",
  route(async () =>
    prisma.team.findMany({
      where: { active: true, deletedAt: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ),
);
router.get(
  "/sla-policies",
  route(async () =>
    prisma.slaPolicy.findMany({
      orderBy: [{ priority: "asc" }, { name: "asc" }],
      include: {
        escalation_team: { select: { id: true, name: true } },
        escalation_steps: {
          orderBy: { position: "asc" },
          include: { team: { select: { id: true, name: true } } },
        },
      },
    }),
  ),
);
router.post(
  "/sla-policies",
  route(async (request) => {
    const input = parse(createSlaPolicySchema, request.body);
    const actor = authenticatedEmployee(request);
    return prisma.$transaction(async (transaction) => {
      const steps =
        input.escalationSteps ??
        (input.escalationTeamId ? [{ afterMinutes: 0, teamId: input.escalationTeamId }] : []);
      const teams = await transaction.team.findMany({
        where: {
          id: { in: [...new Set(steps.map((step) => step.teamId))] },
          active: true,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (teams.length !== new Set(steps.map((step) => step.teamId)).size) {
        throw new TicketServiceError(
          "sla_escalation_team_unavailable",
          "An escalation team does not exist or is inactive.",
          400,
        );
      }
      const employee = await transaction.employee.findFirst({
        where: { id: actor.employeeId, deletedAt: null },
        select: { id: true, full_name: true },
      });
      const policy = await transaction.slaPolicy.create({
        data: {
          name: input.name,
          priority: input.priority,
          response_time: input.responseTime,
          resolution_time: input.resolutionTime,
          escalation_team_id: steps[0]?.teamId ?? null,
          escalation_steps: {
            create: steps.map((step, position) => ({
              position,
              after_minutes: step.afterMinutes,
              support_stage: step.supportStage,
              team_id: step.teamId,
            })),
          },
          active: input.active,
        },
        include: {
          escalation_team: { select: { id: true, name: true } },
          escalation_steps: { orderBy: { position: "asc" } },
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_id: employee?.id,
          actor_name: employee?.full_name,
          action: AuditAction.CREATE,
          module: "tickets",
          entity_type: "SLA_POLICY_CREATED",
          entity_id: policy.id,
          new_value: {
            name: policy.name,
            priority: policy.priority,
            escalationSteps: steps.map((step) => ({
              afterMinutes: step.afterMinutes,
              teamId: step.teamId,
              supportStage: step.supportStage ?? null,
            })),
          },
        },
      });
      return policy;
    });
  }, 201),
);
router.patch(
  "/sla-policies/:policyId",
  route(async (request) => {
    const policyId = parse(slaPolicyIdParamSchema, request.params).policyId;
    const input = parse(updateSlaPolicySchema, request.body);
    const actor = authenticatedEmployee(request);
    return prisma.$transaction(async (transaction) => {
      const existing = await transaction.slaPolicy.findUnique({
        where: { id: policyId },
        select: { id: true, escalation_team_id: true },
      });
      if (!existing) {
        throw new TicketServiceError("sla_policy_not_found", "SLA policy was not found.", 404);
      }
      const updatesEscalation =
        input.escalationSteps !== undefined || input.escalationTeamId !== undefined;
      const steps =
        input.escalationSteps ??
        (input.escalationTeamId
          ? [{ afterMinutes: 0, teamId: input.escalationTeamId }]
          : input.escalationTeamId === null
            ? []
            : undefined);
      const requestedTeamIds = steps?.map((step) => step.teamId) ?? [];
      const teams = requestedTeamIds.length
        ? await transaction.team.findMany({
            where: {
              id: { in: [...new Set(requestedTeamIds)] },
              active: true,
              deletedAt: null,
            },
            select: { id: true },
          })
        : [];
      if (teams.length !== new Set(requestedTeamIds).size) {
        throw new TicketServiceError(
          "sla_escalation_team_unavailable",
          "An escalation team does not exist or is inactive.",
          400,
        );
      }
      if (updatesEscalation) {
        const existingSteps = await transaction.slaEscalationStep.findMany({
          where: { policy_id: policyId },
          select: { id: true },
        });
        const recordedSteps = existingSteps.length
          ? await transaction.ticketEscalation.count({
              where: { sla_escalation_step_id: { in: existingSteps.map((step) => step.id) } },
            })
          : 0;
        if (recordedSteps > 0) {
          throw new TicketServiceError(
            "sla_escalation_history_exists",
            "Escalation steps cannot be changed after they have been used.",
            409,
          );
        }
        await transaction.slaEscalationStep.deleteMany({ where: { policy_id: policyId } });
        if (steps?.length) {
          await transaction.slaEscalationStep.createMany({
            data: steps.map((step, position) => ({
              policy_id: policyId,
              position,
              after_minutes: step.afterMinutes,
              support_stage: step.supportStage,
              team_id: step.teamId,
            })),
          });
        }
      }
      const firstStepTeamId = steps?.[0]?.teamId ?? null;
      const policy = await transaction.slaPolicy.update({
        where: { id: policyId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.responseTime !== undefined ? { response_time: input.responseTime } : {}),
          ...(input.resolutionTime !== undefined ? { resolution_time: input.resolutionTime } : {}),
          ...(updatesEscalation ? { escalation_team_id: firstStepTeamId } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
        include: {
          escalation_team: { select: { id: true, name: true } },
          escalation_steps: { orderBy: { position: "asc" } },
        },
      });
      const employee = await transaction.employee.findFirst({
        where: { id: actor.employeeId, deletedAt: null },
        select: { id: true, full_name: true },
      });
      await transaction.auditLog.create({
        data: {
          actor_id: employee?.id,
          actor_name: employee?.full_name,
          action: AuditAction.UPDATE,
          module: "tickets",
          entity_type: "SLA_POLICY_UPDATED",
          entity_id: policy.id,
          new_value: {
            name: policy.name,
            priority: policy.priority,
            active: policy.active,
            ...(updatesEscalation
              ? {
                  escalationSteps: steps?.map((step) => ({
                    afterMinutes: step.afterMinutes,
                    teamId: step.teamId,
                    supportStage: step.supportStage ?? null,
                  })),
                }
              : {}),
          },
        },
      });
      return policy;
    });
  }),
);

router.get(
  "/:id/history",
  route(async (request) => {
    const ticket = await service.get(getId(request));
    return { statusHistory: ticket.statusHistory, assignmentHistory: ticket.assignmentHistory };
  }),
);
router.get(
  "/:id/communications",
  route(async (request) => (await service.get(getId(request))).communications),
);
router.post(
  "/:id/assignments",
  route(async (request) => service.assign(getId(request), parse(assignmentSchema, request.body))),
);
router.post(
  "/:id/escalations",
  route(async (request) => service.escalate(getId(request), parse(escalationSchema, request.body))),
);
router.post(
  "/:id/remarks",
  route(
    async (request) => service.addRemark(getId(request), parse(remarkSchema, request.body)),
    201,
  ),
);
router.post(
  "/:id/messages",
  route(async (request) =>
    service.addMessage(getId(request), {
      ...parse(messageSchema, request.body),
      employeeId: authenticatedEmployee(request).employeeId,
    }),
  ),
);
router.post(
  "/:id/field-jobs",
  route(
    async (request) =>
      service.createFieldJob(
        getId(request),
        parse(fieldJobSchema, request.body),
        authenticatedEmployee(request).employeeId,
        request.auth?.permissions.includes("field_jobs.manage_all") ?? false,
      ),
    201,
  ),
);
router.post(
  "/:id/material-requests",
  route(
    async (request) =>
      service.createMaterialRequest(
        getId(request),
        parse(materialRequestSchema, request.body),
        authenticatedEmployee(request).employeeId,
        request.auth?.permissions.includes("field_jobs.manage_all") ?? false,
      ),
    201,
  ),
);
router.post(
  "/:id/confirmations",
  route(async (request) =>
    service.confirm(getId(request), parse(confirmationSchema, request.body)),
  ),
);
router.post(
  "/:id/children",
  route(async (request) =>
    service.linkChild({
      masterTicketId: getId(request),
      childTicketId: parse(childTicketSchema, request.body).childTicketId,
      changedByEmployeeId: authenticatedEmployee(request).employeeId,
    }),
  ),
);
router.delete(
  "/:id/children/:childId",
  route(async (request) =>
    service.unlinkChild({
      masterTicketId: getId(request),
      childTicketId: parse(childIdParamSchema, request.params).childId,
      changedByEmployeeId: authenticatedEmployee(request).employeeId,
    }),
  ),
);
router.patch(
  "/:id/status",
  route(async (request) => service.changeStatus(getId(request), parse(statusSchema, request.body))),
);
router.get(
  "/:id",
  route(async (request) => service.get(getId(request))),
);
router.patch(
  "/:id",
  route(async (request) => service.update(getId(request), parse(updateSchema, request.body))),
);
router.delete(
  "/:id",
  route(async (request) => service.softDelete(getId(request))),
);

router.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof TicketServiceError) {
    response.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  console.error("Ticket request failed", error);
  response.status(500).json({ error: "Unable to process the ticket request." });
});

export const ticketsRouter = router;
