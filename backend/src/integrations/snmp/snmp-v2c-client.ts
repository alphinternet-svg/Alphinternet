import dgram from "node:dgram";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export type SnmpValue = number | bigint | string | null;
export type SnmpVarbind = { oid: string; value: SnmpValue };

type Tlv = { tag: number; value: Buffer };

function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

function encodeInteger(value: number | bigint): Buffer {
  let remaining = BigInt(value);
  const bytes: number[] = [];
  while (remaining > 0x7f) {
    bytes.unshift(Number(remaining & 0x7fn) | 0x80);
    remaining >>= 7n;
  }
  bytes.unshift(Number(remaining));
  return tlv(0x02, Buffer.from(bytes));
}

function encodeBase128(value: bigint): number[] {
  const bytes: number[] = [Number(value & 0x7fn)];
  value >>= 7n;
  while (value > 0n) {
    bytes.unshift(Number(value & 0x7fn) | 0x80);
    value >>= 7n;
  }
  return bytes;
}

function encodeOid(oid: string): Buffer {
  if (!/^\d+(\.\d+){1,127}$/.test(oid)) throw new Error(`Invalid SNMP OID: ${oid}`);
  const parts = oid.split(".").map(BigInt);
  if (parts[0]! > 2n || (parts[0]! < 2n && parts[1]! > 39n)) {
    throw new Error(`Invalid SNMP OID prefix: ${oid}`);
  }
  const encoded = [parts[0]! * 40n + parts[1]!, ...parts.slice(2)].flatMap(encodeBase128);
  return tlv(0x06, Buffer.from(encoded));
}

class BerReader {
  private offset = 0;

  constructor(private readonly buffer: Buffer) {}

  readTlv(expectedTag?: number): Tlv {
    if (this.offset + 2 > this.buffer.length) throw new Error("Truncated SNMP response.");
    const tag = this.buffer[this.offset++]!;
    let length = this.buffer[this.offset++]!;
    if (length & 0x80) {
      const count = length & 0x7f;
      if (count === 0 || count > 4 || this.offset + count > this.buffer.length) {
        throw new Error("Invalid SNMP response length.");
      }
      length = 0;
      for (let index = 0; index < count; index += 1) {
        length = length * 256 + this.buffer[this.offset++]!;
      }
    }
    if (this.offset + length > this.buffer.length) {
      throw new Error("Truncated SNMP response value.");
    }
    const value = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    if (expectedTag !== undefined && tag !== expectedTag) {
      throw new Error(`Unexpected SNMP tag 0x${tag.toString(16)}.`);
    }
    return { tag, value };
  }

  readInteger(tag = 0x02): bigint {
    const { value } = this.readTlv(tag);
    if (value.length === 0) throw new Error("Empty SNMP integer.");
    let result = 0n;
    for (const byte of value) result = (result << 8n) | BigInt(byte);
    if (value[0]! & 0x80) result -= 1n << BigInt(value.length * 8);
    return result;
  }

  readUnsignedInteger(tag: number): bigint {
    const { value } = this.readTlv(tag);
    let result = 0n;
    for (const byte of value) result = (result << 8n) | BigInt(byte);
    return result;
  }

  readOid(): string {
    const { value } = this.readTlv(0x06);
    if (value.length === 0) throw new Error("Empty SNMP OID.");
    const subIdentifiers: bigint[] = [];
    let current = 0n;
    for (const byte of value) {
      current = (current << 7n) | BigInt(byte & 0x7f);
      if (!(byte & 0x80)) {
        subIdentifiers.push(current);
        current = 0n;
      }
    }
    if (value[value.length - 1]! & 0x80) throw new Error("Truncated SNMP OID.");
    const first = subIdentifiers.shift()!;
    const prefix = first < 40n ? 0n : first < 80n ? 1n : 2n;
    return [prefix, first - prefix * 40n, ...subIdentifiers].join(".");
  }

  done(): boolean {
    return this.offset === this.buffer.length;
  }
}

function numericValue(value: bigint): number | bigint {
  return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value;
}

function decodeValue(reader: BerReader): SnmpValue {
  const { tag: actualTag, value } = reader.readTlv();
  if (actualTag === 0x02) {
    let result = 0n;
    for (const byte of value) result = (result << 8n) | BigInt(byte);
    if (value[0]! & 0x80) result -= 1n << BigInt(value.length * 8);
    return numericValue(result);
  }
  if ([0x41, 0x42, 0x43, 0x46].includes(actualTag)) {
    let result = 0n;
    for (const byte of value) result = (result << 8n) | BigInt(byte);
    return numericValue(result);
  }
  if (actualTag === 0x04) return value.toString("utf8");
  if (actualTag === 0x05) return null;
  if (actualTag === 0x06) {
    const nested = new BerReader(
      Buffer.concat([Buffer.from([0x06]), encodeLength(value.length), value]),
    );
    return nested.readOid();
  }
  if (actualTag === 0x40 && value.length === 4) {
    return Array.from(value).join(".");
  }
  return value.toString("hex");
}

