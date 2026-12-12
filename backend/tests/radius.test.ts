import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ServiceLifecycleStatus } from "@prisma/client";

import { prisma } from "../src/database/prisma.js";
import { RadiusService, RadiusServiceError } from "../src/modules/radius.service.js";
import { createMockRadiusRepository } from "../src/modules/radius.mock-repository.js";
import { createPrismaRadiusRepository } from "../src/modules/radius.prisma-repository.js";
import { MockNasCommandClient } from "../src/integrations/mikrotik/mikrotik.mock.js";
import type {
  AuthenticationRequest,
  AuthorizationRequest,
  RadiusProfileInput,
  RadiusUserInput,
  NasDeviceInput,
  RadiusEntitlementInput,
  RadiusAccountingRecordInput,
} from "../src/modules/radius.types.js";

test("RADIUS Module - Identity: create subscriber RADIUS identity", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    fullName: "Test User",
    password: "securepassword123",
    status: "ACTIVE",
  };

  const user = await service.createUser(input);

  assert.strictEqual(user.username, "testuser");
  assert.strictEqual(user.fullName, "Test User");
  assert.strictEqual(user.status, "ACTIVE");
});

test("RADIUS Module - Identity: reject duplicate identity", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    fullName: "Test User",
    status: "ACTIVE",
  };

  await service.createUser(input);

  await assert.rejects(
    async () => await service.createUser(input),
    (error: Error) => {
      assert.ok(error.message.includes("Username already exists"));
      return true;
    },
  );
});

test("RADIUS Module - Identity: disable/enable user", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    status: "ACTIVE",
  };

  const user = await service.createUser(input);
  const disabled = await service.updateUser(user.id, { status: "DISABLED" });

  assert.strictEqual(disabled.status, "DISABLED");

  const enabled = await service.updateUser(user.id, { status: "ACTIVE" });
  assert.strictEqual(enabled.status, "ACTIVE");
});

test("RADIUS Module - Authentication: authenticate valid credentials", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    bandwidthProfile: "10Mbps",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    password: "securepassword123",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  await service.createEntitlement(entitlementInput);

  const request: AuthenticationRequest = {
    username: "testuser",
    password: "securepassword123",
  };

  const result = await service.authenticate(request);

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.radiusUserId, user.id);
  assert.strictEqual(result.bandwidthProfile, "10Mbps");
});

test("RADIUS Module - Authentication: fail authentication with invalid credentials", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    password: "securepassword123",
    status: "ACTIVE",
  };

  await service.createUser(userInput);

  const request: AuthenticationRequest = {
    username: "testuser",
    password: "wrongpassword",
  };

  const result = await service.authenticate(request);

  assert.strictEqual(result.success, false);
  assert.notStrictEqual(result.rejectReason, undefined);
});

test("RADIUS Module - Authentication: block authentication for suspended subscriber", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    password: "securepassword123",
    radiusProfileId: profile.id,
    status: "SUSPENDED",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  await service.createEntitlement(entitlementInput);

  const request: AuthenticationRequest = {
    username: "testuser",
    password: "securepassword123",
  };

  const result = await service.authenticate(request);

  assert.strictEqual(result.success, false);
  assert.ok(result.rejectReason?.includes("SUSPENDED"));
});

test("RADIUS Module - Authentication: block authentication for terminated subscriber", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    password: "securepassword123",
    status: "DISABLED",
  };

  await service.createUser(userInput);

  const request: AuthenticationRequest = {
    username: "testuser",
    password: "securepassword123",
  };

  const result = await service.authenticate(request);

  assert.strictEqual(result.success, false);
  assert.ok(result.rejectReason?.includes("DISABLED"));
});

test("RADIUS Module - Authorization: authorize active subscriber", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    bandwidthProfile: "10Mbps",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  await service.createEntitlement(entitlementInput);

  const request: AuthorizationRequest = {
    radiusUserId: user.id,
    username: "testuser",
  };

  const result = await service.authorize(request);

  assert.strictEqual(result.authorized, true);
  assert.strictEqual(result.bandwidthProfile, "10Mbps");
});

