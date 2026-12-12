import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { after } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import express from "express";
import type { Request } from "express";

import { prisma } from "../src/database/prisma.js";
import { ipamRouter } from "../src/modules/ipam.js";
import { parseCidr } from "../src/modules/ipam-cidr.js";
import { IpamService, IpamServiceError } from "../src/modules/ipam.service.js";
import { createPrismaRadiusRepository } from "../src/modules/radius.prisma-repository.js";

const service = new IpamService();
const prefixIds: string[] = [];
const poolIds: string[] = [];
const customerIds: string[] = [];
const serviceIds: string[] = [];
const profileIds: string[] = [];
const userIds: string[] = [];
const entitlementIds: string[] = [];
const popIds: string[] = [];

function trackPrefix<T extends { id: string }>(prefix: T): T {
  prefixIds.push(prefix.id);
  return prefix;
}

async function createSubscriber() {
  const customer = await prisma.customer.create({
    data: {
      business_id: `CUST-IP-PREFIX-${randomUUID()}`,
      name: `IP Prefix Test ${randomUUID()}`,
      type: "HOME",
      status: "ACTIVE",
    },
  });
  customerIds.push(customer.id);
  const customerService = await prisma.customerService.create({
    data: {
      customer_id: customer.id,
      service_type: "FTTH",
      status: "ACTIVE",
    },
  });
  serviceIds.push(customerService.id);
  return { customer, customerService };
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof IpamServiceError && error.code === code;
}

after(async () => {
  const prefixLengths = await prisma.ipPrefixBlock.findMany({
    where: { id: { in: prefixIds } },
    select: { prefix_length: true },
    distinct: ["prefix_length"],
    orderBy: { prefix_length: "desc" },
  });
  for (const { prefix_length } of prefixLengths) {
    await prisma.ipPrefixBlock.deleteMany({
      where: { id: { in: prefixIds }, prefix_length },
    });
  }
  await prisma.radiusEntitlement.deleteMany({ where: { id: { in: entitlementIds } } });
  await prisma.radiusUser.deleteMany({ where: { id: { in: userIds } } });
  await prisma.radiusProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  await prisma.pop.deleteMany({ where: { id: { in: popIds } } });
  await prisma.ipPool.deleteMany({ where: { id: { in: poolIds } } });
});

test("large IPv4 and IPv6 prefixes create quickly without host-row pre-generation", async () => {
  const hostRowsBefore = await prisma.ipAddress.count();
  const startedAt = Date.now();

  const ipv4Root = trackPrefix(
    await service.createRootOrChildPrefix({
      cidr: "198.18.0.0/16",
      family: "IPV4",
      role: "ROOT_RIR_BLOCK",
    }),
  );
  const pool = await service.createPool({
    name: `ip-prefix-sparse-${randomUUID()}`,
    family: "IPV4",
    cidr: "198.19.0.0/16",
  });
  poolIds.push(pool.id);
  const ipv6Root = trackPrefix(
    await service.createRootOrChildPrefix({
      cidr: "2406:8401::/32",
      family: "IPV6",
      role: "ROOT_RIR_BLOCK",
    }),
  );
  const ipv6Pop = trackPrefix(
    await service.createRootOrChildPrefix({
      parentPrefixId: ipv6Root.id,
      cidr: "2406:8401:20::/48",
      family: "IPV6",
      role: "POP_AGGREGATE",
    }),
  );

  assert.ok(Date.now() - startedAt < 5_000, "large prefix creation should not enumerate hosts");
  assert.equal(await prisma.ipAddress.count({ where: { pool_id: pool.id } }), 0);
  assert.equal(await prisma.ipAddress.count(), hostRowsBefore);
  assert.equal(ipv4Root.cidr, "198.18.0.0/16");
  assert.equal(ipv6Pop.cidr, "2406:8401:20::/48");

  const rootUtilization = await service.getPrefixUtilizationSummary(ipv6Root.id);
  assert.equal(rootUtilization.capacity, (1n << 96n).toString());
  assert.equal(rootUtilization.allocatedCapacity, (1n << 80n).toString());
  assert.equal(rootUtilization.allocationCount, 1);
  assert.equal(rootUtilization.totalSlots, "4294967296");
  assert.equal(rootUtilization.remainingSlots, "4294901760");
});

