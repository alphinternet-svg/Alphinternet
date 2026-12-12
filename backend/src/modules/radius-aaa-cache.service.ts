import { isIP } from "node:net";

import { Redis } from "ioredis";

import { env, ProductionSafeguardError } from "../config/env.js";
import { prisma } from "../database/prisma.js";

const REDIS_RETRY_BASE_MS = 500;
const REDIS_RETRY_MAX_MS = 30_000;

export type RadiusAaaStatus =
  "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED" | "TERMINATED" | "DISABLED" | "PENDING" | "REJECTED";

export type RadiusAaaProfile = {
  username: string;
  status: RadiusAaaStatus;
  authorized: boolean;
  rejectReason: string | null;
  passwordHash: string | null;
  secretReference: string | null;
  radiusUserId: string | null;
  radiusUserBusinessId: string | null;
  entitlementId: string | null;
  serviceId: string | null;
  popId: string | null;
  profileId: string | null;
  profileName: string | null;
  rateLimit: string | null;
  sessionTimeout: number | null;
  framedIpAddress: string | null;
  staticIpv4: string | null;
  framedIpv6Prefix: string | null;
  delegatedIpv6Prefix: string | null;
  poolName: string | null;
  vendorAttributes: Record<string, unknown> | null;
  effectiveUntil: string | null;
  refreshedAt: string;
};

type CacheEntry = { value: RadiusAaaProfile; expiresAt: number };

type RadiusAaaCacheOptions = {
  redisUrl?: string;
  ttlSeconds?: number;
  timeoutMs?: number;
  requireSharedRedisCache?: boolean;
};

export class RadiusAaaCacheService {
  private readonly redisUrl: string;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly requireSharedRedisCache: boolean;
  private readonly memory = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<RadiusAaaProfile | null>>();
  private redis: Redis | null = null;
  private redisConnecting: Promise<boolean> | null = null;
  private redisUnavailable = false;
  private redisFailureCount = 0;
  private nextRedisAttemptAt = 0;

  constructor(options: RadiusAaaCacheOptions = {}) {
    this.redisUrl = (options.redisUrl ?? env.REDIS_URL).trim();
    this.ttlMs = (options.ttlSeconds ?? env.AAA_CACHE_TTL_SECONDS) * 1000;
    this.timeoutMs = options.timeoutMs ?? env.AAA_CACHE_TIMEOUT_MS;
    this.requireSharedRedisCache =
      env.NODE_ENV === "production" ||
      (options.requireSharedRedisCache ?? env.REQUIRE_SHARED_REDIS_CACHE);
    if (this.requireSharedRedisCache && !this.redisUrl) {
      throw new ProductionSafeguardError(
        "Shared Redis AAA caching is required; REDIS_URL cannot be empty in production or clustered runtimes.",
        "shared_redis_required",
      );
    }
  }

  get backend(): "memory" | "redis" | "unavailable" {
    if (this.requireSharedRedisCache && this.redis?.status !== "ready") return "unavailable";
    if (!this.redisUrl || this.redisUnavailable) return "memory";
    return this.redis?.status === "ready" ? "redis" : "memory";
  }

  async get(username: string): Promise<RadiusAaaProfile | null> {
    const key = this.key(username);
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const pending = this.loadAndCache(username);
    this.inflight.set(key, pending);
    try {
      return await pending;
    } finally {
      this.inflight.delete(key);
    }
  }

  async refresh(username: string): Promise<RadiusAaaProfile | null> {
    return this.loadAndCache(username, true);
  }

  async invalidate(username: string): Promise<void> {
    const key = this.key(username);
    this.memory.delete(key);
    await this.redisCommand((redis) => redis.del(key));
  }

  async refreshForService(serviceId: string): Promise<void> {
    await this.refreshForServices([serviceId]);
  }

