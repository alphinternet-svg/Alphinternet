import { AuditAction, Prisma } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { prisma } from "../database/prisma.js";
import { requireAuthenticated, authenticatedEmployee } from "../security/authorization.js";

const router = Router();
router.use(requireAuthenticated);

class RosterRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RosterRequestError";
  }
}

const idSchema = z.string().trim().min(1).max(100);
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  });
function hasPairedShiftTimes(startTime?: string | null, endTime?: string | null) {
  return Boolean(startTime) === Boolean(endTime);
}
const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable()
  .optional();
const rosterFields = {
  employeeId: idSchema,
  workDate: dateSchema,
  shiftName: z.string().trim().min(1).max(80),
  startTime: timeSchema,
  endTime: timeSchema,
  notes: z.string().trim().max(2000).nullable().optional(),
  reason: z.string().trim().max(2000).nullable().optional(),
};
const createRosterSchema = z
  .object({ departmentId: idSchema, ...rosterFields })
  .strict()
  .refine((value) => hasPairedShiftTimes(value.startTime, value.endTime), {
    message: "Provide both startTime and endTime, or leave both blank.",
  });
const updateRosterSchema = z
  .object({
    ...rosterFields,
    employeeId: rosterFields.employeeId.optional(),
    workDate: rosterFields.workDate.optional(),
    shiftName: rosterFields.shiftName.optional(),
  })
  .strict()
  .refine((value) => hasPairedShiftTimes(value.startTime, value.endTime), {
    message: "Provide both startTime and endTime, or leave both blank.",
  });
const listQuerySchema = z.object({
  departmentId: idSchema.optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});
const reasonSchema = z
  .object({ reason: z.string().trim().max(2000).nullable().optional() })
  .strict();

type Tx = Prisma.TransactionClient;

function route(handler: (request: Request, response: Response) => Promise<void>) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      await handler(request, response);
    } catch (error) {
      if (error instanceof RosterRequestError) {
        response.status(error.status).json({ error: error.code, message: error.message });
        return;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") {
          response.status(409).json({
            error: "roster_conflict",
            message: "This employee already has a roster entry on that date.",
          });
          return;
        }
        if (error.code === "P2003" || error.code === "P2025") {
          response
            .status(400)
            .json({ error: "invalid_roster_reference", message: "A roster reference is invalid." });
          return;
        }
      }
      next(error);
    }
  };
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new RosterRequestError(
      400,
      "invalid_roster_request",
      result.error.issues.map((issue) => issue.message).join("; "),
    );
  }
  return result.data;
}

function pathId(request: Request): string {
  return parse(idSchema, request.params.id);
}

async function assertDepartmentManager(transaction: Tx, request: Request, departmentId: string) {
  const department = await transaction.department.findFirst({
    where: { id: departmentId, deletedAt: null },
    select: { id: true, name: true, active: true, manager_id: true },
  });
  if (!department) {
    throw new RosterRequestError(404, "department_not_found", "The department was not found.");
  }
  if (!department.active) {
    throw new RosterRequestError(
      409,
      "department_inactive",
      "Inactive departments cannot change rosters.",
    );
  }
  const actor = authenticatedEmployee(request);
  if (department.manager_id !== actor.employeeId) {
    throw new RosterRequestError(
      403,
      "department_manager_required",
      "Only the manager assigned to this department can change its roster.",
    );
  }
  return { department, actor };
}

async function assertDepartmentEmployee(transaction: Tx, employeeId: string, departmentId: string) {
  const employee = await transaction.employee.findFirst({
    where: { OR: [{ id: employeeId }, { business_id: employeeId }], deletedAt: null },
    select: { id: true, business_id: true, full_name: true, status: true, department_id: true },
  });
  if (!employee)
    throw new RosterRequestError(404, "employee_not_found", "The employee was not found.");
  if (employee.department_id !== departmentId) {
    throw new RosterRequestError(
      400,
      "employee_department_mismatch",
      "Roster employees must belong to the selected department.",
    );
  }
  if (employee.status !== "ACTIVE") {
    throw new RosterRequestError(
      409,
      "employee_inactive",
      "Only active employees can be scheduled.",
    );
  }
  return employee;
}