test("prefix creation enforces root sizes, strict containment, sibling overlap, and POP binding", async () => {
  const root = trackPrefix(
    await service.createRootOrChildPrefix({
      cidr: "2406:8400:30::/48",
      family: "IPV6",
      role: "ROOT_RIR_BLOCK",
    }),
  );
  const pop = await prisma.pop.create({
    data: {
      business_id: `POP-IP-PREFIX-${randomUUID()}`,
      name: `IP Prefix POP ${randomUUID()}`,
      status: "OPERATIONAL",
    },
  });
  popIds.push(pop.id);
  const child = trackPrefix(
    await service.createRootOrChildPrefix({
      parentPrefixId: root.id,
      cidr: "2406:8400:30:0::/56",
      family: "IPV6",
      role: "POP_AGGREGATE",
      popId: pop.id,
    }),
  );
  assert.equal(child.pop_id, pop.id);

  await assert.rejects(
    () =>
      service.createRootOrChildPrefix({
        parentPrefixId: root.id,
        cidr: "2406:8400:30:0:1::/64",
        family: "IPV6",
        role: "PD_DELEGATION",
      }),
    hasCode("ip_prefix_overlap"),
  );
  await assert.rejects(
    () =>
      service.createRootOrChildPrefix({
        parentPrefixId: root.id,
        cidr: "2406:8400:31::/56",
        family: "IPV6",
        role: "POP_AGGREGATE",
      }),
    hasCode("ip_prefix_out_of_bounds"),
  );
  await assert.rejects(
    () =>
      service.createRootOrChildPrefix({
        cidr: "10.0.0.0/8",
        family: "IPV4",
        role: "ROOT_RIR_BLOCK",
      }),
    hasCode("ip_prefix_invalid_root_size"),
  );
  await assert.rejects(
    () => service.releasePrefixAllocation(root.id),
    hasCode("ip_prefix_has_children"),
  );
});

test("concurrent /64 delegation produces distinct aligned blocks and BigInt utilization", async () => {
  const root = trackPrefix(
    await service.createRootOrChildPrefix({
      cidr: "2406:8400:10::/48",
      family: "IPV6",
      role: "ROOT_RIR_BLOCK",
    }),
  );
  const { customer, customerService } = await createSubscriber();
  const allocations = await Promise.all(
    Array.from({ length: 8 }, async () =>
      trackPrefix(
        await service.delegateSubscriberPrefix({
          parentPrefixId: root.id,
          targetPrefixLength: 64,
          customerId: customer.id,
          customerServiceId: customerService.id,
          role: "PD_DELEGATION",
        }),
      ),
    ),
  );

  const cidrs = allocations
    .map(({ cidr }) => cidr)
    .sort((left, right) => {
      const leftInt = parseCidr(left).networkInt;
      const rightInt = parseCidr(right).networkInt;
      return leftInt < rightInt ? -1 : leftInt > rightInt ? 1 : 0;
    });
  assert.equal(new Set(cidrs).size, 8);
  assert.deepEqual(cidrs.slice(0, 2), ["2406:8400:10::/64", "2406:8400:10:1::/64"]);
  assert.equal(cidrs.at(-1), "2406:8400:10:7::/64");
  assert.ok(allocations.every((prefix) => prefix.network_start_hex.length === 32));
  assert.ok(allocations.every((prefix) => prefix.network_end_hex.length === 32));

  const utilization = await service.getPrefixUtilizationSummary(root.id);
  assert.equal(utilization.capacity, (1n << 80n).toString());
  assert.equal(utilization.allocatedCapacity, (8n * (1n << 64n)).toString());
  assert.equal(utilization.allocationCount, 8);
  assert.equal(utilization.totalSlots, "65536");
  assert.equal(utilization.remainingSlots, "65528");
  assert.ok(utilization.allocationPercentage > 0);
  assert.equal(utilization.isExhausted, false);
});

