import type {
  IpamAddressFamily,
  IpamPrefixRecord,
  IpamPrefixRole,
  IpamPrefixStatus,
} from "@/services/backend-api";

export type IpamTone = "sky" | "emerald" | "amber" | "rose" | "violet" | "slate";

export type ParsedCidr = {
  family: IpamAddressFamily;
  prefixLength: number;
  networkInt: bigint;
  broadcastInt: bigint;
  canonicalCidr: string;
};

export type PrefixMapSegment = {
  key: string;
  start: bigint;
  end: bigint;
  status: IpamPrefixStatus;
  label: string;
  capacity: bigint;
};

export class CidrValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CidrValidationError";
  }
}

const IPV4_MAX = (1n << 32n) - 1n;
const IPV6_MAX = (1n << 128n) - 1n;

export const roleLabels: Record<IpamPrefixRole, string> = {
  ROOT_RIR_BLOCK: "Root RIR block",
  POP_AGGREGATE: "PoP aggregate",
  DYNAMIC_POOL: "Dynamic pool",
  STATIC_SUBSCRIBER: "Static subscriber",
  PD_DELEGATION: "PD delegation",
  INFRA_LOOPBACK: "Infra loopback",
};

export const statusTones: Record<IpamPrefixStatus, IpamTone> = {
  AVAILABLE: "emerald",
  ALLOCATED: "sky",
  RESERVED: "amber",
  QUARANTINED: "rose",
};

export function formatBigInt(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function parseIpv4(value: string): bigint {
  const parts = value.split(".");
  if (parts.length !== 4) throw new CidrValidationError("IPv4 addresses require four octets.");
  let result = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) {
      throw new CidrValidationError("IPv4 octets must be decimal values without leading zeroes.");
    }
    const octet = Number(part);
    if (octet > 255) throw new CidrValidationError("IPv4 octets must be between 0 and 255.");
    result = (result << 8n) | BigInt(octet);
  }
  return result;
}

function expandIpv6(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!normalized || /[^0-9a-f:.%[\]]/.test(normalized) || normalized.includes("%")) {
    throw new CidrValidationError("Enter a valid IPv6 address without a zone identifier.");
  }
  let text = normalized;
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    if (lastColon < 0) throw new CidrValidationError("Embedded IPv4 requires an IPv6 prefix.");
    const ipv4 = parseIpv4(text.slice(lastColon + 1));
    const high = ((ipv4 >> 16n) & 0xffffn).toString(16);
    const low = (ipv4 & 0xffffn).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const compression = text.indexOf("::");
  if (compression >= 0 && text.indexOf("::", compression + 2) >= 0) {
    throw new CidrValidationError("IPv6 addresses may contain only one :: compression sequence.");
  }
  if (compression >= 0) {
    const left = text.slice(0, compression);
    const right = text.slice(compression + 2);
    const leftParts = left ? left.split(":") : [];
    const rightParts = right ? right.split(":") : [];
    const missing = 8 - leftParts.length - rightParts.length;
    if (missing < 1) throw new CidrValidationError("IPv6 :: must replace at least one group.");
    return [...leftParts, ...Array<string>(missing).fill("0"), ...rightParts].join(":");
  }
  return text;
}

function parseIpv6(value: string): bigint {
  const parts = expandIpv6(value).split(":");
  if (parts.length !== 8 || parts.some((part) => !/^[\da-f]{1,4}$/.test(part))) {
    throw new CidrValidationError("IPv6 addresses require eight valid hexadecimal groups.");
  }
  let result = 0n;
  for (const part of parts) result = (result << 16n) | BigInt(`0x${part}`);
  return result;
}

