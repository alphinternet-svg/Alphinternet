import * as crypto from "node:crypto";
import * as bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { radiusAaaCache, type RadiusAaaProfile } from "./radius-aaa-cache.service.js";
import { RadiusServiceError } from "./radius.service.js";
import type {
  AuthenticationRequest,
  AuthenticationResult,
  AuthorizationRequest,
  AuthorizationResult,
  NasDeviceInput,
  NasDeviceListQuery,
  NasDeviceUpdateInput,
  NasDeviceView,
  RadiusAccountingBatchInput,
  RadiusAccountingRecordInput,
  RadiusAccountingRecordListQuery,
  RadiusAccountingRecordView,
  RadiusAccountSessionListQuery,
  RadiusAccountSessionView,
  RadiusEntitlementInput,
  RadiusEntitlementListQuery,
  RadiusEntitlementUpdateInput,
  RadiusEntitlementView,
  RadiusProfileInput,
  RadiusProfileListQuery,
  RadiusProfileUpdateInput,
  RadiusProfileView,
  RadiusRepository,
  RadiusUserInput,
  RadiusUserListQuery,
  RadiusUserUpdateInput,
  RadiusUserView,
  SessionState,
} from "./radius.types.js";

const BCRYPT_ROUNDS = 12;

function nasSecretEncryptionKey(): Buffer {
  const configured =
    env.NAS_SECRET_ENCRYPTION_KEY ||
    env.MIKROTIK_COA_SECRET ||
    (env.NODE_ENV === "production" ? "" : `alphinternet-local-${env.NODE_ENV}`);
  if (!configured) {
    throw new RadiusServiceError(
      "NAS secret encryption key is not configured.",
      503,
      "nas_secret_encryption_unavailable",
    );
  }
  return crypto.createHash("sha256").update(configured, "utf8").digest();
}

export function encryptNasSharedSecret(secret: string): string {
  if (!secret) throw new Error("NAS shared secret cannot be empty.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", nasSecretEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `v1.${iv.toString("hex")}.${cipher.getAuthTag().toString("hex")}.${encrypted.toString("hex")}`;
}

export function decryptNasSharedSecret(value: string): string {
  const [version, ivHex, tagHex, ciphertextHex] = value.split(".");
  if (version !== "v1" || !ivHex || !tagHex || !ciphertextHex) {
    throw new RadiusServiceError(
      "NAS shared secret ciphertext is invalid; update the NAS credentials.",
      503,
      "nas_secret_ciphertext_invalid",
    );
  }
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      nasSecretEncryptionKey(),
      Buffer.from(ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextHex, "hex")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new RadiusServiceError(
      "Unable to decrypt this NAS shared secret; re-enter its credentials and verify the encryption key.",
      503,
      "nas_secret_decryption_failed",
    );
  }
}

type SortDirection = "asc" | "desc";

type ResolvedEntitlementReferences = {
  customerId: string | null;
  customerServiceId?: string;
  subscriptionId?: string;
  radiusUserId?: string;
  radiusProfileId?: string;
};

function serializeDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function serializeBigInt(value: bigint | number | null | undefined): number | null {
  if (value == null) return null;
  return Number(value);
}

function serializeJson(value: Prisma.JsonValue | null | undefined): Record<string, unknown> | null {
  if (value == null) return null;
  return value as Record<string, unknown>;
}

function buildCachedRadiusAttributes(profile: RadiusAaaProfile): Record<string, string> {
  const attributes: Record<string, string> = {};
  const framedIpAddress = profile.framedIpAddress ?? profile.staticIpv4;
  if (framedIpAddress) attributes["Framed-IP-Address"] = framedIpAddress;
  if (profile.framedIpv6Prefix) attributes["Framed-IPv6-Prefix"] = profile.framedIpv6Prefix;
  if (profile.delegatedIpv6Prefix) {
    attributes["Delegated-IPv6-Prefix"] = profile.delegatedIpv6Prefix;
  }
  if (profile.poolName) attributes["Pool-Name"] = profile.poolName;
  if (profile.rateLimit) attributes["Mikrotik-Rate-Limit"] = profile.rateLimit;
  return attributes;
}

function toBigInt(value: number | null | undefined): bigint | null | undefined {
  if (value == null) return null;
  return BigInt(value);
}

// Maps a client-facing sort key to the underlying Prisma/DB field name.
const profileSortFields: Record<string, string> = {
  name: "name",
  createdAt: "createdAt",
  status: "status",
};

const userSortFields: Record<string, string> = {
  username: "username",
  createdAt: "createdAt",
  lastAuthAt: "last_auth_at",
  status: "status",
};

const nasSortFields: Record<string, string> = {
  name: "name",
  identifier: "identifier",
  createdAt: "createdAt",
  status: "status",
};

const entitlementSortFields: Record<string, string> = {
  createdAt: "createdAt",
  effectiveFrom: "effective_from",
  state: "state",
};

const sessionSortFields: Record<string, string> = {
  startedAt: "started_at",
  duration: "duration_seconds",
  createdAt: "createdAt",
};

const accountingSortFields: Record<string, string> = {
  startTime: "start_time",
  duration: "duration_seconds",
  bytesIn: "bytes_in",
  bytesOut: "bytes_out",
  createdAt: "createdAt",
};

function buildOrderBy(
  fields: Record<string, string>,
  sortBy: string | undefined,
  fallback: string,
  direction: SortDirection,
): Record<string, SortDirection> {
  const key = (sortBy && fields[sortBy]) || fallback;
  return { [key]: direction };
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
}

const profileInclude = {
  _count: { select: { users: true, entitlements: true } },
} satisfies Prisma.RadiusProfileInclude;

const userInclude = {
  customer: { select: { business_id: true, name: true } },
  radius_profile: { select: { name: true } },
  _count: {
    select: {
      entitlements: true,
      sessions: { where: { state: "STARTED" } },
    },
  },
} satisfies Prisma.RadiusUserInclude;

