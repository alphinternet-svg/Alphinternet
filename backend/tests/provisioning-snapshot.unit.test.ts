import assert from "node:assert/strict";
import test from "node:test";

import { assertOnuDeprovisionTarget } from "../src/modules/provisioning-worker.js";

const payload = {
  serialNumber: "HWTC01234567",
  oltId: "olt-1",
  ponPortId: "port-1",
  ponPortIndex: 2,
  ponBoard: 1,
  onuIndex: 7,
};

const releasedOnu = {
  serial_number: "HWTC01234567",
  olt_id: "olt-1",
  pon_port_id: "port-1",
  customer_id: null,
  customer_service_id: null,
};

test("ONU deprovisioning requires and returns the immutable target snapshot", () => {
  assert.deepEqual(assertOnuDeprovisionTarget(payload, releasedOnu), payload);
});

test("ONU deprovisioning rejects incomplete snapshots and changed live targets", () => {
  assert.throws(() => assertOnuDeprovisionTarget({ ...payload, ponPortIndex: null }, releasedOnu));
  assert.throws(() =>
    assertOnuDeprovisionTarget(payload, { ...releasedOnu, serial_number: "OTHER-SERIAL" }),
  );
  assert.throws(() =>
    assertOnuDeprovisionTarget(payload, { ...releasedOnu, customer_id: "new-customer" }),
  );
  assert.throws(() =>
    assertOnuDeprovisionTarget(payload, { ...releasedOnu, pon_port_id: "different-port" }),
  );
});
