import {
  AttendanceStatus,
  PayrollCycleStatus,
  Prisma,
  RequisitionStatus,
} from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";

export class HrmsServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "HrmsServiceError";
  }
}

export function payrollMonthBounds(
  cycleMonth: string,
  timeZone = env.BILLING_TIME_ZONE,
): { start: Date; end: Date } {
  const [yearText, monthText] = cycleMonth.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const toUtc = (targetYear: number, targetMonth: number) => {
    let timestamp = Date.UTC(targetYear, targetMonth - 1, 1);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(timestamp));
      const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
      const represented = Date.UTC(
        values["year"]!,
        values["month"]! - 1,
        values["day"]!,
        values["hour"]!,
        values["minute"]!,
        values["second"]!,
      );
      const difference = Date.UTC(targetYear, targetMonth - 1, 1) - represented;
      timestamp += difference;
      if (difference === 0) break;
    }
    return new Date(timestamp);
  };
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return { start: toUtc(year, month), end: toUtc(nextYear, nextMonth) };
}

export function inclusiveDateCount(start: Date, end: Date): number {
  return Math.floor((Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()) -
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) /
    86_400_000) + 1;
}

export async function recordAttendanceCheckIn(input: {
  employeeId: string;
  workDate: Date;
  checkInAt: Date;
  source: string;
  latitude?: number;
  longitude?: number;
  officeIp?: string;
  notes?: string;
  status: AttendanceStatus;
}): Promise<{ attendance: Prisma.AttendanceGetPayload<object>; created: boolean }> {
  return prisma.$transaction(async (transaction) => {
    const where = {
      employee_id_work_date: { employee_id: input.employeeId, work_date: input.workDate },
    };
    const existing = await transaction.attendance.findUnique({ where });
    if (existing?.check_in_at) return { attendance: existing, created: false };
    if (existing?.status === AttendanceStatus.ON_LEAVE) {
      throw new HrmsServiceError(
        "Attendance cannot be checked in on an approved leave day.",
        409,
        "attendance_on_leave",
      );
    }
    if (existing) {
      const updated = await transaction.attendance.updateMany({
        where: { id: existing.id, check_in_at: null },
        data: {
          check_in_at: input.checkInAt,
          source: input.source,
          latitude: input.latitude,
          longitude: input.longitude,
          check_in_geo:
            input.latitude === undefined
              ? Prisma.JsonNull
              : { latitude: input.latitude, longitude: input.longitude },
          office_ip: input.officeIp,
          notes: input.notes,
          status: input.status,
        },
      });
      if (updated.count === 1) {
        return {
          attendance: await transaction.attendance.findUniqueOrThrow({ where }),
          created: true,
        };
      }
      return {
        attendance: await transaction.attendance.findUniqueOrThrow({ where }),
        created: false,
      };
    }
    try {
      const attendance = await transaction.attendance.create({
        data: {
          employee_id: input.employeeId,
          work_date: input.workDate,
          check_in_at: input.checkInAt,
          source: input.source,
          latitude: input.latitude,
          longitude: input.longitude,
          check_in_geo:
            input.latitude === undefined
              ? Prisma.JsonNull
              : { latitude: input.latitude, longitude: input.longitude },
          office_ip: input.officeIp,
          notes: input.notes,
          status: input.status,
        },
      });
      return { attendance, created: true };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error;
      }
      return {
        attendance: await transaction.attendance.findUniqueOrThrow({ where }),
        created: false,
      };
    }
  });
}

export async function recordAttendanceCheckOut(input: {
  employeeId: string;
  workDate: Date;
  checkOutAt: Date;
}): Promise<{ attendance: Prisma.AttendanceGetPayload<object>; changed: boolean }> {
  return prisma.$transaction(async (transaction) => {
    const where = {
      employee_id_work_date: { employee_id: input.employeeId, work_date: input.workDate },
    };
    const record = await transaction.attendance.findUnique({ where });
    if (!record?.check_in_at) {
      throw new HrmsServiceError("Check in before checking out.", 409, "check_in_required");
    }
    if (record.check_out_at) return { attendance: record, changed: false };
    const changed = await transaction.attendance.updateMany({
      where: { id: record.id, check_out_at: null },
      data: { check_out_at: input.checkOutAt },
    });
    return {
      attendance: await transaction.attendance.findUniqueOrThrow({ where }),
      changed: changed.count === 1,
    };
  });
}