test("RADIUS Module - Authorization: return correct profile for active subscriber", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Premium Profile",
    bandwidthProfile: "100Mbps",
    sessionTimeout: 3600,
    ipPool: "192.168.1.0/24",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  await service.createEntitlement(entitlementInput);

  const request: AuthorizationRequest = {
    radiusUserId: user.id,
    username: "testuser",
  };

  const result = await service.authorize(request);

  assert.strictEqual(result.authorized, true);
  assert.strictEqual(result.bandwidthProfile, "100Mbps");
  assert.strictEqual(result.sessionTimeout, 3600);
  assert.strictEqual(result.ipPool, "192.168.1.0/24");
});

test("RADIUS Module - Authorization: reflect correct entitlement state", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "SUSPENDED",
  };

  await service.createEntitlement(entitlementInput);

  const request: AuthorizationRequest = {
    radiusUserId: user.id,
    username: "testuser",
  };

  const result = await service.authorize(request);

  assert.strictEqual(result.authorized, false);
  assert.ok(result.rejectReason?.includes("SUSPENDED"));
});

test("RADIUS Module - NAS: create NAS device", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: NasDeviceInput = {
    businessId: "NAS-001",
    identifier: "mikrotik-01",
    name: "MikroTik Router 01",
    host: "192.168.1.1",
    vendor: "MIKROTIK",
    sharedSecret: "sharedsecret123",
    status: "ACTIVE",
    enabled: true,
  };

  const device = await service.createNasDevice(input);

  assert.strictEqual(device.identifier, "mikrotik-01");
  assert.strictEqual(device.name, "MikroTik Router 01");
  assert.strictEqual(device.vendor, "MIKROTIK");
  assert.strictEqual(device.enabled, true);
});

test("RADIUS Module - NAS: reject duplicate NAS identity", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: NasDeviceInput = {
    businessId: "NAS-001",
    identifier: "mikrotik-01",
    name: "MikroTik Router 01",
  };

  await service.createNasDevice(input);

  await assert.rejects(
    async () => await service.createNasDevice(input),
    (error: Error) => {
      assert.ok(error.message.includes("NAS identifier already exists"));
      return true;
    },
  );
});

test("RADIUS Module - NAS: update NAS device", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: NasDeviceInput = {
    businessId: "NAS-001",
    identifier: "mikrotik-01",
    name: "MikroTik Router 01",
  };

  const device = await service.createNasDevice(input);

  const updated = await service.updateNasDevice(device.id, {
    name: "MikroTik Router 01 Updated",
    status: "MAINTENANCE",
  });

  assert.strictEqual(updated.name, "MikroTik Router 01 Updated");
  assert.strictEqual(updated.status, "MAINTENANCE");
});

test("RADIUS Module - NAS: protect shared secret in responses", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: NasDeviceInput = {
    businessId: "NAS-001",
    identifier: "mikrotik-01",
    name: "MikroTik Router 01",
    sharedSecret: "sharedsecret123",
  };

  const device = await service.createNasDevice(input);

  assert.strictEqual("sharedSecret" in device, false);
  assert.strictEqual("sharedSecretHash" in device, false);
});

test("RADIUS Module - Accounting: handle START accounting record", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const nasInput: NasDeviceInput = {
    businessId: "NAS-001",
    identifier: "mikrotik-01",
    name: "MikroTik Router 01",
  };

  const nas = await service.createNasDevice(nasInput);

  const session = await service.createSession("session-123", user.id, nas.id, "192.168.1.100");

  const input: RadiusAccountingRecordInput = {
    businessId: "RACC-001",
    sessionId: session.sessionId,
    radiusUserId: user.id,
    nasDeviceId: nas.id,
    recordType: "START",
    startTime: new Date().toISOString(),
    framedIp: "192.168.1.100",
  };

  const record = await service.createAccountingRecord(input);

  assert.strictEqual(record.recordType, "START");
  assert.notStrictEqual(record.startTime, null);
  assert.strictEqual(record.framedIp, "192.168.1.100");
});

test("RADIUS Module - Accounting: handle INTERIM_UPDATE accounting record", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const input: RadiusAccountingRecordInput = {
    businessId: "RACC-001",
    radiusUserId: user.id,
    recordType: "INTERIM_UPDATE",
    startTime: new Date().toISOString(),
    bytesIn: 1000000,
    bytesOut: 500000,
  };

  const record = await service.createAccountingRecord(input);

  assert.strictEqual(record.recordType, "INTERIM_UPDATE");
  assert.strictEqual(record.bytesIn, 1000000);
  assert.strictEqual(record.bytesOut, 500000);
});

