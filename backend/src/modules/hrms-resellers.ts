import { randomUUID } from "node:crypto";
import ipaddr from "ipaddr.js";
import {
  AttendanceStatus,
  AuditAction,
  CustomerStatus,
  CustomerType,
  PayrollCycleStatus,
  Prisma,
  RequisitionStatus,
  WalletTransactionType,
} from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { prisma } from "../database/prisma.js";
import { env } from "../config/env.js";
import {
  approveLeaveAttendance,
  generateMonthlyPayroll,
  HrmsServiceError,
  inclusiveDateCount,
  payrollMonthBounds,
  recordAttendanceCheckIn,
  recordAttendanceCheckOut,
} from "./hrms.service.js";

const text = z.string().trim().min(1).max(200);
const idParams = z.object({ id: text.max(100) });
const money = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, "Amount must be a positive value with up to two decimals.")
  .or(
    z
      .number()
      .finite()
      .positive()
      .transform((value) => value.toFixed(2)),
  );
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  })
  .transform((value) => new Date(`${value}T00:00:00.000Z`));
const amountSchema = money.transform((value) => new Prisma.Decimal(value));

function todayUtc(): Date {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function identifier(request: Request): string {
  const parsed = idParams.safeParse(request.params);
  if (!parsed.success) throw new RequestError(400, "invalid_id", "A valid ID is required.");
  return parsed.data.id;
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function handleError(error: unknown, response: Response, next: (error?: unknown) => void): void {
  if (error instanceof RequestError) {
    response.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof HrmsServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  next(error);
}

function route(handler: (request: Request, response: Response) => Promise<void>) {
  return async (request: Request, response: Response, next: (error?: unknown) => void) => {
    try {
      await handler(request, response);
    } catch (error) {
      handleError(error, response, next);
    }
  };
}

function employeeId(request: Request): string {
  if (!request.auth) throw new RequestError(401, "unauthorized", "Authentication is required.");
  return request.auth.employeeId;
}

function hasPermission(request: Request, permission: string): boolean {
  return request.auth?.permissions.includes(permission) ?? false;
}

async function assertEmployeeManagerScope(
  request: Request,
  targetEmployeeId: string,
  permissionPrefix: "leave" | "expenses",
): Promise<void> {
  const actorId = employeeId(request);
  if (
    hasPermission(request, `hrms.${permissionPrefix}.manage_all`) ||
    hasPermission(request, "hrms.payroll.manage")
  ) {
    return;
  }
  const target = await prisma.employee.findFirst({
    where: { id: targetEmployeeId, deletedAt: null },
    select: {
      team: { select: { manager_id: true } },
      department: { select: { manager_id: true } },
      technician_profile: { select: { id: true } },
    },
  });
  if (!target) throw new RequestError(404, "employee_not_found", "Employee was not found.");
  if (target.team?.manager_id === actorId || target.department?.manager_id === actorId) return;
  if (target.technician_profile) {
    const managedPop = await prisma.pop.findFirst({
      where: {
        engineer_id: actorId,
        field_jobs: { some: { technician_id: target.technician_profile.id } },
      },
      select: { id: true },
    });
    if (managedPop) return;
  }
  throw new RequestError(
    403,
    "employee_out_of_scope",
    "You may only manage employees within your department, team, or assigned PoP.",
  );
}

async function audit(
  transaction: Prisma.TransactionClient,
  request: Request,
  input: {
    action: AuditAction;
    module: string;
    entityType: string;
    entityId: string;
    oldValue?: Prisma.InputJsonValue;
    newValue?: Prisma.InputJsonValue;
  },
): Promise<void> {
  const actor = request.auth;
  await transaction.auditLog.create({
    data: {
      actor_id: actor?.employeeId,
      actor_name: actor?.fullName,
      action: input.action,
      module: input.module,
      entity_type: input.entityType,
      entity_id: input.entityId,
      old_value: input.oldValue,
      new_value: input.newValue,
      ip_address: request.ip,
      user_agent: request.get("user-agent"),
    },
  });
}

function decimalToNumber(value: Prisma.Decimal): number {
  return Number(value.toFixed(2));
}

function lateAttendance(
  checkInAt: Date,
  timeZone: string,
  startTime: string,
  graceMinutes: number,
): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(checkInAt);
  const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  const [startHour, startMinute] = startTime.split(":").map(Number);
  return values["hour"]! * 60 + values["minute"]! > startHour! * 60 + startMinute! + graceMinutes;
}

export const hrmsRouter = Router();

export function isOfficeIpAllowed(address: string | undefined, cidrs: string[]): boolean {
  if (!address || cidrs.length === 0) return false;
  let parsedAddress: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsedAddress = ipaddr.process(address);
  } catch {
    return false;
  }
  return cidrs.some((cidr) => {
    const [network, prefix] = ipaddr.parseCIDR(cidr);
    return parsedAddress.kind() === network.kind() && parsedAddress.match(network, prefix);
  });
}

const attendanceQuery = z.object({
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  employeeId: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

hrmsRouter.get(
  "/attendance",
  route(async (request, response) => {
    const parsed = attendanceQuery.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_attendance_query", issues: parsed.error.issues });
      return;
    }
    const query = parsed.data;
    if (query.from && query.to && query.from > query.to) {
      throw new RequestError(400, "invalid_date_range", "`from` must not be after `to`.");
    }
    const canViewAll = hasPermission(request, "hrms.attendance.manage");
    const where: Prisma.AttendanceWhereInput = {
      employee_id: canViewAll ? query.employeeId : employeeId(request),
      work_date:
        query.from || query.to
          ? {
              ...(query.from ? { gte: query.from } : {}),
              ...(query.to ? { lte: query.to } : {}),
            }
          : undefined,
    };
    const [data, total] = await prisma.$transaction([
      prisma.attendance.findMany({
        where,
        orderBy: { work_date: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.attendance.count({ where }),
    ]);
    response.json({ data, pagination: { page: query.page, limit: query.limit, total } });
  }),
);

const checkInSchema = z
  .object({
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine(
    (value) => (value.latitude === undefined) === (value.longitude === undefined),
    "Latitude and longitude must be provided together.",
  );

hrmsRouter.post(
  "/attendance/check-in",
  route(async (request, response) => {
    const parsed = checkInSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_check_in", issues: parsed.error.issues });
      return;
    }
    const actorId = employeeId(request);
    const isMobileCheckIn = parsed.data.latitude !== undefined;
    if (!isMobileCheckIn && !isOfficeIpAllowed(request.ip, env.ATTENDANCE_OFFICE_IP_CIDRS)) {
      throw new RequestError(
        403,
        "office_network_required",
        "IP-based attendance check-in is only available from a configured office network.",
      );
    }
    const date = todayUtc();
    const checkInAt = new Date();
    const policy = await prisma.hrmsPayrollPolicy.findUnique({ where: { id: "default" } });
    const isLate = lateAttendance(
      checkInAt,
      env.BILLING_TIME_ZONE,
      policy?.work_start_time ?? "09:00",
      policy?.late_grace_minutes ?? 10,
    );
    const { attendance, created } = await recordAttendanceCheckIn({
      employeeId: actorId,
      workDate: date,
      checkInAt,
      source: isMobileCheckIn ? "MOBILE" : "IP",
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      officeIp: isMobileCheckIn ? undefined : request.ip,
      notes: parsed.data.notes,
      status: isLate ? AttendanceStatus.LATE : AttendanceStatus.PRESENT,
    });
    if (created) {
      await prisma.$transaction((transaction) =>
        audit(transaction, request, {
          action: AuditAction.CREATE,
          module: "hrms",
          entityType: "ATTENDANCE_CHECK_IN",
          entityId: attendance.id,
          newValue: { source: attendance.source, status: attendance.status },
        }),
      );
    }
    response.status(created ? 201 : 200).json({ data: attendance, alreadyRecorded: !created });
  }),
);

hrmsRouter.post(
  "/attendance/check-out",
  route(async (request, response) => {
    const actorId = employeeId(request);
    const { attendance, changed } = await recordAttendanceCheckOut({
      employeeId: actorId,
      workDate: todayUtc(),
      checkOutAt: new Date(),
    });
    if (changed) {
      await prisma.$transaction((transaction) =>
        audit(transaction, request, {
          action: AuditAction.UPDATE,
          module: "hrms",
          entityType: "ATTENDANCE_CHECK_OUT",
          entityId: attendance.id,
          oldValue: { checkedOut: false },
          newValue: { checkedOut: true },
        }),
      );
    }
    response.json({ data: attendance, alreadyRecorded: !changed });
  }),
);

const leaveCreateSchema = z
  .object({
    leaveType: z.enum(["CASUAL", "SICK", "EARNED", "UNPAID"]),
    startDate: dateOnly,
    endDate: dateOnly,
    reason: z.string().trim().max(2000).optional(),
  })
  .strict();

hrmsRouter.get(
  "/leave-requests",
  route(async (request, response) => {
    const parsedQuery = z
      .object({
        employeeId: z.string().trim().min(1).max(100).optional(),
        status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional(),
      })
      .safeParse(request.query);
    if (!parsedQuery.success) {
      response.status(400).json({ error: "invalid_leave_query", issues: parsedQuery.error.issues });
      return;
    }
    const canManageAll =
      hasPermission(request, "hrms.leave.manage_all") ||
      hasPermission(request, "hrms.payroll.manage");
    const canApprove = hasPermission(request, "hrms.leave.approve");
    const employee = parsedQuery.data.employeeId;
    let employeeFilter: string | { in: string[] } | undefined = employeeId(request);
    if (canManageAll) {
      employeeFilter = employee;
    } else if (canApprove) {
      const managedEmployees = await prisma.employee.findMany({
        where: {
          deletedAt: null,
          OR: [
            { id: employeeId(request) },
            { team: { manager_id: employeeId(request) } },
            { department: { manager_id: employeeId(request) } },
            {
              technician_profile: {
                field_jobs: { some: { pop: { engineer_id: employeeId(request) } } },
              },
            },
          ],
        },
        select: { id: true },
      });
      const managedIds = managedEmployees.map(({ id }) => id);
      if (employee && !managedIds.includes(employee)) {
        throw new RequestError(
          403,
          "employee_out_of_scope",
          "You may only view leave requests within your department, team, or assigned PoP.",
        );
      }
      employeeFilter = { in: managedIds };
    } else if (employee && employee !== employeeId(request)) {
      employeeFilter = employee;
    }
    const where = {
      employee_id: employeeFilter,
      status: parsedQuery.data.status,
    };
    const data = await prisma.leaveRequest.findMany({
      where,
      include: { employee: { select: { id: true, business_id: true, full_name: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    response.json({ data });
  }),
);

hrmsRouter.post(
  "/leave-requests",
  route(async (request, response) => {
    const parsed = leaveCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_leave_request", issues: parsed.error.issues });
      return;
    }
    const input = parsed.data;
    if (input.startDate > input.endDate) {
      throw new RequestError(
        400,
        "invalid_date_range",
        "Leave start date must not follow end date.",
      );
    }
    const actorId = employeeId(request);
    const overlap = await prisma.leaveRequest.findFirst({
      where: {
        employee_id: actorId,
        status: { in: ["PENDING", "APPROVED"] },
        start_date: { lte: input.endDate },
        end_date: { gte: input.startDate },
      },
      select: { id: true },
    });
    if (overlap)
      throw new RequestError(409, "leave_overlap", "This request overlaps an existing leave.");
    const data = await prisma.leaveRequest.create({
      data: {
        employee_id: actorId,
        leave_type: input.leaveType,
        start_date: input.startDate,
        end_date: input.endDate,
        days_count: inclusiveDateCount(input.startDate, input.endDate),
        reason: input.reason,
      },
    });
    response.status(201).json({ data });
  }),
);

const leaveDecisionSchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
    decisionNote: z.string().trim().max(2000).optional(),
  })
  .strict();

hrmsRouter.patch(
  "/leave-requests/:id/decision",
  route(async (request, response) => {
    const parsed = leaveDecisionSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_leave_decision", issues: parsed.error.issues });
      return;
    }
    const id = identifier(request);
    const leave = await prisma.leaveRequest.findUnique({
      where: { id },
      select: { employee_id: true, start_date: true, end_date: true, status: true },
    });
    if (!leave) throw new RequestError(404, "leave_not_found", "Leave request was not found.");
    await assertEmployeeManagerScope(request, leave.employee_id, "leave");
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.leaveRequest.updateMany({
        where: { id, status: "PENDING" },
        data: {
          status: parsed.data.status,
          reviewed_by_id: employeeId(request),
          reviewed_at: new Date(),
          decision_note: parsed.data.decisionNote,
        },
      });
      if (result.count !== 1) return null;
      if (parsed.data.status === "APPROVED") {
        await approveLeaveAttendance(transaction, {
          employeeId: leave.employee_id,
          startDate: leave.start_date,
          endDate: leave.end_date,
        });
      }
      await audit(transaction, request, {
        action: AuditAction.APPROVAL,
        module: "hrms",
        entityType: "LeaveRequest",
        entityId: id,
        oldValue: { status: "PENDING" },
        newValue: { status: parsed.data.status, decisionNote: parsed.data.decisionNote ?? null },
      });
      return transaction.leaveRequest.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) {
      throw new RequestError(
        409,
        "leave_not_pending",
        "Only pending leave requests can be decided.",
      );
    }
    response.json({ data: updated });
  }),
);

const expenseCreateSchema = z
  .object({
    category: z.enum(["TRANSPORT", "FOOD", "EMERGENCY_PARTS", "OTHER"]),
    amount: amountSchema.refine((value) => value.isPositive(), "Amount must be greater than zero."),
    description: text.max(2000),
    receiptUrl: z.string().url().max(2048).optional(),
    ticketId: z.string().trim().min(1).max(100).optional(),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

hrmsRouter.get(
  "/expenses",
  route(async (request, response) => {
    const parsed = z
      .object({
        employeeId: z.string().trim().min(1).max(100).optional(),
        status: z.enum([
          "SUBMITTED",
          "TEAM_LEAD_APPROVED",
          "FINANCE_APPROVED",
          "DISBURSED",
          "REJECTED",
        ]).optional(),
      })
      .safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_expense_query", issues: parsed.error.issues });
      return;
    }
    const actorId = employeeId(request);
    const seesAll =
      hasPermission(request, "hrms.expenses.manage_all") ||
      hasPermission(request, "hrms.expenses.finance") ||
      hasPermission(request, "hrms.payroll.manage");
    const canReviewTeam = hasPermission(request, "hrms.expenses.approve");
    let employeeIds: string[] | undefined;
    if (seesAll) {
      employeeIds = parsed.data.employeeId ? [parsed.data.employeeId] : undefined;
    } else if (canReviewTeam) {
      const managedEmployees = await prisma.employee.findMany({
        where: {
          deletedAt: null,
          OR: [
            { department: { manager_id: actorId } },
            { team: { manager_id: actorId } },
          ],
        },
        select: { id: true },
      });
      employeeIds = [...new Set([actorId, ...managedEmployees.map(({ id }) => id)])];
      if (parsed.data.employeeId && !employeeIds.includes(parsed.data.employeeId)) {
        throw new RequestError(403, "employee_out_of_scope", "Employee is outside your management scope.");
      }
      if (parsed.data.employeeId) employeeIds = [parsed.data.employeeId];
    } else {
      employeeIds = [actorId];
      if (parsed.data.employeeId && parsed.data.employeeId !== actorId) {
        throw new RequestError(403, "employee_out_of_scope", "You can only view your own requisitions.");
      }
    }
    const data = await prisma.fieldExpenseRequisition.findMany({
      where: { employee_id: employeeIds ? { in: employeeIds } : undefined, status: parsed.data.status },
      include: {
        employee: { select: { id: true, full_name: true, department_id: true, team_id: true } },
        ticket: { select: { id: true, business_id: true, status: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

hrmsRouter.post(
  "/expenses",
  route(async (request, response) => {
    const parsed = expenseCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_expense", issues: parsed.error.issues });
      return;
    }
    const actorId = employeeId(request);
    const input = parsed.data;
    const existing = await prisma.fieldExpenseRequisition.findUnique({
      where: { idempotency_key: input.idempotencyKey },
    });
    if (existing) {
      if (
        existing.employee_id !== actorId ||
        existing.category !== input.category ||
        !existing.amount.equals(input.amount) ||
        existing.ticket_id !== (input.ticketId ?? null) ||
        existing.description !== input.description ||
        existing.receipt_url !== (input.receiptUrl ?? null)
      ) {
        throw new RequestError(409, "idempotency_key_conflict", "This key was used for another requisition.");
      }
      response.json({ data: existing, alreadySubmitted: true });
      return;
    }
    if (input.ticketId) {
      const employee = await prisma.employee.findUnique({
        where: { id: actorId },
        select: { technician_profile: { select: { id: true } } },
      });
      const ticket = await prisma.ticket.findFirst({
        where: {
          id: input.ticketId,
          OR: [
            { assigned_employee_id: actorId },
            { assignments: { some: { employee_id: actorId, unassigned_at: null } } },
            ...(employee?.technician_profile
              ? [{ field_jobs: { some: { technician_id: employee.technician_profile.id } } }]
              : []),
          ],
        },
        select: { id: true },
      });
      if (!ticket) {
        throw new RequestError(403, "ticket_not_assigned", "The linked ticket is not assigned to you.");
      }
    }
    try {
      const data = await prisma.$transaction(async (transaction) => {
        const requisition = await transaction.fieldExpenseRequisition.create({
          data: {
            employee_id: actorId,
            ticket_id: input.ticketId,
            category: input.category,
            amount: input.amount,
            description: input.description,
            receipt_url: input.receiptUrl,
            idempotency_key: input.idempotencyKey,
          },
        });
        await audit(transaction, request, {
          action: AuditAction.CREATE,
          module: "hrms",
          entityType: "FieldExpenseRequisition",
          entityId: requisition.id,
          newValue: {
            amount: requisition.amount.toFixed(2),
            category: requisition.category,
            ticketId: requisition.ticket_id,
          },
        });
        return requisition;
      });
      response.status(201).json({ data, alreadySubmitted: false });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const duplicate = await prisma.fieldExpenseRequisition.findUnique({
          where: { idempotency_key: input.idempotencyKey },
        });
        if (duplicate) {
          if (
            duplicate.employee_id !== actorId ||
            duplicate.category !== input.category ||
            !duplicate.amount.equals(input.amount) ||
            duplicate.ticket_id !== (input.ticketId ?? null) ||
            duplicate.description !== input.description ||
            duplicate.receipt_url !== (input.receiptUrl ?? null)
          ) {
            throw new RequestError(
              409,
              "idempotency_key_conflict",
              "This key was used for another requisition.",
            );
          }
          response.json({ data: duplicate, alreadySubmitted: true });
          return;
        }
      }
      throw error;
    }
  }),
);

const expenseDecisionSchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
    decisionNote: z.string().trim().max(2000).optional(),
  })
  .strict();

hrmsRouter.patch(
  "/expenses/:id/team-lead-approval",
  route(async (request, response) => {
    const parsed = expenseDecisionSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_expense_decision", issues: parsed.error.issues });
      return;
    }
    const id = identifier(request);
    const requisition = await prisma.fieldExpenseRequisition.findUnique({
      where: { id },
      select: { employee_id: true, status: true },
    });
    if (!requisition) throw new RequestError(404, "expense_not_found", "Requisition was not found.");
    await assertEmployeeManagerScope(request, requisition.employee_id, "expenses");
    const status =
      parsed.data.status === "APPROVED"
        ? RequisitionStatus.TEAM_LEAD_APPROVED
        : RequisitionStatus.REJECTED;
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.fieldExpenseRequisition.updateMany({
        where: { id, status: RequisitionStatus.SUBMITTED },
        data: {
          status,
          ...(status === RequisitionStatus.TEAM_LEAD_APPROVED
            ? { team_lead_approved_by_id: employeeId(request) }
            : {}),
        },
      });
      if (result.count !== 1) return null;
      await audit(transaction, request, {
        action: AuditAction.APPROVAL,
        module: "hrms",
        entityType: "FieldExpenseTeamLeadDecision",
        entityId: id,
        oldValue: { status: RequisitionStatus.SUBMITTED },
        newValue: { status, decisionNote: parsed.data.decisionNote ?? null },
      });
      return transaction.fieldExpenseRequisition.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) throw new RequestError(409, "expense_not_submitted", "Only submitted requisitions can be reviewed.");
    response.json({ data: updated });
  }),
);

hrmsRouter.patch(
  "/expenses/:id/finance-approval",
  route(async (request, response) => {
    const id = identifier(request);
    const actorId = employeeId(request);
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.fieldExpenseRequisition.updateMany({
        where: { id, status: RequisitionStatus.TEAM_LEAD_APPROVED, payroll_id: null },
        data: {
          status: RequisitionStatus.FINANCE_APPROVED,
          finance_approved_by_id: actorId,
          approved_by_id: actorId,
        },
      });
      if (result.count !== 1) return null;
      await audit(transaction, request, {
        action: AuditAction.APPROVAL,
        module: "hrms",
        entityType: "FieldExpenseFinanceApproval",
        entityId: id,
        oldValue: { status: RequisitionStatus.TEAM_LEAD_APPROVED },
        newValue: { status: RequisitionStatus.FINANCE_APPROVED },
      });
      return transaction.fieldExpenseRequisition.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) {
      throw new RequestError(409, "expense_not_team_approved", "Only team-lead-approved, unallocated requests can be approved.");
    }
    response.json({ data: updated });
  }),
);

hrmsRouter.patch(
  "/expenses/:id/disburse",
  route(async (request, response) => {
    const id = identifier(request);
    const disbursedAt = new Date();
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.fieldExpenseRequisition.updateMany({
        where: { id, status: RequisitionStatus.FINANCE_APPROVED, payroll_id: null },
        data: {
          status: RequisitionStatus.DISBURSED,
          disbursed_by_id: employeeId(request),
          disbursed_at: disbursedAt,
        },
      });
      if (result.count !== 1) return null;
      await audit(transaction, request, {
        action: AuditAction.PAYMENT,
        module: "hrms",
        entityType: "FieldExpenseDisbursed",
        entityId: id,
        newValue: { disbursedAt: disbursedAt.toISOString() },
      });
      return transaction.fieldExpenseRequisition.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) {
      throw new RequestError(409, "expense_not_disbursable", "Only finance-approved requests outside payroll can be disbursed.");
    }
    response.json({ data: updated });
  }),
);

const payrollQuery = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  employeeId: z.string().trim().min(1).max(100).optional(),
});

const payrollRunCreateSchema = z
  .object({ cycleMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) })
  .strict();

hrmsRouter.get(
  "/payroll/runs",
  route(async (request, response) => {
    const parsed = z
      .object({ cycleMonth: payrollRunCreateSchema.shape.cycleMonth.optional() })
      .safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payroll_run_query", issues: parsed.error.issues });
      return;
    }
    const data = await prisma.payrollRun.findMany({
      where: { cycle_month: parsed.data.cycleMonth },
      include: { slips: { include: { employee: { select: { id: true, full_name: true } } } } },
      orderBy: { cycle_month: "desc" },
      take: 100,
    });
    response.json({ data });
  }),
);

hrmsRouter.post(
  "/payroll/runs",
  route(async (request, response) => {
    const parsed = payrollRunCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payroll_run", issues: parsed.error.issues });
      return;
    }
    const result = await generateMonthlyPayroll(parsed.data.cycleMonth, employeeId(request));
    if (!result.alreadyGenerated) {
      await prisma.$transaction((transaction) =>
        audit(transaction, request, {
          action: AuditAction.CREATE,
          module: "hrms",
          entityType: "PayrollRun",
          entityId: result.run.id,
          newValue: { cycleMonth: result.run.cycle_month, slipCount: result.slips.length },
        }),
      );
    }
    response.status(result.alreadyGenerated ? 200 : 201).json({
      data: { ...result.run, slips: result.slips },
      alreadyGenerated: result.alreadyGenerated,
    });
  }),
);

hrmsRouter.patch(
  "/payroll/runs/:id/approve",
  route(async (request, response) => {
    const id = identifier(request);
    const updated = await prisma.$transaction(async (transaction) => {
      const run = await transaction.payrollRun.findUnique({
        where: { id },
        select: { status: true, generated_by_id: true },
      });
      if (!run || run.status !== PayrollCycleStatus.GENERATED) return null;
      if (run.generated_by_id === employeeId(request)) {
        throw new RequestError(
          403,
          "payroll_self_approval_forbidden",
          "The payroll preparer cannot approve the same payroll run.",
        );
      }
      const result = await transaction.payrollRun.updateMany({
        where: { id, status: PayrollCycleStatus.GENERATED },
        data: {
          status: PayrollCycleStatus.APPROVED,
          approved_by_id: employeeId(request),
          approved_at: new Date(),
        },
      });
      if (result.count !== 1) return null;
      await transaction.payrollSlip.updateMany({
        where: { payroll_run_id: id, status: PayrollCycleStatus.GENERATED },
        data: { status: PayrollCycleStatus.APPROVED },
      });
      await audit(transaction, request, {
        action: AuditAction.APPROVAL,
        module: "hrms",
        entityType: "PayrollRun",
        entityId: id,
        oldValue: { status: PayrollCycleStatus.GENERATED },
        newValue: { status: PayrollCycleStatus.APPROVED },
      });
      return transaction.payrollRun.findUniqueOrThrow({
        where: { id },
        include: { slips: true },
      });
    });
    if (!updated) {
      throw new RequestError(409, "payroll_run_not_approvable", "Only generated payroll runs can be approved.");
    }
    response.json({ data: updated });
  }),
);

hrmsRouter.patch(
  "/payroll/runs/:id/paid",
  route(async (request, response) => {
    const id = identifier(request);
    const paidAt = new Date();
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.payrollRun.updateMany({
        where: { id, status: PayrollCycleStatus.APPROVED, paid_at: null },
        data: { status: PayrollCycleStatus.PAID, paid_at: paidAt },
      });
      if (result.count !== 1) return null;
      const slips = await transaction.payrollSlip.findMany({
        where: { payroll_run_id: id },
        select: { id: true },
      });
      const slipIds = slips.map(({ id: slipId }) => slipId);
      await transaction.payrollSlip.updateMany({
        where: { id: { in: slipIds } },
        data: { status: PayrollCycleStatus.PAID, paid_at: paidAt },
      });
      await transaction.fieldExpenseRequisition.updateMany({
        where: {
          payroll_id: { in: slipIds },
          status: RequisitionStatus.FINANCE_APPROVED,
        },
        data: {
          status: RequisitionStatus.DISBURSED,
          disbursed_by_id: employeeId(request),
          disbursed_at: paidAt,
        },
      });
      await audit(transaction, request, {
        action: AuditAction.PAYMENT,
        module: "hrms",
        entityType: "PayrollRun",
        entityId: id,
        newValue: { status: PayrollCycleStatus.PAID, paidAt: paidAt.toISOString() },
      });
      return transaction.payrollRun.findUniqueOrThrow({
        where: { id },
        include: { slips: true },
      });
    });
    if (!updated) {
      throw new RequestError(409, "payroll_run_not_payable", "Only approved payroll runs can be marked paid.");
    }
    response.json({ data: updated });
  }),
);