function rosterData(input: z.infer<typeof createRosterSchema>, employeeId: string) {
  return {
    employee_id: employeeId,
    work_date: new Date(`${input.workDate}T00:00:00.000Z`),
    shift_name: input.shiftName,
    start_time: input.startTime ?? null,
    end_time: input.endTime ?? null,
    notes: input.notes ?? null,
  };
}

async function auditRoster(
  transaction: Tx,
  request: Request,
  input: {
    action: AuditAction;
    rosterId: string;
    reason?: string | null;
    oldValue?: Prisma.InputJsonValue;
    newValue?: Prisma.InputJsonValue;
  },
) {
  const actor = authenticatedEmployee(request);
  await transaction.auditLog.create({
    data: {
      actor_id: actor.employeeId,
      actor_name: actor.fullName,
      action: input.action,
      module: "employees",
      entity_type: "DepartmentRoster",
      entity_id: input.rosterId,
      reason: input.reason,
      old_value: input.oldValue,
      new_value: input.newValue,
    },
  });
}

router.get(
  "/departments",
  route(async (request, response) => {
    const actor = authenticatedEmployee(request);
    const departments = await prisma.department.findMany({
      where: { active: true, deletedAt: null },
      select: { id: true, code: true, name: true, manager_id: true },
      orderBy: { name: "asc" },
    });
    response.json({
      data: departments.map(({ manager_id, ...department }) => ({
        ...department,
        canManage: manager_id === actor.employeeId,
      })),
    });
  }),
);

router.get(
  "/departments/:id/employees",
  route(async (request, response) => {
    const departmentId = pathId(request);
    const employees = await prisma.employee.findMany({
      where: { department_id: departmentId, status: "ACTIVE", deletedAt: null },
      select: { id: true, business_id: true, full_name: true },
      orderBy: { full_name: "asc" },
    });
    response.json({ data: employees });
  }),
);

router.get(
  "/",
  route(async (request, response) => {
    const query = parse(listQuerySchema, request.query);
    if (query.from && query.to && query.from > query.to) {
      throw new RosterRequestError(
        400,
        "invalid_date_range",
        "The start date must not be after the end date.",
      );
    }
    const entries = await prisma.departmentRoster.findMany({
      where: {
        ...(query.departmentId ? { department_id: query.departmentId } : {}),
        ...(query.from || query.to
          ? {
              work_date: {
                ...(query.from ? { gte: new Date(`${query.from}T00:00:00.000Z`) } : {}),
                ...(query.to ? { lte: new Date(`${query.to}T00:00:00.000Z`) } : {}),
              },
            }
          : {}),
      },
      include: {
        department: { select: { id: true, code: true, name: true } },
        employee: { select: { id: true, business_id: true, full_name: true, status: true } },
      },
      orderBy: [{ work_date: "asc" }, { department: { name: "asc" } }, { start_time: "asc" }],
      take: 5000,
    });
    response.json({ data: entries });
  }),
);

router.post(
  "/",
  route(async (request, response) => {
    const input = parse(createRosterSchema, request.body);
    const departmentId = input.departmentId;
    const entry = await prisma.$transaction(async (transaction) => {
      const { actor } = await assertDepartmentManager(transaction, request, departmentId);
      const employee = await assertDepartmentEmployee(transaction, input.employeeId, departmentId);
      const data = rosterData(input, employee.id);
      const created = await transaction.departmentRoster.create({
        data: { ...data, department_id: departmentId, created_by_id: actor.employeeId },
        include: {
          department: { select: { id: true, code: true, name: true } },
          employee: { select: { id: true, business_id: true, full_name: true, status: true } },
        },
      });
      await auditRoster(transaction, request, {
        action: AuditAction.CREATE,
        rosterId: created.id,
        reason: input.reason,
        newValue: {
          departmentId,
          employeeId: employee.business_id,
          workDate: input.workDate,
          shiftName: input.shiftName,
          startTime: input.startTime ?? null,
          endTime: input.endTime ?? null,
          notes: input.notes ?? null,
        },
      });
      return created;
    });
    response.status(201).json({ data: entry });
  }),
);

