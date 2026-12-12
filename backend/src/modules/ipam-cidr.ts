export type IpCidrFamily = "IPV4" | "IPV6";

export type CidrBlock = {
  family: IpCidrFamily;
  networkInt: bigint;
  broadcastInt: bigint;
  prefixLength: number;
  canonicalCidr: string;
};

export class CidrMathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CidrMathError";
  }
}

const IPV4_MAX_PREFIX = 32;
const IPV6_MAX_PREFIX = 128;
const IPV4_MAX_INT = (1n << 32n) - 1n;
const IPV6_MAX_INT = (1n << 128n) - 1n;

function maximumInt(family: IpCidrFamily): bigint {
  return family === "IPV4" ? IPV4_MAX_INT : IPV6_MAX_INT;
}

function maximumPrefix(family: IpCidrFamily): number {
  return family === "IPV4" ? IPV4_MAX_PREFIX : IPV6_MAX_PREFIX;
}

function parseIpv4(value: string): bigint {
  const parts = value.split(".");
  if (parts.length !== 4) {
    throw new CidrMathError(`Invalid IPv4 address: ${value}`);
  }

  let result = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) {
      throw new CidrMathError(`Invalid IPv4 address: ${value}`);
    }
    const octet = Number(part);
    if (octet > 255) {
      throw new CidrMathError(`Invalid IPv4 address: ${value}`);
    }
    result = (result << 8n) | BigInt(octet);
  }
  return result;
}