const payrollPolicyUpdateSchema = z
  .object({
    workStartTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    lateGraceMinutes: z.number().int().min(0).max(240),
    lateDeductionPerDay: amountSchema,
    commissionPerSale: amountSchema,
  })
  .strict();

const compensationQuery = z
  .object({ employeeId: z.string().trim().min(1).max(100).optional() })
  .strict();
const compensationCreateSchema = z
  .object({
    employeeId: z.string().trim().min(1).max(100),
    effectiveFrom: dateOnly,
    basicSalary: amountSchema,
  })
  .strict();

hrmsRouter.get(
  "/payroll/compensations",
  route(async (request, response) => {
    const parsed = compensationQuery.safeParse(request.query);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_compensation_query", issues: parsed.error.issues });
      return;
    }
    const data = await prisma.employeeCompensation.findMany({
      where: { employee_id: parsed.data.employeeId },
      include: { employee: { select: { id: true, business_id: true, full_name: true } } },
      orderBy: [{ employee_id: "asc" }, { effective_from: "desc" }],
      take: 500,
    });
    response.json({ data });
  }),
);

hrmsRouter.post(
  "/payroll/compensations",
  route(async (request, response) => {
    const parsed = compensationCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_compensation", issues: parsed.error.issues });
      return;
    }
    const { employeeId: targetId, effectiveFrom, basicSalary } = parsed.data;
    const data = await prisma.$transaction(async (transaction) => {
      const employee = await transaction.employee.findFirst({
        where: { id: targetId, deletedAt: null },
        select: { id: true },
      });
      if (!employee) {
        throw new RequestError(404, "employee_not_found", "The payroll employee was not found.");
      }
      const existing = await transaction.employeeCompensation.findUnique({
        where: {
          employee_id_effective_from: { employee_id: employee.id, effective_from: effectiveFrom },
        },
        select: { id: true },
      });
      if (existing) {
        throw new RequestError(
          409,
          "compensation_exists",
          "A compensation rate already exists for this employee and effective date.",
        );
      }
      let compensation;
      try {
        compensation = await transaction.employeeCompensation.create({
          data: {
            employee_id: employee.id,
            effective_from: effectiveFrom,
            basic_salary: basicSalary,
            created_by_id: employeeId(request),
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new RequestError(
            409,
            "compensation_exists",
            "A compensation rate already exists for this employee and effective date.",
          );
        }
        throw error;
      }
      await audit(transaction, request, {
        action: AuditAction.CREATE,
        module: "hrms",
        entityType: "EmployeeCompensation",
        entityId: compensation.id,
        newValue: {
          employeeId: employee.id,
          effectiveFrom: effectiveFrom.toISOString().slice(0, 10),
          basicSalary: basicSalary.toFixed(2),
        },
      });
      return compensation;
    });
    response.status(201).json({ data });
  }),
);

hrmsRouter.get(
  "/payroll/policy",
  route(async (_request, response) => {
    const policy = await prisma.hrmsPayrollPolicy.findUnique({ where: { id: "default" } });
    response.json({
      data:
        policy ??
        ({
          id: "default",
          work_start_time: "09:00",
          late_grace_minutes: 10,
          late_deduction_per_day: "0.00",
          commission_per_sale: "0.00",
        } satisfies Record<string, unknown>),
    });
  }),
);

hrmsRouter.patch(
  "/payroll/policy",
  route(async (request, response) => {
    const parsed = payrollPolicyUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payroll_policy", issues: parsed.error.issues });
      return;
    }
    const actorId = employeeId(request);
    const policy = await prisma.$transaction(async (transaction) => {
      const previous = await transaction.hrmsPayrollPolicy.findUnique({ where: { id: "default" } });
      const updated = await transaction.hrmsPayrollPolicy.upsert({
        where: { id: "default" },
        create: {
          id: "default",
          work_start_time: parsed.data.workStartTime,
          late_grace_minutes: parsed.data.lateGraceMinutes,
          late_deduction_per_day: parsed.data.lateDeductionPerDay,
          commission_per_sale: parsed.data.commissionPerSale,
          updated_by_id: actorId,
        },
        update: {
          work_start_time: parsed.data.workStartTime,
          late_grace_minutes: parsed.data.lateGraceMinutes,
          late_deduction_per_day: parsed.data.lateDeductionPerDay,
          commission_per_sale: parsed.data.commissionPerSale,
          updated_by_id: actorId,
        },
      });
      await audit(transaction, request, {
        action: AuditAction.UPDATE,
        module: "hrms",
        entityType: "PayrollPolicy",
        entityId: updated.id,
        oldValue: previous
          ? {
              workStartTime: previous.work_start_time,
              lateGraceMinutes: previous.late_grace_minutes,
              lateDeductionPerDay: previous.late_deduction_per_day.toFixed(2),
              commissionPerSale: previous.commission_per_sale.toFixed(2),
            }
          : undefined,
        newValue: {
          workStartTime: updated.work_start_time,
          lateGraceMinutes: updated.late_grace_minutes,
          lateDeductionPerDay: updated.late_deduction_per_day.toFixed(2),
          commissionPerSale: updated.commission_per_sale.toFixed(2),
        },
      });
      return updated;
    });
    response.json({ data: policy });
  }),
);