test("RADIUS Module - Accounting: handle STOP accounting record", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const input: RadiusAccountingRecordInput = {
    businessId: "RACC-001",
    radiusUserId: user.id,
    recordType: "STOP",
    startTime: new Date(Date.now() - 3600000).toISOString(),
    stopTime: new Date().toISOString(),
    durationSeconds: 3600,
    bytesIn: 10000000,
    bytesOut: 5000000,
    terminateCause: "User-Request",
  };

  const record = await service.createAccountingRecord(input);

  assert.strictEqual(record.recordType, "STOP");
  assert.notStrictEqual(record.stopTime, null);
  assert.strictEqual(record.durationSeconds, 3600);
  assert.strictEqual(record.terminateCause, "User-Request");
});

test("RADIUS Module - Accounting: ensure session consistency", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const session = await service.createSession("session-123", user.id);

  assert.strictEqual(session.state, "STARTED");
  assert.notStrictEqual(session.startedAt, null);

  const updated = await service.updateSession(session.id, {
    state: "STOPPED",
    stoppedAt: new Date().toISOString(),
    durationSeconds: 3600,
  });

  assert.strictEqual(updated.state, "STOPPED");
  assert.notStrictEqual(updated.stoppedAt, null);
  assert.strictEqual(updated.durationSeconds, 3600);
});

test("RADIUS Module - Billing Integration: allow authorization when billing is active", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    subscriptionId: "sub-123",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  await service.createEntitlement(entitlementInput);

  await service.updateEntitlementFromBilling("sub-123", "DUE");

  const entitlement = await service.getActiveEntitlementForSubscription("sub-123");
  assert.strictEqual(entitlement?.state, "ACTIVE");
});

test("RADIUS Module - Billing Integration: reject authorization when billing is suspended", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    subscriptionId: "sub-123",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "ACTIVE",
  };

  const entitlement = await service.createEntitlement(entitlementInput);

  await service.updateEntitlementFromBilling("sub-123", "SUSPENDED");

  const updated = await service.getEntitlement(entitlement.id);
  assert.strictEqual(updated.state, "SUSPENDED");
});

test("RADIUS Module - Billing Integration: allow authorization when billing is reconnected", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const profileInput: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Basic Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(profileInput);

  const userInput: RadiusUserInput = {
    businessId: "RUSR-001",
    username: "testuser",
    radiusProfileId: profile.id,
    status: "ACTIVE",
  };

  const user = await service.createUser(userInput);

  const entitlementInput: RadiusEntitlementInput = {
    businessId: "RENT-001",
    subscriptionId: "sub-123",
    radiusUserId: user.id,
    radiusProfileId: profile.id,
    state: "SUSPENDED",
  };

  const entitlement = await service.createEntitlement(entitlementInput);

  await service.updateEntitlementFromBilling("sub-123", "DUE");

  const updated = await service.getEntitlement(entitlement.id);
  assert.strictEqual(updated.state, "ACTIVE");
});

test("RADIUS Module - Repository: use mock repository when configured", async () => {
  const mockRepo = createMockRadiusRepository();
  const service = new RadiusService(mockRepo);

  const input: RadiusProfileInput = {
    businessId: "RPRO-001",
    name: "Test Profile",
    status: "ACTIVE",
  };

  const profile = await service.createProfile(input);
  assert.notStrictEqual(profile, undefined);
});