export function formatIpAddress(addressInt: bigint, family: IpamAddressFamily): string {
  const maximum = family === "IPV4" ? IPV4_MAX : IPV6_MAX;
  if (addressInt < 0n || addressInt > maximum) {
    throw new CidrValidationError(`Address is outside the ${family} range.`);
  }
  if (family === "IPV4") {
    return [24n, 16n, 8n, 0n].map((shift) => ((addressInt >> shift) & 0xffn).toString()).join(".");
  }
  const words = Array.from({ length: 8 }, (_, index) =>
    Number((addressInt >> BigInt((7 - index) * 16)) & 0xffffn),
  );
  let bestStart = -1;
  let bestLength = 0;
  let currentStart = -1;
  let currentLength = 0;
  for (let index = 0; index <= words.length; index += 1) {
    if (index < words.length && words[index] === 0) {
      if (currentStart < 0) currentStart = index;
      currentLength += 1;
      continue;
    }
    if (currentLength > bestLength && currentLength >= 2) {
      bestStart = currentStart;
      bestLength = currentLength;
    }
    currentStart = -1;
    currentLength = 0;
  }
  if (bestStart < 0) return words.map((word) => word.toString(16)).join(":");
  const left = words.slice(0, bestStart).map((word) => word.toString(16));
  const right = words.slice(bestStart + bestLength).map((word) => word.toString(16));
  return `${left.join(":")}::${right.join(":")}`;
}

export function parseCidr(value: string, expectedFamily?: IpamAddressFamily): ParsedCidr {
  const pieces = value.trim().split("/");
  if (pieces.length !== 2 || !/^\d+$/.test(pieces[1] ?? "")) {
    throw new CidrValidationError(
      "Enter a canonical CIDR such as 203.0.113.0/24 or 2406:8401::/32.",
    );
  }
  const addressText = pieces[0] ?? "";
  const family: IpamAddressFamily = addressText.includes(":") ? "IPV6" : "IPV4";
  if (expectedFamily && family !== expectedFamily) {
    throw new CidrValidationError(`The CIDR must use ${expectedFamily}.`);
  }
  const maxPrefix = family === "IPV4" ? 32 : 128;
  const prefixLength = Number(pieces[1]);
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > maxPrefix) {
    throw new CidrValidationError(`${family} prefix length must be between 0 and ${maxPrefix}.`);
  }
  const addressInt = family === "IPV4" ? parseIpv4(addressText) : parseIpv6(addressText);
  const hostBits = BigInt(maxPrefix - prefixLength);
  const networkInt = (addressInt >> hostBits) << hostBits;
  const broadcastInt = networkInt | ((1n << hostBits) - 1n);
  return {
    family,
    prefixLength,
    networkInt,
    broadcastInt,
    canonicalCidr: `${formatIpAddress(networkInt, family)}/${prefixLength}`,
  };
}

export function prefixCapacity(prefixLength: number, family: IpamAddressFamily): bigint {
  const maxPrefix = family === "IPV4" ? 32 : 128;
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > maxPrefix) {
    throw new CidrValidationError(`Invalid ${family} prefix length.`);
  }
  return 1n << BigInt(maxPrefix - prefixLength);
}

export function recordCapacity(prefix: IpamPrefixRecord): bigint {
  return prefixCapacity(prefix.prefix_length, prefix.family);
}

export function formatCapacity(value: string | bigint, family: IpamAddressFamily): string {
  const amount = typeof value === "bigint" ? value : BigInt(value);
  if (family === "IPV4") return `${formatBigInt(amount)} addresses`;
  for (const prefixLength of [32, 48, 56, 64]) {
    const unit = prefixCapacity(prefixLength, family);
    if (amount >= unit && amount % unit === 0n) {
      return `${formatBigInt(amount / unit)} × /${prefixLength} ${prefixLength === 32 ? "blocks" : prefixLength === 48 ? "blocks" : "subnets"}`;
    }
  }
  if (amount >= prefixCapacity(64, family)) {
    const unit = prefixCapacity(64, family);
    return `${formatBigInt(amount / unit)} × /64 subnets + ${formatBigInt(amount % unit)} addresses`;
  }
  return `${formatBigInt(amount)} addresses`;
}

