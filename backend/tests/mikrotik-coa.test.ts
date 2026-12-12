import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as dgram from "node:dgram";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  ATTR_ACCT_SESSION_ID,
  ATTR_FRAMED_IP_ADDRESS,
  ATTR_USER_NAME,
  ATTR_VENDOR_SPECIFIC,
  CODE_COA_ACK,
  CODE_COA_NAK,
  CODE_COA_REQUEST,
  CODE_DISCONNECT_ACK,
  MIKROTIK_ATTR_RATE_LIMIT,
  MikrotikCoaClient,
  VENDOR_ID_MIKROTIK,
} from "../src/integrations/mikrotik/mikrotik.client.js";
import { prisma } from "../src/database/prisma.js";
import {
  executeProvisioningTask,
  resolveRateLimit,
  runProvisioningTaskBatch,
} from "../src/modules/provisioning-worker.js";

const SECRET = "test-coa-secret";

function parseAttributes(packet: Buffer): Array<{ type: number; value: Buffer }> {
  const attrs: Array<{ type: number; value: Buffer }> = [];
  let offset = 20;
  while (offset + 2 <= packet.length) {
    const type = packet[offset] ?? 0;
    const length = packet[offset + 1] ?? 0;
    if (length < 2 || offset + length > packet.length) break;
    attrs.push({ type, value: packet.subarray(offset + 2, offset + length) });
    offset += length;
  }
  return attrs;
}

function buildResponse(code: number, request: Buffer, secret: string): Buffer {
  const identifier = request[1] ?? 0;
  const requestAuth = request.subarray(4, 20);
  const header = Buffer.alloc(20);
  header.writeUInt8(code, 0);
  header.writeUInt8(identifier, 1);
  header.writeUInt16BE(20, 2);
  const authenticator = crypto
    .createHash("md5")
    .update(Buffer.concat([header.subarray(0, 4), requestAuth, Buffer.from(secret, "utf8")]))
    .digest();
  authenticator.copy(header, 4);
  return header;
}

async function withMockNas(
  handler: (packet: Buffer, rinfo: dgram.RemoteInfo, socket: dgram.Socket) => void,
  run: (port: number) => Promise<void>,
): Promise<void> {
  const socket = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  const port = (socket.address() as dgram.AddressInfo).port;
  socket.on("message", (packet, rinfo) => handler(packet, rinfo, socket));
  try {
    await run(port);
  } finally {
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  }
}

test("resolveRateLimit builds MikroTik burst syntax from package payload", () => {
  assert.equal(
    resolveRateLimit({
      download_mbps: 50,
      upload_mbps: 50,
      burst_download_mbps: 75,
      burst_upload_mbps: 75,
      burst_threshold_download_mbps: 35,
      burst_threshold_upload_mbps: 35,
      burst_time_seconds: 10,
      priority: 8,
    }),
    "50M/50M 75M/75M 35M/35M 10/10 8",
  );
  assert.equal(resolveRateLimit({ speed: "100 Mbps" }), "100M/100M");
  assert.equal(resolveRateLimit(null, "Fiber 40M"), "40M/40M");
});

