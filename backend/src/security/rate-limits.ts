import { createHash } from "node:crypto";

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

type Bucket = { count: number; resetAt: number };

export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly maximumBuckets = 20_000) {}

  consume(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitDecision {
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      };
    }
    bucket.count += 1;
    this.prune(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(now: number): void {
    if (this.buckets.size <= this.maximumBuckets) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    while (this.buckets.size > this.maximumBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (!oldestKey) return;
      this.buckets.delete(oldestKey);
    }
  }
}

const WINDOW_MS = 15 * 60 * 1000;
const employeeIdentifierLimiter = new InMemoryRateLimiter();
const employeeAddressLimiter = new InMemoryRateLimiter();
const publicLeadAddressLimiter = new InMemoryRateLimiter();

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function consumeEmployeeLoginRateLimit(
  identifier: string,
  address: string,
  now = Date.now(),
): RateLimitDecision {
  const normalizedIdentifier = identifier.trim().toLowerCase();
  const normalizedAddress = address.trim().toLowerCase() || "unknown";
  const identifierDecision = employeeIdentifierLimiter.consume(
    `employee:${digest(`${normalizedIdentifier}\0${normalizedAddress}`)}`,
    12,
    WINDOW_MS,
    now,
  );
  const addressDecision = employeeAddressLimiter.consume(
    `employee-address:${digest(normalizedAddress)}`,
    200,
    WINDOW_MS,
    now,
  );
  if (!identifierDecision.allowed || !addressDecision.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        identifierDecision.retryAfterSeconds,
        addressDecision.retryAfterSeconds,
      ),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function consumePublicLeadRateLimit(address: string, now = Date.now()): RateLimitDecision {
  const normalizedAddress = address.trim().toLowerCase() || "unknown";
  return publicLeadAddressLimiter.consume(
    `public-lead:${digest(normalizedAddress)}`,
    10,
    WINDOW_MS,
    now,
  );
}