export function formatDelegationPool(totalCapacity: bigint): {
  primary: string;
  secondary: string;
} {
  const blockUnit = prefixCapacity(48, "IPV6");
  const subnetUnit = prefixCapacity(56, "IPV6");
  return {
    primary: `${formatBigInt(totalCapacity / blockUnit)} × /48 blocks`,
    secondary: `${formatBigInt(totalCapacity / subnetUnit)} × /56 blocks`,
  };
}

export function bigIntRatio(value: bigint, total: bigint): number {
  if (total <= 0n || value <= 0n) return 0;
  if (value >= total) return 1;
  const bitLength = (amount: bigint) => amount.toString(2).length;
  const shift = BigInt(Math.max(0, Math.max(bitLength(value), bitLength(total)) - 53));
  const scaledValue = Number(value >> shift);
  const scaledTotal = Number(total >> shift);
  return scaledTotal > 0 ? Math.min(1, Math.max(0, scaledValue / scaledTotal)) : 0;
}

export function formatPercentage(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0%";
  if (value < 0.0001) return "<0.0001%";
  const precision = value < 1 ? 4 : 2;
  const formatted = value.toFixed(precision).replace(/0+$/, "").replace(/\.$/, "");
  if (value < 100 && Number(formatted) >= 100)
    return `>${(100 - 10 ** -precision).toFixed(precision)}%`;
  return `${formatted}%`;
}

export function formatHexBoundary(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (!normalized) return "—";
  return `0x${normalized.match(/.{1,4}/g)?.join(" · ") ?? normalized}`;
}

export function isQuarantineExpired(prefix: IpamPrefixRecord, now = new Date()): boolean {
  return Boolean(
    prefix.status === "QUARANTINED" &&
    prefix.quarantine_until &&
    new Date(prefix.quarantine_until).getTime() <= now.getTime(),
  );
}

export function formatCooldown(prefix: IpamPrefixRecord, now = new Date()): string {
  if (!prefix.quarantine_until) return "Cooldown timestamp unavailable";
  const deadline = new Date(prefix.quarantine_until).getTime();
  if (!Number.isFinite(deadline)) return "Cooldown timestamp unavailable";
  const remaining = deadline - now.getTime();
  if (remaining <= 0) return "Cooldown elapsed · reclaimable";
  const hours = Math.floor(remaining / 3_600_000);
  const minutes = Math.ceil((remaining % 3_600_000) / 60_000);
  return hours > 0 ? `Cooldown ${hours}h ${minutes}m` : `Cooldown ${minutes}m`;
}

export function containsCidr(parent: ParsedCidr, child: ParsedCidr): boolean {
  return (
    parent.family === child.family &&
    child.prefixLength > parent.prefixLength &&
    child.networkInt >= parent.networkInt &&
    child.broadcastInt <= parent.broadcastInt
  );
}

export function cidrsOverlap(left: ParsedCidr, right: ParsedCidr): boolean {
  return (
    left.family === right.family &&
    left.networkInt <= right.broadcastInt &&
    right.networkInt <= left.broadcastInt
  );
}

export function delegationLengths(parent: IpamPrefixRecord): number[] {
  if (parent.family === "IPV4") return parent.prefix_length < 32 ? [32] : [];
  return [64, 56].filter((length) => length > parent.prefix_length);
}

export function canCarveChild(prefix: IpamPrefixRecord): boolean {
  const maxPrefix = prefix.family === "IPV4" ? 32 : 128;
  return prefix.status !== "QUARANTINED" && prefix.prefix_length < maxPrefix;
}

export function firstFramedAddress(prefix: IpamPrefixRecord): string {
  const parsed = parseCidr(prefix.cidr, prefix.family);
  if (prefix.family === "IPV6" && prefix.prefix_length < 128) {
    return formatIpAddress(parsed.networkInt + 1n, prefix.family);
  }
  if (prefix.family === "IPV4" && prefix.prefix_length < 31) {
    return formatIpAddress(parsed.networkInt + 1n, prefix.family);
  }
  return formatIpAddress(parsed.networkInt, prefix.family);
}

