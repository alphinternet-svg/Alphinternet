import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { env } from "../src/config/env.js";
import { DryRunOltAdapter } from "../src/integrations/olt/dry-run-olt.adapter.js";
import { HuaweiGponAdapter } from "../src/integrations/olt/huawei-gpon.adapter.js";
import { getOltDriver } from "../src/integrations/olt/olt-driver.factory.js";
import {
  assertOltManagementHost,
  resolveOltSshCredentials,
  Ssh2OltTransport,
  validateOltManagementCidrs,
  verifyOltHostKey,
  type OltSshExecution,
  type OltSshTransport,
} from "../src/integrations/olt/olt-ssh.transport.js";
import { VsolBdcomGponAdapter } from "../src/integrations/olt/vsol-bdcom-gpon.adapter.js";
import { ZteGponAdapter } from "../src/integrations/olt/zte-gpon.adapter.js";

const hostKey = Buffer.alloc(32, 7);
const hostKeySha256 = createHash("sha256").update(hostKey).digest("base64");
const credentialsJson = JSON.stringify({
  "vault:test-olt": {
    username: "olt-operator",
    password: "real-olt-secret",
    hostKeySha256,
  },
});
const olt = {
  id: "olt-live",
  name: "Live OLT",
  vendor: "HUAWEI",
  managementIp: "10.20.0.10",
  sshPort: 22,
  credentialRef: "vault:test-olt",
  driverMode: "live",
};
const onu = {
  id: "onu-live",
  serialNumber: "HWTC12345678",
  model: "EG8145V5",
  ponBoard: 1,
  ponPortIndex: 2,
  onuIndex: 5,
  lineProfile: "LINE-100M",
  serviceProfile: "SRV-INTERNET",
  vlanId: 200,
};

function hasMessage(pattern: RegExp) {
  return (error: unknown) => error instanceof Error && pattern.test(error.message);
}

test("OLT SSH accepts only approved literal IPv4 management hosts", () => {
  assert.doesNotThrow(() => assertOltManagementHost("10.20.0.10", ["10.0.0.0/8"]));
  assert.throws(() => assertOltManagementHost("olt.internal", ["10.0.0.0/8"]), /literal IP/);
  assert.throws(() => assertOltManagementHost("192.168.1.10", ["10.0.0.0/8"]), /outside/);
  assert.throws(() => assertOltManagementHost("2001:db8::1", ["10.0.0.0/8"]), /IPv4/);
  assert.throws(() => validateOltManagementCidrs([]), /not configured/);
  assert.throws(() => validateOltManagementCidrs(["2001:db8::/32"]), /invalid IPv4/);
  assert.throws(() => validateOltManagementCidrs(["10.0.0.0/99"]), /invalid IPv4/);
});

test("OLT SSH resolves vault and environment credentials and pins SHA256 host keys", () => {
  const vault = resolveOltSshCredentials("vault:test-olt", { credentialsJson });
  assert.equal(vault.username, "olt-operator");
  assert.equal(vault.password, "real-olt-secret");
  assert.equal(verifyOltHostKey(hostKey, vault.hostKeySha256), true);
  assert.equal(verifyOltHostKey(Buffer.alloc(32, 8), vault.hostKeySha256), false);

  const fromEnv = resolveOltSshCredentials("env:TEST_OLT_CREDENTIALS", {
    processEnv: {
      TEST_OLT_CREDENTIALS: JSON.stringify(JSON.parse(credentialsJson)["vault:test-olt"]),
    },
  });
  assert.equal(fromEnv.username, "olt-operator");
  assert.throws(() => resolveOltSshCredentials("file:/etc/passwd", { credentialsJson }), /env: or vault:/);
  assert.throws(() => resolveOltSshCredentials("vault:missing", { credentialsJson }), /could not be resolved/);
});

test("OLT SSH accepts PEM private keys and rejects placeholder or unsafe credentials", () => {
  const privateKey = [
    "-----BEGIN PRIVATE KEY-----",
    "YWJjZGVmZ2hpamtsbW5vcA==",
    "-----END PRIVATE KEY-----",
  ].join("\n");
  const resolved = resolveOltSshCredentials("vault:pem", {
    credentialsJson: JSON.stringify({
      "vault:pem": { username: "olt-operator", privateKey, hostKeySha256 },
    }),
  });
  assert.equal(resolved.privateKey, privateKey);

  for (const credential of [
    { username: "olt-operator", password: "changeme", hostKeySha256 },
    { username: "olt-operator", password: "bad\npassword", hostKeySha256 },
    { username: "olt-operator", password: "real-olt-secret", hostKeySha256: "bad-key" },
    { username: "olt-operator", hostKeySha256 },
    { username: "olt-operator", privateKey: "not-a-pem-key", hostKeySha256 },
  ]) {
    assert.throws(
      () =>
        resolveOltSshCredentials("vault:invalid", {
          credentialsJson: JSON.stringify({ "vault:invalid": credential }),
        }),
      /OLT SSH/,
    );
  }
});