test("MikrotikCoaClient encodes RFC 5176 Code 43 with Mikrotik-Rate-Limit VSA", async () => {
  const rateLimit = "50M/50M 75M/75M 35M/35M 10/10 8";
  let seenPacket: Buffer | null = null;

  await withMockNas(
    (packet, rinfo, socket) => {
      seenPacket = Buffer.from(packet);
      const response = buildResponse(CODE_COA_ACK, packet, SECRET);
      socket.send(response, rinfo.port, rinfo.address);
    },
    async (port) => {
      const client = new MikrotikCoaClient("127.0.0.1", port, SECRET);
      const result = await client.sendCoARequest({
        nasHost: "127.0.0.1",
        nasPort: port,
        secret: SECRET,
        username: "pppoe-user-1",
        framedIp: "10.10.10.25",
        acctSessionId: "ACCT-SESSION-1",
        rateLimit,
        timeoutMs: 2000,
        retries: 0,
      });

      assert.equal(result.delivered, true);
      assert.equal(result.simulated, false);
      assert.equal(result.code, CODE_COA_ACK);
      assert.equal(result.source, "live");
    },
  );

  assert.ok(seenPacket);
  const packet = seenPacket!;
  assert.equal(packet[0], CODE_COA_REQUEST);
  assert.ok(packet.length >= 20);

  const attrs = parseAttributes(packet);
  const userName = attrs.find((attr) => attr.type === ATTR_USER_NAME);
  assert.equal(userName?.value.toString("utf8"), "pppoe-user-1");

  const framedIp = attrs.find((attr) => attr.type === ATTR_FRAMED_IP_ADDRESS);
  assert.ok(framedIp);
  assert.deepEqual([...framedIp!.value], [10, 10, 10, 25]);

  const sessionId = attrs.find((attr) => attr.type === ATTR_ACCT_SESSION_ID);
  assert.equal(sessionId?.value.toString("utf8"), "ACCT-SESSION-1");

  const vsa = attrs.find((attr) => attr.type === ATTR_VENDOR_SPECIFIC);
  assert.ok(vsa);
  assert.equal(vsa!.value.readUInt32BE(0), VENDOR_ID_MIKROTIK);
  assert.equal(vsa!.value[4], MIKROTIK_ATTR_RATE_LIMIT);
  const subLength = vsa!.value[5] ?? 0;
  assert.equal(vsa!.value.subarray(6, 4 + subLength).toString("utf8"), rateLimit);

  const header = Buffer.from(packet.subarray(0, 20));
  const attributeBytes = packet.subarray(20);
  const zeros = Buffer.alloc(16);
  header.fill(0, 4, 20);
  zeros.copy(header, 4);
  // Rebuild with zeros for Request Authenticator verification
  const forHash = Buffer.alloc(20);
  forHash.writeUInt8(CODE_COA_REQUEST, 0);
  forHash.writeUInt8(packet[1] ?? 0, 1);
  forHash.writeUInt16BE(packet.length, 2);
  const expectedAuth = crypto
    .createHash("md5")
    .update(Buffer.concat([forHash, attributeBytes, Buffer.from(SECRET, "utf8")]))
    .digest();
  assert.deepEqual([...packet.subarray(4, 20)], [...expectedAuth]);
});

test("MikrotikCoaClient returns CoA-NAK and Disconnect fallback still works", async () => {
  await withMockNas(
    (packet, rinfo, socket) => {
      const code = packet[0] === CODE_COA_REQUEST ? CODE_COA_NAK : CODE_DISCONNECT_ACK;
      const response = buildResponse(code, packet, SECRET);
      socket.send(response, rinfo.port, rinfo.address);
    },
    async (port) => {
      const client = new MikrotikCoaClient("127.0.0.1", port, SECRET);
      const coa = await client.sendCoARequest({
        nasHost: "127.0.0.1",
        nasPort: port,
        secret: SECRET,
        username: "pppoe-user-nak",
        rateLimit: "20M/20M",
        timeoutMs: 2000,
        retries: 0,
      });

      test("MikrotikCoaClient does not fall back to its global secret for a device dispatch", async () => {
        const client = new MikrotikCoaClient("127.0.0.1", 1812, "global-secret-must-not-be-used");
        await assert.rejects(
          client.sendCommand({
            target: {
              nasDeviceId: "nas-without-device-secret",
              nasIdentifier: "nas-without-device-secret",
              host: "127.0.0.1",
              vendor: "MIKROTIK",
            },
            action: "coa",
            username: "subscriber",
            rateLimit: "20M/20M",
          }),
          { code: "nas_device_configuration_required" },
        );
      });
      assert.equal(coa.delivered, false);
      assert.equal(coa.code, CODE_COA_NAK);

      const pod = await client.sendDisconnectRequest({
        nasHost: "127.0.0.1",
        nasPort: port,
        secret: SECRET,
        username: "pppoe-user-nak",
        acctSessionId: "SESSION-NAK-1",
        timeoutMs: 2000,
        retries: 0,
      });
      assert.equal(pod.delivered, true);
      assert.equal(pod.code, CODE_DISCONNECT_ACK);
      assert.equal(pod.action, "disconnect");
    },
  );
});