function replaceEmbeddedIpv4(value: string): string {
  const lastColon = value.lastIndexOf(":");
  if (lastColon < 0) return value;

  const ipv4Text = value.slice(lastColon + 1);
  if (!ipv4Text.includes(".")) return value;

  const ipv4Int = parseIpv4(ipv4Text);
  const high = (ipv4Int >> 16n) & 0xffffn;
  const low = ipv4Int & 0xffffn;
  return `${value.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
}

function parseIpv6(value: string): bigint {
  if (value.includes("%") || value.includes("[") || value.includes("]")) {
    throw new CidrMathError(`Invalid IPv6 address: ${value}`);
  }

  const normalized = replaceEmbeddedIpv4(value).toLowerCase();
  const compression = normalized.indexOf("::");
  if (compression >= 0 && normalized.indexOf("::", compression + 2) >= 0) {
    throw new CidrMathError(`Invalid IPv6 address: ${value}`);
  }

  let parts: string[];
  if (compression >= 0) {
    const left = normalized.slice(0, compression);
    const right = normalized.slice(compression + 2);
    const leftParts = left ? left.split(":") : [];
    const rightParts = right ? right.split(":") : [];
    const missing = 8 - leftParts.length - rightParts.length;
    if (missing < 1) {
      throw new CidrMathError(`Invalid IPv6 address: ${value}`);
    }
    parts = [...leftParts, ...Array<string>(missing).fill("0"), ...rightParts];
  } else {
    parts = normalized.split(":");
  }

  if (parts.length !== 8 || parts.some((part) => !/^[\da-f]{1,4}$/.test(part))) {
    throw new CidrMathError(`Invalid IPv6 address: ${value}`);
  }

  let result = 0n;
  for (const part of parts) {
    result = (result << 16n) | BigInt(`0x${part}`);
  }
  return result;
}

export function parseIpAddress(value: string): {
  family: IpCidrFamily;
  addressInt: bigint;
} {
  const normalized = value.trim();
  if (!normalized) {
    throw new CidrMathError("An IP address is required.");
  }

  if (normalized.includes(":")) {
    return { family: "IPV6", addressInt: parseIpv6(normalized) };
  }
  return { family: "IPV4", addressInt: parseIpv4(normalized) };
}

export function formatIpAddress(addressInt: bigint, family: IpCidrFamily): string {
  if (addressInt < 0n || addressInt > maximumInt(family)) {
    throw new CidrMathError(`Address is outside the ${family} range.`);
  }

  if (family === "IPV4") {
    return [
      (addressInt >> 24n) & 0xffn,
      (addressInt >> 16n) & 0xffn,
      (addressInt >> 8n) & 0xffn,
      addressInt & 0xffn,
    ]
      .map((octet) => octet.toString())
      .join(".");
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

  if (bestStart < 0) {
    return words.map((word) => word.toString(16)).join(":");
  }

  const left = words.slice(0, bestStart).map((word) => word.toString(16));
  const right = words.slice(bestStart + bestLength).map((word) => word.toString(16));
  return `${left.join(":")}::${right.join(":")}`;
}

export function blockFromNetwork(
  networkInt: bigint,
  prefixLength: number,
  family: IpCidrFamily,
): CidrBlock {
  const maxPrefix = maximumPrefix(family);
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > maxPrefix) {
    throw new CidrMathError(`Invalid ${family} prefix length.`);
  }
  if (networkInt < 0n || networkInt > maximumInt(family)) {
    throw new CidrMathError(`Network is outside the ${family} range.`);
  }

  const hostBits = BigInt(maxPrefix - prefixLength);
  const mask = (maximumInt(family) >> hostBits) << hostBits;
  const normalizedNetwork = networkInt & mask;
  const broadcastInt = normalizedNetwork | (maximumInt(family) ^ mask);
  return {
    family,
    networkInt: normalizedNetwork,
    broadcastInt,
    prefixLength,
    canonicalCidr: `${formatIpAddress(normalizedNetwork, family)}/${prefixLength}`,
  };
}

export function parseCidr(value: string, expectedFamily?: IpCidrFamily): CidrBlock {
  const normalized = value.trim();
  const pieces = normalized.split("/");
  if (pieces.length !== 2 || !/^\d+$/.test(pieces[1])) {
    throw new CidrMathError(`Invalid CIDR block: ${value}`);
  }

  const parsedAddress = parseIpAddress(pieces[0]);
  if (expectedFamily && parsedAddress.family !== expectedFamily) {
    throw new CidrMathError(`CIDR family does not match ${expectedFamily}.`);
  }

  const prefixLength = Number(pieces[1]);
  return blockFromNetwork(parsedAddress.addressInt, prefixLength, parsedAddress.family);
}

export function addressBlock(addressInt: bigint, family: IpCidrFamily): CidrBlock {
  return blockFromNetwork(addressInt, maximumPrefix(family), family);
}

export function containsPrefix(parent: CidrBlock, child: CidrBlock): boolean {
  return (
    parent.family === child.family &&
    child.prefixLength >= parent.prefixLength &&
    child.networkInt >= parent.networkInt &&
    child.broadcastInt <= parent.broadcastInt
  );
}

export function overlaps(left: CidrBlock, right: CidrBlock): boolean {
  return (
    left.family === right.family &&
    left.networkInt <= right.broadcastInt &&
    right.networkInt <= left.broadcastInt
  );
}

export function findNextAvailableSubPrefix(
  parentBlock: CidrBlock,
  targetPrefixLength: number,
  existingChildBlocks: readonly CidrBlock[],
): CidrBlock | null {
  const maxPrefix = maximumPrefix(parentBlock.family);
  if (
    !Number.isInteger(targetPrefixLength) ||
    targetPrefixLength < parentBlock.prefixLength ||
    targetPrefixLength > maxPrefix
  ) {
    throw new CidrMathError("The target prefix length is invalid for this parent.");
  }

  const childSize = 1n << BigInt(maxPrefix - targetPrefixLength);
  const children = existingChildBlocks
    .filter((child) => child.family === parentBlock.family && overlaps(parentBlock, child))
    .map((child) => ({
      start: child.networkInt < parentBlock.networkInt ? parentBlock.networkInt : child.networkInt,
      end:
        child.broadcastInt > parentBlock.broadcastInt
          ? parentBlock.broadcastInt
          : child.broadcastInt,
    }))
    .sort((left, right) => (left.start < right.start ? -1 : left.start > right.start ? 1 : 0));

  let cursor = parentBlock.networkInt;
  for (const child of children) {
    const alignedStart = ((cursor + childSize - 1n) / childSize) * childSize;
    if (alignedStart + childSize - 1n < child.start) {
      return blockFromNetwork(alignedStart, targetPrefixLength, parentBlock.family);
    }
    if (child.end >= cursor) cursor = child.end + 1n;
    if (cursor > parentBlock.broadcastInt) return null;
  }

  const alignedStart = ((cursor + childSize - 1n) / childSize) * childSize;
  if (alignedStart + childSize - 1n > parentBlock.broadcastInt) return null;
  return blockFromNetwork(alignedStart, targetPrefixLength, parentBlock.family);
}

export function prefixCapacity(prefixLength: number, family: IpCidrFamily): bigint {
  const maxPrefix = maximumPrefix(family);
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > maxPrefix) {
    throw new CidrMathError(`Invalid ${family} prefix length.`);
  }
  return 1n << BigInt(maxPrefix - prefixLength);
}

export function usableHostBounds(block: CidrBlock): { start: bigint; end: bigint } | null {
  if (block.family === "IPV4" && block.prefixLength < 31) {
    return { start: block.networkInt + 1n, end: block.broadcastInt - 1n };
  }
  return { start: block.networkInt, end: block.broadcastInt };
}

export function findNextAvailableHost(
  block: CidrBlock,
  occupiedBlocks: readonly CidrBlock[],
  strategy: "FIRST_AVAILABLE" | "LAST_AVAILABLE" = "FIRST_AVAILABLE",
): bigint | null {
  const bounds = usableHostBounds(block);
  if (!bounds) return null;

  const occupied = occupiedBlocks
    .filter((item) => item.family === block.family && overlaps(block, item))
    .map((item) => ({
      start: item.networkInt < bounds.start ? bounds.start : item.networkInt,
      end: item.broadcastInt > bounds.end ? bounds.end : item.broadcastInt,
    }))
    .sort((left, right) =>
      strategy === "FIRST_AVAILABLE"
        ? left.start < right.start
          ? -1
          : left.start > right.start
            ? 1
            : 0
        : left.start > right.start
          ? -1
          : left.start < right.start
            ? 1
            : 0,
    );

  if (strategy === "FIRST_AVAILABLE") {
    let candidate = bounds.start;
    for (const item of occupied) {
      if (item.end < candidate) continue;
      if (item.start > candidate) return candidate;
      candidate = item.end + 1n;
      if (candidate > bounds.end) return null;
    }
    return candidate <= bounds.end ? candidate : null;
  }

  let candidate = bounds.end;
  for (const item of occupied) {
    if (item.start > candidate) continue;
    if (item.end < candidate) return candidate;
    candidate = item.start - 1n;
    if (candidate < bounds.start) return null;
  }
  return candidate >= bounds.start ? candidate : null;
}

export function hexNetworkBounds(block: CidrBlock): {
  networkStartHex: string;
  networkEndHex: string;
} {
  const width = block.family === "IPV4" ? 8 : 32;
  return {
    networkStartHex: block.networkInt.toString(16).padStart(width, "0"),
    networkEndHex: block.broadcastInt.toString(16).padStart(width, "0"),
  };
}

export function percentage(used: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  return Number((used * 1_000_000n) / total) / 10_000;
}
