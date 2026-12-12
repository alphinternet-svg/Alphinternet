import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { env } from "../src/config/env.js";
import { app } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth-session.js";

type PermissionFixture = {
  id: string;
  created: boolean;
  originalState: { active: boolean; deletedAt: Date | null } | null;
};

async function ensurePermission(
  name: string,
  module: string,
  action: string,
): Promise<PermissionFixture> {
  const existing = await prisma.permission.findUnique({
    where: { name },
    select: { id: true, active: true, deletedAt: true },
  });
  if (!existing) {
    const permission = await prisma.permission.create({
      data: { name, module, action },
      select: { id: true },
    });
    return { id: permission.id, created: true, originalState: null };
  }
  if (!existing.active || existing.deletedAt) {
    await prisma.permission.update({
      where: { id: existing.id },
      data: { active: true, deletedAt: null },
    });
  }
  return {
    id: existing.id,
    created: false,
    originalState: { active: existing.active, deletedAt: existing.deletedAt },
  };
}

async function restorePermission(fixture: PermissionFixture): Promise<void> {
  await prisma.permission.update({
    where: { id: fixture.id },
    data: fixture.created
      ? { active: false, deletedAt: new Date() }
      : (fixture.originalState ?? {}),
  });
}

test("employee login creates a server-side session and protects internal APIs", async () => {
  assert.equal(env.EMPLOYEE_DATA_SOURCE, "database");
  await prisma.$connect();
  const suffix = randomUUID();
  const businessId = `EMP-AUTH-${suffix}`;
  const permissionName = `auth_test_${suffix}.read`;
  const password = `SessionTest-${randomUUID()}-Pass`;
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  const permission = await ensurePermission(permissionName, "auth_test", "read");
  const readPermission = await ensurePermission("employees.read", "employees", "read");
  const deactivatePermission = await ensurePermission(
    "employees.deactivate",
    "employees",
    "deactivate",
  );
  const leadCreatePermission = await ensurePermission("leads.create", "leads", "create");
  const managePermission = await ensurePermission("rbac.manage", "rbac", "manage");
  const lifecyclePermission = await ensurePermission("employees.manage", "employees", "manage");
  const roleCode = `AUTH_TEST_${suffix.replaceAll("-", "").slice(0, 20)}`;
  const role = await prisma.role.create({
    data: {
      code: roleCode,
      name: `Authentication test role ${suffix}`,
      scope: "TEST",
    },
    select: { id: true },
  });

  await prisma.rolePermission.create({
    data: { role_id: role.id, permission_id: permission.id },
  });
  await prisma.rolePermission.create({
    data: { role_id: role.id, permission_id: managePermission.id },
  });
  await prisma.rolePermission.create({
    data: { role_id: role.id, permission_id: lifecyclePermission.id },
  });
  await prisma.rolePermission.create({
    data: { role_id: role.id, permission_id: deactivatePermission.id },
  });
  const employee = await prisma.employee.create({
    data: {
      business_id: businessId,
      full_name: "Temporary Authentication Test",
      email: `auth-${suffix}@example.invalid`,
      password_hash: passwordHash,
      status: "ACTIVE",
      access_state: "ACTIVE",
      permissions: {
        create: [
          { permission_id: permission.id },
          { permission_id: deactivatePermission.id },
          { permission_id: leadCreatePermission.id },
        ],
      },
      roles: {
        create: { role_id: role.id },
      },
    },
    select: { id: true },
  });
  const adminBusinessId = `EMP-AUTH-ADMIN-${suffix}`;
  const adminPassword = `AuthAdmin-${randomUUID()}-Password`;
  const adminEmployee = await prisma.employee.create({
    data: {
      business_id: adminBusinessId,
      full_name: "Temporary Authentication Admin",
      email: `auth-admin-${suffix}@example.invalid`,
      password_hash: await bcrypt.hash(adminPassword, env.BCRYPT_ROUNDS),
      status: "ACTIVE",
      access_state: "ACTIVE",
      roles: { create: { role_id: role.id } },
    },
    select: { id: true },
  });
  const server = app.listen(0);
  let createdLeadBusinessId: string | undefined;
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: businessId, password }),
    });
    assert.equal(login.status, 200);
    const cookieHeader = login.headers.get("set-cookie");
    assert.ok(cookieHeader?.startsWith("alphinternet_session="));
    assert.match(cookieHeader, /HttpOnly/i);
    assert.match(cookieHeader, /SameSite=Lax/i);
    const cookie = cookieHeader.split(";")[0];
    const token = decodeURIComponent(cookie.slice("alphinternet_session=".length));
    const session = await prisma.employeeSession.findUnique({
      where: { token_hash: hashSessionToken(token) },
    });
    assert.ok(session);
    assert.notEqual(session.token_hash, token);

    const current = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(current.status, 200);
    const currentBody = (await current.json()) as {
      data: {
        employee: {
          businessId: string;
          permissions: string[];
          roles: string[];
          permissionSources: Array<{ permission: string; sources: string[] }>;
        };
      };
    };
    assert.equal(currentBody.data.employee.businessId, businessId);
    assert.ok(currentBody.data.employee.permissions.includes(permissionName));
    assert.ok(currentBody.data.employee.roles.includes(roleCode));
    assert.ok(
      currentBody.data.employee.permissionSources
        .find((item) => item.permission === permissionName)
        ?.sources.includes(`ROLE:${roleCode}`),
    );
    const protectedList = await fetch(`${baseUrl}/employees`, { headers: { cookie } });
    assert.equal(protectedList.status, 403);

    await prisma.employeePermission.create({
      data: { employee_id: employee.id, permission_id: readPermission.id },
    });
    const refreshedCurrent = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(refreshedCurrent.status, 200);
    const refreshedBody = (await refreshedCurrent.json()) as {
      data: {
        employee: {
          permissions: string[];
          permissionSources: Array<{ permission: string; sources: string[] }>;
        };
      };
    };
    assert.ok(refreshedBody.data.employee.permissions.includes("employees.read"));
    assert.ok(
      refreshedBody.data.employee.permissionSources
        .find((item) => item.permission === "employees.read")
        ?.sources.includes("DIRECT_EMPLOYEE_PERMISSION"),
    );
    const authorizedList = await fetch(`${baseUrl}/employees`, { headers: { cookie } });
    assert.equal(authorizedList.status, 200);

    const leadCreate = await fetch(`${baseUrl}/leads`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "Temporary authenticated lead create test",
        mobile: `+8801712${suffix.replaceAll("-", "").slice(0, 6)}`,
        email: `lead-${suffix}@example.invalid`,
        source: "Website",
        customerType: "HOME",
        area: "Test",
        notes: "Temporary strict-schema request test.",
      }),
    });
    const leadCreateText = await leadCreate.text();
    assert.equal(leadCreate.status, 201, leadCreateText);
    const leadCreateBody = JSON.parse(leadCreateText) as { data: { businessId: string } };
    createdLeadBusinessId = leadCreateBody.data.businessId;

    const logout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: { cookie },
    });
    assert.equal(logout.status, 200);
    const afterLogout = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(afterLogout.status, 401);
    const loggedOutSession = await prisma.employeeSession.findUnique({ where: { id: session.id } });
    assert.ok(loggedOutSession?.revoked_at);

    const invalidOrigin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://untrusted.example" },
      body: JSON.stringify({ identifier: businessId, password }),
    });
    assert.equal(invalidOrigin.status, 403);

    const secondLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: businessId, password }),
    });
    assert.equal(secondLogin.status, 200);
    const secondCookieHeader = secondLogin.headers.get("set-cookie");
    assert.ok(secondCookieHeader?.startsWith("alphinternet_session="));
    const secondCookie = secondCookieHeader.split(";")[0];
    const updatedPassword = `Updated-${randomUUID()}-Password`;
    const passwordChange = await fetch(`${baseUrl}/auth/change-password`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: secondCookie },
      body: JSON.stringify({ currentPassword: password, newPassword: updatedPassword }),
    });
    assert.equal(passwordChange.status, 200);
    const revokedByPasswordChange = await fetch(`${baseUrl}/auth/me`, {
      headers: { cookie: secondCookie },
    });
    assert.equal(revokedByPasswordChange.status, 401);
    const oldPasswordLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: businessId, password }),
    });
    assert.equal(oldPasswordLogin.status, 401);
    const updatedLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: businessId, password: updatedPassword }),
    });
    assert.equal(updatedLogin.status, 200);
    const updatedCookieHeader = updatedLogin.headers.get("set-cookie");
    assert.ok(updatedCookieHeader?.startsWith("alphinternet_session="));
    const updatedCookie = updatedCookieHeader.split(";")[0];

    const beforeDeactivation = await prisma.employee.findUnique({
      where: { id: employee.id },
      select: { status: true, business_id: true },
    });
    assert.deepEqual(beforeDeactivation, { status: "ACTIVE", business_id: businessId });
    const adminLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: adminBusinessId, password: adminPassword }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookieHeader = adminLogin.headers.get("set-cookie");
    assert.ok(adminCookieHeader?.startsWith("alphinternet_session="));
    const adminCookie = adminCookieHeader.split(";")[0];
    const deactivate = await fetch(`${baseUrl}/employees/${businessId}/deactivate`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ reason: "Temporary auth integration test." }),
    });
    assert.equal(deactivate.status, 200, await deactivate.text());
    const revokedSession = await fetch(`${baseUrl}/auth/me`, {
      headers: { cookie: updatedCookie },
    });
    assert.equal(revokedSession.status, 401);
    const inactiveLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.AUTH_ALLOWED_ORIGINS[0] ?? "" },
      body: JSON.stringify({ identifier: businessId, password: updatedPassword }),
    });
    assert.equal(inactiveLogin.status, 401);
    const history = await prisma.employeeHistory.findFirst({
      where: { employee_id: employee.id },
      orderBy: { createdAt: "desc" },
    });
    assert.equal(history?.event, "EMPLOYEE_STATUS_CHANGED");
    const audit = await prisma.auditLog.findFirst({
      where: {
        module: "employees",
        entity_type: "Employee",
        entity_id: businessId,
      },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(audit);
  } finally {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    await prisma.employeeSession.updateMany({
      where: { employee_id: employee.id, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    if (createdLeadBusinessId) {
      await prisma.lead.updateMany({
        where: { business_id: createdLeadBusinessId },
        data: { deletedAt: new Date() },
      });
    }
    await prisma.employeeSession.updateMany({
      where: { employee_id: adminEmployee.id, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    await prisma.employeeRole.updateMany({
      where: { employee_id: employee.id, role_id: role.id, active: true },
      data: { active: false, revoked_at: new Date() },
    });
    await prisma.employeePermission.updateMany({
      where: { employee_id: employee.id, active: true },
      data: { active: false, revoked_at: new Date() },
    });
    await prisma.employee.update({
      where: { id: employee.id },
      data: {
        status: "INACTIVE",
        access_state: "INACTIVE",
        session_revoked: true,
        panel_access_revoked: true,
        deletedAt: new Date(),
      },
    });
    await prisma.employeeRole.updateMany({
      where: { employee_id: adminEmployee.id, role_id: role.id, active: true },
      data: { active: false, revoked_at: new Date() },
    });
    await prisma.employee.update({
      where: { id: adminEmployee.id },
      data: {
        status: "INACTIVE",
        access_state: "INACTIVE",
        session_revoked: true,
        panel_access_revoked: true,
        deletedAt: new Date(),
      },
    });
    await prisma.role.update({
      where: { id: role.id },
      data: { active: false, deletedAt: new Date() },
    });
    await restorePermission(permission);
    await restorePermission(readPermission);
    await restorePermission(deactivatePermission);
    await restorePermission(leadCreatePermission);
    await restorePermission(managePermission);
    await restorePermission(lifecyclePermission);
  }
});

test("public lead creation reaches server validation without employee authentication", async () => {
  const server = app.listen(0);
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const headers = new Headers({ "content-type": "application/json" });
    const allowedOrigin = env.AUTH_ALLOWED_ORIGINS[0];
    if (allowedOrigin) headers.set("origin", allowedOrigin);
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/leads`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error?: string };
    assert.equal(body.error, "invalid_lead");
  } finally {
    server.close();
    await once(server, "close");
  }
});