router.patch(
  "/:id",
  route(async (request, response) => {
    const rosterId = pathId(request);
    const input = parse(updateRosterSchema, request.body);
    const entry = await prisma.$transaction(async (transaction) => {
      const current = await transaction.departmentRoster.findUnique({
        where: { id: rosterId },
        include: {
          employee: { select: { business_id: true } },
        },
      });
      if (!current)
        throw new RosterRequestError(
          404,
          "roster_entry_not_found",
          "The roster entry was not found.",
        );
      const { actor } = await assertDepartmentManager(transaction, request, current.department_id);
      const employee = input.employeeId
        ? await assertDepartmentEmployee(transaction, input.employeeId, current.department_id)
        : null;
      const nextStartTime = input.startTime !== undefined ? input.startTime : current.start_time;
      const nextEndTime = input.endTime !== undefined ? input.endTime : current.end_time;
      if (!hasPairedShiftTimes(nextStartTime, nextEndTime)) {
        throw new RosterRequestError(
          400,
          "invalid_shift_time",
          "Provide both startTime and endTime, or leave both blank.",
        );
      }
      const updated = await transaction.departmentRoster.update({
        where: { id: current.id },
        data: {
          ...(employee ? { employee_id: employee.id } : {}),
          ...(input.workDate ? { work_date: new Date(`${input.workDate}T00:00:00.000Z`) } : {}),
          ...(input.shiftName !== undefined ? { shift_name: input.shiftName } : {}),
          ...(input.startTime !== undefined ? { start_time: input.startTime } : {}),
          ...(input.endTime !== undefined ? { end_time: input.endTime } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
        include: {
          department: { select: { id: true, code: true, name: true } },
          employee: { select: { id: true, business_id: true, full_name: true, status: true } },
        },
      });
      await auditRoster(transaction, request, {
        action: AuditAction.UPDATE,
        rosterId: current.id,
        reason: input.reason,
        oldValue: {
          employeeId: current.employee.business_id,
          workDate: current.work_date.toISOString().slice(0, 10),
          shiftName: current.shift_name,
          startTime: current.start_time,
          endTime: current.end_time,
          notes: current.notes,
        },
        newValue: {
          employeeId: updated.employee.business_id,
          workDate: updated.work_date.toISOString().slice(0, 10),
          shiftName: updated.shift_name,
          startTime: updated.start_time,
          endTime: updated.end_time,
          notes: updated.notes,
        },
      });
      return updated;
    });
    response.json({ data: entry });
  }),
);

router.delete(
  "/:id",
  route(async (request, response) => {
    const rosterId = pathId(request);
    const body = parse(reasonSchema, request.body ?? {});
    await prisma.$transaction(async (transaction) => {
      const current = await transaction.departmentRoster.findUnique({
        where: { id: rosterId },
        include: { employee: { select: { business_id: true } } },
      });
      if (!current)
        throw new RosterRequestError(
          404,
          "roster_entry_not_found",
          "The roster entry was not found.",
        );
      await assertDepartmentManager(transaction, request, current.department_id);
      await transaction.departmentRoster.delete({ where: { id: current.id } });
      await auditRoster(transaction, request, {
        action: AuditAction.DELETE,
        rosterId: current.id,
        reason: body.reason,
        oldValue: {
          departmentId: current.department_id,
          employeeId: current.employee.business_id,
          workDate: current.work_date.toISOString().slice(0, 10),
          shiftName: current.shift_name,
          startTime: current.start_time,
          endTime: current.end_time,
          notes: current.notes,
        },
      });
    });
    response.json({ data: { deleted: true } });
  }),
);

export const employeeRostersRouter = router;
