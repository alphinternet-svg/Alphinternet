import * as crypto from "node:crypto";

import {
  AuditAction,
  IpAddressFamily,
  IpPrefixStatus,
  PrefixAllocationRole,
  Prisma,
} from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import {
  addressBlock,
  containsPrefix,
  findNextAvailableHost,
  findNextAvailableSubPrefix,
  formatIpAddress,
  hexNetworkBounds,
  overlaps,
  parseCidr,
  parseIpAddress,
  percentage,
  prefixCapacity,
  usableHostBounds,
  type CidrBlock,
} from "./ipam-cidr.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";

export type IpPoolFamily = "IPV4" | "IPV6";
export type IpAddressStatus = "AVAILABLE" | "RESERVED" | "ASSIGNED" | "UNAVAILABLE";
export type IpAllocationStrategy = "FIRST_AVAILABLE" | "LAST_AVAILABLE";
export type PrefixRole = PrefixAllocationRole;
export type PrefixStatus = IpPrefixStatus;

export type IpPoolRecord = {
  id: string;
  business_id: string;
  name: string;
  family: IpPoolFamily;
  cidr: string;
  allocation_strategy: IpAllocationStrategy;
  status: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type IpAddressRecord = {
  id: string;
  pool_id: string;
  address: string;
  family: IpPoolFamily;
  status: IpAddressStatus;
  reserved_until: Date | null;
  customer_id: string | null;
  customer_service_id: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PoolUtilization = {
  total: number | string;
  available: number | string;
  reserved: number;
  assigned: number;
  unavailable: number;
  utilizationPercent: number;
  isExhausted: boolean;
};

export type PrefixUtilizationSummary = {
  prefixId: string;
  cidr: string;
  family: IpAddressFamily;
  capacity: string;
  allocatedCapacity: string;
  quarantinedCapacity: string;
  remainingCapacity: string;
  allocationCount: number;
  allocationPercentage: number;
  slotPrefixLength: number;
  totalSlots: string;
  allocatedSlots: string;
  remainingSlots: string;
  isExhausted: boolean;
};

export type CreateRootOrChildPrefixInput = {
  parentPrefixId?: string;
  cidr: string;
  family: IpAddressFamily;
  role: PrefixAllocationRole;
  popId?: string;
  notes?: string;
  status?: IpPrefixStatus;
  performedById?: string | null;
};

export type DelegateSubscriberPrefixInput = {
  parentPrefixId: string;
  targetPrefixLength: number;
  customerId?: string;
  customerServiceId?: string;
  role: PrefixAllocationRole;
  notes?: string;
  performedById?: string | null;
};

export class IpamServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "ipam_operation_failed",
  ) {
    super(message);
    this.name = "IpamServiceError";
  }
}

const addressFamilies = new Set<string>(Object.values(IpAddressFamily));
const prefixRoles = new Set<string>(Object.values(PrefixAllocationRole));
const prefixStatuses = new Set<string>(Object.values(IpPrefixStatus));
const transactionOptions = { maxWait: 10_000, timeout: 20_000 };

function serializeCount(value: bigint): number | string {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
}

function parseBlock(cidr: string, family?: IpPoolFamily): CidrBlock {
  try {
    return parseCidr(cidr, family);
  } catch (error) {
    throw new IpamServiceError(
      error instanceof Error ? error.message : "The CIDR block could not be parsed.",
      400,
      "ip_pool_invalid_cidr",
    );
  }
}

function rangeWhere(block: CidrBlock): Prisma.IpPrefixBlockWhereInput {
  const { networkStartHex, networkEndHex } = hexNetworkBounds(block);
  return {
    family: block.family,
    network_start_hex: { lte: networkEndHex },
    network_end_hex: { gte: networkStartHex },
  };
}

function rowBlock(row: Prisma.IpPrefixBlockGetPayload<Record<string, never>>): CidrBlock {
  return parseCidr(row.cidr, row.family);
}

