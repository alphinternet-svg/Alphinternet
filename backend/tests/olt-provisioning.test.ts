import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { HuaweiGponAdapter } from "../src/integrations/olt/huawei-gpon.adapter.js";
import { DryRunOltAdapter } from "../src/integrations/olt/dry-run-olt.adapter.js";
import { getOltDriver } from "../src/integrations/olt/olt-driver.factory.js";
import { VsolBdcomGponAdapter } from "../src/integrations/olt/vsol-bdcom-gpon.adapter.js";
import { prisma } from "../src/database/prisma.js";
import {
  executeProvisioningTask,
  runProvisioningTaskBatch,
} from "../src/modules/provisioning-worker.js";

const sampleOlt = {
  id: "olt-1",
  name: "POP-A-OLT-1",
  vendor: "HUAWEI",
  managementIp: "192.168.1.10",
  sshPort: 22,
  credentialRef: "env:OLT_POP_A_CREDS",
  driverMode: "dry-run",
};

const sampleOnu = {
  id: "onu-1",
  serialNumber: "HWTC12345678",
  macAddress: "AA:BB:CC:DD:EE:FF",
  model: "EG8145V5",
  ponBoard: 1,
  ponPortIndex: 2,
  onuIndex: 5,
  lineProfile: "LINE-100M",
  serviceProfile: "SRV-INTERNET",
  vlanId: 200,
};

test("HuaweiGponAdapter generates MA5800 ont-add and service-port commands", () => {
  const adapter = new HuaweiGponAdapter();
  const { commands, ontId, vlan } = adapter.generateProvisionCommands({
    olt: sampleOlt,
    onu: sampleOnu,
  });

  assert.equal(ontId, 5);
  assert.equal(vlan, 200);
  assert.ok(commands.some((cmd) => cmd === "interface gpon 0/1"));
  assert.ok(
    commands.some((cmd) =>
      cmd.includes(
        'ont add 2 5 sn-auth "HWTC12345678" omci ont-lineprofile-name "LINE-100M" ont-srvprofile-name "SRV-INTERNET"',
      ),
    ),
  );
  assert.ok(
    commands.some((cmd) =>
      cmd.includes("service-port vlan 200 gpon 0/1/2 ont 5 gemport 1 multi-service user-vlan 200"),
    ),
  );
});

test("VsolBdcomGponAdapter generates ONU bind and UNI VLAN commands", () => {
  const adapter = new VsolBdcomGponAdapter("VSOL");
  const { commands, ontId } = adapter.generateProvisionCommands({
    olt: { ...sampleOlt, vendor: "VSOL" },
    onu: { ...sampleOnu, serialNumber: "VSOL99887766" },
  });

  assert.equal(ontId, 5);
  assert.ok(commands.some((cmd) => cmd === "interface gpon-olt 0/1/2"));
  assert.ok(commands.some((cmd) => cmd.includes('onu 5 type "EG8145V5" sn "VSOL99887766"')));
  assert.ok(commands.some((cmd) => cmd.includes('onu 5 profile line "LINE-100M" service "SRV-INTERNET"')));
  assert.ok(commands.some((cmd) => cmd.includes("onu 5 port 1 vlan mode tag 200")));
});

test("DryRunOltAdapter rejects invalid PON ports and live mode rejects missing credentials", async () => {
  const dryRun = new DryRunOltAdapter("HUAWEI");
  await assert.rejects(
    () =>
      dryRun.authorizeAndProvisionOnu({
        olt: sampleOlt,
        onu: { ...sampleOnu, ponPortIndex: 0 },
      }),
    /PON port index/,
  );

  const huawei = new HuaweiGponAdapter();
  await assert.rejects(
    () =>
      huawei.authorizeAndProvisionOnu({
        olt: { ...sampleOlt, credentialRef: null, managementIp: null, ipAddress: null },
        onu: sampleOnu,
        dryRun: false,
      }),
    /management IP|credential_ref/,
  );

  const vsol = new VsolBdcomGponAdapter("BDCOM");
  await assert.rejects(
    () =>
      vsol.authorizeAndProvisionOnu({
        olt: { ...sampleOlt, vendor: "BDCOM", credentialRef: "" },
        onu: sampleOnu,
        dryRun: false,
      }),
    /credential_ref/,
  );
});

test("getOltDriver defaults to dry-run regardless of vendor label", async () => {
  const driver = getOltDriver("HUAWEI", "live");
  // HARDWARE_PROVISIONING_MODE defaults to dry-run in tests/CI, so live device mode is refused.
  assert.equal(driver.constructor.name, "DryRunOltAdapter");
  const result = await driver.authorizeAndProvisionOnu({
    olt: sampleOlt,
    onu: sampleOnu,
  });
  assert.equal(result.simulated, true);
  assert.match(result.message, /DRY-RUN/);
  assert.ok(result.commandsExecuted.length > 0);
});

