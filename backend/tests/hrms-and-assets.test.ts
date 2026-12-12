import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import test from "node:test";

import type { AuthenticatedEmployee } from "../src/modules/auth.types.js";
import { prisma } from "../src/database/prisma.js";
import { hrmsRouter } from "../src/modules/hrms-resellers.js";
import { technicianAssetsRouter } from "../src/modules/technician-assets.js";

function authFor(
  employee: { id: string; business_id: string; full_name: string },
  permissions: string[],
): AuthenticatedEmployee {
  return {
    employeeId: employee.id,
    businessId: employee.business_id,
    fullName: employee.full_name,
    email: null,
    departmentId: null,
    teamId: null,
    accessState: "ACTIVE",
    panelAccessRevoked: false,
    vpnAccessRevoked: false,
    externalAccessAllowed: true,
    vpnRequired: false,
    terminatedAt: null,
    sessionId: `test-${employee.id}`,
    sessionExpiresAt: new Date(Date.now() + 60_000),
    roles: [],
    permissions,
    permissionSources: [],
  };
}

test("HRMS attendance, leave, expenses, payroll, and technician material custody", async () => {
  const unique = randomUUID();
  const requester = await prisma.employee.create({
    data: {
      business_id: `HRAS-EMP-${unique}`,
      full_name: "HRMS and Materials Integration",
      status: "ACTIVE",
    },
    select: { id: true, business_id: true, full_name: true },
  });
  const manager = await prisma.employee.create({
    data: {
      business_id: `HRAS-MGR-${unique}`,
      full_name: "HRMS Integration Manager",
    },
    select: { id: true, business_id: true, full_name: true },
  });
  const department = await prisma.department.create({
    data: { name: `HRMS Test Department ${unique}`, manager_id: manager.id },
    select: { id: true },
  });
  await prisma.employee.update({
    where: { id: requester.id },
    data: { department_id: department.id },
  });
  const technician = await prisma.technician.create({
    data: { employee_id: requester.id, name: requester.full_name, status: "ACTIVE" },
    select: { id: true },
  });
  const ticket = await prisma.ticket.create({
    data: {
      business_id: `HRAS-TKT-${unique}`,
      assigned_employee_id: requester.id,
      status: "IN_PROGRESS",
      category: "PHYSICAL",
    },
    select: { id: true },
  });
  const noMaterialTicket = await prisma.ticket.create({
    data: {
      business_id: `HRAS-NOMAT-${unique}`,
      assigned_employee_id: requester.id,
      status: "IN_PROGRESS",
      category: "PHYSICAL",
    },
    select: { id: true },
  });
  const stockLocation = await prisma.stockLocation.create({
    data: { name: `HRMS Test Store ${unique}`, code: `HRAS-${unique}` },
    select: { id: true },
  });
  const item = await prisma.inventoryItem.create({
    data: {
      business_id: `HRAS-ITEM-${unique}`,
      name: "Fast Connector Test",
      sku: `HRAS-SKU-${unique}`,
      unit_of_measure: "piece",
      quantity: 3,
      available: 3,
    },
    select: { id: true },
  });
  await prisma.inventoryStock.create({
    data: {
      business_id: `HRAS-STOCK-${unique}`,
      inventory_item_id: item.id,
      stock_location_id: stockLocation.id,
      on_hand: 3,
    },
  });

  const previousPayrollPolicy = await prisma.hrmsPayrollPolicy.findUnique({
    where: { id: "default" },
  });
  let currentAuth = authFor(requester, [
    "hrms.attendance.create",
    "hrms.leave.create",
    "hrms.expenses.create",
    "technicians.materials.read",
    "technicians.materials.consume",
  ]);
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.auth = currentAuth;
    next();
  });
  app.use("/hrms", hrmsRouter);
  app.use("/technicians", technicianAssetsRouter);
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const request = async (path: string, method: string, body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json()) as {
      data: {
        id?: string;
        status?: string;
        days_count?: number;
        reimbursement_amount?: number;
        unpaid_leave_days?: number;
        unpaid_leave_deduction?: number;
        net_payable?: number;
        balance?: Array<{ on_hand: string }>;
        [key: string]: unknown;
      };
      alreadyRecorded?: boolean;
      alreadyGenerated?: boolean;
      error?: string;
      message?: string;
    };
    return { response, payload };
  };
  const temporaryCompensations: string[] = [];
  let leaveId: string | undefined;
  let requisitionId: string | undefined;
  let payrollRunId: string | undefined;
  let noMaterialFieldJobId: string | undefined;
  let materialLedgerIds: string[] = [];

  try {
    const checkIn = await request("/hrms/attendance/check-in", "POST", {
      latitude: 23.78,
      longitude: 90.41,
    });
    assert.equal(checkIn.response.status, 201);
    const duplicateCheckIn = await request("/hrms/attendance/check-in", "POST", {
      latitude: 23.78,
      longitude: 90.41,
    });
    assert.equal(duplicateCheckIn.response.status, 200);
    assert.equal(duplicateCheckIn.payload.data.id, checkIn.payload.data.id);
    const checkOut = await request("/hrms/attendance/check-out", "POST", {});
    assert.equal(checkOut.response.status, 200);
    const duplicateCheckOut = await request("/hrms/attendance/check-out", "POST", {});
    assert.equal(duplicateCheckOut.response.status, 200);
    assert.equal(duplicateCheckOut.payload.data.id, checkIn.payload.data.id);

    await prisma.attendance.create({
      data: {
        employee_id: requester.id,
        work_date: new Date("2099-01-10T00:00:00.000Z"),
        check_in_at: new Date("2099-01-10T09:00:00.000Z"),
        check_out_at: new Date("2099-01-10T17:00:00.000Z"),
        source: "OFFICE_IP",
        status: "PRESENT",
      },
    });
    const leave = await request("/hrms/leave-requests", "POST", {
      leaveType: "EARNED",
      startDate: "2099-01-10",
      endDate: "2099-01-11",
      reason: "Integration test leave",
    });
    assert.equal(leave.response.status, 201);
    leaveId = leave.payload.data.id;
    currentAuth = authFor(manager, ["hrms.leave.approve"]);
    const approvedLeave = await request(`/hrms/leave-requests/${leaveId}/decision`, "PATCH", {
      status: "APPROVED",
    });
    assert.equal(approvedLeave.response.status, 200);
    assert.equal(approvedLeave.payload.data.days_count, 2);
    const leaveAttendance = await prisma.attendance.findMany({
      where: { employee_id: requester.id, work_date: { gte: new Date("2099-01-10"), lte: new Date("2099-01-11") } },
      orderBy: { work_date: "asc" },
      select: { status: true },
    });
    assert.equal(leaveAttendance.length, 2);
    assert.deepEqual(leaveAttendance.map(({ status }) => status), ["PRESENT", "ON_LEAVE"]);

    currentAuth = authFor(requester, ["hrms.expenses.create"]);
    const expense = await request("/hrms/expenses", "POST", {
      category: "TRANSPORT",
      amount: "60.00",
      description: "Installation travel",
      ticketId: ticket.id,
      idempotencyKey: `expense-${unique}`,
    });
    assert.equal(expense.response.status, 201);
    requisitionId = expense.payload.data.id;
    const duplicateExpense = await request("/hrms/expenses", "POST", {
      category: "TRANSPORT",
      amount: "60.00",
      description: "Installation travel",
      ticketId: ticket.id,
      idempotencyKey: `expense-${unique}`,
    });
    assert.equal(duplicateExpense.response.status, 200);
    assert.equal(duplicateExpense.payload.data.id, requisitionId);

    currentAuth = authFor(manager, [
      "hrms.expenses.approve",
      "hrms.expenses.finance",
      "hrms.expenses.disburse",
      "hrms.payroll.manage",
      "technicians.materials.issue",
      "technicians.materials.audit",
      "technicians.materials.manage",
    ]);
    const teamApproval = await request(
      `/hrms/expenses/${requisitionId}/team-lead-approval`,
      "PATCH",
      { status: "APPROVED" },
    );
    assert.equal(teamApproval.response.status, 200);
    const financeApproval = await request(
      `/hrms/expenses/${requisitionId}/finance-approval`,
      "PATCH",
      {},
    );
    assert.equal(financeApproval.response.status, 200);

    const cycleMonth = "2099-12";
    const activeEmployees = await prisma.employee.findMany({
      where: { status: "ACTIVE", deletedAt: null },
      select: { id: true },
    });
    const effectiveFrom = new Date(`${cycleMonth}-01T00:00:00.000Z`);
    const cycleEnd = new Date("2100-01-01T00:00:00.000Z");
    for (const activeEmployee of activeEmployees) {
      const existing = await prisma.employeeCompensation.findFirst({
        where: { employee_id: activeEmployee.id, effective_from: { lt: cycleEnd } },
        select: { id: true },
      });
      const requesterCompensation = activeEmployee.id === requester.id
        ? await prisma.employeeCompensation.findUnique({
            where: {
              employee_id_effective_from: {
                employee_id: requester.id,
                effective_from: effectiveFrom,
              },
            },
            select: { id: true },
          })
        : null;
      if ((!existing && activeEmployee.id !== requester.id) || (activeEmployee.id === requester.id && !requesterCompensation)) {
        const compensation = await prisma.employeeCompensation.create({
          data: {
            employee_id: activeEmployee.id,
            effective_from: effectiveFrom,
            basic_salary: activeEmployee.id === requester.id ? 1000 : 2000,
            created_by_id: manager.id,
          },
          select: { id: true },
        });
        temporaryCompensations.push(compensation.id);
      }
    }
    await prisma.hrmsPayrollPolicy.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        work_start_time: "09:00",
        late_grace_minutes: 10,
        late_deduction_per_day: 0,
        commission_per_sale: 0,
      },
      update: {
        work_start_time: "09:00",
        late_grace_minutes: 10,
        late_deduction_per_day: 0,
        commission_per_sale: 0,
      },
    });
    await prisma.leaveRequest.create({
      data: {
        employee_id: requester.id,
        leave_type: "UNPAID",
        start_date: new Date("2099-12-03T00:00:00.000Z"),
        end_date: new Date("2099-12-04T00:00:00.000Z"),
        days_count: 2,
        status: "APPROVED",
        reviewed_by_id: manager.id,
        reviewed_at: new Date(),
      },
    });
    const payroll = await request("/hrms/payroll/runs", "POST", { cycleMonth });
    assert.equal(payroll.response.status, 201);
    payrollRunId = payroll.payload.data.id;
    const duplicatePayroll = await request("/hrms/payroll/runs", "POST", { cycleMonth });
    assert.equal(duplicatePayroll.response.status, 200);
    assert.equal(duplicatePayroll.payload.data.id, payrollRunId);
    const slip = await prisma.payrollSlip.findUnique({
      where: { employee_id_month: { employee_id: requester.id, month: cycleMonth } },
    });
    assert.ok(slip);
    assert.equal(Number(slip.reimbursement_amount), 60);
    assert.equal(slip.unpaid_leave_days, 2);
    assert.equal(Number(slip.unpaid_leave_deduction), 64.52);
    assert.equal(Number(slip.net_payable), 995.48);
    assert.equal((await prisma.fieldExpenseRequisition.findUniqueOrThrow({ where: { id: requisitionId } })).payroll_id, slip.id);
    const selfApproval = await request(
      `/hrms/payroll/runs/${payrollRunId}/approve`,
      "PATCH",
      {},
    );
    assert.equal(selfApproval.response.status, 403);
    currentAuth = authFor(requester, ["hrms.payroll.manage"]);
    const payrollApproval = await request(
      `/hrms/payroll/runs/${payrollRunId}/approve`,
      "PATCH",
      {},
    );
    assert.equal(payrollApproval.response.status, 200);
    const payrollPaid = await request(`/hrms/payroll/runs/${payrollRunId}/paid`, "PATCH", {});
    assert.equal(payrollPaid.response.status, 200);
    assert.equal(payrollPaid.payload.data.status, "PAID");
    assert.equal(
      (await prisma.fieldExpenseRequisition.findUniqueOrThrow({ where: { id: requisitionId } }))
        .status,
      "DISBURSED",
    );

    const issued = await request(`/technicians/${technician.id}/materials/issue`, "POST", {
      inventoryItemId: item.id,
      stockLocationId: stockLocation.id,
      quantity: 2,
      idempotencyKey: `issue-${unique}`,
    });
    assert.equal(issued.response.status, 201);
    currentAuth = authFor(requester, ["technicians.materials.read", "technicians.materials.consume"]);
    const consumption = await request(
      `/technicians/${technician.id}/materials/consumption`,
      "POST",
      {
        ticketId: ticket.id,
        inventoryItemId: item.id,
        quantity: 1,
        idempotencyKey: `consume-${unique}`,
      },
    );
    assert.equal(consumption.response.status, 201);
    const overdraw = await request(`/technicians/${technician.id}/materials/consumption`, "POST", {
      ticketId: ticket.id,
      inventoryItemId: item.id,
      quantity: 2,
      idempotencyKey: `overdraw-${unique}`,
    });
    assert.equal(overdraw.response.status, 409);
    const summary = await request(`/technicians/${technician.id}/materials`, "GET");
    assert.equal(summary.payload.data.balance[0].on_hand, "1.000");
    const noMaterialFieldJob = await prisma.fieldJob.create({
      data: {
        business_id: `HRAS-FJ-${unique}`,
        ticket_id: noMaterialTicket.id,
        technician_id: technician.id,
        status: "COMPLETED",
      },
      select: { id: true },
    });
    noMaterialFieldJobId = noMaterialFieldJob.id;
    await prisma.auditLog.create({
      data: {
        actor_id: manager.id,
        actor_name: manager.full_name,
        action: "UPDATE",
        module: "field_jobs",
        entity_type: "FIELD_JOB_SUPPORT_ACCEPTED",
        entity_id: noMaterialFieldJob.id,
      },
    });
    const { PrismaTicketRepository } =
      await import("../src/modules/ticket.prisma-repository.js");
    const ticketRepository = new PrismaTicketRepository();
    await assert.rejects(
      ticketRepository.changeStatus(noMaterialTicket.id, { status: "RESOLVED" }),
      (error: unknown) =>
        (error as { code?: string }).code === "technician_material_record_required",
    );
    const noMaterials = await request(
      `/technicians/${technician.id}/materials/consumption`,
      "POST",
      {
        ticketId: noMaterialTicket.id,
        noMaterialsUsed: true,
        idempotencyKey: `no-materials-${unique}`,
      },
    );
    assert.equal(noMaterials.response.status, 201);
    const resolvedTicket = await ticketRepository.changeStatus(noMaterialTicket.id, {
      status: "RESOLVED",
    });
    assert.equal(resolvedTicket?.status, "RESOLVED");
    const duplicateNoMaterials = await request(
      `/technicians/${technician.id}/materials/consumption`,
      "POST",
      {
        ticketId: noMaterialTicket.id,
        noMaterialsUsed: true,
        idempotencyKey: `no-materials-${unique}`,
      },
    );
    assert.equal(duplicateNoMaterials.response.status, 200);
    const stockAfterIssue = await prisma.inventoryStock.findUnique({
      where: {
        inventory_item_id_stock_location_id: {
          inventory_item_id: item.id,
          stock_location_id: stockLocation.id,
        },
      },
    });
    assert.equal(stockAfterIssue?.on_hand, 1);
    const materialLedgers = await prisma.technicianMaterialLedger.findMany({
      where: { technician_id: technician.id },
      select: { id: true },
    });
    materialLedgerIds = materialLedgers.map((ledger) => ledger.id);
    const materialAudits = await prisma.auditLog.findMany({
      where: {
        module: "technicians",
        entity_type: "TECHNICIAN_MATERIAL_LEDGER",
        entity_id: { in: materialLedgerIds },
      },
    });
    assert.equal(materialAudits.length, 3);
  } finally {
    server.close();
    await once(server, "close");
    if (requisitionId) await prisma.fieldExpenseRequisition.deleteMany({ where: { id: requisitionId } });
    await prisma.auditLog.deleteMany({
      where: { entity_id: { in: materialLedgerIds }, module: "technicians" },
    });
    await prisma.technicianMaterialLedger.deleteMany({ where: { technician_id: technician.id } });
    await prisma.inventoryTransaction.deleteMany({ where: { item_id: item.id } });
    await prisma.inventoryStock.deleteMany({ where: { inventory_item_id: item.id } });
    await prisma.inventoryItem.deleteMany({ where: { id: item.id } });
    await prisma.stockLocation.deleteMany({ where: { id: stockLocation.id } });
    await prisma.ticketStatusHistory.deleteMany({
      where: { ticket_id: { in: [ticket.id, noMaterialTicket.id] } },
    });
    if (noMaterialFieldJobId) {
      await prisma.auditLog.deleteMany({
        where: { entity_id: noMaterialFieldJobId, entity_type: "FIELD_JOB_SUPPORT_ACCEPTED" },
      });
      await prisma.fieldJob.deleteMany({ where: { id: noMaterialFieldJobId } });
    }
    await prisma.ticket.deleteMany({ where: { id: ticket.id } });
    await prisma.ticket.deleteMany({ where: { id: noMaterialTicket.id } });
    if (payrollRunId) {
      await prisma.payrollSlip.deleteMany({ where: { payroll_run_id: payrollRunId } });
      await prisma.payrollRun.deleteMany({ where: { id: payrollRunId } });
    }
    await prisma.payrollSlip.deleteMany({ where: { employee_id: requester.id, month: "2099-12" } });
    await prisma.leaveRequest.deleteMany({ where: { employee_id: requester.id } });
    await prisma.attendance.deleteMany({ where: { employee_id: requester.id } });
    await prisma.employeeCompensation.deleteMany({ where: { id: { in: temporaryCompensations } } });
    await prisma.technician.deleteMany({ where: { id: technician.id } });
    await prisma.auditLog.deleteMany({
      where: { actor_id: { in: [requester.id, manager.id] }, module: "hrms" },
    });
    await prisma.employee.updateMany({
      where: { id: requester.id },
      data: { department_id: null },
    });
    await prisma.department.deleteMany({ where: { id: department.id } });
    await prisma.employee.deleteMany({ where: { id: requester.id } });
    await prisma.employee.deleteMany({ where: { id: manager.id } });
    if (previousPayrollPolicy) {
      await prisma.hrmsPayrollPolicy.update({
        where: { id: "default" },
        data: {
          work_start_time: previousPayrollPolicy.work_start_time,
          late_grace_minutes: previousPayrollPolicy.late_grace_minutes,
          late_deduction_per_day: previousPayrollPolicy.late_deduction_per_day,
          commission_per_sale: previousPayrollPolicy.commission_per_sale,
          updated_by_id: previousPayrollPolicy.updated_by_id,
        },
      });
    } else {
      await prisma.hrmsPayrollPolicy.deleteMany({ where: { id: "default" } });
    }
  }
});
