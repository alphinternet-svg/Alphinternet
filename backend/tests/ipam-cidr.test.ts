import assert from "node:assert/strict";
import test from "node:test";

import {
  addressBlock,
  blockFromNetwork,
  containsPrefix,
  findNextAvailableHost,
  findNextAvailableSubPrefix,
  formatIpAddress,
  hexNetworkBounds,
  overlaps,
  parseCidr,
  parseIpAddress,
  prefixCapacity,
  usableHostBounds,
} from "../src/modules/ipam-cidr.js";

test("CIDR parsing canonicalizes IPv4 and IPv6 with BigInt bounds", () => {
  const ipv4 = parseCidr("192.0.2.129/24");
  assert.equal(ipv4.canonicalCidr, "192.0.2.0/24");
  assert.equal(ipv4.networkInt, 0xc0000200n);
  assert.equal(ipv4.broadcastInt, 0xc00002ffn);

  const ipv6 = parseCidr("2406:8400:10:0:ffff:ffff:ffff:ffff/48");
  assert.equal(ipv6.canonicalCidr, "2406:8400:10::/48");
  assert.equal(ipv6.networkInt, parseIpAddress("2406:8400:10::").addressInt);
  assert.equal(ipv6.prefixLength, 48);
  assert.equal(formatIpAddress(0n, "IPV6"), "::");
  assert.equal(
    formatIpAddress((1n << 128n) - 1n, "IPV6"),
    "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
  );
  assert.deepEqual(hexNetworkBounds(ipv4), {
    networkStartHex: "c0000200",
    networkEndHex: "c00002ff",
  });
});

test("CIDR parsing handles boundaries, embedded IPv4, and rejects malformed input", () => {
  assert.equal(parseCidr("0.0.0.0/0").canonicalCidr, "0.0.0.0/0");
  assert.equal(prefixCapacity(0, "IPV4"), 1n << 32n);
  assert.equal(prefixCapacity(32, "IPV4"), 1n);
  assert.equal(parseCidr("::/0").canonicalCidr, "::/0");
  assert.equal(prefixCapacity(128, "IPV6"), 1n);
  assert.equal(parseCidr("::ffff:192.0.2.1/128").canonicalCidr, "::ffff:c000:201/128");
  assert.equal(blockFromNetwork(0n, 0, "IPV6").broadcastInt, (1n << 128n) - 1n);

  for (const invalid of [
    "192.0.2.1",
    "192.0.2.1/33",
    "192.0.2.01/24",
    "2406::1::/64",
    ":::1/64",
    "1.2.3.256/24",
  ]) {
    assert.throws(() => parseCidr(invalid), undefined, invalid);
  }
});

test("prefix containment and overlap distinguish parents from overlapping siblings", () => {
  const root = parseCidr("2406:8400:10::/48");
  const first = parseCidr("2406:8400:10::/64");
  const second = parseCidr("2406:8400:10:1::/64");
  assert.equal(containsPrefix(root, first), true);
  assert.equal(containsPrefix(first, root), false);
  assert.equal(overlaps(first, second), false);
  assert.equal(overlaps(root, second), true);

  const parent = parseCidr("10.0.0.0/8");
  const child = parseCidr("10.1.0.0/16");
  const sibling = parseCidr("10.0.0.0/16");
  assert.equal(containsPrefix(parent, child), true);
  assert.equal(overlaps(child, sibling), false);
});

test("subprefix allocation scans gaps without enumerating addresses", () => {
  const root = parseCidr("2406:8400:10::/48");
  const first = findNextAvailableSubPrefix(root, 64, []);
  assert.equal(first?.canonicalCidr, "2406:8400:10::/64");
  const second = findNextAvailableSubPrefix(root, 64, [first!]);
  assert.equal(second?.canonicalCidr, "2406:8400:10:1::/64");
  const third = findNextAvailableSubPrefix(root, 64, [second!, first!]);
  assert.equal(third?.canonicalCidr, "2406:8400:10:2::/64");

  const ipv4Parent = parseCidr("10.0.0.0/24");
  const middle = parseCidr("10.0.0.128/25");
  assert.equal(findNextAvailableSubPrefix(ipv4Parent, 25, [middle])?.canonicalCidr, "10.0.0.0/25");
  assert.equal(
    findNextAvailableSubPrefix(ipv4Parent, 26, [parseCidr("10.0.0.0/26")])?.canonicalCidr,
    "10.0.0.64/26",
  );
});

test("subprefix allocation returns null when a parent is exhausted", () => {
  const parent = parseCidr("10.0.0.0/24");
  const children = Array.from({ length: 4 }, (_, index) => parseCidr(`10.0.0.${index * 64}/26`));
  assert.equal(findNextAvailableSubPrefix(parent, 26, children), null);
});

test("sparse host scans preserve IPv4 network and broadcast semantics", () => {
  const pool = parseCidr("10.0.0.0/30");
  assert.deepEqual(usableHostBounds(pool), { start: 0x0a000001n, end: 0x0a000002n });
  const first = findNextAvailableHost(pool, []);
  assert.equal(first, 0x0a000001n);
  const second = findNextAvailableHost(pool, [addressBlock(first!, "IPV4")]);
  assert.equal(second, 0x0a000002n);
  assert.equal(
    findNextAvailableHost(pool, [addressBlock(first!, "IPV4"), addressBlock(second!, "IPV4")]),
    null,
  );
  assert.equal(
    findNextAvailableHost(pool, [addressBlock(first!, "IPV4")], "LAST_AVAILABLE"),
    0x0a000002n,
  );

  const pointToPoint = parseCidr("10.0.0.0/31");
  assert.equal(prefixCapacity(31, "IPV4"), 2n);
  assert.equal(findNextAvailableHost(pointToPoint, []), 0x0a000000n);
});
