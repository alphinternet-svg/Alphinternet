import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { env } from "../src/config/env.js";
import { app } from "../src/app.js";

test("employee list API filters by designation and level using valid database fields", async (t) => {
  const suffix = randomUUID();
  const businessId = `EMP-FILTER-${suffix}`;
  const departmentName = `Employee Filter Department ${suffix}`;
  const teamName = `Employee Filter Team ${suffix}`;
  const designationName = `Employee Filter Designation ${suffix}`;
  const levelName = `Employee Filter Level ${suffix}`;
  let departmentId: string | undefined;
  let teamId: string | undefined;
  let designationId: string | undefined;
  let levelId: string | undefined;
  let employeeId: string | undefined;
  let readPermissionId: string | undefined;
  let createdReadPermission = false;
  let previousReadPermissionState: { active: boolean; deletedAt: Date | null } | null = null;
  let server: ReturnType<typeof app.listen> | undefined;

  try {
    assert.equal(env.EMPLOYEE_DATA_SOURCE, "database");
    await prisma.$connect();
    const department = await prisma.department.create({ data: { name: departmentName } });
    departmentId = department.id;
    const team = await prisma.team.create({
      data: { name: teamName, department_id: department.id },
    });
    teamId = team.id;
    const designation = await prisma.designation.create({ data: { name: designationName } });
    designationId = designation.id;
    const level = await prisma.level.create({
      data: { name: levelName, rank: 999 },
    });
    let readPermission = await prisma.permission.findUnique({
      where: { name: "employees.read" },
      select: { id: true, active: true, deletedAt: true },
    });
    if (readPermission) {
      previousReadPermissionState = {
        active: readPermission.active,
        deletedAt: readPermission.deletedAt,
      };
      if (!readPermission.active || readPermission.deletedAt) {
        await prisma.permission.update({
          where: { id: readPermission.id },
          data: { active: true, deletedAt: null },
        });
      }
    }
    if (!readPermission) {
      readPermission = await prisma.permission.create({
        data: { name: "employees.read", module: "employees", action: "read" },
        select: { id: true, active: true, deletedAt: true },
      });
      createdReadPermission = true;
    }
    readPermissionId = readPermission.id;
    levelId = level.id;
    const employee = await prisma.employee.create({
      data: {
        business_id: businessId,
        full_name: `Employee Filter Test ${suffix}`,
        department_id: department.id,
        team_id: team.id,
        designation_id: designation.id,
        level_id: level.id,
        status: "ACTIVE",
        access_state: "ACTIVE",
        password_hash: await bcrypt.hash(
          `EmployeeFilter-${suffix}-TestPassword`,
          env.BCRYPT_ROUNDS,
        ),
      },
      select: { id: true },
    });
    employeeId = employee.id;
    await prisma.employeePermission.create({
      data: { employee_id: employee.id, permission_id: readPermission.id },
    });

    server = app.listen(0);
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1/employees`;
    const login = await fetch(`http://127.0.0.1:${address.port}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "",
      },
      body: JSON.stringify({
        identifier: businessId,
        password: `EmployeeFilter-${suffix}-TestPassword`,
      }),
    });
    assert.equal(login.status, 200);
    const cookieHeader = login.headers.get("set-cookie");
    assert.ok(cookieHeader?.startsWith("alphinternet_session="));
    const cookie = cookieHeader.split(";")[0];

    async function list(search: string) {
      const response = await fetch(`${baseUrl}/?${search}`, { headers: { cookie } });
      assert.equal(response.status, 200);
      return (await response.json()) as {
        data: Array<{ businessId: string; department: string; teamName: string }>;
        total: number;
      };
    }

    await t.test("filters by a valid designationId", async () => {
      const result = await list(new URLSearchParams({ designationId }).toString());
      assert.equal(result.total, 1);
      assert.equal(result.data[0]?.businessId, businessId);
    });

    await t.test("filters by a valid levelId", async () => {
      const result = await list(new URLSearchParams({ levelId }).toString());
      assert.equal(result.total, 1);
      assert.equal(result.data[0]?.businessId, businessId);
    });

    await t.test("returns an empty list for an unknown designation ID", async () => {
      const result = await list(new URLSearchParams({ designationId: randomUUID() }).toString());
      assert.equal(result.total, 0);
      assert.deepEqual(result.data, []);
    });

    await t.test("returns an empty list for an unknown level ID", async () => {
      const result = await list(new URLSearchParams({ levelId: randomUUID() }).toString());
      assert.equal(result.total, 0);
      assert.deepEqual(result.data, []);
    });

    await t.test("applies designation and level filters together", async () => {
      const result = await list(new URLSearchParams({ designationId, levelId }).toString());
      assert.equal(result.total, 1);
      assert.equal(result.data[0]?.businessId, businessId);
    });

    await t.test("preserves search, department, team, status, and pagination filters", async () => {
      const cases = [
        { search: businessId },
        { departmentId },
        { teamId },
        { status: "ACTIVE" },
        { search: businessId, departmentId, teamId, status: "ACTIVE", limit: "1" },
      ];
      for (const query of cases) {
        const result = await list(new URLSearchParams(query).toString());
        assert.ok(result.total >= 1);
        const filteredEmployee = result.data.find((item) => item.businessId === businessId);
        assert.ok(filteredEmployee);
        assert.equal(filteredEmployee.department, departmentName);
        assert.equal(filteredEmployee.teamName, teamName);
      }
    });
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error ? reject(error) : resolve()));
      });
    }
    if (employeeId) {
      await prisma.employeeSession.updateMany({
        where: { employee_id: employeeId, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      await prisma.employee.update({
        where: { id: employeeId },
        data: {
          status: "INACTIVE",
          access_state: "INACTIVE",
          session_revoked: true,
          panel_access_revoked: true,
          deletedAt: new Date(),
        },
      });
      if (readPermissionId) {
        await prisma.employeePermission.updateMany({
          where: { employee_id: employeeId, permission_id: readPermissionId, active: true },
          data: { active: false, revoked_at: new Date() },
        });
      }
    }
    if (createdReadPermission && readPermissionId) {
      await prisma.permission.update({
        where: { id: readPermissionId },
        data: { active: false, deletedAt: new Date() },
      });
    } else if (readPermissionId && previousReadPermissionState) {
      await prisma.permission.update({
        where: { id: readPermissionId },
        data: previousReadPermissionState,
      });
    }
    if (teamId) {
      await prisma.team.update({
        where: { id: teamId },
        data: { deletedAt: new Date() },
      });
    }
    if (departmentId) {
      await prisma.department.update({
        where: { id: departmentId },
        data: { deletedAt: new Date() },
      });
    }
    if (designationId) {
      await prisma.designation.update({
        where: { id: designationId },
        data: { deletedAt: new Date() },
      });
    }
    if (levelId) {
      await prisma.level.update({
        where: { id: levelId },
        data: { deletedAt: new Date() },
      });
    }
  }
});