test("PROVISION_ONU worker is idempotent and updates OnuDevice.provisioning_state", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `OLT-CUST-${suffix}`, name: "OLT Provision Customer", type: "HOME" },
    select: { id: true },
  });
  const olt = await prisma.oltDevice.create({
    data: {
      business_id: `OLT-DEV-${suffix}`,
      name: `OLT-${suffix}`,
      vendor: "HUAWEI",
      management_ip: "10.0.0.50",
      ssh_port: 22,
      credential_ref: "env:TEST_OLT_CREDS",
      driver_mode: "dry-run",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const pon = await prisma.ponPort.create({
    data: {
      olt_id: olt.id,
      name: "PON 1/1/1",
      port_index: 1,
      capacity: 64,
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const serial = `HWTC${suffix.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const onu = await prisma.onuDevice.create({
    data: {
      business_id: `ONU-${suffix}`,
      serial_number: serial,
      status: "ASSIGNED",
      provisioning_state: "UNREGISTERED",
      customer_id: customer.id,
      olt_id: olt.id,
      pon_port_id: pon.id,
      pon_board: 1,
      onu_index: 3,
      line_profile: "DEFAULT-LINE",
      service_profile: "DEFAULT-SRV",
      vlan_id: 100,
    },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PROV-ONU-${suffix}`,
      customer_id: customer.id,
      action: "PROVISION_ONU",
      status: "PENDING",
      idempotency_key: `PROV_ONU_${onu.id}_test`,
      payload: {
        onuId: onu.id,
        serialNumber: serial,
        oltId: olt.id,
        ponPortId: pon.id,
        ponBoard: 1,
        onuIndex: 3,
        lineProfile: "DEFAULT-LINE",
        serviceProfile: "DEFAULT-SRV",
        vlanId: 100,
      },
    },
    select: { id: true, business_id: true },
  });

  try {
    const first = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: (claimed) => executeProvisioningTask(claimed),
    });
    assert.deepEqual(first.completed, [task.business_id]);

    const provisioned = await prisma.onuDevice.findUniqueOrThrow({ where: { id: onu.id } });
    assert.equal(provisioned.provisioning_state, "PROVISIONED");
    assert.equal(provisioned.status, "PROVISIONED");
    assert.equal(provisioned.onu_index, 3);

    const completed = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(completed.status, "COMPLETED");
    assert.match(completed.result_message ?? "", /Huawei|DRY-RUN|provisioned/i);

    // Re-running a completed task is skipped by the worker claim filter (idempotent at queue level).
    const second = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: (claimed) => executeProvisioningTask(claimed),
    });
    assert.deepEqual(second.completed, []);
    assert.deepEqual(second.skipped, []);
    assert.deepEqual(second.failed, []);
    assert.deepEqual(second.blocked, []);
    assert.deepEqual(second.retried, []);

    // A second PROVISION_ONU with a new task id against the same ONU remains safe/idempotent.
    const retryTask = await prisma.provisioningTask.create({
      data: {
        business_id: `PROV-ONU-RERUN-${suffix}`,
        customer_id: customer.id,
        action: "PROVISION_ONU",
        status: "PENDING",
        idempotency_key: `PROV_ONU_${onu.id}_rerun`,
        payload: {
          onuId: onu.id,
          serialNumber: serial,
          oltId: olt.id,
          ponPortId: pon.id,
        },
      },
      select: { id: true, business_id: true },
    });
    const rerun = await runProvisioningTaskBatch({
      taskIds: [retryTask.id],
      execute: (claimed) => executeProvisioningTask(claimed),
    });
    assert.deepEqual(rerun.completed, [retryTask.business_id]);
    await prisma.auditLog.deleteMany({ where: { entity_id: retryTask.id } });
    await prisma.provisioningTask.delete({ where: { id: retryTask.id } });
  } finally {
    await prisma.auditLog.deleteMany({ where: { entity_id: task.id } });
    await prisma.provisioningTask.deleteMany({
      where: { business_id: { in: [`PROV-ONU-${suffix}`, `PROV-ONU-RERUN-${suffix}`] } },
    });
    await prisma.onuDevice.delete({ where: { id: onu.id } }).catch(() => undefined);
    await prisma.ponPort.delete({ where: { id: pon.id } }).catch(() => undefined);
    await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
    await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
  }
});

test("PROVISION_ONU worker blocks when ONU lacks a valid PON port", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `OLT-BAD-${suffix}`, name: "OLT Bad Port Customer", type: "HOME" },
    select: { id: true },
  });
  const olt = await prisma.oltDevice.create({
    data: {
      business_id: `OLT-BAD-DEV-${suffix}`,
      name: `OLT-BAD-${suffix}`,
      vendor: "VSOL",
      driver_mode: "dry-run",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const onu = await prisma.onuDevice.create({
    data: {
      business_id: `ONU-BAD-${suffix}`,
      serial_number: `BAD${suffix.replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: "ASSIGNED",
      provisioning_state: "UNREGISTERED",
      customer_id: customer.id,
      olt_id: olt.id,
      // No pon_port_id and no valid index in payload
      onu_index: 1,
    },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `PROV-BAD-${suffix}`,
      customer_id: customer.id,
      action: "PROVISION_ONU",
      status: "PENDING",
      payload: { onuId: onu.id, oltId: olt.id },
    },
    select: { id: true, business_id: true },
  });

  try {
    const batch = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: (claimed) => executeProvisioningTask(claimed),
    });
    assert.deepEqual(batch.blocked, [task.business_id]);
    const persisted = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(persisted.status, "BLOCKED");
    assert.match(persisted.error_message ?? "", /PON port/i);
  } finally {
    await prisma.auditLog.deleteMany({ where: { entity_id: task.id } });
    await prisma.provisioningTask.delete({ where: { id: task.id } }).catch(() => undefined);
    await prisma.onuDevice.delete({ where: { id: onu.id } }).catch(() => undefined);
    await prisma.oltDevice.delete({ where: { id: olt.id } }).catch(() => undefined);
    await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
  }
});