const nasInclude = {
  _count: { select: { sessions: true, accounting: true } },
} satisfies Prisma.NasDeviceInclude;

const entitlementInclude = {
  customer: { select: { business_id: true, name: true } },
  subscription: { select: { package_name: true } },
  radius_user: { select: { business_id: true, username: true } },
  radius_profile: { select: { name: true } },
} satisfies Prisma.RadiusEntitlementInclude;

const sessionInclude = {
  radius_user: { select: { business_id: true, username: true } },
  nas_device: { select: { name: true, identifier: true } },
} satisfies Prisma.RadiusAccountSessionInclude;

const accountingInclude = {
  radius_user: { select: { business_id: true, username: true } },
  nas_device: { select: { name: true, identifier: true } },
} satisfies Prisma.RadiusAccountingRecordInclude;

type ProfileRow = Prisma.RadiusProfileGetPayload<{ include: typeof profileInclude }>;
type UserRow = Prisma.RadiusUserGetPayload<{ include: typeof userInclude }>;
type NasRow = Prisma.NasDeviceGetPayload<{ include: typeof nasInclude }>;
type EntitlementRow = Prisma.RadiusEntitlementGetPayload<{ include: typeof entitlementInclude }>;
type SessionRow = Prisma.RadiusAccountSessionGetPayload<{ include: typeof sessionInclude }>;
type AccountingRow = Prisma.RadiusAccountingRecordGetPayload<{ include: typeof accountingInclude }>;

function mapProfile(p: ProfileRow): RadiusProfileView {
  return {
    id: p.id,
    businessId: p.business_id,
    name: p.name,
    serviceClass: p.service_class,
    bandwidthProfile: p.bandwidth_profile,
    sessionTimeout: p.session_timeout,
    ipPool: p.ip_pool,
    vendorAttributes: serializeJson(p.vendor_attributes),
    status: p.status,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    userCount: p._count.users,
    entitlementCount: p._count.entitlements,
  };
}

function mapUser(u: UserRow): RadiusUserView {
  return {
    id: u.id,
    businessId: u.business_id,
    customerId: u.customer_id,
    customerBusinessId: u.customer?.business_id ?? null,
    customerName: u.customer?.name ?? null,
    username: u.username,
    fullName: u.full_name,
    status: u.status,
    radiusProfileId: u.radius_profile_id,
    radiusProfileName: u.radius_profile?.name ?? null,
    lastAuthAt: serializeDate(u.last_auth_at),
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
    entitlementCount: u._count.entitlements,
    activeSessionCount: u._count.sessions,
  };
}

function mapNasDevice(d: NasRow): NasDeviceView {
  return {
    id: d.id,
    businessId: d.business_id,
    identifier: d.identifier,
    name: d.name,
    host: d.host,
    vendor: d.vendor,
    status: d.status,
    enabled: d.enabled,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    sessionCount: d._count.sessions,
    accountingRecordCount: d._count.accounting,
  };
}