  async refreshForServices(serviceIds: string[]): Promise<void> {
    const usernames = await this.usernamesForServices(serviceIds);
    await this.refreshUsernames(usernames);
  }

  async invalidateForService(serviceId: string): Promise<void> {
    await this.invalidateForServices([serviceId]);
  }

  async invalidateForServices(serviceIds: string[]): Promise<void> {
    const usernames = await this.usernamesForServices(serviceIds);
    await Promise.all(usernames.map((username) => this.invalidate(username)));
  }

  async refreshForProfile(profileId: string): Promise<void> {
    const usernames = await this.usernamesForProfile(profileId);
    await this.refreshUsernames(usernames);
  }

  async invalidateForProfile(profileId: string): Promise<void> {
    const usernames = await this.usernamesForProfile(profileId);
    await Promise.all(usernames.map((username) => this.invalidate(username)));
  }

  async refreshForCustomer(customerId: string): Promise<void> {
    const users = await prisma.radiusUser.findMany({
      where: {
        OR: [
          { customer_id: customerId },
          {
            entitlements: {
              some: {
                OR: [
                  { customer_id: customerId },
                  { customer_service: { customer_id: customerId } },
                  { subscription: { customer_id: customerId } },
                ],
              },
            },
          },
        ],
      },
      select: { username: true },
    });
    await this.refreshUsernames(users.map(({ username }) => username));
  }

  async disconnect(): Promise<void> {
    this.redis?.disconnect();
    this.redis = null;
    this.memory.clear();
    this.inflight.clear();
  }

