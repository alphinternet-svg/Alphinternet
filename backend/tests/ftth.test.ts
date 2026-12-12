import assert from "node:assert/strict";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { ftthService, FtthServiceError } from "../src/modules/ftth.service.js";

test("FTTH creates OLT device and auto-generates configured PON ports", async () => {
  const olt = await ftthService.createOlt({
    name: `OLT-TEST-${Date.now()}`,
    vendor: "HUAWEI",
    model: "MA5800-X7",
    portCount: 4,
  });

  assert.ok(olt.id);
  assert.equal(olt.vendor, "HUAWEI");
  assert.ok(olt.business_id.startsWith("OLT-"));

  const ports = await ftthService.listPonPorts(olt.id);
  assert.equal(ports.length, 4);
  assert.equal(ports[0].name, "PON 1/1/1");
  assert.equal(ports[0].capacity, 64);
  assert.equal(ports[0].isFull, false);

  // Cleanup
  await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
});

test("FTTH creates splitters and validates PON port associations", async () => {
  const olt = await ftthService.createOlt({
    name: `OLT-SPLIT-${Date.now()}`,
    portCount: 2,
  });
  const ports = await ftthService.listPonPorts(olt.id);

  const splitter = await ftthService.createSplitter({
    name: `FDP-TEST-${Date.now()}`,
    ponPortId: ports[0].id,
    ratio: "1:8",
    capacity: 8,
    location: "Sector 4 Cabinet A",
  });

  assert.ok(splitter.id);
  assert.ok(splitter.business_id.startsWith("FDP-"));
  assert.equal(splitter.capacity, 8);

  const list = await ftthService.listSplitters({ ponPortId: ports[0].id });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, splitter.id);
  assert.equal(list[0].availableCapacity, 8);

  // Cleanup
  await prisma.fiberSplitter.delete({ where: { id: splitter.id } }).catch(() => undefined);
  await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
});