test("RADIUS Module - Repository: persists AAA records in PostgreSQL and keeps mock mode explicit", async (t) => {
  const repository = createPrismaRadiusRepository();
  const suffix = randomUUID().slice(0, 8);
  const ids = {
    profile: `RPRO-DB-${suffix}`,
    user: `RUSR-DB-${suffix}`,
    nas: `NAS-DB-${suffix}`,
    entitlement: `RENT-DB-${suffix}`,
    noPasswordEntitlement: `RENT-NOPASS-DB-${suffix}`,
    noPasswordUser: `RUSR-NOPASS-DB-${suffix}`,
    noPasswordCustomer: `CUST-NOPASS-DB-${suffix}`,
    accounting: `RACC-DB-${suffix}`,
    username: `dbuser-${suffix}`,
    noPasswordUsername: `dbuser-nopass-${suffix}`,
    nasIdentifier: `mikrotik-db-${suffix}`,
    session: `db-session-${suffix}`,
  };
  let profileId: string | null = null;
  let userId: string | null = null;
  let nasId: string | null = null;
  let noPasswordCustomerId: string | null = null;
  let noPasswordServiceId: string | null = null;

  try {
    await prisma.$connect();

    await t.test("creates and reads back a profile, subscriber, and NAS device", async () => {
      const profile = await repository.createProfile({
        businessId: ids.profile,
        name: `DB Profile ${suffix}`,
        bandwidthProfile: "50Mbps",
        sessionTimeout: 1800,
        ipPool: "10.0.0.0/24",
        status: "ACTIVE",
      });
      profileId = profile.id;
      assert.equal(profile.bandwidthProfile, "50Mbps");

      const fetchedProfile = await repository.getProfile(profile.id);
      assert.equal(fetchedProfile?.name, `DB Profile ${suffix}`);

      const user = await repository.createUser({
        businessId: ids.user,
        username: ids.username,
        fullName: "DB Subscriber",
        password: "supersecret123",
        radiusProfileId: profile.id,
        status: "ACTIVE",
      });
      userId = user.id;
      assert.equal(user.username, ids.username);

      const nas = await repository.createNasDevice({
        businessId: ids.nas,
        identifier: ids.nasIdentifier,
        name: "DB MikroTik",
        host: "10.10.10.1",
        vendor: "MIKROTIK",
        sharedSecret: "topsecret",
        status: "ACTIVE",
        enabled: true,
      });
      nasId = nas.id;
      assert.equal(nas.identifier, ids.nasIdentifier);
    });

    await t.test("never exposes password or shared-secret material in views", async () => {
      const user = await repository.getUserByUsername(ids.username);
      assert.ok(user);
      assert.equal("password" in user, false);
      assert.equal("passwordHash" in user, false);

      assert.ok(nasId);
      const nas = await repository.getNasDevice(nasId);
      assert.ok(nas);
      assert.equal("sharedSecret" in nas, false);
      assert.equal("sharedSecretHash" in nas, false);
    });

    await t.test(
      "persists entitlement, session, and accounting with correct serialization",
      async () => {
        assert.ok(userId && profileId && nasId);
        const entitlement = await repository.createEntitlement({
          businessId: ids.entitlement,
          radiusUserId: userId,
          radiusProfileId: profileId,
          state: "ACTIVE",
        });
        assert.equal(entitlement.state, "ACTIVE");
        assert.equal(entitlement.subscriptionBusinessId, null);

        const session = await repository.createSession(ids.session, userId, nasId, "10.0.0.55");
        assert.equal(session.state, "STARTED");
        assert.equal(session.sessionId, ids.session);

        const record = await repository.createAccountingRecord({
          businessId: ids.accounting,
          sessionId: ids.session,
          radiusUserId: userId,
          nasDeviceId: nasId,
          recordType: "INTERIM_UPDATE",
          startTime: new Date().toISOString(),
          bytesIn: 123456789,
          bytesOut: 987654321,
          framedIp: "10.0.0.55",
        });
        assert.equal(typeof record.bytesIn, "number");
        assert.equal(record.bytesIn, 123456789);
        assert.equal(record.bytesOut, 987654321);
      },
    );

    await t.test(
      "rejects authentication when a subscriber has no configured password",
      async () => {
        assert.ok(profileId);
        const customer = await prisma.customer.create({
          data: {
            business_id: ids.noPasswordCustomer,
            type: "HOME",
            name: "RADIUS No Password Test",
          },
          select: { id: true },
        });
        noPasswordCustomerId = customer.id;
        const customerService = await prisma.customerService.create({
          data: {
            customer_id: customer.id,
            service_type: "INTERNET",
            status: ServiceLifecycleStatus.ACTIVE,
          },
          select: { id: true },
        });
        noPasswordServiceId = customerService.id;
        const user = await repository.createUser({
          businessId: ids.noPasswordUser,
          customerId: customer.id,
          username: ids.noPasswordUsername,
          radiusProfileId: profileId,
          status: "ACTIVE",
        });
        await repository.createEntitlement({
          businessId: ids.noPasswordEntitlement,
          customerId: customer.id,
          customerServiceId: customerService.id,
          radiusUserId: user.id,
          radiusProfileId: profileId,
          state: "ACTIVE",
        });

        const result = await repository.authenticate({
          username: ids.noPasswordUsername,
          password: "any-supplied-password",
        });
        assert.equal(result.success, false);
        assert.equal(result.rejectReason, "Invalid credentials");
      },
    );

    await t.test("reads real database state rather than mock fixtures", async () => {
      const missingProfile = await repository.getProfile(`does-not-exist-${suffix}`);
      assert.equal(missingProfile, null);

      const listed = await repository.listUsers({ search: ids.username, page: 1, limit: 10 });
      assert.ok(listed.data.some((entry) => entry.username === ids.username));
    });

    await t.test("keeps the in-memory mock repository independently selectable", async () => {
      const mockService = new RadiusService(createMockRadiusRepository());
      const created = await mockService.createProfile({
        businessId: `RPRO-MOCK-${suffix}`,
        name: `Mock Separation ${suffix}`,
        status: "ACTIVE",
      });
      assert.notStrictEqual(created.id, undefined);

      const dbProfile = await repository.getProfile(created.id);
      assert.equal(dbProfile, null);
    });
  } finally {
    await prisma.radiusAccountingRecord.deleteMany({ where: { business_id: ids.accounting } });
    await prisma.radiusAccountSession.deleteMany({ where: { session_id: ids.session } });
    await prisma.radiusEntitlement.deleteMany({ where: { business_id: ids.entitlement } });
    await prisma.radiusEntitlement.deleteMany({
      where: { business_id: ids.noPasswordEntitlement },
    });
    await prisma.radiusUser.deleteMany({
      where: { business_id: { in: [ids.user, ids.noPasswordUser] } },
    });
    await prisma.nasDevice.deleteMany({ where: { business_id: ids.nas } });
    await prisma.radiusProfile.deleteMany({ where: { business_id: ids.profile } });
    if (noPasswordServiceId) {
      await prisma.customerService.deleteMany({ where: { id: noPasswordServiceId } });
    }
    if (noPasswordCustomerId) {
      await prisma.customer.deleteMany({ where: { id: noPasswordCustomerId } });
    }
    await prisma.$disconnect();
  }
});