test("CHANGE_PACKAGE updates Mikrotik-Rate-Limit and completes under dry-run CoA", async () => {
  const suffix = randomUUID();
  const customer = await prisma.customer.create({
    data: { business_id: `COA-CUST-${suffix}`, name: "CoA Package Customer", type: "HOME" },
    select: { id: true },
  });
  const service = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "INTERNET",
      package_name: "50 Mbps Home",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const profile = await prisma.radiusProfile.create({
    data: {
      business_id: `COA-PROF-${suffix}`,
      name: `coa-profile-${suffix}`,
      bandwidth_profile: "20M/20M",
      vendor_attributes: { "Mikrotik-Rate-Limit": "20M/20M" },
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const user = await prisma.radiusUser.create({
    data: {
      business_id: `COA-USER-${suffix}`,
      username: `coa-user-${suffix}`,
      customer_id: customer.id,
      radius_profile_id: profile.id,
      password_hash: "hash",
      status: "ACTIVE",
    },
    select: { id: true },
  });
  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `COA-ENT-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      radius_user_id: user.id,
      radius_profile_id: profile.id,
      state: "ACTIVE",
    },
    select: { id: true },
  });
  const nas = await prisma.nasDevice.create({
    data: {
      business_id: `COA-NAS-${suffix}`,
      identifier: `coa-nas-${suffix}`,
      name: "CoA Test NAS",
      host: "127.0.0.1",
      enabled: true,
    },
    select: { id: true },
  });
  const session = await prisma.radiusAccountSession.create({
    data: {
      business_id: `COA-SESSION-${suffix}`,
      session_id: `coa-session-${suffix}`,
      radius_user_id: user.id,
      nas_device_id: nas.id,
      framed_ip: "10.20.30.40",
      state: "STARTED",
    },
    select: { id: true },
  });
  const task = await prisma.provisioningTask.create({
    data: {
      business_id: `COA-TASK-${suffix}`,
      customer_id: customer.id,
      customer_service_id: service.id,
      action: "CHANGE_PACKAGE",
      status: "PENDING",
      payload: {
        newPackage: "50 Mbps Home",
        download_mbps: 50,
        upload_mbps: 50,
        burst_download_mbps: 75,
        burst_upload_mbps: 75,
        burst_threshold_download_mbps: 35,
        burst_threshold_upload_mbps: 35,
        burst_time_seconds: 10,
        priority: 8,
        profileId: profile.id,
      },
    },
    select: { id: true, business_id: true },
  });

  try {
    const batch = await runProvisioningTaskBatch({
      taskIds: [task.id],
      execute: (claimed) =>
        executeProvisioningTask(claimed, {
          sendDisconnect: async () => ({
            delivered: true,
            simulated: true,
            action: "disconnect",
            nasDeviceId: nas.id,
            nasIdentifier: `coa-nas-${suffix}`,
            source: "mock",
            message: "Simulated disconnect.",
            code: 41,
          }),
          sendCoa: async () => ({
            delivered: true,
            simulated: true,
            action: "coa",
            nasDeviceId: nas.id,
            nasIdentifier: `coa-nas-${suffix}`,
            source: "mock",
            message: "Simulated CoA.",
            code: CODE_COA_ACK,
          }),
        }),
    });

    assert.deepEqual(batch.completed, [task.business_id]);
    const unchangedProfile = await prisma.radiusProfile.findUniqueOrThrow({
      where: { id: profile.id },
    });
    assert.equal(unchangedProfile.bandwidth_profile, "20M/20M");
    const updatedUser = await prisma.radiusUser.findUniqueOrThrow({ where: { id: user.id } });
    assert.notEqual(updatedUser.radius_profile_id, profile.id);
    const updatedProfile = await prisma.radiusProfile.findUniqueOrThrow({
      where: { id: updatedUser.radius_profile_id! },
    });
    assert.equal(updatedProfile.bandwidth_profile, "50M/50M 75M/75M 35M/35M 10/10 8");
    const attrs = updatedProfile.vendor_attributes as Record<string, unknown>;
    assert.equal(attrs["Mikrotik-Rate-Limit"], "50M/50M 75M/75M 35M/35M 10/10 8");
    assert.equal(
      (await prisma.radiusEntitlement.findUniqueOrThrow({ where: { id: entitlement.id } }))
        .radius_profile_id,
      updatedProfile.id,
    );

    const persisted = await prisma.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(persisted.status, "COMPLETED");
    assert.match(persisted.result_message ?? "", /Mikrotik-Rate-Limit/);
  } finally {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [{ entity_id: task.id }, { module: "provisioning", entity_type: "CHANGE_PACKAGE" }],
      },
    });
    await prisma.provisioningTask.delete({ where: { id: task.id } }).catch(() => undefined);
    await prisma.radiusAccountSession.delete({ where: { id: session.id } }).catch(() => undefined);
    await prisma.radiusEntitlement.delete({ where: { id: entitlement.id } }).catch(() => undefined);
    await prisma.nasDevice.delete({ where: { id: nas.id } }).catch(() => undefined);
    await prisma.radiusUser.delete({ where: { id: user.id } }).catch(() => undefined);
    await prisma.radiusProfile.deleteMany({
      where: { business_id: { startsWith: `PKG-${task.id}-` } },
    });
    await prisma.radiusProfile.delete({ where: { id: profile.id } }).catch(() => undefined);
    await prisma.customerService.delete({ where: { id: service.id } }).catch(() => undefined);
    await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
  }
});