test("FTTH manages ONU lifecycle: creation, duplicate serial rejection, assignment, and capacity limits", async () => {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-FTTH-${Date.now()}`,
      name: "FTTH Test Customer",
      type: "HOME",
      status: "ACTIVE",
    },
  });

  const serial = `HWTC${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

  // Create in-stock ONU
  const onu = await ftthService.createOnu({
    serialNumber: serial,
    model: "EchoLife EG8145V5",
    vendor: "Huawei",
  });

  assert.equal(onu.status, "IN_STOCK");
  assert.equal(onu.serial_number, serial);

  // Rejects duplicate serial
  await assert.rejects(
    () =>
      ftthService.createOnu({
        serialNumber: serial,
        model: "Duplicate",
      }),
    (error: unknown) => error instanceof FtthServiceError && error.code === "onu_duplicate_serial",
  );

  // Create small capacity PON port (capacity 1) to test capacity limit
  const olt = await ftthService.createOlt({
    name: `OLT-CAP-${Date.now()}`,
    portCount: 0,
  });
  const port = await ftthService.createPonPort({
    oltId: olt.id,
    name: "PON 1/1/1",
    portIndex: 1,
    capacity: 1, // Only 1 ONU allowed
  });

  // Assign ONU to customer and port
  const assigned = await ftthService.assignOnu({
    onuId: onu.id,
    customerId: customer.id,
    oltId: olt.id,
    ponPortId: port.id,
    reason: "New FTTH connection",
  });

  assert.equal(assigned.status, "ASSIGNED");
  assert.equal(assigned.customer_id, customer.id);
  assert.equal(assigned.pon_port_id, port.id);

  // Create 2nd ONU and attempt to assign to the now-full PON port
  const serial2 = `HWTC${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  const onu2 = await ftthService.createOnu({
    serialNumber: serial2,
    model: "EchoLife EG8145V5",
  });

  await assert.rejects(
    () =>
      ftthService.assignOnu({
        onuId: onu2.id,
        customerId: customer.id,
        oltId: olt.id,
        ponPortId: port.id,
      }),
    (error: unknown) => error instanceof FtthServiceError && error.code === "ftth_pon_port_full",
  );

  // Cleanup
  await prisma.onuDevice.delete({ where: { id: onu.id } }).catch(() => undefined);
  await prisma.onuDevice.delete({ where: { id: onu2.id } }).catch(() => undefined);
  await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
  await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
});

test("FTTH handles equipment replacement: swap faulty ONU with replacement ONU", async () => {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-REP-${Date.now()}`,
      name: "Replacement Test Customer",
      type: "HOME",
      status: "ACTIVE",
    },
  });

  const olt = await ftthService.createOlt({
    name: `OLT-REP-${Date.now()}`,
    portCount: 1,
  });
  const ports = await ftthService.listPonPorts(olt.id);

  const faultySerial = `HWTC${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  const replaceSerial = `HWTC${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

  const faultyOnu = await ftthService.createOnu({ serialNumber: faultySerial, model: "OldModel" });
  const newOnu = await ftthService.createOnu({ serialNumber: replaceSerial, model: "NewModel" });

  // Initially assign faulty ONU to customer
  await ftthService.assignOnu({
    onuId: faultyOnu.id,
    customerId: customer.id,
    oltId: olt.id,
    ponPortId: ports[0].id,
    reason: "Initial deployment",
  });

  // Perform equipment replacement
  const replacementResult = await ftthService.replaceOnu({
    currentOnuId: faultyOnu.id,
    replacementOnuId: newOnu.id,
    reason: "Optical transceiver failure (Rx power loss)",
  });

  assert.equal(replacementResult.retired.status, "FAULTY");
  assert.equal(replacementResult.retired.customer_id, null);

  assert.equal(replacementResult.deployed.status, "ASSIGNED");
  assert.equal(replacementResult.deployed.customer_id, customer.id);
  assert.equal(replacementResult.deployed.pon_port_id, ports[0].id);
  const replacementDeprovision = await prisma.provisioningTask.findUniqueOrThrow({
    where: { idempotency_key: `REPLACE_DEPROVISION_ONU_${faultyOnu.id}_${newOnu.id}` },
  });
  assert.deepEqual(replacementDeprovision.payload, {
    onuId: faultyOnu.id,
    serialNumber: faultySerial,
    oltId: olt.id,
    ponPortId: ports[0].id,
    ponPortIndex: ports[0].port_index,
    ponBoard: 1,
    onuIndex: 1,
    replacementOnuId: newOnu.id,
  });

  // Check history of replacement ONU
  const history = await prisma.onuAssignmentHistory.findMany({
    where: { onu_id: newOnu.id },
  });
  assert.equal(history.length, 1);
  assert.equal(history[0].action, "REPLACED");
  assert.equal(history[0].replaced_onu_id, faultyOnu.id);

  // Release replacement ONU back to stock
  const released = await ftthService.releaseOnu({
    onuId: newOnu.id,
    reason: "Service disconnected",
  });
  assert.equal(released.status, "IN_STOCK");
  assert.equal(released.customer_id, null);
  const releaseDeprovision = await prisma.provisioningTask.findFirstOrThrow({
    where: {
      action: "DEPROVISION_ONU",
      customer_id: customer.id,
      payload: { path: ["onuId"], equals: newOnu.id },
    },
  });
  assert.equal(
    (releaseDeprovision.payload as { ponPortIndex: number }).ponPortIndex,
    ports[0].port_index,
  );

  // Cleanup
  await prisma.provisioningTask.deleteMany({
    where: {
      id: { in: [replacementDeprovision.id, releaseDeprovision.id] },
    },
  });
  await prisma.onuDevice.delete({ where: { id: faultyOnu.id } }).catch(() => undefined);
  await prisma.onuDevice.delete({ where: { id: newOnu.id } }).catch(() => undefined);
  await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
  await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
});
