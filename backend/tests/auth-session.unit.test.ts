import assert from "node:assert/strict";
import { EmployeeStatus } from "@prisma/client";
import test from "node:test";

import {
  createSessionToken,
  employeeCanAuthenticate,
  hashSessionToken,
  type EmployeeAuthenticationState,
} from "../src/modules/auth-session.js";

const activeEmployee: EmployeeAuthenticationState = {
  status: EmployeeStatus.ACTIVE,
  access_state: "ACTIVE",
  session_revoked: false,
  panel_access_revoked: false,
  vpn_access_revoked: false,
  terminated_at: null,
  deletedAt: null,
  user: { is_active: true, deletedAt: null },
};

test("employee sessions use random opaque tokens and deterministic hashes", () => {
  const first = createSessionToken();
  const second = createSessionToken();
  assert.notEqual(first, second);
  assert.equal(first.length, 43);
  assert.equal(hashSessionToken(first), hashSessionToken(first));
  assert.notEqual(hashSessionToken(first), first);
  assert.equal(hashSessionToken(first).length, 64);
});

test("only active, unrevoked employee accounts are session eligible", () => {
  assert.equal(employeeCanAuthenticate(activeEmployee), true);
  assert.equal(
    employeeCanAuthenticate({ ...activeEmployee, status: EmployeeStatus.INACTIVE }),
    false,
  );
  assert.equal(
    employeeCanAuthenticate({ ...activeEmployee, status: EmployeeStatus.TERMINATED }),
    false,
  );
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, access_state: "INACTIVE" }), false);
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, session_revoked: true }), false);
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, panel_access_revoked: true }), false);
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, vpn_access_revoked: true }), false);
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, terminated_at: new Date() }), false);
  assert.equal(employeeCanAuthenticate({ ...activeEmployee, deletedAt: new Date() }), false);
  assert.equal(
    employeeCanAuthenticate({ ...activeEmployee, user: { is_active: false, deletedAt: null } }),
    false,
  );
  assert.equal(
    employeeCanAuthenticate({
      ...activeEmployee,
      user: { is_active: true, deletedAt: new Date() },
    }),
    false,
  );
});
