import assert from "node:assert/strict";
import { after, test } from "node:test";

import { prisma } from "../src/database/prisma.js";
import { seedIspRoleTemplates } from "../prisma/seed-isp-role-templates.js";

const expectedPermissions: Record<string, string[]> = {
  TOP_MANAGEMENT: ["reports.read", "audit.read", "hrms.payroll.read"],
  SALES_MANAGER: ["leads.assign", "leads.create"],
  SALES_EXECUTIVE: ["leads.create", "communication_logs.create"],
  CRM_RETENTION_MANAGER: ["customers.update", "billing.read"],
  FINANCE_BILLING_EXECUTIVE: ["billing.update", "reseller.wallet.read"],
  SUPPORT_ENGINEER: ["tickets.escalate", "field_jobs.create"],
  CORE_ENGINEER: ["monitoring.read", "provisioning.manage"],
  POP_MANAGER: ["field_jobs.dispatch", "inventory.issue"],
  FIELD_TECHNICIAN: ["field_jobs.complete", "inventory.create"],
  NOC_ENGINEER: ["monitoring.read", "inventory.create"],
  INVENTORY_MANAGER: ["inventory.manage", "field_jobs.manage_all"],
  ADMIN: ["employees.manage", "hr.status.manage", "inventory.create"],
  SYSTEM_ADMIN: ["employees.manage", "hr.status.manage"],
};

test("ISP role templates are idempotent and do not assign employee roles", async () => {
  const codes = Object.keys(expectedPermissions);
  const names = [
    "Top Management",
    "Sales Manager",
    "Sales Executive",
    "CRM Retention Manager",
    "Finance & Billing Executive",
    "Support Engineer",
    "Core Engineer",
    "PoP Manager",
    "Field Technician",
    "NOC Engineer",
    "Inventory Manager",
    "Admin",
    "System Administrator",
  ];
  const existingRoles = await prisma.role.findMany({
    where: { OR: [{ code: { in: codes } }, { name: { in: names } }] },
    select: { id: true },
  });
  const roleIds = existingRoles.map(({ id }) => id);
  const assignmentsBefore = await prisma.employeeRole.findMany({
    where: { role_id: { in: roleIds } },
    select: { employee_id: true, role_id: true, active: true, revoked_at: true },
  });

  await seedIspRoleTemplates();
  await seedIspRoleTemplates();

  const compensationPermissions = await prisma.permission.findMany({
    where: { name: { in: ["hrms.compensation.read", "hrms.compensation.manage"] } },
    select: { name: true },
  });
  assert.deepEqual(
    new Set(compensationPermissions.map(({ name }) => name)),
    new Set(["hrms.compensation.read", "hrms.compensation.manage"]),
  );

  const roles = await prisma.role.findMany({
    where: { code: { in: codes } },
    select: {
      id: true,
      code: true,
      permissions: { select: { permission: { select: { name: true, active: true } } } },
    },
  });
  assert.equal(roles.length, codes.length);
  for (const role of roles) {
    assert.ok(role.code);
    const granted = new Set(
      role.permissions
        .filter(({ permission }) => permission.active)
        .map(({ permission }) => permission.name),
    );
    for (const permission of expectedPermissions[role.code] ?? []) {
      assert.ok(granted.has(permission), `${role.code} is missing ${permission}`);
    }
  }

  const assignmentsAfter = await prisma.employeeRole.findMany({
    where: { role_id: { in: roles.map(({ id }) => id) } },
    select: { employee_id: true, role_id: true, active: true, revoked_at: true },
  });
  assert.deepEqual(assignmentsAfter, assignmentsBefore);
});

after(async () => {
  await prisma.$disconnect();
});
