import assert from "node:assert/strict";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { IpamService, IpamServiceError } from "../src/modules/ipam.service.js";

const service = new IpamService();

function uniqueSubnet(): number {
  return Math.floor(Math.random() * 200) + 30;
}

test("IPAM pools reject overlapping CIDRs within the same family and reject duplicate names", async () => {
  const octet = uniqueSubnet();
  const poolName = `ipam-ov-${Date.now()}`;
  const first = await service.createPool({
    name: `${poolName}-a`,
    family: "IPV4",
    cidr: `10.${octet}.10.0/24`,
  });

  // Rejects overlapping CIDR
  await assert.rejects(
    () =>
      service.createPool({
        name: `${poolName}-b`,
        family: "IPV4",
        cidr: `10.${octet}.10.128/25`,
      }),
    (error: unknown) => error instanceof IpamServiceError && error.code === "ip_pool_overlap",
  );

  // Rejects duplicate pool name
  await assert.rejects(
    () =>
      service.createPool({
        name: `${poolName}-a`,
        family: "IPV4",
        cidr: `10.${octet}.20.0/24`,
      }),
    (error: unknown) =>
      error instanceof IpamServiceError && error.code === "ip_pool_duplicate_name",
  );

  await prisma.ipPool.delete({ where: { id: first.id } }).catch(() => undefined);
});

test("IPAM allocates, reassigns, and releases addresses with customer relations and history", async () => {
  const octet = uniqueSubnet();
  // Create a real customer for testing foreign keys
  const customer1 = await prisma.customer.create({
    data: {
      business_id: `CUST-IP-${Date.now()}-1`,
      name: "IPAM Test Customer 1",
      type: "HOME",
      status: "ACTIVE",
    },
  });

  test("IPAM expiry sweep releases only reservations whose deadline has passed", async () => {
    const octet = uniqueSubnet();
    const pool = await service.createPool({
      name: `ipam-expiry-${Date.now()}`,
      family: "IPV4",
      cidr: `10.${octet}.70.0/29`,
    });
    const now = new Date("2099-01-02T00:00:00.000Z");
    const expired = await service.reserveAddress({
      poolId: pool.id,
      address: `10.${octet}.70.1`,
      reservedUntil: new Date("2099-01-01T00:00:00.000Z"),
    });
    const current = await service.reserveAddress({
      poolId: pool.id,
      address: `10.${octet}.70.2`,
      reservedUntil: new Date("2099-01-03T00:00:00.000Z"),
    });

    try {
      assert.equal(await service.expireAddressReservations(now), 1);
      const expiredRecord = await prisma.ipAddress.findUniqueOrThrow({ where: { id: expired.id } });
      const currentRecord = await prisma.ipAddress.findUniqueOrThrow({ where: { id: current.id } });
      assert.equal(expiredRecord.status, "AVAILABLE");
      assert.equal(expiredRecord.reserved_until, null);
      assert.equal(currentRecord.status, "RESERVED");
    } finally {
      await prisma.auditLog.deleteMany({
        where: { entity_id: { in: [expired.id, current.id] } },
      });
      await prisma.ipAssignmentHistory.deleteMany({ where: { pool_id: pool.id } });
      await prisma.ipAddress.deleteMany({ where: { pool_id: pool.id } });
      await prisma.ipPool.delete({ where: { id: pool.id } });
    }
  });

  const customer2 = await prisma.customer.create({
    data: {
      business_id: `CUST-IP-${Date.now()}-2`,
      name: "IPAM Test Customer 2",
      type: "HOME",
      status: "ACTIVE",
    },
  });

  const pool = await service.createPool({
    name: `ipam-alloc-${Date.now()}`,
    family: "IPV4",
    cidr: `10.${octet}.50.0/30`,
  });

  await assert.rejects(
    () => service.allocateAddress({ poolId: pool.id, address: "not-an-ip" }),
    (error: unknown) => error instanceof IpamServiceError && error.code === "ip_address_invalid",
  );

  // Rejects allocation with non-existent customer
  await assert.rejects(
    () =>
      service.allocateAddress({
        poolId: pool.id,
        customerId: "00000000-0000-0000-0000-000000000000",
      }),
    (error: unknown) => error instanceof IpamServiceError && error.code === "customer_not_found",
  );

  // Allocate address to customer 1
  const allocated = await service.allocateAddress({
    poolId: pool.id,
    customerId: customer1.id,
    reason: "initial provisioning",
  });

  assert.equal(allocated.status, "ASSIGNED");
  assert.equal(allocated.customer_id, customer1.id);

  // Check utilization
  const utilBefore = await service.getPoolUtilization(pool.id);
  assert.equal(utilBefore.assigned, 1);
  assert.ok(utilBefore.utilizationPercent > 0);

  // Reassign to customer 2
  const reassigned = await service.reassignAddress({
    addressId: allocated.id,
    newCustomerId: customer2.id,
    reason: "service transfer",
  });

  assert.equal(reassigned.customer_id, customer2.id);
  assert.equal(reassigned.status, "ASSIGNED");

  // Release address
  const released = await service.releaseAddress({
    addressId: allocated.id,
    reason: "service cancelled",
  });

  assert.equal(released.status, "AVAILABLE");
  assert.equal(released.customer_id, null);

  // Check assignment history
  const history = await service.getAssignments({ poolId: pool.id });
  assert.ok(history.length >= 3);
  const actions = history.map((h) => h.action);
  assert.ok(actions.includes("ASSIGNED"));
  assert.ok(actions.includes("REASSIGNED"));
  assert.ok(actions.includes("RELEASED"));

  // Cleanup
  await prisma.ipPool.delete({ where: { id: pool.id } }).catch(() => undefined);
  await prisma.customer.delete({ where: { id: customer1.id } }).catch(() => undefined);
  await prisma.customer.delete({ where: { id: customer2.id } }).catch(() => undefined);
});

test("IPAM surfaces exhaustion and protects against race conditions under concurrent allocations", async () => {
  const octet = uniqueSubnet();
  // A /30 network has 4 addresses: network (.0), host (.1), host (.2), broadcast (.3)
  // Host addresses = 2 (so only 2 allocations are possible)
  const pool = await service.createPool({
    name: `ipam-exhaust-${Date.now()}`,
    family: "IPV4",
    cidr: `10.${octet}.60.0/30`,
  });

  // Attempt 3 concurrent allocations without customer IDs (infrastructure allocations)
  const results = await Promise.allSettled([
    service.allocateAddress({ poolId: pool.id, reason: "alloc-1" }),
    service.allocateAddress({ poolId: pool.id, reason: "alloc-2" }),
    service.allocateAddress({ poolId: pool.id, reason: "alloc-3" }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");

  // Since /30 only has 2 allocatable hosts (.1 and .2), exactly 2 must succeed and 1 must fail
  assert.equal(fulfilled.length, 2, "Exactly 2 allocations must succeed in /30");
  assert.equal(rejected.length, 1, "The 3rd allocation must be rejected due to exhaustion");

  // Check pool utilization
  const util = await service.getPoolUtilization(pool.id);
  assert.equal(util.available, 0);
  assert.equal(util.isExhausted, true);

  // An additional allocation attempt must fail with ip_pool_exhausted
  await assert.rejects(
    () => service.allocateAddress({ poolId: pool.id }),
    (error: unknown) => error instanceof IpamServiceError && error.code === "ip_pool_exhausted",
  );

  // Cleanup
  await prisma.ipPool.delete({ where: { id: pool.id } }).catch(() => undefined);
});