export function encodeSnmpGetRequest(requestId: number, community: string, oids: string[]): Buffer {
  if (!Number.isSafeInteger(requestId) || requestId < 0 || requestId > 0x7fffffff) {
    throw new Error("SNMP request ID must be a positive 31-bit integer.");
  }
  const varbinds = oids.map((oid) =>
    tlv(0x30, Buffer.concat([encodeOid(oid), tlv(0x05, Buffer.alloc(0))])),
  );
  const pdu = tlv(
    0xa0,
    Buffer.concat([
      encodeInteger(requestId),
      encodeInteger(0),
      encodeInteger(0),
      tlv(0x30, Buffer.concat(varbinds)),
    ]),
  );
  return tlv(
    0x30,
    Buffer.concat([encodeInteger(1), tlv(0x04, Buffer.from(community, "utf8")), pdu]),
  );
}

export function decodeSnmpGetResponse(
  packet: Buffer,
  requestId: number,
  options: { allowMissing?: boolean } = {},
): SnmpVarbind[] {
  const root = new BerReader(packet);
  const sequence = new BerReader(root.readTlv(0x30).value);
  sequence.readInteger();
  sequence.readTlv(0x04);
  const pdu = new BerReader(sequence.readTlv(0xa2).value);
  const responseId = Number(pdu.readInteger());
  const errorStatus = Number(pdu.readInteger());
  const errorIndex = Number(pdu.readInteger());
  if (responseId !== requestId) throw new Error("SNMP response request ID mismatch.");
  const varbinds = new BerReader(pdu.readTlv(0x30).value);
  const result: SnmpVarbind[] = [];
  while (!varbinds.done()) {
    const varbind = new BerReader(varbinds.readTlv(0x30).value);
    const oid = varbind.readOid();
    result.push({ oid, value: decodeValue(varbind) });
  }
  if (errorStatus !== 0 && !(options.allowMissing && errorStatus === 2)) {
    throw new Error(`SNMP agent returned error ${errorStatus} at index ${errorIndex}.`);
  }
  return result;
}

export type SnmpTarget = { host: string; port?: number };

export class SnmpV2cClient {
  constructor(private readonly options: { timeoutMs: number; retries: number }) {}

  async get(
    target: SnmpTarget,
    community: string,
    oids: string[],
    options: { allowMissing?: boolean } = {},
  ): Promise<Map<string, SnmpValue>> {
    if (!isIP(target.host)) throw new Error("SNMP target must be a literal IP address.");
    if (!community) throw new Error("SNMP community is required.");
    if (oids.length === 0) return new Map();
    const requestId = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
    const packet = encodeSnmpGetRequest(requestId, community, oids);
    const port = target.port ?? 161;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.options.retries; attempt += 1) {
      try {
        const response = await this.exchange(target.host, port, packet);
        const varbinds = decodeSnmpGetResponse(response, requestId, options);
        return new Map(varbinds.map((varbind) => [varbind.oid, varbind.value]));
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("SNMP request failed.");
  }

  private exchange(host: string, port: number, packet: Buffer): Promise<Buffer> {
    const family = isIP(host) === 6 ? "udp6" : "udp4";
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket(family);
      let settled = false;
      const finish = (error?: Error, message?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("message", onMessage);
        socket.off("error", onError);
        try {
          socket.close();
        } catch {
          // The socket may already be closed after a send failure.
        }
        if (error) reject(error);
        else resolve(message!);
      };
      const onMessage = (message: Buffer, remote: dgram.RemoteInfo) => {
        try {
          if (ipaddr.process(remote.address).toString() !== ipaddr.process(host).toString()) {
            finish(new Error("SNMP response came from an unexpected address."));
            return;
          }
        } catch {
          finish(new Error("SNMP response address could not be validated."));
          return;
        }
        finish(undefined, message);
      };
      const onError = (error: Error) => finish(error);
      const timer = setTimeout(
        () => finish(new Error("SNMP request timed out.")),
        this.options.timeoutMs,
      );
      socket.once("message", onMessage);
      socket.once("error", onError);
      socket.send(packet, port, host, (error) => {
        if (error) finish(error);
      });
    });
  }
}