hrmsRouter.get(
  "/payroll",
  route(async (request, response) => {
    const parsed = payrollQuery.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payroll_query", issues: parsed.error.issues });
      return;
    }
    const data = await prisma.payrollSlip.findMany({
      where: {
        month: parsed.data.month,
        employee_id: parsed.data.employeeId,
      },
      include: { employee: { select: { id: true, business_id: true, full_name: true } } },
      orderBy: [{ month: "desc" }, { employee_id: "asc" }],
      take: 500,
    });
    response.json({ data });
  }),
);

const payrollCreateSchema = z
  .object({
    employeeId: z.string().trim().min(1).max(100),
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    basic: amountSchema.optional(),
  })
  .strict();

hrmsRouter.post(
  "/payroll",
  route(async (request, response) => {
    const parsed = payrollCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payroll", issues: parsed.error.issues });
      return;
    }
    const { employeeId: targetId, month, basic: requestedBasic } = parsed.data;
    const existingPayroll = await prisma.payrollSlip.findUnique({
      where: { employee_id_month: { employee_id: targetId, month } },
      select: { id: true },
    });
    if (existingPayroll) {
      throw new RequestError(409, "payroll_exists", "Payroll already exists for this month.");
    }
    const bounds = payrollMonthBounds(month, env.BILLING_TIME_ZONE);
    const [payrollYear, payrollMonth] = month.split("-").map(Number);
    const compensationEnd = new Date(Date.UTC(payrollYear, payrollMonth, 1));
    const data = await prisma.$transaction(async (transaction) => {
      const [employee, policy, compensation] = await Promise.all([
        transaction.employee.findUnique({
          where: { id: targetId },
          select: { id: true },
        }),
        transaction.hrmsPayrollPolicy.findUnique({ where: { id: "default" } }),
        transaction.employeeCompensation.findFirst({
          where: { employee_id: targetId, effective_from: { lt: compensationEnd } },
          orderBy: { effective_from: "desc" },
          select: { basic_salary: true, effective_from: true },
        }),
      ]);
      if (!employee) {
        throw new RequestError(404, "employee_not_found", "The payroll employee was not found.");
      }
      const basic = compensation?.basic_salary ?? requestedBasic;
      if (!basic) {
        throw new RequestError(
          409,
          "compensation_not_configured",
          "Configure an effective basic salary or provide a manual basic amount before generating payroll.",
        );
      }
      const commissionRate = policy?.commission_per_sale ?? new Prisma.Decimal(0);
      const lateDeductionRate = policy?.late_deduction_per_day ?? new Prisma.Decimal(0);
      const workStartTime = policy?.work_start_time ?? "09:00";
      const lateGraceMinutes = policy?.late_grace_minutes ?? 10;
      const [wonLeads, attendances] = await Promise.all([
        transaction.lead.findMany({
          where: {
            assigned_employee_id: targetId,
            deletedAt: null,
            history: { some: { status: "WON", createdAt: { gte: bounds.start, lt: bounds.end } } },
          },
          select: { id: true },
        }),
        transaction.attendance.findMany({
          where: {
            employee_id: targetId,
            check_in_at: { gte: bounds.start, lt: bounds.end, not: null },
          },
          select: { check_in_at: true },
        }),
      ]);
      const salesCount = wonLeads.length;
      const lateDays = attendances.filter(
        (attendance) =>
          attendance.check_in_at !== null &&
          lateAttendance(
            attendance.check_in_at,
            env.BILLING_TIME_ZONE,
            workStartTime,
            lateGraceMinutes,
          ),
      ).length;
      const commission = commissionRate.mul(salesCount);
      const monthFirstDay = new Date(`${month}-01T00:00:00.000Z`);
      const [year, monthNumber] = month.split("-").map(Number);
      const monthLastDay = new Date(Date.UTC(year!, monthNumber!, 0));
      const [unpaidLeaves, expenses] = await Promise.all([
        transaction.leaveRequest.findMany({
          where: {
            employee_id: targetId,
            leave_type: "UNPAID",
            status: "APPROVED",
            start_date: { lte: monthLastDay },
            end_date: { gte: monthFirstDay },
          },
          select: { start_date: true, end_date: true },
        }),
        transaction.fieldExpenseRequisition.findMany({
          where: {
            employee_id: targetId,
            status: RequisitionStatus.FINANCE_APPROVED,
            payroll_id: null,
          },
          select: { id: true, amount: true },
        }),
      ]);
      const unpaidLeaveDays = unpaidLeaves.reduce((days, leave) => {
        const start = leave.start_date > monthFirstDay ? leave.start_date : monthFirstDay;
        const end = leave.end_date < monthLastDay ? leave.end_date : monthLastDay;
        return days + (start <= end ? inclusiveDateCount(start, end) : 0);
      }, 0);
      const unpaidLeaveDeduction = basic
        .div(monthLastDay.getUTCDate())
        .mul(unpaidLeaveDays)
        .toDecimalPlaces(2);
      const reimbursement = expenses.reduce(
        (sum, expense) => sum.plus(expense.amount),
        new Prisma.Decimal(0),
      );
      const deductions = lateDeductionRate.mul(lateDays).plus(unpaidLeaveDeduction);
      const netPayable = basic.plus(commission).plus(reimbursement).minus(deductions);
      if (netPayable.isNegative()) {
        throw new RequestError(
          400,
          "negative_payroll",
          "Calculated lateness deductions cannot exceed gross pay.",
        );
      }
      let payroll;
      try {
        payroll = await transaction.payrollSlip.create({
          data: {
            employee_id: targetId,
            month,
            base_salary: basic,
            allowances: 0,
            overtime_amount: 0,
            reimbursement_amount: reimbursement,
            unpaid_leave_days: unpaidLeaveDays,
            unpaid_leave_deduction: unpaidLeaveDeduction,
            commission,
            deductions,
            net_payable: netPayable,
            status: PayrollCycleStatus.GENERATED,
            idempotency_key: `payroll-slip:${targetId}:${month}`,
            commission_sales_count: salesCount,
            commission_rate: commissionRate,
            late_days: lateDays,
            late_deduction_rate: lateDeductionRate,
            generated_by: employeeId(request),
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new RequestError(409, "payroll_exists", "Payroll already exists for this month.");
        }
        throw error;
      }
      if (expenses.length > 0) {
        const allocated = await transaction.fieldExpenseRequisition.updateMany({
          where: { id: { in: expenses.map(({ id }) => id) }, payroll_id: null },
          data: { payroll_id: payroll.id },
        });
        if (allocated.count !== expenses.length) {
          throw new RequestError(
            409,
            "expense_payroll_allocation_conflict",
            "An expense reimbursement was allocated to another payroll concurrently.",
          );
        }
      }
      await audit(transaction, request, {
        action: AuditAction.CREATE,
        module: "hrms",
        entityType: "Payroll",
        entityId: payroll.id,
        newValue: {
          employeeId: targetId,
          month,
          baseSalary: basic.toFixed(2),
          commission: commission.toFixed(2),
          deductions: deductions.toFixed(2),
          reimbursement: reimbursement.toFixed(2),
          unpaidLeaveDays,
          unpaidLeaveDeduction: unpaidLeaveDeduction.toFixed(2),
          commissionSalesCount: salesCount,
          commissionRate: commissionRate.toFixed(2),
          lateDays,
          lateDeductionRate: lateDeductionRate.toFixed(2),
          basicSource: compensation ? "EMPLOYEE_COMPENSATION" : "MANUAL_FALLBACK",
          compensationEffectiveFrom:
            compensation?.effective_from.toISOString().slice(0, 10) ?? null,
          netPayable: netPayable.toFixed(2),
        },
      });
      return payroll;
    });
    response.status(201).json({ data });
  }),
);

hrmsRouter.patch(
  "/payroll/:id/approve",
  route(async (request, response) => {
    const id = identifier(request);
    const actorId = employeeId(request);
    const updated = await prisma.$transaction(async (transaction) => {
      const slip = await transaction.payrollSlip.findUnique({
        where: { id },
        select: { status: true, generated_by: true, payroll_run_id: true },
      });
      if (!slip || slip.status !== PayrollCycleStatus.GENERATED || slip.payroll_run_id) return null;
      if (slip.generated_by === actorId) {
        throw new RequestError(
          403,
          "payroll_self_approval_forbidden",
          "The payroll preparer cannot approve the same payroll slip.",
        );
      }
      const changed = await transaction.payrollSlip.updateMany({
        where: { id, status: PayrollCycleStatus.GENERATED, payroll_run_id: null },
        data: { status: PayrollCycleStatus.APPROVED },
      });
      if (changed.count !== 1) return null;
      await audit(transaction, request, {
        action: AuditAction.APPROVAL,
        module: "hrms",
        entityType: "Payroll",
        entityId: id,
        oldValue: { status: PayrollCycleStatus.GENERATED },
        newValue: { status: PayrollCycleStatus.APPROVED },
      });
      return transaction.payrollSlip.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) {
      throw new RequestError(
        409,
        "payroll_not_approvable",
        "Only generated standalone payroll slips can be approved.",
      );
    }
    response.json({ data: updated });
  }),
);

hrmsRouter.patch(
  "/payroll/:id/paid",
  route(async (request, response) => {
    const id = identifier(request);
    const updated = await prisma.$transaction(async (transaction) => {
      const payroll = await transaction.payrollSlip.findUnique({ where: { id } });
      if (
        !payroll ||
        payroll.paid_at ||
        payroll.status !== PayrollCycleStatus.APPROVED ||
        payroll.payroll_run_id
      ) return null;
      const paidAt = new Date();
      const result = await transaction.payrollSlip.updateMany({
        where: {
          id,
          status: PayrollCycleStatus.APPROVED,
          payroll_run_id: null,
          paid_at: null,
        },
        data: { paid_at: paidAt, status: PayrollCycleStatus.PAID },
      });
      if (result.count !== 1) return null;
      await transaction.fieldExpenseRequisition.updateMany({
        where: { payroll_id: id, status: RequisitionStatus.FINANCE_APPROVED },
        data: {
          status: RequisitionStatus.DISBURSED,
          disbursed_by_id: employeeId(request),
          disbursed_at: paidAt,
        },
      });
      await audit(transaction, request, {
        action: AuditAction.PAYMENT,
        module: "hrms",
        entityType: "Payroll",
        entityId: id,
        oldValue: { paidAt: null },
        newValue: { paidAt: paidAt.toISOString() },
      });
      return transaction.payrollSlip.findUniqueOrThrow({ where: { id } });
    });
    if (!updated) {
      throw new RequestError(
        409,
        "payroll_already_paid",
        "Payroll was already marked paid or does not exist.",
      );
    }
    response.json({ data: updated });
  }),
);

const assetCreateSchema = z
  .object({
    employeeId: z.string().trim().min(1).max(100),
    assetName: text.max(200),
    serialNo: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

hrmsRouter.get(
  "/assets",
  route(async (_request, response) => {
    const data = await prisma.employeeAsset.findMany({
      include: { employee: { select: { id: true, business_id: true, full_name: true } } },
      orderBy: { assigned_at: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

hrmsRouter.post(
  "/assets",
  route(async (request, response) => {
    const parsed = assetCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_asset", issues: parsed.error.issues });
      return;
    }
    const data = await prisma.employeeAsset.create({
      data: {
        employee_id: parsed.data.employeeId,
        asset_name: parsed.data.assetName,
        serial_no: parsed.data.serialNo,
        notes: parsed.data.notes,
      },
    });
    response.status(201).json({ data });
  }),
);

hrmsRouter.patch(
  "/assets/:id/return",
  route(async (request, response) => {
    const id = identifier(request);
    const result = await prisma.employeeAsset.updateMany({
      where: { id, returned_at: null },
      data: { returned_at: new Date() },
    });
    if (result.count !== 1) {
      throw new RequestError(409, "asset_not_assigned", "Only assigned assets can be returned.");
    }
    response.json({ data: await prisma.employeeAsset.findUniqueOrThrow({ where: { id } }) });
  }),
);

export const resellersRouter = Router();

const resellerCreateSchema = z
  .object({
    name: text.max(200),
    companyName: z.string().trim().max(200).optional(),
    mobile: z.string().trim().min(7).max(40).optional(),
    email: z.string().email().optional(),
    allocatedBandwidth: z.string().trim().max(100).optional(),
  })
  .strict();

resellersRouter.get(
  "/accounts",
  route(async (request, response) => {
    const canReadWallet = hasPermission(request, "reseller.wallet.read");
    const data = await prisma.resellerAccount.findMany({
      include: { customer: { select: { id: true, business_id: true, name: true, mobile: true } } },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    response.json({
      data: data.map((record) => ({
        ...record,
        wallet_balance: canReadWallet ? decimalToNumber(record.wallet_balance) : null,
      })),
    });
  }),
);

resellersRouter.post(
  "/accounts",
  route(async (request, response) => {
    const parsed = resellerCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_reseller", issues: parsed.error.issues });
      return;
    }
    const { name, companyName, mobile, email, allocatedBandwidth } = parsed.data;
    const data = await prisma.$transaction(async (transaction) => {
      const customer = await transaction.customer.create({
        data: {
          business_id: `CUS-${randomUUID()}`,
          type: CustomerType.RESELLER,
          status: CustomerStatus.ACTIVE,
          name,
          company_name: companyName,
          mobile,
          email,
        },
      });
      return transaction.resellerAccount.create({
        data: {
          business_id: `RSL-${randomUUID()}`,
          customer_id: customer.id,
          allocated_bandwidth: allocatedBandwidth,
        },
        include: {
          customer: { select: { id: true, business_id: true, name: true, mobile: true } },
        },
      });
    });
    response.status(201).json({
      data: { ...data, wallet_balance: decimalToNumber(data.wallet_balance) },
    });
  }),
);

const subClientSchema = z
  .object({
    name: text.max(200),
    type: z.enum([CustomerType.HOME, CustomerType.SME, CustomerType.CORPORATE]),
    companyName: z.string().trim().max(200).optional(),
    mobile: z.string().trim().min(7).max(40).optional(),
    email: z.string().email().optional(),
  })
  .strict();

resellersRouter.get(
  "/accounts/:id/clients",
  route(async (request, response) => {
    const accountId = identifier(request);
    const account = await prisma.resellerAccount.findUnique({ where: { id: accountId } });
    if (!account)
      throw new RequestError(404, "reseller_not_found", "Reseller account was not found.");
    const data = await prisma.customer.findMany({
      where: { parent_client_id: account.customer_id, deletedAt: null },
      select: { id: true, business_id: true, type: true, name: true, mobile: true, status: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

resellersRouter.post(
  "/accounts/:id/clients",
  route(async (request, response) => {
    const accountId = identifier(request);
    const parsed = subClientSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_sub_client", issues: parsed.error.issues });
      return;
    }
    const account = await prisma.resellerAccount.findUnique({ where: { id: accountId } });
    if (!account?.active) {
      throw new RequestError(
        404,
        "active_reseller_not_found",
        "An active reseller account is required.",
      );
    }
    const { name, type, companyName, mobile, email } = parsed.data;
    const data = await prisma.customer.create({
      data: {
        business_id: `CUS-${randomUUID()}`,
        type,
        status: CustomerStatus.ACTIVE,
        name,
        company_name: companyName,
        mobile,
        email,
        parent_client_id: account.customer_id,
      },
    });
    response.status(201).json({
      data: {
        id: data.id,
        business_id: data.business_id,
        type: data.type,
        name: data.name,
        mobile: data.mobile,
        status: data.status,
      },
    });
  }),
);

const walletTransactionSchema = z
  .object({
    type: z.nativeEnum(WalletTransactionType),
    amount: amountSchema.refine(
      (value) => value.greaterThan(0),
      "Amount must be greater than zero.",
    ),
    idempotencyKey: z.string().trim().min(8).max(200),
    reference: z.string().trim().max(200).optional(),
    remarks: z.string().trim().max(2000).optional(),
  })
  .strict();

async function postWalletTransaction(
  accountId: string,
  input: z.infer<typeof walletTransactionSchema>,
  request: Request,
) {
  const actorId = employeeId(request);
  const existing = await prisma.walletTransaction.findUnique({
    where: { idempotency_key: input.idempotencyKey },
  });
  if (existing) {
    if (
      existing.reseller_id !== accountId ||
      existing.type !== input.type ||
      !existing.amount.equals(input.amount)
    ) {
      throw new RequestError(
        409,
        "idempotency_conflict",
        "This idempotency key was already used for a different wallet operation.",
      );
    }
    return existing;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (transaction) => {
          const account = await transaction.resellerAccount.findUnique({
            where: { id: accountId },
          });
          if (!account?.active) {
            throw new RequestError(
              404,
              "active_reseller_not_found",
              "An active reseller account is required.",
            );
          }
          const balance =
            input.type === "CREDIT"
              ? account.wallet_balance.plus(input.amount)
              : account.wallet_balance.minus(input.amount);
          if (balance.isNegative()) {
            throw new RequestError(
              409,
              "insufficient_funds",
              "The reseller wallet has insufficient funds.",
            );
          }
          await transaction.resellerAccount.update({
            where: { id: accountId },
            data: { wallet_balance: balance },
          });
          const walletTransaction = await transaction.walletTransaction.create({
            data: {
              business_id: `WAL-${randomUUID()}`,
              reseller_id: accountId,
              type: input.type,
              amount: input.amount,
              balance_after: balance,
              reference: input.reference,
              idempotency_key: input.idempotencyKey,
              remarks: input.remarks,
              performed_by_id: actorId,
            },
          });
          await audit(transaction, request, {
            action: AuditAction.PAYMENT,
            module: "resellers",
            entityType: "WalletTransaction",
            entityId: walletTransaction.id,
            oldValue: { balance: account.wallet_balance.toFixed(2) },
            newValue: {
              type: input.type,
              amount: input.amount.toFixed(2),
              balance: balance.toFixed(2),
            },
          });
          return walletTransaction;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034" &&
        attempt < 2
      ) {
        continue;
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const duplicate = await prisma.walletTransaction.findUnique({
          where: { idempotency_key: input.idempotencyKey },
        });
        if (
          duplicate &&
          duplicate.reseller_id === accountId &&
          duplicate.type === input.type &&
          duplicate.amount.equals(input.amount)
        ) {
          return duplicate;
        }
        if (duplicate) {
          throw new RequestError(
            409,
            "idempotency_conflict",
            "This idempotency key was already used for a different wallet operation.",
          );
        }
      }
      throw error;
    }
  }
  throw new RequestError(409, "wallet_conflict", "Wallet changed during the operation; retry it.");
}

resellersRouter.get(
  "/accounts/:id/wallet",
  route(async (request, response) => {
    const accountId = identifier(request);
    const account = await prisma.resellerAccount.findUnique({
      where: { id: accountId },
      select: { id: true, business_id: true, wallet_balance: true },
    });
    if (!account)
      throw new RequestError(404, "reseller_not_found", "Reseller account was not found.");
    const transactions = await prisma.walletTransaction.findMany({
      where: { reseller_id: accountId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    response.json({
      data: {
        ...account,
        wallet_balance: decimalToNumber(account.wallet_balance),
        transactions: transactions.map((item) => ({
          ...item,
          amount: decimalToNumber(item.amount),
          balance_after: decimalToNumber(item.balance_after),
        })),
      },
    });
  }),
);

resellersRouter.post(
  "/accounts/:id/wallet/transactions",
  route(async (request, response) => {
    const parsed = walletTransactionSchema.safeParse(request.body);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_wallet_transaction", issues: parsed.error.issues });
      return;
    }
    const transaction = await postWalletTransaction(identifier(request), parsed.data, request);
    response.status(201).json({
      data: {
        ...transaction,
        amount: decimalToNumber(transaction.amount),
        balance_after: decimalToNumber(transaction.balance_after),
      },
    });
  }),
);
