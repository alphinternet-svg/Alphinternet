import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";

test("ticket SLA policy API enforces permissions and validates managed policies", async () => {
  const suffix = randomUUID();
  const permissionNames = ["tickets.read", "tickets.sla.manage"] as const;
  const permissions: Array<{
    id: string;
    created: boolean;
    active: boolean;
    deletedAt: Date | null;
  }> = [];
  for (const name of permissionNames) {
    const existing = await prisma.permission.findUnique({
      where: { name },
      select: { id: true, active: true, deletedAt: true },
    });
    if (existing) {
      if (!existing.active || existing.deletedAt) {
        await prisma.permission.update({
          where: { id: existing.id },
          data: { active: true, deletedAt: null },
        });
      }
      permissions.push({ ...existing, created: false });
    } else {
      const permission = await prisma.permission.create({
        data: {
          name,
          module: "tickets",
          action: name === "tickets.read" ? "read" : "sla.manage",
        },
        select: { id: true, active: true, deletedAt: true },
      });
      permissions.push({ ...permission, created: true });
    }
  }

  const password = `Ticket-SLA-${randomUUID()}-Secret`;
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  const makeEmployee = (label: string, permissionIds: string[]) =>
    prisma.employee.create({
      data: {
        business_id: `EMP-SLA-${label}-${suffix}`,
        full_name: `Temporary SLA ${label}`,
        email: `${label.toLowerCase()}-${suffix}@example.invalid`,
        password_hash: passwordHash,
        status: "ACTIVE",
        access_state: "ACTIVE",
        permissions: { create: permissionIds.map((permission_id) => ({ permission_id })) },
      },
      select: { id: true, business_id: true },
    });
  const reader = await makeEmployee("READ", [permissions[0]!.id]);
  const manager = await makeEmployee(
    "MANAGE",
    permissions.map(({ id }) => id),
  );
  const server = app.listen(0);
  let policyId: string | null = null;
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const login = async (employeeId: string) => {
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "",
        },
        body: JSON.stringify({ identifier: employeeId, password }),
      });
      assert.equal(response.status, 200);
      const setCookie = response.headers.get("set-cookie");
      assert.ok(setCookie?.startsWith("alphinternet_session="));
      return setCookie.split(";")[0];
    };
    const readerCookie = await login(reader.business_id);
    const managerCookie = await login(manager.business_id);
    const escalationTeam = await prisma.team.findFirst({
      where: { active: true, deletedAt: null },
      select: { id: true },
    });
    const escalationSteps = escalationTeam
      ? [
          { afterMinutes: 0, teamId: escalationTeam.id },
          { afterMinutes: 15, teamId: escalationTeam.id },
        ]
      : [];

    const list = await fetch(`${baseUrl}/tickets/sla-policies`, {
      headers: { cookie: readerCookie },
    });
    assert.equal(list.status, 200);

    const forbiddenCreate = await fetch(`${baseUrl}/tickets/sla-policies`, {
      method: "POST",
      headers: { cookie: readerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: `Unauthorized ${suffix}`,
        priority: "HIGH",
        responseTime: "30m",
        resolutionTime: "2h",
      }),
    });
    assert.equal(forbiddenCreate.status, 403);

    const create = await fetch(`${baseUrl}/tickets/sla-policies`, {
      method: "POST",
      headers: { cookie: managerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: `Managed SLA ${suffix}`,
        priority: "HIGH",
        responseTime: "30m",
        resolutionTime: "2h",
        escalationSteps,
      }),
    });
    const createText = await create.text();
    assert.equal(create.status, 201, createText);
    const created = JSON.parse(createText) as {
      data: { id: string; active: boolean; escalation_steps: Array<{ position: number }> };
    };
    policyId = created.data.id;
    assert.equal(created.data.active, true);
    assert.equal(created.data.escalation_steps.length, escalationSteps.length);

    const invalidEscalationPath = await fetch(`${baseUrl}/tickets/sla-policies`, {
      method: "POST",
      headers: { cookie: managerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: `Invalid Escalation ${suffix}`,
        priority: "HIGH",
        responseTime: "30m",
        resolutionTime: "2h",
        escalationSteps: [
          { afterMinutes: 10, teamId: "team-one" },
          { afterMinutes: 5, teamId: "team-two" },
        ],
      }),
    });
    assert.equal(invalidEscalationPath.status, 400);

    const invalid = await fetch(`${baseUrl}/tickets/sla-policies/${policyId}`, {
      method: "PATCH",
      headers: { cookie: managerCookie, "content-type": "application/json" },
      body: JSON.stringify({ responseTime: "next business day" }),
    });
    assert.equal(invalid.status, 400);

    const update = await fetch(`${baseUrl}/tickets/sla-policies/${policyId}`, {
      method: "PATCH",
      headers: { cookie: managerCookie, "content-type": "application/json" },
      body: JSON.stringify({ active: false }),
    });
    assert.equal(update.status, 200);
    const updated = (await update.json()) as { data: { active: boolean } };
    assert.equal(updated.data.active, false);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await prisma.auditLog.deleteMany({
      where: { module: "tickets", entity_id: policyId ?? "" },
    });
    if (policyId) await prisma.slaPolicy.deleteMany({ where: { id: policyId } });
    await prisma.employeeSession.deleteMany({
      where: { employee_id: { in: [reader.id, manager.id] } },
    });
    await prisma.employeePermission.deleteMany({
      where: { employee_id: { in: [reader.id, manager.id] } },
    });
    await prisma.employee.deleteMany({ where: { id: { in: [reader.id, manager.id] } } });
    for (const permission of permissions) {
      if (permission.created) {
        await prisma.permission.delete({ where: { id: permission.id } });
      } else if (!permission.active || permission.deletedAt) {
        await prisma.permission.update({
          where: { id: permission.id },
          data: { active: permission.active, deletedAt: permission.deletedAt },
        });
      }
    }
  }
});