function quarantineExpired(
  row: Prisma.IpPrefixBlockGetPayload<Record<string, never>>,
  now: Date,
): boolean {
  return (
    row.status === IpPrefixStatus.QUARANTINED &&
    row.quarantine_until !== null &&
    row.quarantine_until <= now
  );
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function validatePrefixRole(role: string): asserts role is PrefixAllocationRole {
  if (!prefixRoles.has(role)) {
    throw new IpamServiceError("Invalid prefix allocation role.", 400, "ip_prefix_invalid_role");
  }
}

function validatePrefixStatus(status: string): asserts status is IpPrefixStatus {
  if (!prefixStatuses.has(status)) {
    throw new IpamServiceError("Invalid prefix status.", 400, "ip_prefix_invalid_status");
  }
}

function firstFramedAddress(block: CidrBlock): string {
  if (block.family === "IPV6" && block.prefixLength < 128) {
    return formatIpAddress(block.networkInt + 1n, block.family);
  }
  const bounds = usableHostBounds(block);
  return formatIpAddress(bounds?.start ?? block.networkInt, block.family);
}

export class IpamService {
  private async acquireLock(transaction: Prisma.TransactionClient, key: string): Promise<void> {
    await transaction.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }

  private async writeAudit(
    transaction: Prisma.TransactionClient,
    actorId: string | null | undefined,
    action: AuditAction,
    entityType: string,
    entityId: string,
    reason: string,
    values?: { oldValue?: Prisma.InputJsonValue; newValue?: Prisma.InputJsonValue },
  ): Promise<void> {
    if (!actorId) return;
    await transaction.auditLog.create({
      data: {
        actor_id: actorId,
        action,
        module: "ipam",
        entity_type: entityType,
        entity_id: entityId,
        old_value: values?.oldValue,
        new_value: values?.newValue,
        reason,
      },
    });
  }

  async expireAddressReservations(now = new Date(), limit = 500): Promise<number> {
    const batchSize = Math.max(1, Math.min(5000, Math.trunc(limit)));
    return prisma.$transaction(async (transaction) => {
      const expired = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "IpAddress"
        WHERE "status" = 'RESERVED'
          AND "reserved_until" IS NOT NULL
          AND "reserved_until" <= ${now}
        ORDER BY "reserved_until" ASC, "id" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `);
      if (expired.length === 0) return 0;
      const ids = expired.map(({ id }) => id);
      const changed = await transaction.ipAddress.updateMany({
        where: {
          id: { in: ids },
          status: "RESERVED",
          reserved_until: { lte: now },
        },
        data: {
          status: "AVAILABLE",
          reserved_until: null,
          customer_id: null,
          customer_service_id: null,
          updatedAt: now,
        },
      });
      if (changed.count !== ids.length) {
        throw new IpamServiceError(
          "IP reservation expiry changed during the sweep; the batch was rolled back.",
          409,
          "ip_reservation_expiry_conflict",
        );
      }
      await transaction.auditLog.createMany({
        data: ids.map((id) => ({
          action: AuditAction.STATUS_CHANGE,
          module: "ipam",
          entity_type: "IP_ADDRESS_RESERVATION",
          entity_id: id,
          old_value: { status: "RESERVED" },
          new_value: { status: "AVAILABLE", expiredAt: now.toISOString() },
          reason: "Expired IP reservation released by scheduled sweep.",
        })),
      });
      return changed.count;
    }, transactionOptions);
  }

  async listPools() {
    const pools = await prisma.ipPool.findMany({
      orderBy: [{ name: "asc" }],
      include: { _count: { select: { addresses: true } } },
    });
    return Promise.all(
      pools.map(async (pool) => ({
        ...pool,
        utilization: await this.getPoolUtilization(pool.id),
      })),
    );
  }

  async getPool(id: string) {
    const pool = await prisma.ipPool.findUnique({
      where: { id },
      include: { _count: { select: { addresses: true } } },
    });
    if (!pool) {
      throw new IpamServiceError("IP pool not found.", 404, "ip_pool_not_found");
    }
    return { ...pool, utilization: await this.getPoolUtilization(pool.id) };
  }

  async getPoolUtilization(poolId: string): Promise<PoolUtilization> {
    const pool = await prisma.ipPool.findUnique({ where: { id: poolId } });
    if (!pool) {
      throw new IpamServiceError("IP pool not found.", 404, "ip_pool_not_found");
    }
    const counts = await prisma.ipAddress.groupBy({
      by: ["status"],
      where: { pool_id: poolId },
      _count: { _all: true },
    });

    let reserved = 0;
    let assigned = 0;
    let unavailable = 0;
    for (const item of counts) {
      if (item.status === "RESERVED") reserved = item._count._all;
      else if (item.status === "ASSIGNED") assigned = item._count._all;
      else if (item.status === "UNAVAILABLE") unavailable = item._count._all;
    }

    const block = parseBlock(pool.cidr, pool.family);
    const bounds = usableHostBounds(block);
    const total = bounds ? bounds.end - bounds.start + 1n : 0n;
    const used = BigInt(reserved + assigned + unavailable);
    const available = total > used ? total - used : 0n;
    return {
      total: serializeCount(total),
      available: serializeCount(available),
      reserved,
      assigned,
      unavailable,
      utilizationPercent: percentage(used, total),
      isExhausted: total > 0n && available === 0n,
    };
  }

  async createPool(input: {
    name: string;
    family: IpPoolFamily;
    cidr: string;
    description?: string | null;
    allocationStrategy?: IpAllocationStrategy;
    status?: string;
    performedById?: string | null;
  }) {
    const name = input.name.trim();
    if (!name) {
      throw new IpamServiceError("A pool name is required.", 400, "ip_pool_missing_name");
    }
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      throw new IpamServiceError(
        "Pool names may only contain letters, numbers, underscores, and hyphens.",
        400,
        "ip_pool_invalid_name",
      );
    }

    const block = parseBlock(input.cidr, input.family);
    const existingName = await prisma.ipPool.findUnique({ where: { name } });
    if (existingName) {
      throw new IpamServiceError(
        "A pool with this name already exists.",
        409,
        "ip_pool_duplicate_name",
      );
    }

    try {
      return await prisma.$transaction(async (transaction) => {
        await this.acquireLock(transaction, `ipam-pool-family:${block.family}`);
        const pools = await transaction.ipPool.findMany({
          where: { family: block.family },
          select: { cidr: true, family: true },
        });
        if (pools.some((pool) => overlaps(block, parseCidr(pool.cidr, pool.family)))) {
          throw new IpamServiceError(
            "The CIDR overlaps an existing pool in the same family.",
            409,
            "ip_pool_overlap",
          );
        }

        const pool = await transaction.ipPool.create({
          data: {
            business_id: `IPP-${crypto.randomUUID()}`,
            name,
            family: block.family,
            cidr: block.canonicalCidr,
            allocation_strategy: input.allocationStrategy ?? "FIRST_AVAILABLE",
            status: input.status ?? "ACTIVE",
            description: input.description ?? null,
          },
        });
        await this.writeAudit(
          transaction,
          input.performedById,
          AuditAction.CREATE,
          "IP_POOL",
          pool.id,
          "Created IP pool",
          { newValue: { name: pool.name, cidr: pool.cidr, family: pool.family } },
        );
        return pool;
      }, transactionOptions);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new IpamServiceError(
          "A pool with this name already exists.",
          409,
          "ip_pool_duplicate_name",
        );
      }
      throw error;
    }
  }

  async listAddresses(poolId: string, status?: IpAddressStatus, limit = 100, offset = 0) {
    const pool = await prisma.ipPool.findUnique({ where: { id: poolId } });
    if (!pool) {
      throw new IpamServiceError("IP pool not found.", 404, "ip_pool_not_found");
    }
    const where = { pool_id: poolId, ...(status ? { status } : {}) };
    const rows = await prisma.ipAddress.findMany({ where });
    rows.sort((left, right) => {
      const leftInt = parseIpAddress(left.address).addressInt;
      const rightInt = parseIpAddress(right.address).addressInt;
      return leftInt < rightInt ? -1 : leftInt > rightInt ? 1 : 0;
    });
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 0), 1000);
    const safeOffset = Math.max(Math.trunc(offset), 0);
    return { data: rows.slice(safeOffset, safeOffset + safeLimit), total: rows.length };
  }

  private async validateCustomerAndService(
    transaction: Prisma.TransactionClient,
    customerId?: string | null,
    customerServiceId?: string | null,
  ): Promise<void> {
    if (customerId) {
      const customer = await transaction.customer.findUnique({
        where: { id: customerId },
        select: { id: true },
      });
      if (!customer) {
        throw new IpamServiceError(
          `Customer with ID ${customerId} not found.`,
          404,
          "customer_not_found",
        );
      }
    }

    if (customerServiceId) {
      const service = await transaction.customerService.findUnique({
        where: { id: customerServiceId },
        select: { id: true, customer_id: true },
      });
      if (!service) {
        throw new IpamServiceError(
          `Customer service with ID ${customerServiceId} not found.`,
          404,
          "customer_service_not_found",
        );
      }
      if (customerId && service.customer_id !== customerId) {
        throw new IpamServiceError(
          "Customer service does not belong to the specified customer.",
          400,
          "customer_service_mismatch",
        );
      }
    }
  }

  async allocateAddress(input: {
    poolId: string;
    customerId?: string | null;
    customerServiceId?: string | null;
    address?: string;
    reason?: string;
    reservedUntil?: Date | null;
    status?: IpAddressStatus;
    performedById?: string | null;
  }) {
    const targetStatus = input.status ?? "ASSIGNED";
    let requestedAddress: ReturnType<typeof parseIpAddress> | null = null;
    if (input.address) {
      try {
        requestedAddress = parseIpAddress(input.address.trim());
      } catch (error) {
        throw new IpamServiceError(
          error instanceof Error ? error.message : "The requested IP address is invalid.",
          400,
          "ip_address_invalid",
        );
      }
    }

    return prisma.$transaction(async (transaction) => {
      await this.acquireLock(transaction, `ipam-pool:${input.poolId}`);
      const pool = await transaction.ipPool.findUnique({ where: { id: input.poolId } });
      if (!pool) {
        throw new IpamServiceError("IP pool not found.", 404, "ip_pool_not_found");
      }
      await this.validateCustomerAndService(transaction, input.customerId, input.customerServiceId);

      const block = parseBlock(pool.cidr, pool.family);
      const bounds = usableHostBounds(block);
      if (!bounds) {
        throw new IpamServiceError(
          "No IP addresses are available in the requested pool.",
          409,
          "ip_pool_exhausted",
        );
      }

      const rows = await transaction.ipAddress.findMany({ where: { pool_id: pool.id } });
      const parsedRows = rows.map((row) => ({
        row,
        int: parseIpAddress(row.address).addressInt,
      }));
      const occupied = parsedRows
        .filter(
          ({ row, int }) => row.status !== "AVAILABLE" && int >= bounds.start && int <= bounds.end,
        )
        .map(({ int }) => addressBlock(int, block.family));
      const availableRows = parsedRows.filter(
        ({ row, int }) => row.status === "AVAILABLE" && int >= bounds.start && int <= bounds.end,
      );

      let selectedInt: bigint | null = null;
      let selectedRow: (typeof parsedRows)[number] | null = null;
      if (requestedAddress) {
        if (
          requestedAddress.family !== block.family ||
          requestedAddress.addressInt < bounds.start ||
          requestedAddress.addressInt > bounds.end
        ) {
          throw new IpamServiceError(
            "The requested address is outside the usable pool range.",
            400,
            "ip_address_outside_pool",
          );
        }
        selectedInt = requestedAddress.addressInt;
        selectedRow = availableRows.find(({ int }) => int === selectedInt) ?? null;
        const existing = parsedRows.find(({ int }) => int === selectedInt);
        if (existing && existing.row.status !== "AVAILABLE") {
          throw new IpamServiceError(
            `Address ${formatIpAddress(selectedInt, block.family)} is not available for allocation.`,
            409,
            "ip_address_unavailable",
          );
        }
      } else {
        const gap = findNextAvailableHost(block, occupied, pool.allocation_strategy);
        const candidates = [...availableRows.map(({ int }) => int), ...(gap === null ? [] : [gap])];
        if (candidates.length > 0) {
          selectedInt =
            pool.allocation_strategy === "LAST_AVAILABLE"
              ? candidates.reduce((left, right) => (left > right ? left : right))
              : candidates.reduce((left, right) => (left < right ? left : right));
          selectedRow = availableRows.find(({ int }) => int === selectedInt) ?? null;
        }
      }

      if (selectedInt === null) {
        throw new IpamServiceError(
          "No IP addresses are available in the requested pool.",
          409,
          "ip_pool_exhausted",
        );
      }

      let address;
      if (selectedRow) {
        const updateResult = await transaction.ipAddress.updateMany({
          where: { id: selectedRow.row.id, status: "AVAILABLE" },
          data: {
            status: targetStatus,
            reserved_until: input.reservedUntil ?? null,
            customer_id: input.customerId ?? null,
            customer_service_id: input.customerServiceId ?? null,
            updatedAt: new Date(),
          },
        });
        if (updateResult.count !== 1) {
          throw new IpamServiceError(
            "The address was allocated by another request.",
            409,
            "ip_address_allocation_conflict",
          );
        }
        address = await transaction.ipAddress.findUnique({ where: { id: selectedRow.row.id } });
      } else {
        try {
          address = await transaction.ipAddress.create({
            data: {
              pool_id: pool.id,
              address: formatIpAddress(selectedInt, block.family),
              family: block.family,
              status: targetStatus,
              reserved_until: input.reservedUntil ?? null,
              customer_id: input.customerId ?? null,
              customer_service_id: input.customerServiceId ?? null,
            },
          });
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new IpamServiceError(
              "The address was allocated by another request.",
              409,
              "ip_address_allocation_conflict",
            );
          }
          throw error;
        }
      }

      if (!address) {
        throw new IpamServiceError(
          "Failed to verify the allocated address.",
          500,
          "ip_address_allocation_missing",
        );
      }

      await transaction.ipAssignmentHistory.create({
        data: {
          pool_id: pool.id,
          ip_address_id: address.id,
          customer_id: input.customerId ?? null,
          customer_service_id: input.customerServiceId ?? null,
          action: targetStatus === "RESERVED" ? "RESERVED" : "ASSIGNED",
          from_status: "AVAILABLE",
          to_status: targetStatus,
          reason: input.reason ?? "Allocated by IPAM service",
          performed_by_id: input.performedById ?? null,
        },
      });
      await this.writeAudit(
        transaction,
        input.performedById,
        AuditAction.ASSIGN,
        "IP_ADDRESS",
        address.id,
        input.reason ?? "IP address allocated",
        {
          newValue: {
            address: address.address,
            poolId: pool.id,
            customerId: input.customerId,
            status: targetStatus,
          },
        },
      );
      return address;
    }, transactionOptions);
  }

  async reserveAddress(input: {
    poolId: string;
    address?: string;
    customerId?: string | null;
    customerServiceId?: string | null;
    reservedUntil: Date;
    reason?: string;
    performedById?: string | null;
  }) {
    return this.allocateAddress({ ...input, status: "RESERVED" });
  }

  async reassignAddress(input: {
    addressId: string;
    newCustomerId: string;
    newCustomerServiceId?: string | null;
    reason?: string;
    performedById?: string | null;
  }) {
    return prisma.$transaction(async (transaction) => {
      await this.acquireLock(transaction, `ipam-address:${input.addressId}`);
      const address = await transaction.ipAddress.findUnique({ where: { id: input.addressId } });
      if (!address) {
        throw new IpamServiceError("IP address not found.", 404, "ip_address_not_found");
      }
      await this.validateCustomerAndService(
        transaction,
        input.newCustomerId,
        input.newCustomerServiceId,
      );

      const result = await transaction.ipAddress.update({
        where: { id: address.id },
        data: {
          customer_id: input.newCustomerId,
          customer_service_id: input.newCustomerServiceId ?? null,
          status: "ASSIGNED",
          updatedAt: new Date(),
        },
      });
      await transaction.ipAssignmentHistory.create({
        data: {
          pool_id: address.pool_id,
          ip_address_id: address.id,
          customer_id: input.newCustomerId,
          customer_service_id: input.newCustomerServiceId ?? null,
          action: "REASSIGNED",
          from_status: address.status,
          to_status: "ASSIGNED",
          reason:
            input.reason ??
            `Reassigned from customer ${address.customer_id ?? "none"} to ${input.newCustomerId}`,
          performed_by_id: input.performedById ?? null,
        },
      });
      await this.writeAudit(
        transaction,
        input.performedById,
        AuditAction.UPDATE,
        "IP_ADDRESS",
        address.id,
        input.reason ?? "IP address reassigned",
        {
          oldValue: { customerId: address.customer_id, serviceId: address.customer_service_id },
          newValue: { customerId: input.newCustomerId, serviceId: input.newCustomerServiceId },
        },
      );
      return result;
    }, transactionOptions);
  }

  async releaseAddress(input: {
    addressId: string;
    reason?: string;
    customerId?: string | null;
    customerServiceId?: string | null;
    performedById?: string | null;
  }) {
    return prisma.$transaction(async (transaction) => {
      await this.acquireLock(transaction, `ipam-address:${input.addressId}`);
      const address = await transaction.ipAddress.findUnique({ where: { id: input.addressId } });
      if (!address) {
        throw new IpamServiceError("IP address not found.", 404, "ip_address_not_found");
      }
      const result = await transaction.ipAddress.updateMany({
        where: { id: address.id, status: { in: ["RESERVED", "ASSIGNED"] } },
        data: {
          status: "AVAILABLE",
          reserved_until: null,
          customer_id: null,
          customer_service_id: null,
          updatedAt: new Date(),
        },
      });
      if (result.count !== 1) {
        throw new IpamServiceError(
          "Address is not currently assigned or reserved.",
          409,
          "ip_address_release_failed",
        );
      }
      const current = await transaction.ipAddress.findUnique({ where: { id: address.id } });
      if (!current) {
        throw new IpamServiceError(
          "Address record is missing after release.",
          500,
          "ip_address_missing_after_release",
        );
      }
      await transaction.ipAssignmentHistory.create({
        data: {
          pool_id: address.pool_id,
          ip_address_id: address.id,
          customer_id: input.customerId ?? address.customer_id,
          customer_service_id: input.customerServiceId ?? address.customer_service_id,
          action: "RELEASED",
          from_status: address.status,
          to_status: "AVAILABLE",
          reason: input.reason ?? "Released by IPAM service",
          performed_by_id: input.performedById ?? null,
        },
      });
      await this.writeAudit(
        transaction,
        input.performedById,
        AuditAction.STATUS_CHANGE,
        "IP_ADDRESS",
        address.id,
        input.reason ?? "IP address released",
        {
          oldValue: { status: address.status, customerId: address.customer_id },
          newValue: { status: "AVAILABLE", customerId: null },
        },
      );
      return current;
    }, transactionOptions);
  }

  async getAssignments(query?: {
    poolId?: string;
    customerId?: string;
    ipAddressId?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: { pool_id?: string; customer_id?: string; ip_address_id?: string } = {};
    if (query?.poolId) where.pool_id = query.poolId;
    if (query?.customerId) where.customer_id = query.customerId;
    if (query?.ipAddressId) where.ip_address_id = query.ipAddressId;
    return prisma.ipAssignmentHistory.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take: query?.limit ?? 200,
      skip: query?.offset ?? 0,
      include: { ip_address: { select: { address: true, family: true } } },
    });
  }

  async listPrefixes(query: {
    family?: IpAddressFamily;
    role?: PrefixAllocationRole;
    status?: IpPrefixStatus;
    parentPrefixId?: string;
    customerServiceId?: string;
    page: number;
    limit: number;
  }) {
    if (query.family && !addressFamilies.has(query.family)) {
      throw new IpamServiceError("Invalid IP address family.", 400, "ip_prefix_invalid_family");
    }
    if (query.role && !prefixRoles.has(query.role)) {
      throw new IpamServiceError("Invalid prefix allocation role.", 400, "ip_prefix_invalid_role");
    }
    if (query.status && !prefixStatuses.has(query.status)) {
      throw new IpamServiceError("Invalid prefix status.", 400, "ip_prefix_invalid_status");
    }
    if (
      !Number.isInteger(query.page) ||
      query.page < 1 ||
      !Number.isInteger(query.limit) ||
      query.limit < 1
    ) {
      throw new IpamServiceError(
        "Invalid pagination parameters.",
        400,
        "ip_prefix_invalid_pagination",
      );
    }

    const where: Prisma.IpPrefixBlockWhereInput = {};
    if (query.family) where.family = query.family;
    if (query.role) where.role = query.role;
    if (query.status) where.status = query.status;
    if (query.parentPrefixId) where.parent_prefix_id = query.parentPrefixId;
    if (query.customerServiceId) where.customer_service_id = query.customerServiceId;
    const page = query.page;
    const limit = Math.min(query.limit, 200);
    const [data, total] = await Promise.all([
      prisma.ipPrefixBlock.findMany({
        where,
        orderBy: [{ network_start_hex: "asc" }, { prefix_length: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.ipPrefixBlock.count({ where }),
    ]);
    return { data, total };
  }

  async getPrefix(id: string) {
    const prefix = await prisma.ipPrefixBlock.findUnique({
      where: { id },
      include: {
        parent_prefix: { select: { id: true, cidr: true } },
        _count: { select: { child_prefixes: true, radius_entitlements: true } },
      },
    });
    if (!prefix) {
      throw new IpamServiceError("IP prefix block not found.", 404, "ip_prefix_not_found");
    }
    return prefix;
  }

  async createRootOrChildPrefix(input: CreateRootOrChildPrefixInput) {
    validatePrefixRole(input.role);
    if (input.status) validatePrefixStatus(input.status);
    const block = parseBlock(input.cidr, input.family);
    if (!input.parentPrefixId) {
      if (input.role === PrefixAllocationRole.ROOT_RIR_BLOCK) {
        const validRoot =
          block.family === "IPV4"
            ? block.prefixLength >= 16 && block.prefixLength <= 24
            : block.prefixLength >= 32 && block.prefixLength <= 48;
        if (!validRoot) {
          throw new IpamServiceError(
            "Root blocks must be IPv4 /16-/24 or IPv6 /32-/48.",
            400,
            "ip_prefix_invalid_root_size",
          );
        }
      } else if (input.role !== PrefixAllocationRole.INFRA_LOOPBACK) {
        throw new IpamServiceError(
          "Root blocks must use ROOT_RIR_BLOCK or INFRA_LOOPBACK role.",
          400,
          "ip_prefix_invalid_root_role",
        );
      }
    } else if (input.role === PrefixAllocationRole.ROOT_RIR_BLOCK) {
      throw new IpamServiceError(
        "ROOT_RIR_BLOCK cannot be assigned as a child prefix.",
        400,
        "ip_prefix_invalid_role",
      );
    }

    try {
      return await prisma.$transaction(async (transaction) => {
        const lockKey = input.parentPrefixId
          ? `ipam-prefix:${input.parentPrefixId}`
          : `ipam-prefix-root:${block.family}`;
        await this.acquireLock(transaction, lockKey);

        let parent: Prisma.IpPrefixBlockGetPayload<Record<string, never>> | null = null;
        if (input.parentPrefixId) {
          parent = await transaction.ipPrefixBlock.findUnique({
            where: { id: input.parentPrefixId },
          });
          if (!parent) {
            throw new IpamServiceError(
              "Parent prefix block not found.",
              404,
              "ip_prefix_parent_not_found",
            );
          }
          if (parent.status === IpPrefixStatus.QUARANTINED) {
            throw new IpamServiceError(
              "Parent prefix is quarantined.",
              409,
              "ip_prefix_parent_quarantined",
            );
          }
          if (
            !containsPrefix(rowBlock(parent), block) ||
            block.prefixLength <= parent.prefix_length
          ) {
            throw new IpamServiceError(
              "Child prefix must be strictly contained by its parent.",
              400,
              "ip_prefix_out_of_bounds",
            );
          }
        }

        if (input.popId) {
          const pop = await transaction.pop.findUnique({
            where: { id: input.popId },
            select: { id: true },
          });
          if (!pop) {
            throw new IpamServiceError("POP not found.", 404, "ip_prefix_pop_not_found");
          }
        }

        const overlapping = await transaction.ipPrefixBlock.findMany({
          where: {
            ...rangeWhere(block),
            ...(input.parentPrefixId
              ? { parent_prefix_id: input.parentPrefixId }
              : { parent_prefix_id: null }),
          },
        });
        const now = new Date();
        const blocking = overlapping.filter((row) => !quarantineExpired(row, now));
        if (blocking.length > 0) {
          throw new IpamServiceError(
            "The CIDR overlaps an existing prefix in the same scope.",
            409,
            "ip_prefix_overlap",
          );
        }

        const reclaimable = overlapping.find((row) => row.cidr === block.canonicalCidr);
        const data = {
          parent_prefix_id: input.parentPrefixId ?? null,
          pop_id: input.popId ?? parent?.pop_id ?? null,
          family: block.family,
          cidr: block.canonicalCidr,
          prefix_length: block.prefixLength,
          network_start_hex: hexNetworkBounds(block).networkStartHex,
          network_end_hex: hexNetworkBounds(block).networkEndHex,
          role: input.role,
          status:
            input.status ??
            (input.parentPrefixId ? IpPrefixStatus.ALLOCATED : IpPrefixStatus.AVAILABLE),
          notes: input.notes ?? null,
          quarantine_until: null,
          released_at: null,
          updatedAt: now,
        };
        const prefix = reclaimable
          ? await transaction.ipPrefixBlock.update({ where: { id: reclaimable.id }, data })
          : await transaction.ipPrefixBlock.create({
              data: { ...data, business_id: `IPB-${crypto.randomUUID()}` },
            });
        await this.writeAudit(
          transaction,
          input.performedById,
          reclaimable ? AuditAction.UPDATE : AuditAction.CREATE,
          "IP_PREFIX_BLOCK",
          prefix.id,
          reclaimable ? "Reclaimed IP prefix" : "Created IP prefix",
          { newValue: { cidr: prefix.cidr, role: prefix.role, status: prefix.status } },
        );
        return prefix;
      }, transactionOptions);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new IpamServiceError(
          "The canonical CIDR already exists.",
          409,
          "ip_prefix_duplicate",
        );
      }
      throw error;
    }
  }

  private async resolveRadiusPoolName(
    transaction: Prisma.TransactionClient,
    parent: Prisma.IpPrefixBlockGetPayload<Record<string, never>>,
  ): Promise<string | null> {
    let current: Prisma.IpPrefixBlockGetPayload<Record<string, never>> | null = parent;
    while (current) {
      if (current.role === PrefixAllocationRole.DYNAMIC_POOL) return current.cidr;
      if (!current.parent_prefix_id) return null;
      current = await transaction.ipPrefixBlock.findUnique({
        where: { id: current.parent_prefix_id },
      });
    }
    return null;
  }

  async delegateSubscriberPrefix(input: DelegateSubscriberPrefixInput) {
    validatePrefixRole(input.role);
    if (input.role === PrefixAllocationRole.ROOT_RIR_BLOCK) {
      throw new IpamServiceError(
        "A subscriber allocation cannot use ROOT_RIR_BLOCK.",
        400,
        "ip_prefix_invalid_role",
      );
    }
    const subscriberRole =
      input.role === PrefixAllocationRole.PD_DELEGATION ||
      input.role === PrefixAllocationRole.STATIC_SUBSCRIBER;
    if (subscriberRole && (!input.customerId || !input.customerServiceId)) {
      throw new IpamServiceError(
        "Subscriber delegation requires customerId and customerServiceId.",
        400,
        "ip_prefix_customer_required",
      );
    }

    const prefix = await prisma.$transaction(async (transaction) => {
      await this.acquireLock(transaction, `ipam-prefix:${input.parentPrefixId}`);
      const parent = await transaction.ipPrefixBlock.findUnique({
        where: { id: input.parentPrefixId },
      });
      if (!parent) {
        throw new IpamServiceError(
          "Parent prefix block not found.",
          404,
          "ip_prefix_parent_not_found",
        );
      }
      if (parent.status === IpPrefixStatus.QUARANTINED) {
        throw new IpamServiceError(
          "Parent prefix is quarantined.",
          409,
          "ip_prefix_parent_quarantined",
        );
      }
      const parentBlock = rowBlock(parent);
      if (
        !Number.isInteger(input.targetPrefixLength) ||
        input.targetPrefixLength <= parentBlock.prefixLength ||
        input.targetPrefixLength > (parentBlock.family === "IPV4" ? 32 : 128)
      ) {
        throw new IpamServiceError(
          "The target prefix length is invalid for this parent.",
          400,
          "ip_prefix_invalid_target",
        );
      }
      await this.validateCustomerAndService(transaction, input.customerId, input.customerServiceId);

      const children = await transaction.ipPrefixBlock.findMany({
        where: { parent_prefix_id: parent.id },
      });
      const now = new Date();
      const activeChildren = children.filter((row) => !quarantineExpired(row, now));
      const next = findNextAvailableSubPrefix(
        parentBlock,
        input.targetPrefixLength,
        activeChildren.map(rowBlock),
      );
      if (!next) {
        throw new IpamServiceError("No aligned child prefixes remain.", 409, "ip_prefix_exhausted");
      }

      const reclaimable = children.find(
        (row) => row.cidr === next.canonicalCidr && quarantineExpired(row, now),
      );
      const prefix = reclaimable
        ? await transaction.ipPrefixBlock.update({
            where: { id: reclaimable.id },
            data: {
              customer_id: input.customerId ?? null,
              customer_service_id: input.customerServiceId ?? null,
              role: input.role,
              status: IpPrefixStatus.ALLOCATED,
              notes: input.notes ?? null,
              quarantine_until: null,
              released_at: null,
              updatedAt: now,
            },
          })
        : await transaction.ipPrefixBlock.create({
            data: {
              business_id: `IPB-${crypto.randomUUID()}`,
              parent_prefix_id: parent.id,
              pop_id: parent.pop_id,
              customer_id: input.customerId ?? null,
              customer_service_id: input.customerServiceId ?? null,
              family: next.family,
              cidr: next.canonicalCidr,
              prefix_length: next.prefixLength,
              network_start_hex: hexNetworkBounds(next).networkStartHex,
              network_end_hex: hexNetworkBounds(next).networkEndHex,
              role: input.role,
              status: IpPrefixStatus.ALLOCATED,
              notes: input.notes ?? null,
            },
          });

      if (subscriberRole && input.customerServiceId) {
        const poolName = await this.resolveRadiusPoolName(transaction, parent);
        await transaction.radiusEntitlement.updateMany({
          where: {
            customer_service_id: input.customerServiceId,
            state: { not: "TERMINATED" },
          },
          data: {
            prefix_allocation_id: prefix.id,
            framed_ip_address: firstFramedAddress(next),
            framed_ipv6_prefix: next.family === "IPV6" ? next.canonicalCidr : null,
            delegated_ipv6_prefix:
              next.family === "IPV6" && input.role === PrefixAllocationRole.PD_DELEGATION
                ? next.canonicalCidr
                : null,
            radius_pool_name: poolName,
          },
        });
      }

      await this.writeAudit(
        transaction,
        input.performedById,
        reclaimable ? AuditAction.UPDATE : AuditAction.CREATE,
        "IP_PREFIX_BLOCK",
        prefix.id,
        "Delegated IP prefix",
        {
          newValue: {
            cidr: prefix.cidr,
            parentId: parent.id,
            customerId: input.customerId,
            customerServiceId: input.customerServiceId,
            role: prefix.role,
          },
        },
      );
      return prefix;
    }, transactionOptions);
    if (subscriberRole && input.customerServiceId) {
      await radiusAaaCache.refreshForService(input.customerServiceId).catch(() => undefined);
    }
    return prefix;
  }

  async releasePrefixAllocation(
    prefixId: string,
    input: { reason?: string; performedById?: string | null } = {},
  ) {
    let affectedServiceIds: string[] = [];
    const updated = await prisma.$transaction(async (transaction) => {
      await this.acquireLock(transaction, `ipam-prefix:${prefixId}`);
      const prefix = await transaction.ipPrefixBlock.findUnique({ where: { id: prefixId } });
      if (!prefix) {
        throw new IpamServiceError("IP prefix block not found.", 404, "ip_prefix_not_found");
      }
      if (prefix.status === IpPrefixStatus.QUARANTINED) return prefix;
      const childCount = await transaction.ipPrefixBlock.count({
        where: { parent_prefix_id: prefix.id },
      });
      if (childCount > 0) {
        throw new IpamServiceError(
          "Release child prefix allocations before releasing this prefix.",
          409,
          "ip_prefix_has_children",
        );
      }

      const now = new Date();
      const quarantineUntil = new Date(
        now.getTime() + env.IPAM_PREFIX_QUARANTINE_HOURS * 3_600_000,
      );
      const affectedEntitlements = await transaction.radiusEntitlement.findMany({
        where: { prefix_allocation_id: prefix.id },
        select: { customer_service_id: true },
      });
      affectedServiceIds = [
        ...new Set(
          affectedEntitlements.flatMap(({ customer_service_id }) =>
            customer_service_id ? [customer_service_id] : [],
          ),
        ),
      ];
      const updated = await transaction.ipPrefixBlock.update({
        where: { id: prefix.id },
        data: {
          status: IpPrefixStatus.QUARANTINED,
          customer_id: null,
          customer_service_id: null,
          quarantine_until: quarantineUntil,
          released_at: now,
          updatedAt: now,
        },
      });
      await transaction.radiusEntitlement.updateMany({
        where: { prefix_allocation_id: prefix.id },
        data: {
          prefix_allocation_id: null,
          framed_ip_address: null,
          framed_ipv6_prefix: null,
          delegated_ipv6_prefix: null,
          radius_pool_name: null,
        },
      });
      await this.writeAudit(
        transaction,
        input.performedById,
        AuditAction.STATUS_CHANGE,
        "IP_PREFIX_BLOCK",
        prefix.id,
        input.reason ?? "IP prefix released",
        {
          oldValue: { status: prefix.status, customerId: prefix.customer_id },
          newValue: { status: updated.status, quarantineUntil: updated.quarantine_until },
        },
      );
      return updated;
    }, transactionOptions);
    await radiusAaaCache.refreshForServices(affectedServiceIds).catch(() => undefined);
    return updated;
  }

  async getPrefixUtilizationSummary(prefixId: string): Promise<PrefixUtilizationSummary> {
    const prefix = await prisma.ipPrefixBlock.findUnique({ where: { id: prefixId } });
    if (!prefix) {
      throw new IpamServiceError("IP prefix block not found.", 404, "ip_prefix_not_found");
    }
    const descendants = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH RECURSIVE prefix_tree AS (
        SELECT id, parent_prefix_id FROM "IpPrefixBlock" WHERE id = ${prefixId}
        UNION ALL
        SELECT child.id, child.parent_prefix_id
        FROM "IpPrefixBlock" child
        JOIN prefix_tree parent ON child.parent_prefix_id = parent.id
      )
      SELECT id FROM prefix_tree
    `);
    const ids = descendants.map(({ id }) => id);
    const rows = await prisma.ipPrefixBlock.findMany({ where: { id: { in: ids } } });
    const parentIds = new Set(
      rows.map((row) => row.parent_prefix_id).filter((id): id is string => id !== null),
    );
    const leaves = rows.filter((row) => !parentIds.has(row.id));
    const now = new Date();
    let allocatedCapacity = 0n;
    let quarantinedCapacity = 0n;
    let allocationCount = 0;
    for (const row of leaves) {
      const capacity = prefixCapacity(row.prefix_length, row.family);
      if (row.status === IpPrefixStatus.ALLOCATED || row.status === IpPrefixStatus.RESERVED) {
        allocatedCapacity += capacity;
        allocationCount += 1;
      } else if (row.status === IpPrefixStatus.QUARANTINED && !quarantineExpired(row, now)) {
        quarantinedCapacity += capacity;
      }
    }

    const block = rowBlock(prefix);
    const capacity = prefixCapacity(block.prefixLength, block.family);
    const remainingCapacity =
      capacity > allocatedCapacity + quarantinedCapacity
        ? capacity - allocatedCapacity - quarantinedCapacity
        : 0n;
    const slotPrefixLength = Math.max(block.family === "IPV6" ? 64 : 32, block.prefixLength);
    const slotSize = prefixCapacity(slotPrefixLength, block.family);
    return {
      prefixId: prefix.id,
      cidr: prefix.cidr,
      family: prefix.family,
      capacity: capacity.toString(),
      allocatedCapacity: allocatedCapacity.toString(),
      quarantinedCapacity: quarantinedCapacity.toString(),
      remainingCapacity: remainingCapacity.toString(),
      allocationCount,
      allocationPercentage: percentage(allocatedCapacity, capacity),
      slotPrefixLength,
      totalSlots: (capacity / slotSize).toString(),
      allocatedSlots: (allocatedCapacity / slotSize).toString(),
      remainingSlots: (remainingCapacity / slotSize).toString(),
      isExhausted: remainingCapacity === 0n,
    };
  }
}

export const ipamService = new IpamService();