test("RADIUS Module - CoA/Disconnect: dispatch through the NAS adapter boundary without exposing secrets", async (t) => {
  const repository = createMockRadiusRepository();
  const service = new RadiusService(repository, new MockNasCommandClient());

  const device = await service.createNasDevice({
    businessId: "NAS-COA-001",
    identifier: "mikrotik-coa-01",
    name: "CoA MikroTik",
    host: "10.20.30.1",
    vendor: "MIKROTIK",
    sharedSecret: "super-secret-value",
    status: "ACTIVE",
    enabled: true,
  });

  await t.test("integration health reports mock source and pending live validation", async () => {
    const health = await service.integrationHealth();
    assert.equal(health.source, "mock");
    assert.equal(health.ok, true);
    assert.match(health.message, /LIVE EXTERNAL VALIDATION PENDING/);
  });

  await t.test("sends a simulated CoA and never returns secret material", async () => {
    const result = await service.sendCoa({ nasDeviceId: device.id, username: "coa-user" });
    assert.equal(result.action, "coa");
    assert.equal(result.simulated, true);
    assert.equal(result.delivered, true);
    assert.equal(result.nasIdentifier, "mikrotik-coa-01");
    assert.equal(JSON.stringify(result).includes("super-secret-value"), false);
  });

  await t.test("sends a simulated Disconnect", async () => {
    const result = await service.sendDisconnect({ nasDeviceId: device.id, username: "coa-user" });
    assert.equal(result.action, "disconnect");
    assert.equal(result.simulated, true);
  });

  await t.test("rejects CoA for an unknown NAS device", async () => {
    await assert.rejects(
      async () => await service.sendCoa({ nasDeviceId: "does-not-exist" }),
      (error: unknown) =>
        error instanceof RadiusServiceError &&
        error.statusCode === 404 &&
        error.code === "nas_device_not_found",
    );
  });

  await t.test("rejects CoA for a disabled NAS device", async () => {
    const disabled = await service.createNasDevice({
      businessId: "NAS-COA-002",
      identifier: "mikrotik-coa-02",
      name: "Disabled MikroTik",
      enabled: false,
    });
    await assert.rejects(
      async () => await service.sendDisconnect({ nasDeviceId: disabled.id }),
      (error: unknown) =>
        error instanceof RadiusServiceError &&
        error.statusCode === 409 &&
        error.code === "nas_device_disabled",
    );
  });
});