function rangeCidr(start: bigint, end: bigint, family: IpamAddressFamily): string {
  const size = end - start + 1n;
  const maxPrefix = family === "IPV4" ? 32 : 128;
  if (size > 0n && (size & (size - 1n)) === 0n && start % size === 0n) {
    let hostBits = 0n;
    let remaining = size;
    while (remaining > 1n) {
      remaining >>= 1n;
      hostBits += 1n;
    }
    return `${formatIpAddress(start, family)}/${maxPrefix - Number(hostBits)}`;
  }
  return `${formatIpAddress(start, family)} – ${formatIpAddress(end, family)}`;
}

export function buildPrefixMap(
  selected: IpamPrefixRecord,
  prefixes: IpamPrefixRecord[],
  now = new Date(),
): PrefixMapSegment[] {
  const children = new Map<string, IpamPrefixRecord[]>();
  for (const prefix of prefixes) {
    if (!prefix.parent_prefix_id) continue;
    const siblings = children.get(prefix.parent_prefix_id) ?? [];
    siblings.push(prefix);
    children.set(prefix.parent_prefix_id, siblings);
  }
  const descendants: IpamPrefixRecord[] = [];
  const pending = [selected];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    descendants.push(current);
    pending.push(...(children.get(current.id) ?? []));
  }
  const descendantIds = new Set(descendants.map((prefix) => prefix.id));
  const parentIds = new Set(
    descendants
      .filter((prefix) => prefix.parent_prefix_id && descendantIds.has(prefix.parent_prefix_id))
      .map((prefix) => prefix.parent_prefix_id as string),
  );
  const leaves = descendants.filter((prefix) => !parentIds.has(prefix.id));
  const selectedParsed = parseCidr(selected.cidr, selected.family);
  const occupied = leaves
    .filter(
      (prefix) =>
        (prefix.status === "ALLOCATED" || prefix.status === "RESERVED") &&
        descendantIds.has(prefix.id),
    )
    .map((prefix) => ({
      prefix,
      parsed: parseCidr(prefix.cidr, prefix.family),
      status: prefix.status,
    }))
    .concat(
      leaves
        .filter((prefix) => prefix.status === "QUARANTINED" && !isQuarantineExpired(prefix, now))
        .map((prefix) => ({
          prefix,
          parsed: parseCidr(prefix.cidr, prefix.family),
          status: prefix.status as IpamPrefixStatus,
        })),
    )
    .sort((left, right) =>
      left.parsed.networkInt < right.parsed.networkInt
        ? -1
        : left.parsed.networkInt > right.parsed.networkInt
          ? 1
          : 0,
    );

  const segments: PrefixMapSegment[] = [];
  let cursor = selectedParsed.networkInt;
  const addFree = (end: bigint) => {
    if (end < cursor) return;
    segments.push({
      key: `free-${cursor}-${end}`,
      start: cursor,
      end,
      status: "AVAILABLE",
      label: rangeCidr(cursor, end, selected.family),
      capacity: end - cursor + 1n,
    });
  };
  for (const item of occupied) {
    const start = item.parsed.networkInt < cursor ? cursor : item.parsed.networkInt;
    const end =
      item.parsed.broadcastInt > selectedParsed.broadcastInt
        ? selectedParsed.broadcastInt
        : item.parsed.broadcastInt;
    if (end < cursor) continue;
    addFree(start - 1n);
    segments.push({
      key: item.prefix.id,
      start,
      end,
      status: item.status,
      label: item.prefix.cidr,
      capacity: end - start + 1n,
    });
    cursor = end + 1n;
  }
  if (cursor <= selectedParsed.broadcastInt) addFree(selectedParsed.broadcastInt);
  return segments;
}