test("OLT SSH transport rejects unsafe execution parameters before connecting", async () => {
  const transport = new Ssh2OltTransport({
    managementCidrs: ["10.0.0.0/8"],
    credentialsJson,
  });
  const execution: OltSshExecution = {
    host: "10.20.0.10",
    port: 22,
    credentialRef: "vault:test-olt",
    commands: ["enable"],
  };
  await assert.rejects(
    transport.execute({ ...execution, host: "192.168.1.10" }),
    /outside the approved/,
  );
  await assert.rejects(transport.execute({ ...execution, port: 0 }), /port is invalid/);
  await assert.rejects(transport.execute({ ...execution, commands: [] }), /batch size/);
  await assert.rejects(
    transport.execute({ ...execution, commands: Array.from({ length: 51 }, () => "enable") }),
    /batch size/,
  );
  await assert.rejects(
    transport.execute({ ...execution, commands: ["enable\nreboot"] }),
    /unsupported characters/,
  );
  await assert.rejects(
    transport.execute({ ...execution, commands: ["x".repeat(513)] }),
    /unsupported characters/,
  );
  assert.throws(
    () => new Ssh2OltTransport({ managementCidrs: ["10.0.0.0/8"], connectTimeoutMs: 1 }),
    /timeout or output limits/,
  );
});

test("OLT adapters reject command injection in serial, model, profile and VLAN fields", () => {
  for (const adapter of [
    new HuaweiGponAdapter(),
    new VsolBdcomGponAdapter("VSOL"),
    new ZteGponAdapter(),
  ]) {
    for (const invalid of [
      { serialNumber: 'HWTC123"; reboot' },
      { model: 'EG8145V5"; reboot' },
      { lineProfile: "LINE-100M; reboot" },
      { serviceProfile: "SRV-INTERNET\nreboot" },
      { vlanId: 4095 },
      { ponPortIndex: 65 },
    ]) {
      assert.throws(
        () => adapter.generateProvisionCommands({ olt, onu: { ...onu, ...invalid } }),
        /unsupported characters|integer between/,
      );
    }
  }
});

test("ZTE and VSOL adapters generate state, deprovision and bandwidth commands", () => {
  const zte = new ZteGponAdapter();
  const provision = zte.generateProvisionCommands({ olt, onu });
  assert.ok(provision.commands.includes("interface gpon-olt_1/1/2"));
  assert.ok(provision.commands.includes('onu 5 profile line "LINE-100M"'));
  assert.ok(provision.commands.includes('onu 5 profile service "SRV-INTERNET"'));
  assert.ok(zte.generateStateCommands({ olt, onu }, "deactivate").commands.includes("onu 5 admin-state down"));
  assert.ok(zte.generateStateCommands({ olt, onu }, "reactivate").commands.includes("onu 5 admin-state up"));
  assert.ok(zte.generateDeprovisionCommands({ olt, onu }).commands.includes("no onu 5"));
  assert.ok(zte.generateBandwidthCommands({ olt, onu }).commands.includes('onu 5 profile service "SRV-INTERNET"'));

  const vsol = new VsolBdcomGponAdapter("VSOL");
  assert.ok(vsol.generateStateCommands({ olt, onu }, "deactivate").commands.includes("onu 5 disable"));
  assert.ok(vsol.generateStateCommands({ olt, onu }, "reactivate").commands.includes("onu 5 enable"));
  assert.ok(vsol.generateDeprovisionCommands({ olt, onu }).commands.includes("no onu 5"));
});

test("injected OLT transports execute live by default and honor explicit dry-run", async () => {
  const executions: OltSshExecution[] = [];
  const transport: OltSshTransport = {
    async execute(execution) {
      executions.push(execution);
      return { transcript: "Command completed successfully." };
    },
  };
  for (const adapter of [
    new HuaweiGponAdapter(transport),
    new VsolBdcomGponAdapter("VSOL", transport),
    new ZteGponAdapter(transport),
  ]) {
    const provisioned = await adapter.authorizeAndProvisionOnu({ olt, onu });
    assert.equal(provisioned.simulated, false);
    assert.equal(provisioned.rawTranscript, "Command completed successfully.");
    assert.equal((await adapter.deactivateOnu({ olt, onu })).action, "deactivate");
    assert.equal((await adapter.reactivateOnu({ olt, onu })).action, "reactivate");
    assert.equal((await adapter.changeBandwidthProfile({ olt, onu })).action, "bandwidth-change");
    assert.equal((await adapter.deprovisionOnu({ olt, onu })).action, "deprovision");
    const beforeDryRun = executions.length;
    const dryRun = await adapter.authorizeAndProvisionOnu({ olt, onu, dryRun: true });
    assert.equal(dryRun.simulated, true);
    assert.equal(executions.length, beforeDryRun);
  }
  assert.equal(executions.length, 15);
  assert.ok(executions.every((execution) => execution.host === "10.20.0.10"));
  assert.ok(executions.every((execution) => execution.credentialRef === "vault:test-olt"));
});

test("live OLT factory selects supported SSH drivers and fails closed for unknown vendors", () => {
  const previousMode = env.HARDWARE_PROVISIONING_MODE;
  const transport: OltSshTransport = { execute: async () => ({ transcript: "OK" }) };
  try {
    env.HARDWARE_PROVISIONING_MODE = "live";
    assert.ok(getOltDriver("HUAWEI", "live", { transport }) instanceof HuaweiGponAdapter);
    assert.ok(getOltDriver("MA5800", "live", { transport }) instanceof HuaweiGponAdapter);
    assert.ok(getOltDriver("VSOL", "live", { transport }) instanceof VsolBdcomGponAdapter);
    assert.ok(getOltDriver("BDCOM", "live", { transport }) instanceof VsolBdcomGponAdapter);
    assert.ok(getOltDriver("ZTE", "live", { transport }) instanceof ZteGponAdapter);
    assert.throws(() => getOltDriver("UNKNOWN", "live", { transport }), /not supported/);
    assert.ok(getOltDriver("HUAWEI", "dry-run", { transport }) instanceof DryRunOltAdapter);
  } finally {
    env.HARDWARE_PROVISIONING_MODE = previousMode;
  }
});