test("delegation binds RADIUS attributes and released prefixes reuse only after cooldown", async () => {
  const root = trackPrefix(
    await service.createRootOrChildPrefix({
      cidr: "2406:8400:50::/48",
      family: "IPV6",
      role: "ROOT_RIR_BLOCK",
    }),
  );
  const dynamicPool = trackPrefix(
    await service.createRootOrChildPrefix({
      parentPrefixId: root.id,
      cidr: "2406:8400:50:0::/56",
      family: "IPV6",
      role: "DYNAMIC_POOL",
    }),
  );
  const { customer, customerService } = await createSubscriber();
  const profile = await prisma.radiusProfile.create({
    data: {
      business_id: `RADPROF-IP-PREFIX-${randomUUID()}`,
      name: `IP Prefix Profile ${randomUUID()}`,
      ip_pool: dynamicPool.cidr,
      status: "ACTIVE",
    },
  });
  profileIds.push(profile.id);
  const user = await prisma.radiusUser.create({
    data: {
      business_id: `RADUSER-IP-PREFIX-${randomUUID()}`,
      customer_id: customer.id,
      username: `ip-prefix-${randomUUID()}`,
      status: "ACTIVE",
    },
  });
  userIds.push(user.id);
  const entitlement = await prisma.radiusEntitlement.create({
    data: {
      business_id: `RADENT-IP-PREFIX-${randomUUID()}`,
      customer_id: customer.id,
      customer_service_id: customerService.id,
      radius_user_id: user.id,
      radius_profile_id: profile.id,
      state: "ACTIVE",
    },
  });
  entitlementIds.push(entitlement.id);

  const first = trackPrefix(
    await service.delegateSubscriberPrefix({
      parentPrefixId: dynamicPool.id,
      targetPrefixLength: 64,
      customerId: customer.id,
      customerServiceId: customerService.id,
      role: "PD_DELEGATION",
    }),
  );
  assert.equal(first.cidr, "2406:8400:50::/64");
  const repository = createPrismaRadiusRepository();
  const authorized = await repository.authorize({
    radiusUserId: user.id,
    username: user.username,
  });
  assert.equal(authorized.authorized, true);
  assert.deepEqual(authorized.attributes, {
    "Framed-IP-Address": "2406:8400:50::1",
    "Framed-IPv6-Prefix": "2406:8400:50::/64",
    "Delegated-IPv6-Prefix": "2406:8400:50::/64",
    "Pool-Name": "2406:8400:50::/56",
  });

  const released = await service.releasePrefixAllocation(first.id, { reason: "test release" });
  assert.equal(released.status, "QUARANTINED");
  assert.ok(released.quarantine_until && released.quarantine_until > new Date());
  const cleared = await prisma.radiusEntitlement.findUniqueOrThrow({
    where: { id: entitlement.id },
  });
  assert.equal(cleared.prefix_allocation_id, null);
  assert.equal(cleared.framed_ip_address, null);
  assert.equal(cleared.framed_ipv6_prefix, null);
  assert.equal(cleared.delegated_ipv6_prefix, null);

  const duringCooldown = trackPrefix(
    await service.delegateSubscriberPrefix({
      parentPrefixId: dynamicPool.id,
      targetPrefixLength: 64,
      customerId: customer.id,
      customerServiceId: customerService.id,
      role: "PD_DELEGATION",
    }),
  );
  assert.equal(duringCooldown.cidr, "2406:8400:50:1::/64");
  assert.notEqual(duringCooldown.id, first.id);

  await prisma.ipPrefixBlock.update({
    where: { id: first.id },
    data: { quarantine_until: new Date(Date.now() - 1_000) },
  });
  const reclaimed = await service.delegateSubscriberPrefix({
    parentPrefixId: dynamicPool.id,
    targetPrefixLength: 64,
    customerId: customer.id,
    customerServiceId: customerService.id,
    role: "PD_DELEGATION",
  });
  assert.equal(reclaimed.id, first.id);
  assert.equal(reclaimed.cidr, first.cidr);
  assert.equal(reclaimed.status, "ALLOCATED");
  const rebound = await prisma.radiusEntitlement.findUniqueOrThrow({
    where: { id: entitlement.id },
  });
  assert.equal(rebound.prefix_allocation_id, first.id);
  assert.equal(rebound.delegated_ipv6_prefix, first.cidr);
});

test("prefix REST endpoints create, list, delegate, and expose utilization", async () => {
  const app = express();
  app.use(express.json());
  app.use((request: Request, _response, next) => {
    (request as Request & { auth?: { employeeId: string | null } }).auth = { employeeId: null };
    next();
  });
  app.use("/api/v1/ipam", ipamRouter);
  const server: Server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/ipam`;

  try {
    const createResponse = await fetch(`${baseUrl}/prefixes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cidr: "203.0.113.0/24",
        family: "IPV4",
        role: "ROOT_RIR_BLOCK",
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    const rootId = created.data.id as string;
    prefixIds.push(rootId);
    assert.equal(created.data.cidr, "203.0.113.0/24");

    const utilizationResponse = await fetch(`${baseUrl}/prefixes/${rootId}/utilization`);
    assert.equal(utilizationResponse.status, 200);
    const utilization = await utilizationResponse.json();
    assert.equal(utilization.data.capacity, "256");
    assert.equal(utilization.data.totalSlots, "256");

    const listResponse = await fetch(`${baseUrl}/prefixes?family=IPV4&status=AVAILABLE`);
    assert.equal(listResponse.status, 200);
    const listed = await listResponse.json();
    assert.ok(listed.data.some((prefix: { id: string }) => prefix.id === rootId));

    const invalidFilterResponse = await fetch(`${baseUrl}/prefixes?family=IPV9`);
    assert.equal(invalidFilterResponse.status, 400);
    const invalidFilter = await invalidFilterResponse.json();
    assert.equal(invalidFilter.error, "ip_prefix_invalid_family");

    const invalidPaginationResponse = await fetch(`${baseUrl}/prefixes?page=1.5&limit=50`);
    assert.equal(invalidPaginationResponse.status, 400);
    const invalidPagination = await invalidPaginationResponse.json();
    assert.equal(invalidPagination.error, "ip_prefix_invalid_pagination");

    const delegateResponse = await fetch(`${baseUrl}/prefixes/${rootId}/delegate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetPrefixLength: 25, role: "DYNAMIC_POOL" }),
    });
    assert.equal(delegateResponse.status, 201);
    const delegated = await delegateResponse.json();
    prefixIds.push(delegated.data.id as string);
    assert.equal(delegated.data.cidr, "203.0.113.0/25");

    const invalidResponse = await fetch(`${baseUrl}/prefixes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cidr: "10.0.0.0/8", family: "IPV4", role: "ROOT_RIR_BLOCK" }),
    });
    assert.equal(invalidResponse.status, 400);
    const invalid = await invalidResponse.json();
    assert.equal(invalid.error, "ip_prefix_invalid_root_size");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