export async function approveLeaveAttendance(
  transaction: Prisma.TransactionClient,
  input: { employeeId: string; startDate: Date; endDate: Date },
): Promise<void> {
  const date = new Date(input.startDate);
  const attendanceRows: Prisma.AttendanceCreateManyInput[] = [];
  while (date <= input.endDate) {
    attendanceRows.push({
      employee_id: input.employeeId,
      work_date: new Date(date),
      source: "LEAVE",
      status: AttendanceStatus.ON_LEAVE,
      notes: "Approved leave",
    });
    date.setUTCDate(date.getUTCDate() + 1);
  }
  await transaction.attendance.createMany({ data: attendanceRows, skipDuplicates: true });
  await transaction.attendance.updateMany({
    where: {
      employee_id: input.employeeId,
      work_date: { gte: input.startDate, lte: input.endDate },
      check_in_at: null,
    },
    data: { status: AttendanceStatus.ON_LEAVE },
  });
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

function unpaidDaysForMonth(
  leaves: Array<{ start_date: Date; end_date: Date }>,
  cycleMonth: string,
): number {
  const [year, month] = cycleMonth.split("-").map(Number);
  const firstDay = new Date(Date.UTC(year!, month! - 1, 1));
  const lastDay = new Date(Date.UTC(year!, month!, 0));
  return leaves.reduce((days, leave) => {
    const start = leave.start_date > firstDay ? leave.start_date : firstDay;
    const end = leave.end_date < lastDay ? leave.end_date : lastDay;
    return days + (start <= end ? inclusiveDateCount(start, end) : 0);
  }, 0);
}

export async function generateMonthlyPayroll(
  cycleMonth: string,
  generatedById?: string,
): Promise<{
  run: Prisma.PayrollRunGetPayload<object>;
  slips: Prisma.PayrollSlipGetPayload<object>[];
  alreadyGenerated: boolean;
}> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cycleMonth)) {
    throw new HrmsServiceError("A valid cycle month in YYYY-MM format is required.", 400, "invalid_cycle_month");
  }
  const bounds = payrollMonthBounds(cycleMonth);
  const [year, month] = cycleMonth.split("-").map(Number);
  const lastCalendarDay = new Date(Date.UTC(year!, month!, 0));
  return prisma.$transaction(
    async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hrms-payroll:${cycleMonth}`}))`;
      const existing = await transaction.payrollRun.findUnique({
        where: { cycle_month: cycleMonth },
        include: { slips: true },
      });
      if (existing) {
        return { run: existing, slips: existing.slips, alreadyGenerated: true };
      }

      const employees = await transaction.employee.findMany({
        where: { status: "ACTIVE", deletedAt: null },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      if (employees.length === 0) {
        throw new HrmsServiceError("There are no active employees for this payroll cycle.", 409, "no_active_employees");
      }
      const run = await transaction.payrollRun.create({
        data: {
          cycle_month: cycleMonth,
          idempotency_key: `payroll-run:${cycleMonth}`,
          status: PayrollCycleStatus.DRAFT,
          generated_by_id: generatedById,
        },
      });
      const policy = await transaction.hrmsPayrollPolicy.findUnique({ where: { id: "default" } });
      const commissionRate = policy?.commission_per_sale ?? new Prisma.Decimal(0);
      const lateDeductionRate = policy?.late_deduction_per_day ?? new Prisma.Decimal(0);
      const workStartTime = policy?.work_start_time ?? "09:00";
      const lateGraceMinutes = policy?.late_grace_minutes ?? 10;
      const slips: Prisma.PayrollSlipGetPayload<object>[] = [];

      for (const employee of employees) {
        const existingSlip = await transaction.payrollSlip.findUnique({
          where: { employee_id_month: { employee_id: employee.id, month: cycleMonth } },
        });
        if (existingSlip) {
          if (existingSlip.status === PayrollCycleStatus.PAID) {
            throw new HrmsServiceError(
              `Payroll is already paid for employee ${employee.id} in ${cycleMonth}.`,
              409,
              "payroll_already_paid",
            );
          }
          const attachedSlip = await transaction.payrollSlip.update({
            where: { id: existingSlip.id },
            data: { payroll_run_id: run.id },
          });
          slips.push(attachedSlip);
          continue;
        }
        const compensation = await transaction.employeeCompensation.findFirst({
          where: { employee_id: employee.id, effective_from: { lt: bounds.end } },
          orderBy: { effective_from: "desc" },
          select: { basic_salary: true },
        });
        if (!compensation) {
          throw new HrmsServiceError(
            `Configure an effective basic salary for employee ${employee.id} before generating payroll.`,
            409,
            "compensation_not_configured",
          );
        }
        const [leaves, expenses, attendances, wonLeads] = await Promise.all([
          transaction.leaveRequest.findMany({
            where: {
              employee_id: employee.id,
              leave_type: "UNPAID",
              status: "APPROVED",
              start_date: { lte: lastCalendarDay },
              end_date: { gte: new Date(Date.UTC(year!, month! - 1, 1)) },
            },
            select: { start_date: true, end_date: true },
          }),
          transaction.fieldExpenseRequisition.findMany({
            where: {
              employee_id: employee.id,
              status: RequisitionStatus.FINANCE_APPROVED,
              payroll_id: null,
            },
            select: { id: true, amount: true },
          }),
          transaction.attendance.findMany({
            where: {
              employee_id: employee.id,
              check_in_at: { gte: bounds.start, lt: bounds.end, not: null },
            },
            select: { check_in_at: true },
          }),
          transaction.lead.findMany({
            where: {
              assigned_employee_id: employee.id,
              deletedAt: null,
              history: { some: { status: "WON", createdAt: { gte: bounds.start, lt: bounds.end } } },
            },
            select: { id: true },
          }),
        ]);
        const leaveDays = unpaidDaysForMonth(leaves, cycleMonth);
        const monthDays = lastCalendarDay.getUTCDate();
        const unpaidLeaveDeduction = compensation.basic_salary
          .div(monthDays)
          .mul(leaveDays)
          .toDecimalPlaces(2);
        const reimbursement = expenses.reduce(
          (sum, expense) => sum.plus(expense.amount),
          new Prisma.Decimal(0),
        );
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
        const commission = commissionRate.mul(wonLeads.length);
        const deductions = lateDeductionRate.mul(lateDays).plus(unpaidLeaveDeduction);
        const netPayable = compensation.basic_salary
          .plus(reimbursement)
          .plus(commission)
          .minus(deductions);
        if (netPayable.isNegative()) {
          throw new HrmsServiceError(
            `Calculated deductions exceed gross pay for employee ${employee.id}.`,
            400,
            "negative_payroll",
          );
        }
        const slip = await transaction.payrollSlip.create({
          data: {
            employee_id: employee.id,
            month: cycleMonth,
            base_salary: compensation.basic_salary,
            allowances: 0,
            overtime_amount: 0,
            reimbursement_amount: reimbursement,
            unpaid_leave_days: leaveDays,
            unpaid_leave_deduction: unpaidLeaveDeduction,
            commission,
            deductions,
            net_payable: netPayable,
            status: PayrollCycleStatus.GENERATED,
            idempotency_key: `payroll-slip:${employee.id}:${cycleMonth}`,
            payroll_run_id: run.id,
            commission_sales_count: wonLeads.length,
            commission_rate: commissionRate,
            late_days: lateDays,
            late_deduction_rate: lateDeductionRate,
            generated_by: generatedById,
          },
        });
        if (expenses.length > 0) {
          const allocated = await transaction.fieldExpenseRequisition.updateMany({
            where: { id: { in: expenses.map(({ id }) => id) }, payroll_id: null },
            data: { payroll_id: slip.id },
          });
          if (allocated.count !== expenses.length) {
            throw new HrmsServiceError(
              "An expense reimbursement was allocated to another payroll concurrently.",
              409,
              "expense_payroll_allocation_conflict",
            );
          }
        }
        slips.push(slip);
      }

      const generatedRun = await transaction.payrollRun.update({
        where: { id: run.id },
        data: { status: PayrollCycleStatus.GENERATED },
      });
      return { run: generatedRun, slips, alreadyGenerated: false };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
