import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

import { requiredPermission } from "../src/security/authorization.js";
import { consumeEmployeeLoginRateLimit, consumePublicLeadRateLimit } from "../src/security/rate-limits.js";
import {
  assertEmployeeDestinationManagedBy,
  employeeScopeIsManagedBy,
} from "../src/modules/employee-scope.js";
import { EmployeeService } from "../src/modules/employee.service.js";
import type { EmployeeRepository } from "../src/modules/employee.types.js";
import { assertZabbixTransport, ZabbixClientError } from "../src/integrations/zabbix/zabbix.client.js";

function permissionRequest(method: string, path: string, baseUrl: string): Request {
  return { method, path, baseUrl } as Request;
}

test("procurement routes resolve permissions from their nested inventory mount", () => {
  const baseUrl = "/api/v1/inventory/procurement";
  assert.equal(
    requiredPermission("inventory", permissionRequest("POST", "/purchase-orders/po-1/approve", baseUrl)),
    "inventory.manage",
  );
  assert.equal(
    requiredPermission("inventory", permissionRequest("POST", "/purchase-orders/po-1/receive", baseUrl)),
    "inventory.manage",
  );
  assert.equal(
    requiredPermission("inventory", permissionRequest("POST", "/PURCHASE-ORDERS/po-1/APPROVE", baseUrl)),
    "inventory.manage",
  );
  assert.equal(
    requiredPermission("inventory", permissionRequest("POST", "/suppliers", baseUrl)),
    "inventory.create",
  );
});

test("inventory permissions still resolve for the main inventory mount", () => {
  assert.equal(
    requiredPermission("inventory", permissionRequest("POST", "/materials", "/api/v1/inventory")),
    "inventory.create",
  );
});

test("department manager destination scope rejects cross-department promotion and transfer", () => {
  const manager = { employeeId: "manager-1", departmentId: "dept-1", teamId: null };
  assert.equal(
    employeeScopeIsManagedBy(manager, {
      departmentId: "dept-1",
      departmentManagerId: "manager-1",
      teamId: "team-2",
      teamManagerId: "someone-else",
      teamDepartmentId: "dept-1",
    }),
    true,
  );
  assert.throws(
    () => assertEmployeeDestinationManagedBy(manager, {
      departmentId: "dept-2",
      departmentManagerId: "someone-else",
      teamId: "team-3",
      teamManagerId: "someone-else",
      teamDepartmentId: "dept-2",
    }),
    (error: unknown) =>
      error instanceof Error &&
      "statusCode" in error &&
      error.statusCode === 403 &&
      "code" in error &&
      error.code === "employee_destination_scope_forbidden",
  );
});

test("team manager destination scope is limited to the managed team", () => {
  const manager = { employeeId: "manager-1", departmentId: "dept-1", teamId: "team-1" };
  assert.equal(
    employeeScopeIsManagedBy(manager, {
      departmentId: "dept-1",
      departmentManagerId: "other-manager",
      teamId: "team-1",
      teamManagerId: "manager-1",
      teamDepartmentId: "dept-1",
    }),
    true,
  );
  assert.equal(
    employeeScopeIsManagedBy(manager, {
      departmentId: "dept-1",
      departmentManagerId: "other-manager",
      teamId: "team-2",
      teamManagerId: "other-manager",
      teamDepartmentId: "dept-1",
    }),
    false,
  );
});

test("employee service passes requested destination scope into authorization", async () => {
  const calls: unknown[][] = [];
  const repository = {
    authorize: async (...args: unknown[]) => { calls.push(args); },
    promoteEmployee: async () => ({}),
    transferEmployee: async () => ({}),
  } as unknown as EmployeeRepository;
  const service = new EmployeeService(repository);
  await service.promote("employee-1", {
    actorId: "manager-1",
    departmentId: "dept-2",
    teamId: "team-2",
    effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
    reason: "promotion",
  });
  await service.transfer("employee-1", {
    actorId: "manager-1",
    departmentId: "dept-2",
    teamId: "team-2",
    effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
    reason: "transfer",
  });
  assert.deepEqual(calls.map((args) => args[6]), [
    { departmentId: "dept-2", teamId: "team-2" },
    { departmentId: "dept-2", teamId: "team-2" },
  ]);
});

test("employee login rate limiting blocks repeated identifier and address attempts", () => {
  const identifier = `employee-${randomUUID()}`;
  const address = `192.0.2.${Math.floor(Math.random() * 250) + 1}`;
  const now = Date.now();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    assert.equal(consumeEmployeeLoginRateLimit(identifier, address, now).allowed, true);
  }
  const blocked = consumeEmployeeLoginRateLimit(identifier, address, now);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
});

test("public lead rate limiting returns a retry delay after the configured allowance", () => {
  const address = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
  const now = Date.now();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(consumePublicLeadRateLimit(address, now).allowed, true);
  }
  const blocked = consumePublicLeadRateLimit(address, now);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  assert.equal(consumePublicLeadRateLimit(address, now + 15 * 60 * 1000 + 1).allowed, true);
});

test("Zabbix client rejects insecure production transport", () => {
  assert.throws(
    () => assertZabbixTransport(new URL("http://monitoring.internal"), true, "production"),
    (error: unknown) => error instanceof ZabbixClientError && error.code === "zabbix_insecure_transport",
  );
  assert.throws(
    () => assertZabbixTransport(new URL("https://monitoring.internal"), false, "production"),
    (error: unknown) => error instanceof ZabbixClientError && error.code === "zabbix_insecure_transport",
  );
  assert.doesNotThrow(() =>
    assertZabbixTransport(new URL("https://monitoring.internal"), true, "production"),
  );
});
