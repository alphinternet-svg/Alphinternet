import assert from "node:assert/strict";
import test from "node:test";

import {
  decryptNasSharedSecret,
  encryptNasSharedSecret,
} from "../src/modules/radius.prisma-repository.js";
import { createMockRadiusRepository } from "../src/modules/radius.mock-repository.js";
import { RadiusService } from "../src/modules/radius.service.js";
import type {
  NasCommandClient,
  NasCommandRequest,
} from "../src/integrations/mikrotik/mikrotik.types.js";

test("NAS shared secrets are authenticated ciphertext and round-trip without plaintext storage", () => {
  const secret = "device-specific-radius-secret";
  const encrypted = encryptNasSharedSecret(secret);
  assert.notEqual(encrypted, secret);
  assert.match(encrypted, /^v1\.[a-f0-9]+\.[a-f0-9]+\.[a-f0-9]+$/);
  assert.equal(decryptNasSharedSecret(encrypted), secret);
});

test("NAS shared secret ciphertext rejects tampering", () => {
  const encrypted = encryptNasSharedSecret("device-specific-radius-secret");
  const parts = encrypted.split(".");
  parts[3] = `${parts[3]}00`;
  assert.throws(() => decryptNasSharedSecret(parts.join(".")), {
    code: "nas_secret_decryption_failed",
  });
});

test("NAS commands use the configured device secret rather than a global secret", async () => {
  const repository = createMockRadiusRepository();
  const device = await repository.createNasDevice({
    businessId: "NAS-SECRET-TEST",
    identifier: "nas-secret-test",
    name: "NAS Secret Test",
    sharedSecret: "nas-only-secret",
  });
  let command: NasCommandRequest | undefined;
  const client: NasCommandClient = {
    health: async () => ({ ok: true, source: "mock", configured: true, message: "test" }),
    sendCommand: async (request) => {
      command = request;
      return {
        delivered: true,
        simulated: true,
        action: request.action,
        nasDeviceId: request.target.nasDeviceId,
        nasIdentifier: request.target.nasIdentifier,
        source: "mock",
        message: "simulated",
      };
    },
  };
  const service = new RadiusService(repository, client);
  await service.sendCoa({ nasDeviceId: device.id, username: "test-user" });
  assert.equal(command?.target.secret, "nas-only-secret");
});

test("CoA and PoD resolve the device-specific secret by NAS IP", async () => {
  const repository = createMockRadiusRepository();
  const device = await repository.createNasDevice({
    businessId: "NAS-IP-SECRET-TEST",
    identifier: "nas-ip-secret-test",
    name: "NAS IP Secret Test",
    host: "192.0.2.41",
    sharedSecret: "nas-ip-only-secret",
  });
  const commands: NasCommandRequest[] = [];
  const client: NasCommandClient = {
    health: async () => ({ ok: true, source: "mock", configured: true, message: "test" }),
    sendCommand: async (request) => {
      commands.push(request);
      return {
        delivered: true,
        simulated: true,
        action: request.action,
        nasDeviceId: request.target.nasDeviceId,
        nasIdentifier: request.target.nasIdentifier,
        source: "mock",
        message: "simulated",
      };
    },
  };
  const service = new RadiusService(repository, client);

  await service.sendCoa({ nasIpAddress: device.host!, username: "test-user" });
  await service.sendDisconnect({ nasIpAddress: device.host!, username: "test-user" });

  assert.deepEqual(
    commands.map(({ action, target }) => ({
      action,
      id: target.nasDeviceId,
      secret: target.secret,
    })),
    [
      { action: "coa", id: device.id, secret: "nas-ip-only-secret" },
      { action: "disconnect", id: device.id, secret: "nas-ip-only-secret" },
    ],
  );
});

test("CoA and PoD fail closed when the resolved NAS has no device secret", async () => {
  const repository = createMockRadiusRepository();
  const device = await repository.createNasDevice({
    businessId: "NAS-MISSING-SECRET-TEST",
    identifier: "nas-missing-secret-test",
    name: "NAS Missing Secret Test",
    host: "192.0.2.42",
  });
  const client: NasCommandClient = {
    health: async () => ({ ok: true, source: "mock", configured: true, message: "test" }),
    sendCommand: async () => {
      throw new Error("dispatch should not run");
    },
  };
  const service = new RadiusService(repository, client);

  await assert.rejects(service.sendCoa({ nasDeviceId: device.id }), {
    code: "nas_device_secret_required",
  });
  await assert.rejects(service.sendDisconnect({ nasIpAddress: device.host! }), {
    code: "nas_device_secret_required",
  });
});

test("NAS secret references resolve only the referenced environment variable", async () => {
  const referenceName = `NAS_TEST_SECRET_${Date.now()}`;
  const expectedSecret = "referenced-device-secret";
  process.env[referenceName] = expectedSecret;
  try {
    const repository = createMockRadiusRepository();
    const device = await repository.createNasDevice({
      businessId: "NAS-SECRET-REFERENCE-TEST",
      identifier: "nas-secret-reference-test",
      name: "NAS Secret Reference Test",
      host: "192.0.2.43",
      secretReference: `env:${referenceName}`,
    });
    let dispatchedSecret: string | null | undefined;
    const service = new RadiusService(repository, {
      health: async () => ({ ok: true, source: "mock", configured: true, message: "test" }),
      sendCommand: async (request) => {
        dispatchedSecret = request.target.secret;
        return {
          delivered: true,
          simulated: true,
          action: request.action,
          nasDeviceId: request.target.nasDeviceId,
          nasIdentifier: request.target.nasIdentifier,
          source: "mock",
          message: "simulated",
        };
      },
    });

    await service.sendCoa({ nasDeviceId: device.id, username: "test-user" });
    assert.equal(dispatchedSecret, expectedSecret);
  } finally {
    delete process.env[referenceName];
  }
});
