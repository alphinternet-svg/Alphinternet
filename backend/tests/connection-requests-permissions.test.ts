import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";

import { API_PERMISSION_CATALOG, requiredPermission } from "../src/security/authorization.js";

function request(method: string, workflowStatus?: string): Request {
  return {
    method,
    path: workflowStatus === undefined ? "/" : "/request-id",
    body: workflowStatus === undefined ? {} : { workflowStatus },
  } as Request;
}

test("connection request transitions use dedicated approval and installation permissions", () => {
  assert.equal(requiredPermission("connection_requests", request("GET")), "connections.read");
  assert.equal(
    requiredPermission("connection_requests", request("PATCH", "APPROVED")),
    "connections.approve",
  );
  assert.equal(
    requiredPermission("connection_requests", request("PATCH", "REJECTED")),
    "connections.approve",
  );
  for (const status of ["SCHEDULED", "INSTALLING", "COMPLETED"]) {
    assert.equal(
      requiredPermission("connection_requests", request("PATCH", status)),
      "connections.install",
    );
  }
  assert.equal(
    requiredPermission("connection_requests", request("PATCH", "UNDER_REVIEW")),
    "connections.manage",
  );
  const permissions = [
    "connections.read",
    "connections.manage",
    "connections.approve",
    "connections.install",
  ] as const;
  for (const permission of permissions) {
    assert.ok((API_PERMISSION_CATALOG as readonly string[]).includes(permission));
  }
});
