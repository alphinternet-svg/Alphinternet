import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import test from "node:test";

import type { AuthenticatedEmployee } from "../src/modules/auth.types.js";
import { prisma } from "../src/database/prisma.js";
import { hrmsRouter, isOfficeIpAllowed, resellersRouter } from "../src/modules/hrms-resellers.js";

test("office attendance matching validates IPv4 and IPv6 CIDRs", () => {
  assert.equal(isOfficeIpAllowed("192.0.2.10", ["192.0.2.0/24"]), true);
  assert.equal(isOfficeIpAllowed("192.0.3.10", ["192.0.2.0/24"]), false);
  assert.equal(isOfficeIpAllowed("2001:db8::10", ["2001:db8::/32"]), true);
  assert.equal(isOfficeIpAllowed("not-an-ip", ["192.0.2.0/24"]), false);
  assert.equal(isOfficeIpAllowed("192.0.2.10", []), false);
});

test("HRMS records and reseller wallets enforce workflow and idempotency rules", async () => {
  const unique = randomUUID();
  const previousPayrollPolicy = await prisma.hrmsPayrollPolicy.findUnique({
    where: { id: "default" },
  });
  const leadBusinessId = `TEST-SALE-${unique}`;
  const employee = await prisma.employee.create({
    data: { business_id: `TEST-EMP-${unique}`, full_name: "HRMS Integration Test" },
    select: { id: true, business_id: true },
  });
  const authenticated: AuthenticatedEmployee = {
    employeeId: employee.id,
    businessId: employee.business_id,
    fullName: "HRMS Integration Test",
    email: null,
    departmentId: null,
    teamId: null,
    accessState: "ACTIVE",
    panelAccessRevoked: false,
    vpnAccessRevoked: false,
    externalAccessAllowed: true,
    vpnRequired: false,
    terminatedAt: null,
    sessionId: `test-${unique}`,
    sessionExpiresAt: new Date(Date.now() + 60_000),
    roles: [],
    permissions: [
      "hrms.attendance.read",
      "hrms.attendance.manage",
      "hrms.leave.read",
      "hrms.leave.create",
      "hrms.leave.approve",
      "hrms.leave.manage_all",
      "hrms.payroll.read",
      "hrms.payroll.manage",
      "hrms.expenses.read",
      "hrms.expenses.create",
      "hrms.expenses.approve",
      "hrms.expenses.finance",
      "hrms.expenses.disburse",
      "hrms.expenses.manage_all",
      "hrms.compensation.read",
      "hrms.compensation.manage",
      "hrms.assets.read",
      "hrms.assets.manage",
      "reseller.read",
      "reseller.manage",
      "reseller.wallet.read",
      "reseller.wallet.manage",
    ],
    permissionSources: [],
  };
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.auth = authenticated;
    next();
  });
  app.use("/hrms", hrmsRouter);
  app.use("/resellers", resellersRouter);
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let resellerId: string | undefined;

  const request = async (path: string, method: string, body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json()) as {
      data: {
        id?: string;
        length?: number;
        net_payable?: number | string;
        paid_at?: string | null;
        returned_at?: string | null;
        source?: string;
        status?: string;
        check_out_at?: string | null;
        wallet_balance?: number | string;
        commission?: number | string;
        deductions?: number | string;
        commission_sales_count?: number;
        late_days?: number;
        basic_salary?: number | string;
        effective_from?: string;
      };
      error?: string;
    };
    return { response, payload };
  };

  try {
    const checkIn = await request("/hrms/attendance/check-in", "POST", {
      latitude: 23.78,
      longitude: 90.41,
    });
    assert.equal(checkIn.response.status, 201);
    assert.equal(checkIn.payload.data.source, "MOBILE");
    const duplicateCheckIn = await request("/hrms/attendance/check-in", "POST", {
      latitude: 23.78,
      longitude: 90.41,
    });
    assert.equal(duplicateCheckIn.response.status, 200);
    assert.equal(duplicateCheckIn.payload.data.id, checkIn.payload.data.id);
    const checkOut = await request("/hrms/attendance/check-out", "POST", {});
    assert.equal(checkOut.response.status, 200);
    assert.ok(checkOut.payload.data.check_out_at);
    const attendanceAudits = await prisma.auditLog.findMany({
      where: {
        module: "hrms",
        entity_id: checkIn.payload.data.id,
        entity_type: { in: ["ATTENDANCE_CHECK_IN", "ATTENDANCE_CHECK_OUT"] },
      },
      select: { entity_type: true, actor_id: true },
    });
    assert.deepEqual(
      new Set(attendanceAudits.map((entry) => entry.entity_type)),
      new Set(["ATTENDANCE_CHECK_IN", "ATTENDANCE_CHECK_OUT"]),
    );
    assert.ok(attendanceAudits.every((entry) => entry.actor_id === employee.id));

    const leave = await request("/hrms/leave-requests", "POST", {
      leaveType: "EARNED",
      startDate: "2099-01-10",
      endDate: "2099-01-11",
      reason: "Integration test",
    });
    assert.equal(leave.response.status, 201);
    const decision = await request(
      `/hrms/leave-requests/${leave.payload.data.id}/decision`,
      "PATCH",
      { status: "APPROVED" },
    );
    assert.equal(decision.payload.data.status, "APPROVED");

    const policy = await request("/hrms/payroll/policy", "PATCH", {
      workStartTime: "09:00",
      lateGraceMinutes: 0,
      lateDeductionPerDay: "50.00",
      commissionPerSale: "100.00",
    });
    assert.equal(policy.response.status, 200);
    assert.equal(
      (
        await request("/hrms/payroll/policy", "PATCH", {
          workStartTime: "25:00",
          lateGraceMinutes: 0,
          lateDeductionPerDay: "50.00",
          commissionPerSale: "100.00",
        })
      ).response.status,
      400,
    );
    const attendanceRecord = await prisma.attendance.findFirst({
      where: { employee_id: employee.id },
      select: { id: true },
    });
    assert.ok(attendanceRecord);
    await prisma.attendance.update({
      where: { id: attendanceRecord.id },
      data: {
        work_date: new Date("2099-01-15T00:00:00Z"),
        check_in_at: new Date("2099-01-15T10:00:00Z"),
      },
    });
    const compensation = await request("/hrms/payroll/compensations", "POST", {
      employeeId: employee.id,
      effectiveFrom: "2099-01-01",
      basicSalary: "500.00",
    });
    assert.equal(compensation.response.status, 201);
    assert.equal(Number(compensation.payload.data.basic_salary), 500);
    assert.equal(
      (
        await request("/hrms/payroll/compensations", "POST", {
          employeeId: employee.id,
          effectiveFrom: "2099-01-01",
          basicSalary: "600.00",
        })
      ).response.status,
      409,
    );
    const compensationList = await request("/hrms/payroll/compensations", "GET");
    assert.ok(Array.isArray(compensationList.payload.data));
    assert.ok(compensationList.payload.data.some((row) => row.id === compensation.payload.data.id));
    await prisma.lead.create({
      data: {
        business_id: leadBusinessId,
        name: "Payroll KPI Test Lead",
        status: "WON",
        assigned_employee_id: employee.id,
        history: { create: { status: "WON", createdAt: new Date("2099-01-20T12:00:00Z") } },
      },
    });
    const payroll = await request("/hrms/payroll", "POST", {
      employeeId: employee.id,
      month: "2099-01",
      basic: "999.00",
    });
    assert.equal(payroll.response.status, 201);
    assert.equal(Number(payroll.payload.data.net_payable), 550);
    assert.equal(payroll.payload.data.commission_sales_count, 1);
    assert.equal(Number(payroll.payload.data.commission), 100);
    assert.equal(payroll.payload.data.late_days, 1);
    assert.equal(Number(payroll.payload.data.deductions), 50);
    assert.equal(
      (
        await request("/hrms/payroll", "POST", {
          employeeId: employee.id,
          month: "2099-01",
          basic: "500",
        })
      ).response.status,
      409,
    );
    const paidPayroll = await request(`/hrms/payroll/${payroll.payload.data.id}/paid`, "PATCH", {});
    assert.ok(paidPayroll.payload.data.paid_at);
    assert.equal(
      (await request(`/hrms/payroll/${payroll.payload.data.id}/paid`, "PATCH", {})).response.status,
      409,
    );

    const asset = await request("/hrms/assets", "POST", {
      employeeId: employee.id,
      assetName: "Test splicer",
      serialNo: `SER-${unique}`,
    });
    assert.equal(asset.response.status, 201);
    const returnedAsset = await request(
      `/hrms/assets/${asset.payload.data.id}/return`,
      "PATCH",
      {},
    );
    assert.ok(returnedAsset.payload.data.returned_at);

    const reseller = await request("/resellers/accounts", "POST", {
      name: "Integration Test Reseller",
      mobile: "01712345678",
    });
    assert.equal(reseller.response.status, 201);
    resellerId = reseller.payload.data.id;
    const idempotencyKey = `credit-${unique}`;
    const credit = await request(`/resellers/accounts/${resellerId}/wallet/transactions`, "POST", {
      type: "CREDIT",
      amount: "25.00",
      idempotencyKey,
    });
    assert.equal(credit.response.status, 201);
    const replay = await request(`/resellers/accounts/${resellerId}/wallet/transactions`, "POST", {
      type: "CREDIT",
      amount: "25.00",
      idempotencyKey,
    });
    assert.equal(replay.payload.data.id, credit.payload.data.id);

    const debit = await request(`/resellers/accounts/${resellerId}/wallet/transactions`, "POST", {
      type: "DEBIT",
      amount: "20.00",
      idempotencyKey: `debit-${unique}`,
    });
    assert.equal(debit.response.status, 201);
    const insufficient = await request(
      `/resellers/accounts/${resellerId}/wallet/transactions`,
      "POST",
      { type: "DEBIT", amount: "6.00", idempotencyKey: `overdraw-${unique}` },
    );
    assert.equal(insufficient.response.status, 409);
    const wallet = await request(`/resellers/accounts/${resellerId}/wallet`, "GET");
    assert.equal(wallet.payload.data.wallet_balance, 5);

    const subClient = await request(`/resellers/accounts/${resellerId}/clients`, "POST", {
      name: "Integration Test Sub-client",
      type: "HOME",
      mobile: "01712345679",
    });
    assert.equal(subClient.response.status, 201);
    const clients = await request(`/resellers/accounts/${resellerId}/clients`, "GET");
    assert.equal(clients.payload.data.length, 1);
  } finally {
    server.close();
    await once(server, "close");
    if (resellerId) {
      const account = await prisma.resellerAccount.findUnique({ where: { id: resellerId } });
      if (account) {
        await prisma.customer.deleteMany({
          where: {
            OR: [{ id: account.customer_id }, { parent_client_id: account.customer_id }],
          },
        });
      }
    }
    await prisma.attendance.deleteMany({ where: { employee_id: employee.id } });
    const lead = await prisma.lead.findUnique({
      where: { business_id: leadBusinessId },
      select: { id: true },
    });
    if (lead) {
      await prisma.leadStatusHistory.deleteMany({ where: { lead_id: lead.id } });
      await prisma.lead.delete({ where: { id: lead.id } });
    }
    await prisma.leaveRequest.deleteMany({ where: { employee_id: employee.id } });
    await prisma.payrollSlip.deleteMany({ where: { employee_id: employee.id } });
    await prisma.employeeAsset.deleteMany({ where: { employee_id: employee.id } });
    await prisma.auditLog.deleteMany({ where: { actor_id: employee.id } });
    await prisma.employee.delete({ where: { id: employee.id } });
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