  private async loadAndCache(username: string, force = false): Promise<RadiusAaaProfile | null> {
    const key = this.key(username);
    if (!force) {
      let useMemory = false;
      if (await this.ensureRedis()) {
        const raw = await this.redisCommand((redis) => redis.get(key));
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as RadiusAaaProfile;
            if (parsed.username === username && parsed.status) {
              this.writeMemory(key, parsed);
              return parsed;
            }
          } catch {
            await this.redisCommand((redis) => redis.del(key));
          }
        }
        useMemory = this.redisUnavailable;
      } else {
        if (this.requireSharedRedisCache) throw this.sharedRedisUnavailable();
        useMemory = true;
      }
      if (useMemory) {
        const memory = this.readMemory(key);
        if (memory) return memory;
      }
    }

    const profile = await this.loadProfile(username);
    if (!profile) {
      this.memory.delete(key);
      await this.redisCommand((redis) => redis.del(key));
      return null;
    }
    this.writeMemory(key, profile);
    await this.redisCommand((redis) => redis.set(key, JSON.stringify(profile), "PX", this.ttlMs));
    return profile;
  }

  private async loadProfile(username: string): Promise<RadiusAaaProfile | null> {
    const user = await prisma.radiusUser.findUnique({
      where: { username },
      include: { radius_profile: true },
    });
    if (!user || user.deletedAt) return null;

    const entitlement = await prisma.radiusEntitlement.findFirst({
      where: { radius_user_id: user.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        radius_profile: true,
        prefix_allocation: true,
        customer_service: { include: { subscription: { include: { website_package: true } } } },
        subscription: { include: { website_package: true } },
      },
    });
    const service =
      entitlement?.customer_service ??
      (entitlement?.subscription_id
        ? await prisma.customerService.findFirst({
            where: { subscription_id: entitlement.subscription_id, deletedAt: null },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            include: { subscription: { include: { website_package: true } } },
          })
        : null);
    const subscription = service?.subscription ?? entitlement?.subscription ?? null;
    const profile = entitlement?.radius_profile ?? user.radius_profile;
    const prefix = entitlement?.prefix_allocation ?? null;
    const now = new Date();

    let status: RadiusAaaStatus = "ACTIVE";
    let rejectReason: string | null = null;
    if (user.status !== "ACTIVE") {
      status = user.status as RadiusAaaStatus;
      rejectReason = `User status is ${user.status}`;
    } else if (!entitlement) {
      status = "REJECTED";
      rejectReason = "No entitlement";
    } else if (entitlement.state !== "ACTIVE" && entitlement.state !== "GRACE_PERIOD") {
      status = entitlement.state as RadiusAaaStatus;
      rejectReason = `Entitlement state is ${entitlement.state}`;
    } else if (
      (entitlement.effective_from && entitlement.effective_from > now) ||
      (entitlement.effective_until && entitlement.effective_until <= now)
    ) {
      status = "REJECTED";
      rejectReason = "Entitlement is outside its effective period";
    } else if (!service || service.deletedAt) {
      status = "REJECTED";
      rejectReason = "No active customer service";
    } else if (service.status !== "ACTIVE" && service.status !== "GRACE_PERIOD") {
      status = service.status as RadiusAaaStatus;
      rejectReason = `Service status is ${service.status}`;
    } else if (
      subscription &&
      subscription.status !== "ACTIVE" &&
      subscription.status !== "GRACE_PERIOD"
    ) {
      status = (subscription.status?.toUpperCase() as RadiusAaaStatus) ?? "REJECTED";
      rejectReason = `Subscription status is ${subscription.status}`;
    } else if (profile && profile.status !== "ACTIVE") {
      status = "REJECTED";
      rejectReason = "RADIUS profile is inactive";
    } else if (
      prefix &&
      (prefix.status !== "ALLOCATED" || prefix.customer_service_id !== service.id)
    ) {
      status = "REJECTED";
      rejectReason = "IP prefix allocation is not active";
    } else if (service.status === "GRACE_PERIOD") {
      status = "GRACE_PERIOD";
    }

    const vendorAttributes =
      profile?.vendor_attributes &&
      typeof profile.vendor_attributes === "object" &&
      !Array.isArray(profile.vendor_attributes)
        ? (profile.vendor_attributes as Record<string, unknown>)
        : null;
    const framedAddress = entitlement?.framed_ip_address ?? null;
    const staticIpv4 = framedAddress && isIP(framedAddress) === 4 ? framedAddress : null;

    return {
      username,
      status,
      authorized: status === "ACTIVE" || status === "GRACE_PERIOD",
      rejectReason,
      passwordHash: user.password_hash,
      secretReference: user.password_hash ? `RadiusUser:${user.id}` : null,
      radiusUserId: user.id,
      radiusUserBusinessId: user.business_id,
      entitlementId: entitlement?.id ?? null,
      serviceId: service?.id ?? null,
      popId: prefix?.pop_id ?? null,
      profileId: profile?.id ?? null,
      profileName: profile?.name ?? null,
      rateLimit:
        profile?.bandwidth_profile ??
        (typeof vendorAttributes?.["Mikrotik-Rate-Limit"] === "string"
          ? vendorAttributes["Mikrotik-Rate-Limit"]
          : null) ??
        subscription?.website_package?.speed ??
        service?.package_name ??
        null,
      sessionTimeout: profile?.session_timeout ?? null,
      framedIpAddress: framedAddress,
      staticIpv4,
      framedIpv6Prefix: entitlement?.framed_ipv6_prefix ?? null,
      delegatedIpv6Prefix: entitlement?.delegated_ipv6_prefix ?? null,
      poolName: entitlement?.radius_pool_name ?? profile?.ip_pool ?? null,
      vendorAttributes,
      effectiveUntil: entitlement?.effective_until?.toISOString() ?? null,
      refreshedAt: now.toISOString(),
    };
  }

  private async refreshUsernames(usernames: string[]): Promise<void> {
    await Promise.all(
      [...new Set(usernames)].map(async (username) => {
        try {
          await this.refresh(username);
        } catch {
          await this.invalidate(username).catch(() => undefined);
        }
      }),
    );
  }

  private async usernamesForServices(serviceIds: string[]): Promise<string[]> {
    if (serviceIds.length === 0) return [];
    const entitlements = await prisma.radiusEntitlement.findMany({
      where: {
        OR: [
          { customer_service_id: { in: serviceIds } },
          { subscription: { customer_services: { some: { id: { in: serviceIds } } } } },
        ],
      },
      select: { radius_user: { select: { username: true } } },
    });
    return entitlements.flatMap(({ radius_user }) => (radius_user ? [radius_user.username] : []));
  }

  private async usernamesForProfile(profileId: string): Promise<string[]> {
    const [entitlements, users] = await Promise.all([
      prisma.radiusEntitlement.findMany({
        where: { radius_profile_id: profileId },
        select: { radius_user: { select: { username: true } } },
      }),
      prisma.radiusUser.findMany({
        where: { radius_profile_id: profileId },
        select: { username: true },
      }),
    ]);
    return [
      ...entitlements.flatMap(({ radius_user }) => (radius_user ? [radius_user.username] : [])),
      ...users.map(({ username }) => username),
    ];
  }

  private key(username: string): string {
    return `aaa:user:${username}`;
  }

  private readMemory(key: string): RadiusAaaProfile | null {
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.memory.delete(key);
      return null;
    }
    return entry.value;
  }

  private writeMemory(key: string, value: RadiusAaaProfile): void {
    this.memory.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  private async ensureRedis(): Promise<boolean> {
    if (!this.redisUrl) return false;
    if (this.redisUnavailable && Date.now() < this.nextRedisAttemptAt) return false;
    if (this.redis?.status === "ready") return true;
    if (this.redisConnecting) return this.redisConnecting;
    this.redisConnecting = this.connectRedis();
    try {
      return await this.redisConnecting;
    } finally {
      this.redisConnecting = null;
    }
  }

  private async connectRedis(): Promise<boolean> {
    let redis: Redis | null = null;
    try {
      const candidate = new Redis(this.redisUrl, {
        lazyConnect: true,
        connectTimeout: this.timeoutMs,
        commandTimeout: this.timeoutMs,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      redis = candidate;
      this.redis = candidate;
      candidate.on("error", () => this.markRedisUnavailable(candidate));
      await candidate.connect();
      if (this.redis !== candidate) return false;
      this.redisUnavailable = false;
      this.redisFailureCount = 0;
      this.nextRedisAttemptAt = 0;
      return true;
    } catch {
      this.markRedisUnavailable(redis ?? undefined);
      return false;
    }
  }

  private markRedisUnavailable(redis?: Redis): void {
    if (redis && this.redis !== redis) return;
    this.redisUnavailable = true;
    this.redisFailureCount += 1;
    const delay = Math.min(
      REDIS_RETRY_MAX_MS,
      REDIS_RETRY_BASE_MS * 2 ** Math.min(this.redisFailureCount - 1, 16),
    );
    this.nextRedisAttemptAt = Date.now() + delay;
    if (redis) {
      this.redis = null;
      redis.disconnect();
    }
  }

  private sharedRedisUnavailable(cause?: unknown): ProductionSafeguardError {
    return new ProductionSafeguardError(
      "Shared Redis AAA cache is unavailable; refusing per-process memory fallback.",
      "shared_redis_unavailable",
      { cause },
    );
  }

  private async redisCommand<T>(operation: (redis: Redis) => Promise<T>): Promise<T | null> {
    if (!(await this.ensureRedis()) || !this.redis) {
      if (this.requireSharedRedisCache) throw this.sharedRedisUnavailable();
      return null;
    }
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        operation(this.redis),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error("Redis command timed out")), this.timeoutMs);
        }),
      ]);
    } catch (error) {
      const activeRedis = this.redis;
      if (activeRedis) this.markRedisUnavailable(activeRedis);
      if (this.requireSharedRedisCache) throw this.sharedRedisUnavailable(error);
      return null;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}

export const radiusAaaCache = new RadiusAaaCacheService();