function mapEntitlement(e: EntitlementRow): RadiusEntitlementView {
  return {
    id: e.id,
    businessId: e.business_id,
    customerId: e.customer_id,
    customerBusinessId: e.customer?.business_id ?? null,
    customerName: e.customer?.name ?? null,
    customerServiceId: e.customer_service_id,
    subscriptionId: e.subscription_id,
    subscriptionBusinessId: null,
    subscriptionPackageName: e.subscription?.package_name ?? null,
    radiusUserId: e.radius_user_id,
    radiusUserBusinessId: e.radius_user?.business_id ?? null,
    radiusUsername: e.radius_user?.username ?? null,
    radiusProfileId: e.radius_profile_id,
    radiusProfileName: e.radius_profile?.name ?? null,
    prefixAllocationId: e.prefix_allocation_id,
    framedIpAddress: e.framed_ip_address,
    framedIpv6Prefix: e.framed_ipv6_prefix,
    delegatedIpv6Prefix: e.delegated_ipv6_prefix,
    radiusPoolName: e.radius_pool_name,
    state: e.state,
    reason: e.reason,
    effectiveFrom: serializeDate(e.effective_from),
    effectiveUntil: serializeDate(e.effective_until),
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}

function mapSession(s: SessionRow): RadiusAccountSessionView {
  return {
    id: s.id,
    businessId: s.business_id,
    sessionId: s.session_id,
    radiusUserId: s.radius_user_id,
    radiusUserBusinessId: s.radius_user?.business_id ?? null,
    radiusUsername: s.radius_user?.username ?? null,
    nasDeviceId: s.nas_device_id,
    nasDeviceName: s.nas_device?.name ?? null,
    nasDeviceIdentifier: s.nas_device?.identifier ?? null,
    framedIp: s.framed_ip,
    state: s.state,
    startedAt: serializeDate(s.started_at),
    stoppedAt: serializeDate(s.stopped_at),
    durationSeconds: s.duration_seconds,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

function mapAccounting(r: AccountingRow): RadiusAccountingRecordView {
  return {
    id: r.id,
    businessId: r.business_id,
    acctUniqueId: r.acct_unique_id,
    sessionId: r.session_id,
    radiusUserId: r.radius_user_id,
    radiusUserBusinessId: r.radius_user?.business_id ?? null,
    radiusUsername: r.radius_user?.username ?? null,
    nasDeviceId: r.nas_device_id,
    nasDeviceName: r.nas_device?.name ?? null,
    nasDeviceIdentifier: r.nas_device?.identifier ?? null,
    recordType: r.record_type,
    startTime: serializeDate(r.start_time),
    stopTime: serializeDate(r.stop_time),
    durationSeconds: r.duration_seconds,
    bytesIn: serializeBigInt(r.bytes_in),
    bytesOut: serializeBigInt(r.bytes_out),
    framedIp: r.framed_ip,
    terminateCause: r.terminate_cause,
    metadata: serializeJson(r.metadata),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

class PrismaRadiusRepository implements RadiusRepository {
  private generateId(): string {
    return crypto.randomUUID();
  }

  private hashPassword(password: string): string {
    return bcrypt.hashSync(password, BCRYPT_ROUNDS);
  }

  private verifyPassword(password: string, hash: string): boolean {
    return bcrypt.compareSync(password, hash);
  }

  private hashSharedSecret(secret: string): string {
    return bcrypt.hashSync(secret, BCRYPT_ROUNDS);
  }

  async listProfiles(
    query: RadiusProfileListQuery,
  ): Promise<{ data: RadiusProfileView[]; total: number }> {
    const where: Prisma.RadiusProfileWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }
    if (query.search) {
      where.OR = [{ name: { contains: query.search, mode: "insensitive" } }];
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.radiusProfile.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          profileSortFields,
          query.sortBy,
          "name",
          direction,
        ) as Prisma.RadiusProfileOrderByWithRelationInput,
        include: profileInclude,
      }),
      prisma.radiusProfile.count({ where }),
    ]);

    return { data: rows.map(mapProfile), total };
  }

  async getProfile(id: string): Promise<RadiusProfileView | null> {
    const profile = await prisma.radiusProfile.findUnique({
      where: { id },
      include: profileInclude,
    });
    return profile ? mapProfile(profile) : null;
  }

  async createProfile(input: RadiusProfileInput): Promise<RadiusProfileView> {
    const profile = await prisma.radiusProfile.create({
      data: {
        business_id: input.businessId,
        name: input.name,
        service_class: input.serviceClass,
        bandwidth_profile: input.bandwidthProfile,
        session_timeout: input.sessionTimeout,
        ip_pool: input.ipPool,
        vendor_attributes: input.vendorAttributes as Prisma.InputJsonValue,
        status: input.status ?? "ACTIVE",
      },
      include: profileInclude,
    });
    return mapProfile(profile);
  }

  async updateProfile(
    id: string,
    input: RadiusProfileUpdateInput,
  ): Promise<RadiusProfileView | null> {
    const profile = await prisma.radiusProfile
      .update({
        where: { id },
        data: {
          name: input.name,
          service_class: input.serviceClass,
          bandwidth_profile: input.bandwidthProfile,
          session_timeout: input.sessionTimeout,
          ip_pool: input.ipPool,
          vendor_attributes: input.vendorAttributes as Prisma.InputJsonValue | undefined,
          status: input.status,
        },
        include: profileInclude,
      })
      .catch((error) => {
        if (isNotFoundError(error)) return null;
        throw error;
      });

    if (profile) {
      await radiusAaaCache.refreshForProfile(profile.id).catch(() => undefined);
    }
    return profile ? mapProfile(profile) : null;
  }

  async deleteProfile(id: string): Promise<boolean> {
    await radiusAaaCache.invalidateForProfile(id).catch(() => undefined);
    try {
      await prisma.radiusProfile.delete({ where: { id } });
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async listUsers(query: RadiusUserListQuery): Promise<{ data: RadiusUserView[]; total: number }> {
    const where: Prisma.RadiusUserWhereInput = {};

    if (query.customer) {
      where.customer_id = query.customer;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.search) {
      where.OR = [
        { username: { contains: query.search, mode: "insensitive" } },
        { full_name: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.radiusUser.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          userSortFields,
          query.sortBy,
          "username",
          direction,
        ) as Prisma.RadiusUserOrderByWithRelationInput,
        include: userInclude,
      }),
      prisma.radiusUser.count({ where }),
    ]);

    return { data: rows.map(mapUser), total };
  }

  async getUser(id: string): Promise<RadiusUserView | null> {
    const user = await prisma.radiusUser.findUnique({
      where: { id },
      include: userInclude,
    });
    return user ? mapUser(user) : null;
  }

  async getUserByUsername(username: string): Promise<RadiusUserView | null> {
    const user = await prisma.radiusUser.findUnique({
      where: { username },
      include: userInclude,
    });
    return user ? mapUser(user) : null;
  }

  private async resolveCustomerId(
    tx: Prisma.TransactionClient,
    customerId?: string,
    customerBusinessId?: string,
  ): Promise<string | undefined> {
    if (!customerId && !customerBusinessId) return undefined;
    const customer = await tx.customer.findFirst({
      where: {
        deletedAt: null,
        ...(customerId ? { id: customerId } : { business_id: customerBusinessId! }),
      },
      select: { id: true, business_id: true },
    });
    if (
      !customer ||
      (customerId && customerBusinessId && customer.business_id !== customerBusinessId)
    ) {
      throw new RadiusServiceError("Customer not found.", 404, "customer_not_found");
    }
    return customer.id;
  }

  async createUser(input: RadiusUserInput): Promise<RadiusUserView> {
    const passwordHash = input.password ? this.hashPassword(input.password) : null;
    const user = await prisma.$transaction(async (tx) => {
      const customerId = await this.resolveCustomerId(
        tx,
        input.customerId,
        input.customerBusinessId,
      );
      return tx.radiusUser.create({
        data: {
          business_id: input.businessId,
          customer_id: customerId,
          username: input.username,
          full_name: input.fullName,
          password_hash: passwordHash,
          radius_profile_id: input.radiusProfileId,
          status: input.status ?? "PENDING",
        },
        include: userInclude,
      });
    });
    await radiusAaaCache.refresh(user.username).catch(() => undefined);
    return mapUser(user);
  }

  async updateUser(id: string, input: RadiusUserUpdateInput): Promise<RadiusUserView | null> {
    const passwordHash = input.password ? this.hashPassword(input.password) : undefined;
    const result = await prisma.$transaction(async (tx) => {
      const previous = await tx.radiusUser.findUnique({
        where: { id },
        select: { username: true, customer_id: true },
      });
      if (!previous) return null;
      const customerId = await this.resolveCustomerId(
        tx,
        input.customerId,
        input.customerBusinessId,
      );
      if (
        customerId &&
        previous.customer_id &&
        customerId !== previous.customer_id &&
        (await tx.radiusEntitlement.count({ where: { radius_user_id: id } })) > 0
      ) {
        throw new RadiusServiceError(
          "A RADIUS user with entitlements cannot be rebound to another customer.",
          400,
          "radius_user_customer_rebind_forbidden",
        );
      }
      const user = await tx.radiusUser.update({
        where: { id },
        data: {
          customer_id: customerId,
          username: input.username,
          full_name: input.fullName,
          password_hash: passwordHash,
          radius_profile_id: input.radiusProfileId,
          status: input.status,
        },
        include: userInclude,
      });
      return { user, previous };
    });

    if (!result) return null;
    const { user, previous } = result;
    if (previous.username !== user.username) {
      await radiusAaaCache.invalidate(previous.username).catch(() => undefined);
    }
    await radiusAaaCache.refresh(user.username).catch(() => undefined);
    return mapUser(user);
  }

  async deleteUser(id: string): Promise<boolean> {
    const previous = await prisma.radiusUser.findUnique({
      where: { id },
      select: { username: true },
    });
    try {
      await prisma.radiusUser.delete({ where: { id } });
      if (previous) await radiusAaaCache.invalidate(previous.username);
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async listNasDevices(
    query: NasDeviceListQuery,
  ): Promise<{ data: NasDeviceView[]; total: number }> {
    const where: Prisma.NasDeviceWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }
    if (query.vendor) {
      where.vendor = query.vendor;
    }
    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: "insensitive" } },
        { identifier: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.nasDevice.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          nasSortFields,
          query.sortBy,
          "name",
          direction,
        ) as Prisma.NasDeviceOrderByWithRelationInput,
        include: nasInclude,
      }),
      prisma.nasDevice.count({ where }),
    ]);

    return { data: rows.map(mapNasDevice), total };
  }

  async getNasDevice(id: string): Promise<NasDeviceView | null> {
    const device = await prisma.nasDevice.findUnique({
      where: { id },
      include: nasInclude,
    });
    return device ? mapNasDevice(device) : null;
  }

  async getNasCommandSecret(id: string): Promise<string | null> {
    const record = await prisma.nasDevice.findUnique({
      where: { id },
      select: { shared_secret_encrypted: true, secret_reference: true },
    });
    if (record?.shared_secret_encrypted)
      return decryptNasSharedSecret(record.shared_secret_encrypted);
    if (record?.secret_reference?.startsWith("env:")) {
      const value = process.env[record.secret_reference.slice(4)];
      return value?.trim() || null;
    }
    return null;
  }

  async getNasDeviceByHost(host: string): Promise<NasDeviceView | null> {
    const records = await prisma.nasDevice.findMany({
      where: { host },
      include: nasInclude,
      take: 2,
    });
    if (records.length > 1) {
      throw new RadiusServiceError(
        "NAS IP address matches more than one device.",
        409,
        "nas_ip_ambiguous",
      );
    }
    return records[0] ? mapNasDevice(records[0]) : null;
  }

  async getNasDeviceByIdentifier(identifier: string): Promise<NasDeviceView | null> {
    const device = await prisma.nasDevice.findUnique({
      where: { identifier },
      include: nasInclude,
    });
    return device ? mapNasDevice(device) : null;
  }

  async createNasDevice(input: NasDeviceInput): Promise<NasDeviceView> {
    const sharedSecretHash = input.sharedSecret ? this.hashSharedSecret(input.sharedSecret) : null;
    const sharedSecretEncrypted = input.sharedSecret
      ? encryptNasSharedSecret(input.sharedSecret)
      : null;

    const device = await prisma.nasDevice.create({
      data: {
        business_id: input.businessId,
        identifier: input.identifier,
        name: input.name,
        host: input.host,
        vendor: input.vendor ?? "MIKROTIK",
        secret_reference: input.secretReference ?? null,
        shared_secret_hash: input.secretReference !== undefined ? null : sharedSecretHash,
        shared_secret_encrypted: sharedSecretEncrypted,
        status: input.status ?? "ACTIVE",
        enabled: input.enabled ?? true,
      },
      include: nasInclude,
    });
    return mapNasDevice(device);
  }

  async updateNasDevice(id: string, input: NasDeviceUpdateInput): Promise<NasDeviceView | null> {
    const sharedSecretHash = input.sharedSecret
      ? this.hashSharedSecret(input.sharedSecret)
      : undefined;
    const sharedSecretEncrypted = input.sharedSecret
      ? encryptNasSharedSecret(input.sharedSecret)
      : undefined;

    const device = await prisma.nasDevice
      .update({
        where: { id },
        data: {
          identifier: input.identifier,
          name: input.name,
          host: input.host,
          vendor: input.vendor,
          secret_reference: input.secretReference ?? (input.sharedSecret ? null : undefined),
          shared_secret_hash: input.secretReference !== undefined ? null : sharedSecretHash,
          shared_secret_encrypted:
            input.secretReference !== undefined ? null : sharedSecretEncrypted,
          status: input.status,
          enabled: input.enabled,
        },
        include: nasInclude,
      })
      .catch((error) => {
        if (isNotFoundError(error)) return null;
        throw error;
      });

    return device ? mapNasDevice(device) : null;
  }

  async deleteNasDevice(id: string): Promise<boolean> {
    try {
      await prisma.nasDevice.delete({ where: { id } });
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async listEntitlements(
    query: RadiusEntitlementListQuery,
  ): Promise<{ data: RadiusEntitlementView[]; total: number }> {
    const where: Prisma.RadiusEntitlementWhereInput = {};

    if (query.customer) {
      where.customer_id = query.customer;
    }
    if (query.subscription) {
      where.subscription_id = query.subscription;
    }
    if (query.radiusUser) {
      where.radius_user_id = query.radiusUser;
    }
    if (query.state) {
      where.state = query.state;
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.radiusEntitlement.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          entitlementSortFields,
          query.sortBy,
          "createdAt",
          direction,
        ) as Prisma.RadiusEntitlementOrderByWithRelationInput,
        include: entitlementInclude,
      }),
      prisma.radiusEntitlement.count({ where }),
    ]);

    return { data: rows.map(mapEntitlement), total };
  }

  async getEntitlement(id: string): Promise<RadiusEntitlementView | null> {
    const entitlement = await prisma.radiusEntitlement.findUnique({
      where: { id },
      include: entitlementInclude,
    });
    return entitlement ? mapEntitlement(entitlement) : null;
  }

  async getActiveEntitlementForUser(radiusUserId: string): Promise<RadiusEntitlementView | null> {
    const entitlement = await prisma.radiusEntitlement.findFirst({
      where: { radius_user_id: radiusUserId },
      orderBy: { createdAt: "desc" },
      include: entitlementInclude,
    });
    return entitlement ? mapEntitlement(entitlement) : null;
  }

  async getActiveEntitlementForSubscription(
    subscriptionId: string,
  ): Promise<RadiusEntitlementView | null> {
    const entitlement = await prisma.radiusEntitlement.findFirst({
      where: { subscription_id: subscriptionId },
      orderBy: { createdAt: "desc" },
      include: entitlementInclude,
    });
    return entitlement ? mapEntitlement(entitlement) : null;
  }

  private async resolveEntitlementReferences(
    tx: Prisma.TransactionClient,
    input: {
      customerId?: string;
      customerBusinessId?: string;
      customerServiceId?: string;
      subscriptionId?: string;
      subscriptionBusinessId?: string;
      radiusUserId?: string;
      radiusUserBusinessId?: string;
      radiusProfileId?: string;
      radiusProfileBusinessId?: string;
    },
  ): Promise<ResolvedEntitlementReferences> {
    const customerId =
      input.customerId || input.customerBusinessId
        ? await this.resolveCustomerId(tx, input.customerId, input.customerBusinessId)
        : undefined;

    const service = input.customerServiceId
      ? await tx.customerService.findUnique({
          where: { id: input.customerServiceId },
          select: { customer_id: true, subscription_id: true },
        })
      : null;
    if (input.customerServiceId && !service) {
      throw new RadiusServiceError(
        "Customer service not found.",
        404,
        "customer_service_not_found",
      );
    }
    if (customerId && service?.customer_id && customerId !== service.customer_id) {
      throw new RadiusServiceError(
        "Customer service does not belong to this customer.",
        400,
        "entitlement_customer_mismatch",
      );
    }

    if (input.subscriptionBusinessId) {
      throw new RadiusServiceError(
        "subscriptionBusinessId is not a supported subscription identifier.",
        400,
        "invalid_subscription_reference",
      );
    }
    let subscriptionId = input.subscriptionId;
    if (!subscriptionId && service?.subscription_id) {
      subscriptionId = service.subscription_id;
    }

    const subscription = subscriptionId
      ? await tx.subscription.findUnique({
          where: { id: subscriptionId },
          select: { customer_id: true },
        })
      : null;
    if (subscriptionId && !subscription) {
      throw new RadiusServiceError("Subscription not found.", 404, "subscription_not_found");
    }
    if (subscriptionId && service?.subscription_id && service.subscription_id !== subscriptionId) {
      throw new RadiusServiceError(
        "Subscription does not belong to the selected customer service.",
        400,
        "entitlement_subscription_service_mismatch",
      );
    }

    const radiusUser =
      input.radiusUserId || input.radiusUserBusinessId
        ? await tx.radiusUser.findFirst({
            where: {
              deletedAt: null,
              ...(input.radiusUserId ? { id: input.radiusUserId } : {}),
              ...(input.radiusUserBusinessId ? { business_id: input.radiusUserBusinessId } : {}),
            },
            select: { id: true, customer_id: true },
          })
        : null;
    if ((input.radiusUserId || input.radiusUserBusinessId) && !radiusUser) {
      throw new RadiusServiceError("RADIUS user not found.", 404, "radius_user_not_found");
    }
    const radiusUserId = radiusUser?.id;

    let radiusProfileId = input.radiusProfileId;
    if (radiusProfileId || input.radiusProfileBusinessId) {
      const profile = await tx.radiusProfile.findFirst({
        where: {
          ...(radiusProfileId ? { id: radiusProfileId } : {}),
          ...(input.radiusProfileBusinessId ? { business_id: input.radiusProfileBusinessId } : {}),
        },
        select: { id: true },
      });
      if (!profile) {
        throw new RadiusServiceError("RADIUS profile not found.", 404, "radius_profile_not_found");
      }
      radiusProfileId = profile.id;
    }

    const customerIds = [
      customerId,
      service?.customer_id,
      subscription?.customer_id,
      radiusUser?.customer_id,
    ].filter((value): value is string => Boolean(value));
    if (new Set(customerIds).size > 1) {
      throw new RadiusServiceError(
        "RADIUS entitlement references do not belong to the same customer.",
        400,
        "entitlement_customer_mismatch",
      );
    }
    if (radiusUserId && !radiusUser?.customer_id && (service || subscription || customerId)) {
      throw new RadiusServiceError(
        "The RADIUS user is not assigned to this customer.",
        400,
        "entitlement_customer_radius_user_mismatch",
      );
    }

    return {
      customerId: customerId ?? customerIds[0] ?? null,
      customerServiceId: input.customerServiceId,
      subscriptionId,
      radiusUserId,
      radiusProfileId,
    };
  }

  async createEntitlement(input: RadiusEntitlementInput): Promise<RadiusEntitlementView> {
    const entitlement = await prisma.$transaction(async (tx) => {
      const references = await this.resolveEntitlementReferences(tx, input);
      return tx.radiusEntitlement.create({
        data: {
          business_id: input.businessId,
          customer_id: references.customerId,
          customer_service_id: references.customerServiceId,
          subscription_id: references.subscriptionId,
          radius_user_id: references.radiusUserId,
          radius_profile_id: references.radiusProfileId,
          state: input.state ?? "PENDING",
          reason: input.reason,
          effective_from: input.effectiveFrom ? new Date(input.effectiveFrom) : null,
          effective_until: input.effectiveUntil ? new Date(input.effectiveUntil) : null,
        },
        include: entitlementInclude,
      });
    });
    if (entitlement.radius_user) {
      await radiusAaaCache.refresh(entitlement.radius_user.username).catch(() => undefined);
    }
    return mapEntitlement(entitlement);
  }

  async updateEntitlement(
    id: string,
    input: RadiusEntitlementUpdateInput,
  ): Promise<RadiusEntitlementView | null> {
    const result = await prisma.$transaction(async (tx) => {
      const previous = await tx.radiusEntitlement.findUnique({
        where: { id },
        select: {
          customer_id: true,
          customer_service_id: true,
          subscription_id: true,
          radius_user_id: true,
          radius_user: { select: { username: true } },
        },
      });
      if (!previous) return null;

      const references = await this.resolveEntitlementReferences(tx, {
        customerId:
          input.customerId ??
          (input.customerBusinessId ? undefined : (previous.customer_id ?? undefined)),
        customerBusinessId: input.customerBusinessId,
        customerServiceId: input.customerServiceId ?? previous.customer_service_id ?? undefined,
        subscriptionId: input.subscriptionId ?? previous.subscription_id ?? undefined,
        subscriptionBusinessId: input.subscriptionBusinessId,
        radiusUserId:
          input.radiusUserId ??
          (input.radiusUserBusinessId ? undefined : (previous.radius_user_id ?? undefined)),
        radiusUserBusinessId: input.radiusUserBusinessId,
        radiusProfileId: input.radiusProfileId ?? undefined,
        radiusProfileBusinessId: input.radiusProfileBusinessId,
      });
      const entitlement = await tx.radiusEntitlement.update({
        where: { id },
        data: {
          customer_id: references.customerId,
          customer_service_id: references.customerServiceId,
          subscription_id: references.subscriptionId,
          radius_user_id: references.radiusUserId,
          radius_profile_id: references.radiusProfileId ?? input.radiusProfileId,
          state: input.state,
          reason: input.reason,
          effective_from: input.effectiveFrom ? new Date(input.effectiveFrom) : undefined,
          effective_until: input.effectiveUntil ? new Date(input.effectiveUntil) : undefined,
        },
        include: entitlementInclude,
      });
      return { entitlement, previous };
    });

    if (!result) return null;
    const { entitlement, previous } = result;
    if (previous.radius_user_id && previous.radius_user_id !== entitlement.radius_user_id) {
      if (previous.radius_user) await radiusAaaCache.invalidate(previous.radius_user.username);
    }
    if (entitlement.radius_user) {
      await radiusAaaCache.refresh(entitlement.radius_user.username).catch(() => undefined);
    }
    return mapEntitlement(entitlement);
  }

  async deleteEntitlement(id: string): Promise<boolean> {
    const previous = await prisma.radiusEntitlement.findUnique({
      where: { id },
      select: { radius_user: { select: { username: true } } },
    });
    try {
      await prisma.radiusEntitlement.delete({ where: { id } });
      if (previous?.radius_user) {
        await radiusAaaCache.refresh(previous.radius_user.username).catch(() => undefined);
      }
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async listSessions(
    query: RadiusAccountSessionListQuery,
  ): Promise<{ data: RadiusAccountSessionView[]; total: number }> {
    const where: Prisma.RadiusAccountSessionWhereInput = {};

    if (query.radiusUser) {
      where.radius_user_id = query.radiusUser;
    }
    if (query.nasDevice) {
      where.nas_device_id = query.nasDevice;
    }
    if (query.state) {
      where.state = query.state;
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.radiusAccountSession.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          sessionSortFields,
          query.sortBy,
          "started_at",
          direction,
        ) as Prisma.RadiusAccountSessionOrderByWithRelationInput,
        include: sessionInclude,
      }),
      prisma.radiusAccountSession.count({ where }),
    ]);

    return { data: rows.map(mapSession), total };
  }

  async getSession(id: string): Promise<RadiusAccountSessionView | null> {
    const session = await prisma.radiusAccountSession.findUnique({
      where: { id },
      include: sessionInclude,
    });
    return session ? mapSession(session) : null;
  }

  async getSessionBySessionId(sessionId: string): Promise<RadiusAccountSessionView | null> {
    const session = await prisma.radiusAccountSession.findUnique({
      where: { session_id: sessionId },
      include: sessionInclude,
    });
    return session ? mapSession(session) : null;
  }

  async createSession(
    sessionId: string,
    radiusUserId: string,
    nasDeviceId?: string,
    framedIp?: string,
  ): Promise<RadiusAccountSessionView> {
    const session = await prisma.radiusAccountSession.create({
      data: {
        business_id: this.generateId(),
        session_id: sessionId,
        radius_user_id: radiusUserId,
        nas_device_id: nasDeviceId,
        framed_ip: framedIp,
        state: "STARTED",
        started_at: new Date(),
      },
      include: sessionInclude,
    });
    return mapSession(session);
  }

  async updateSession(
    id: string,
    data: { state?: SessionState; stoppedAt?: string; durationSeconds?: number },
  ): Promise<RadiusAccountSessionView | null> {
    const session = await prisma.radiusAccountSession
      .update({
        where: { id },
        data: {
          state: data.state,
          stopped_at: data.stoppedAt ? new Date(data.stoppedAt) : undefined,
          duration_seconds: data.durationSeconds,
        },
        include: sessionInclude,
      })
      .catch((error) => {
        if (isNotFoundError(error)) return null;
        throw error;
      });

    return session ? mapSession(session) : null;
  }

  async listAccountingRecords(
    query: RadiusAccountingRecordListQuery,
  ): Promise<{ data: RadiusAccountingRecordView[]; total: number }> {
    const where: Prisma.RadiusAccountingRecordWhereInput = {};

    if (query.radiusUser) {
      where.radius_user_id = query.radiusUser;
    }
    if (query.nasDevice) {
      where.nas_device_id = query.nasDevice;
    }
    if (query.recordType) {
      where.record_type = query.recordType;
    }

    const direction: SortDirection = query.sortOrder === "desc" ? "desc" : "asc";

    const [rows, total] = await Promise.all([
      prisma.radiusAccountingRecord.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: buildOrderBy(
          accountingSortFields,
          query.sortBy,
          "start_time",
          direction,
        ) as Prisma.RadiusAccountingRecordOrderByWithRelationInput,
        include: accountingInclude,
      }),
      prisma.radiusAccountingRecord.count({ where }),
    ]);

    return { data: rows.map(mapAccounting), total };
  }

  async getAccountingRecord(id: string): Promise<RadiusAccountingRecordView | null> {
    const record = await prisma.radiusAccountingRecord.findUnique({
      where: { id },
      include: accountingInclude,
    });
    return record ? mapAccounting(record) : null;
  }

  async createAccountingRecord(
    input: RadiusAccountingRecordInput,
  ): Promise<RadiusAccountingRecordView> {
    const record = await prisma.radiusAccountingRecord.create({
      data: {
        business_id: input.businessId,
        acct_unique_id: input.acctUniqueId,
        session_id: input.sessionId,
        radius_user_id: input.radiusUserId ?? "",
        nas_device_id: input.nasDeviceId,
        record_type: input.recordType,
        start_time: input.startTime ? new Date(input.startTime) : null,
        stop_time: input.stopTime ? new Date(input.stopTime) : null,
        duration_seconds: input.durationSeconds,
        bytes_in: toBigInt(input.bytesIn),
        bytes_out: toBigInt(input.bytesOut),
        framed_ip: input.framedIp,
        terminate_cause: input.terminateCause,
        metadata: input.metadata as Prisma.InputJsonValue,
      },
      include: accountingInclude,
    });
    return mapAccounting(record);
  }

  async createAccountingBatch(
    inputs: RadiusAccountingBatchInput[],
  ): Promise<{ created: number; duplicates: number }> {
    if (inputs.length === 0) return { created: 0, duplicates: 0 };
    const userKeys = [
      ...new Set(
        inputs.flatMap((input) => [input.radiusUserId, input.radiusUserBusinessId]).filter(Boolean),
      ),
    ];
    const nasKeys = [
      ...new Set(
        inputs.flatMap((input) => [input.nasDeviceId, input.nasDeviceBusinessId]).filter(Boolean),
      ),
    ];
    const [users, nasDevices] = await Promise.all([
      userKeys.length > 0
        ? prisma.radiusUser.findMany({
            where: {
              OR: [
                { id: { in: userKeys as string[] } },
                { business_id: { in: userKeys as string[] } },
              ],
            },
            select: { id: true, business_id: true },
          })
        : Promise.resolve([]),
      nasKeys.length > 0
        ? prisma.nasDevice.findMany({
            where: {
              OR: [
                { id: { in: nasKeys as string[] } },
                { business_id: { in: nasKeys as string[] } },
              ],
            },
            select: { id: true, business_id: true },
          })
        : Promise.resolve([]),
    ]);
    const userMap = new Map(
      users.flatMap((user) => [
        [user.id, user.id],
        [user.business_id, user.id],
      ]),
    );
    const nasMap = new Map(
      nasDevices.flatMap((device) => [
        [device.id, device.id],
        [device.business_id, device.id],
      ]),
    );

    return prisma.$transaction(async (transaction) => {
      const rows = inputs.map((input) => {
        const radiusUserId = input.radiusUserId
          ? userMap.get(input.radiusUserId)
          : input.radiusUserBusinessId
            ? userMap.get(input.radiusUserBusinessId)
            : undefined;
        if (!radiusUserId) throw new Error("RADIUS user not found for accounting record.");
        const nasDeviceId = input.nasDeviceId
          ? nasMap.get(input.nasDeviceId)
          : input.nasDeviceBusinessId
            ? nasMap.get(input.nasDeviceBusinessId)
            : undefined;
        if ((input.nasDeviceId || input.nasDeviceBusinessId) && !nasDeviceId) {
          throw new Error("NAS device not found for accounting record.");
        }
        return {
          business_id: input.businessId ?? `RACC-${crypto.randomUUID()}`,
          acct_unique_id: input.acctUniqueId ?? null,
          session_id: input.sessionId ?? null,
          radius_user_id: radiusUserId,
          nas_device_id: nasDeviceId ?? null,
          record_type: input.recordType,
          start_time: input.startTime ? new Date(input.startTime) : null,
          stop_time: input.stopTime ? new Date(input.stopTime) : null,
          duration_seconds: input.durationSeconds ?? null,
          bytes_in: toBigInt(input.bytesIn) ?? null,
          bytes_out: toBigInt(input.bytesOut) ?? null,
          framed_ip: input.framedIp ?? null,
          terminate_cause: input.terminateCause ?? null,
          metadata: input.metadata as Prisma.InputJsonValue | undefined,
        };
      });
      const created = await transaction.radiusAccountingRecord.createMany({
        data: rows,
        skipDuplicates: true,
      });

      for (const input of inputs) {
        if (!input.sessionId) continue;
        const radiusUserId = input.radiusUserId
          ? userMap.get(input.radiusUserId)
          : input.radiusUserBusinessId
            ? userMap.get(input.radiusUserBusinessId)
            : undefined;
        if (!radiusUserId) continue;
        const nasDeviceId = input.nasDeviceId
          ? nasMap.get(input.nasDeviceId)
          : input.nasDeviceBusinessId
            ? nasMap.get(input.nasDeviceBusinessId)
            : undefined;
        if (input.recordType === "START") {
          await transaction.radiusAccountSession.upsert({
            where: { session_id: input.sessionId },
            create: {
              business_id: `RAS-${crypto.randomUUID()}`,
              session_id: input.sessionId,
              radius_user_id: radiusUserId,
              nas_device_id: nasDeviceId ?? null,
              framed_ip: input.framedIp ?? null,
              state: "STARTED",
              started_at: input.startTime ? new Date(input.startTime) : new Date(),
            },
            update: {
              radius_user_id: radiusUserId,
              nas_device_id: nasDeviceId ?? null,
              framed_ip: input.framedIp ?? undefined,
              state: "STARTED",
              started_at: input.startTime ? new Date(input.startTime) : undefined,
              stopped_at: null,
              duration_seconds: null,
            },
          });
        } else {
          await transaction.radiusAccountSession.updateMany({
            where: { session_id: input.sessionId, radius_user_id: radiusUserId },
            data: {
              framed_ip: input.framedIp ?? undefined,
              ...(input.recordType === "STOP"
                ? {
                    state: "STOPPED",
                    stopped_at: input.stopTime ? new Date(input.stopTime) : new Date(),
                    duration_seconds: input.durationSeconds ?? undefined,
                  }
                : {}),
            },
          });
        }
      }
      return { created: created.count, duplicates: inputs.length - created.count };
    });
  }

  async updateAccountingRecord(
    id: string,
    input: Partial<RadiusAccountingRecordInput>,
  ): Promise<RadiusAccountingRecordView | null> {
    const record = await prisma.radiusAccountingRecord
      .update({
        where: { id },
        data: {
          session_id: input.sessionId,
          radius_user_id: input.radiusUserId,
          nas_device_id: input.nasDeviceId,
          record_type: input.recordType,
          start_time: input.startTime ? new Date(input.startTime) : undefined,
          stop_time: input.stopTime ? new Date(input.stopTime) : undefined,
          duration_seconds: input.durationSeconds,
          bytes_in: input.bytesIn == null ? undefined : toBigInt(input.bytesIn),
          bytes_out: input.bytesOut == null ? undefined : toBigInt(input.bytesOut),
          framed_ip: input.framedIp,
          terminate_cause: input.terminateCause,
          metadata: input.metadata as Prisma.InputJsonValue | undefined,
        },
        include: accountingInclude,
      })
      .catch((error) => {
        if (isNotFoundError(error)) return null;
        throw error;
      });

    return record ? mapAccounting(record) : null;
  }

  async authenticate(request: AuthenticationRequest): Promise<AuthenticationResult> {
    const profile = await radiusAaaCache.get(request.username);
    if (!profile) {
      return this.rejection("User not found");
    }
    if (!profile.authorized) {
      return this.rejection(profile.rejectReason ?? `AAA status is ${profile.status}`);
    }
    if (!profile.passwordHash || !this.verifyPassword(request.password, profile.passwordHash)) {
      return this.rejection("Invalid credentials");
    }

    await prisma.radiusUser.update({
      where: { id: profile.radiusUserId! },
      data: { last_auth_at: new Date() },
    });

    return {
      success: true,
      radiusUserId: profile.radiusUserId,
      radiusUserBusinessId: profile.radiusUserBusinessId,
      profileId: profile.profileId,
      profileName: profile.profileName,
      bandwidthProfile: profile.rateLimit,
      sessionTimeout: profile.sessionTimeout,
      ipPool: profile.poolName,
      vendorAttributes: profile.vendorAttributes,
      attributes: buildCachedRadiusAttributes(profile),
    };
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    const profile = await radiusAaaCache.get(request.username);
    if (!profile) {
      return this.authorizationRejection("User not found");
    }
    if (profile.radiusUserId !== request.radiusUserId) {
      return this.authorizationRejection("RADIUS identity does not match username");
    }
    if (!profile.authorized) {
      return this.authorizationRejection(profile.rejectReason ?? `AAA status is ${profile.status}`);
    }

    return {
      authorized: true,
      profileId: profile.profileId,
      profileName: profile.profileName,
      bandwidthProfile: profile.rateLimit,
      sessionTimeout: profile.sessionTimeout,
      ipPool: profile.poolName,
      vendorAttributes: profile.vendorAttributes,
      attributes: buildCachedRadiusAttributes(profile),
    };
  }

  private rejection(reason: string): AuthenticationResult {
    return {
      success: false,
      radiusUserId: null,
      radiusUserBusinessId: null,
      profileId: null,
      profileName: null,
      bandwidthProfile: null,
      sessionTimeout: null,
      ipPool: null,
      vendorAttributes: null,
      attributes: {},
      rejectReason: reason,
    };
  }

  private authorizationRejection(reason: string): AuthorizationResult {
    return {
      authorized: false,
      profileId: null,
      profileName: null,
      bandwidthProfile: null,
      sessionTimeout: null,
      ipPool: null,
      vendorAttributes: null,
      attributes: {},
      rejectReason: reason,
    };
  }
}

export function createPrismaRadiusRepository(): RadiusRepository {
  return new PrismaRadiusRepository();
}
