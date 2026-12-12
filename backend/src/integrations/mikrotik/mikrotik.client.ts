import * as crypto from "node:crypto";
import * as dgram from "node:dgram";

import { env } from "../../config/env.js";
import type {
  NasCommandClient,
  NasCommandRequest,
  NasCommandResult,
  RadiusIntegrationHealth,
  SendCoARequestParams,
} from "./mikrotik.types.js";

export class MikrotikCoaClientError extends Error {
  constructor(
    message: string,
    readonly code = "mikrotik_coa_error",
  ) {
    super(message);
    this.name = "MikrotikCoaClientError";
  }
}

// RFC 5176 packet codes.
export const CODE_DISCONNECT_REQUEST = 40;
export const CODE_DISCONNECT_ACK = 41;
export const CODE_DISCONNECT_NAK = 42;
export const CODE_COA_REQUEST = 43;
export const CODE_COA_ACK = 44;
export const CODE_COA_NAK = 45;

// RADIUS attribute types understood by MikroTik RouterOS for CoA/Disconnect.
export const ATTR_USER_NAME = 1;
export const ATTR_FRAMED_IP_ADDRESS = 8;
export const ATTR_VENDOR_SPECIFIC = 26;
export const ATTR_NAS_IDENTIFIER = 32;
export const ATTR_ACCT_SESSION_ID = 44;

// MikroTik Vendor ID and sub-attribute types.
export const VENDOR_ID_MIKROTIK = 14988;
export const MIKROTIK_ATTR_RATE_LIMIT = 8;

const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Live MikroTik/RouterOS Change-of-Authorization (RFC 5176 Code 43) and Disconnect (Code 40) client.
 * Handles standard RADIUS attributes and MikroTik Vendor-Specific Attributes (Mikrotik-Rate-Limit).
 * All live device execution is guarded behind environment configuration (HARDWARE_PROVISIONING_MODE).
 */
export class MikrotikCoaClient implements NasCommandClient {
  constructor(
    private readonly host: string = env.MIKROTIK_COA_HOST,
    private readonly port: number = env.MIKROTIK_COA_PORT,
    private readonly secret: string = env.MIKROTIK_COA_SECRET,
  ) {}

  private get configured(): boolean {
    return this.host.length > 0 && this.secret.length > 0;
  }

  async health(): Promise<RadiusIntegrationHealth> {
    if (!this.configured) {
      return {
        ok: false,
        source: "live",
        configured: false,
        message: "LIVE EXTERNAL VALIDATION PENDING: MikroTik CoA host/secret are not configured.",
      };
    }
    return {
      ok: true,
      source: "live",
      configured: true,
      message:
        "MikroTik CoA endpoint is configured. LIVE EXTERNAL VALIDATION PENDING until exercised against a reachable NAS.",
    };
  }

  /**
   * Dispatches a vendor-agnostic NasCommandRequest (CoA or Disconnect).
   */
  async sendCommand(request: NasCommandRequest): Promise<NasCommandResult> {
    const targetHost = request.target.host;
    const targetPort = request.target.port || this.port;
    const targetSecret = request.target.secret?.trim() ?? "";
    if (!targetHost || !targetSecret) {
      throw new MikrotikCoaClientError(
        "A NAS command requires the resolved device host and shared secret.",
        "nas_device_configuration_required",
      );
    }

    if (request.action === "coa") {
      return this.sendCoARequest({
        nasHost: targetHost,
        nasPort: targetPort,
        secret: targetSecret,
        username: request.username ?? "",
        framedIp: request.framedIp,
        acctSessionId: request.sessionId,
        rateLimit: request.rateLimit || "DEFAULT",
        nasDeviceId: request.target.nasDeviceId,
        nasIdentifier: request.target.nasIdentifier,
        timeoutMs: request.timeoutMs,
        retries: request.retries,
      });
    }

    return this.sendDisconnectRequest({
      nasHost: targetHost,
      nasPort: targetPort,
      secret: targetSecret,
      username: request.username ?? "",
      framedIp: request.framedIp,
      acctSessionId: request.sessionId,
      nasDeviceId: request.target.nasDeviceId,
      nasIdentifier: request.target.nasIdentifier,
      timeoutMs: request.timeoutMs,
      retries: request.retries,
    });
  }

  /**
   * Constructs and sends an RFC 5176 Disconnect-Request (Code 40 / Packet of Disconnect).
   */
  async sendDisconnectRequest(params: {
    nasHost?: string;
    nasPort?: number;
    secret?: string;
    username: string;
    framedIp?: string | null;
    acctSessionId?: string | null;
    nasDeviceId?: string;
    nasIdentifier?: string;
    timeoutMs?: number;
    retries?: number;
  }): Promise<NasCommandResult> {
    const host = params.nasHost || this.host;
    const port = params.nasPort || this.port;
    const secret = params.secret?.trim() ?? "";
    const nasDeviceId = params.nasDeviceId || "direct-disconnect";
    const nasIdentifier = params.nasIdentifier || host || "mikrotik-nas";

    const isLocalhostTarget = host === "127.0.0.1" || host === "localhost";
    const dryRunMode =
      env.HARDWARE_PROVISIONING_MODE === "dry-run" &&
      env.RADIUS_COA_DATA_SOURCE !== "live" &&
      (env.NODE_ENV === "production" || !isLocalhostTarget);

    if (!host || !secret || dryRunMode) {
      if (dryRunMode || env.RADIUS_COA_DATA_SOURCE === "mock") {
        return {
          delivered: true,
          simulated: true,
          action: "disconnect",
          nasDeviceId,
          nasIdentifier,
          source: "mock",
          message: `Simulated Disconnect (dry-run): user=${params.username || "unknown"}.`,
          code: CODE_DISCONNECT_ACK,
        };
      }
      throw new MikrotikCoaClientError(
        "MikroTik Disconnect integration is not configured.",
        "mikrotik_coa_not_configured",
      );
    }

    const { packet, requestAuthenticator } = this.buildPacket(
      CODE_DISCONNECT_REQUEST,
      {
        username: params.username,
        sessionId: params.acctSessionId,
        nasIdentifier: params.nasIdentifier,
        framedIp: params.framedIp,
      },
      secret,
    );

    const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const retries = Math.max(0, params.retries ?? 1);

    let response: { code: number; raw: Buffer } | null = null;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        response = await this.sendTo(packet, host, port, timeoutMs);
        break;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!response) {
      throw (
        lastError ||
        new MikrotikCoaClientError("MikroTik Disconnect request timed out.", "mikrotik_coa_timeout")
      );
    }

    if (
      response.code === CODE_DISCONNECT_ACK &&
      this.verifyResponseAuthenticator(response, requestAuthenticator, secret)
    ) {
      return {
        delivered: true,
        simulated: false,
        action: "disconnect",
        nasDeviceId,
        nasIdentifier,
        source: "live",
        message: "NAS acknowledged DISCONNECT request.",
        code: CODE_DISCONNECT_ACK,
      };
    }

    if (response.code === CODE_DISCONNECT_NAK) {
      return {
        delivered: false,
        simulated: false,
        action: "disconnect",
        nasDeviceId,
        nasIdentifier,
        source: "live",
        message: "NAS rejected DISCONNECT request (NAK).",
        code: CODE_DISCONNECT_NAK,
      };
    }

    return {
      delivered: false,
      simulated: false,
      action: "disconnect",
      nasDeviceId,
      nasIdentifier,
      source: "live",
      message: `Unexpected RADIUS response code ${response.code}.`,
      code: response.code,
    };
  }

  /**
   * Constructs and sends an RFC 5176 CoA-Request (Code 43) to MikroTik RouterOS with Mikrotik-Rate-Limit VSA.
   */
  async sendCoARequest(params: SendCoARequestParams): Promise<NasCommandResult> {
    const host = params.nasHost || this.host;
    const port = params.nasPort || this.port;
    const secret = params.secret?.trim() ?? "";
    const nasDeviceId = params.nasDeviceId || "direct-coa";
    const nasIdentifier = params.nasIdentifier || host || "mikrotik-nas";

    const isLocalhostTarget = host === "127.0.0.1" || host === "localhost";
    const dryRunMode =
      env.HARDWARE_PROVISIONING_MODE === "dry-run" &&
      env.RADIUS_COA_DATA_SOURCE !== "live" &&
      !isLocalhostTarget;

    if (!host || !secret || dryRunMode) {
      if (dryRunMode || env.RADIUS_COA_DATA_SOURCE === "mock") {
        return {
          delivered: true,
          simulated: true,
          action: "coa",
          nasDeviceId,
          nasIdentifier,
          source: "mock",
          message: `Simulated CoA-Request (dry-run): rateLimit=${params.rateLimit} for user=${params.username}.`,
          code: CODE_COA_ACK,
        };
      }
      throw new MikrotikCoaClientError(
        "MikroTik CoA integration is not configured.",
        "mikrotik_coa_not_configured",
      );
    }

    const { packet, requestAuthenticator } = this.buildPacket(
      CODE_COA_REQUEST,
      {
        username: params.username,
        sessionId: params.acctSessionId,
        nasIdentifier: params.nasIdentifier,
        framedIp: params.framedIp,
        rateLimit: params.rateLimit,
      },
      secret,
    );

    const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const retries = Math.max(0, params.retries ?? 1);

    let response: { code: number; raw: Buffer } | null = null;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        response = await this.sendTo(packet, host, port, timeoutMs);
        break;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!response) {
      throw (
        lastError ||
        new MikrotikCoaClientError("MikroTik CoA request timed out.", "mikrotik_coa_timeout")
      );
    }

    if (
      response.code === CODE_COA_ACK &&
      this.verifyResponseAuthenticator(response, requestAuthenticator, secret)
    ) {
      return {
        delivered: true,
        simulated: false,
        action: "coa",
        nasDeviceId,
        nasIdentifier,
        source: "live",
        message: "NAS acknowledged COA request.",
        code: CODE_COA_ACK,
      };
    }

    if (response.code === CODE_COA_NAK) {
      return {
        delivered: false,
        simulated: false,
        action: "coa",
        nasDeviceId,
        nasIdentifier,
        source: "live",
        message: "NAS rejected COA request (NAK).",
        code: CODE_COA_NAK,
      };
    }

    return {
      delivered: false,
      simulated: false,
      action: "coa",
      nasDeviceId,
      nasIdentifier,
      source: "live",
      message: `Unexpected RADIUS response code ${response.code}.`,
      code: response.code,
    };
  }

  /**
   * Builds an RFC 5176 UDP packet (Code 40 Disconnect or Code 43 CoA).
   * Request Authenticator is computed per RFC 5176 Section 2.1:
   * MD5(Code + ID + Length + 16 zero octets + Attributes + Secret).
   */
  buildPacket(
    code: number,
    params: {
      username?: string | null;
      sessionId?: string | null;
      nasIdentifier?: string | null;
      framedIp?: string | null;
      rateLimit?: string | null;
    },
    secret: string = this.secret,
  ): { packet: Buffer; requestAuthenticator: Buffer } {
    const identifier = crypto.randomBytes(1)[0] ?? 0;
    const attributes: Buffer[] = [];

    if (params.username) {
      attributes.push(this.encodeStringAttribute(ATTR_USER_NAME, params.username));
    }
    if (params.sessionId) {
      attributes.push(this.encodeStringAttribute(ATTR_ACCT_SESSION_ID, params.sessionId));
    }
    if (params.nasIdentifier) {
      attributes.push(this.encodeStringAttribute(ATTR_NAS_IDENTIFIER, params.nasIdentifier));
    }
    if (params.framedIp) {
      const ip = this.encodeIp(params.framedIp);
      if (ip) {
        attributes.push(this.encodeAttribute(ATTR_FRAMED_IP_ADDRESS, ip));
      }
    }
    if (params.rateLimit) {
      attributes.push(this.encodeMikrotikRateLimit(params.rateLimit));
    }

    const attributeBytes = Buffer.concat(attributes);
    const length = 20 + attributeBytes.length;

    const header = Buffer.alloc(20);
    header.writeUInt8(code, 0);
    header.writeUInt8(identifier, 1);
    header.writeUInt16BE(length, 2);
    // 16 zero octets for Request Authenticator computation
    header.fill(0, 4, 20);

    const requestAuthenticator = crypto
      .createHash("md5")
      .update(Buffer.concat([header, attributeBytes, Buffer.from(secret, "utf8")]))
      .digest();

    requestAuthenticator.copy(header, 4);

    return { packet: Buffer.concat([header, attributeBytes]), requestAuthenticator };
  }

  /**
   * Encodes a standard RADIUS attribute [type (1), length (1), value (N)].
   */
  encodeAttribute(type: number, value: Buffer): Buffer {
    const attribute = Buffer.alloc(2 + value.length);
    attribute.writeUInt8(type, 0);
    attribute.writeUInt8(attribute.length, 1);
    value.copy(attribute, 2);
    return attribute;
  }

  encodeStringAttribute(type: number, value: string): Buffer {
    return this.encodeAttribute(type, Buffer.from(value, "utf8"));
  }

  /**
   * Encodes MikroTik Vendor-Specific Attribute (Type 26, Vendor ID 14988, Vendor Type 8 = Mikrotik-Rate-Limit).
   */
  encodeMikrotikRateLimit(rateLimit: string): Buffer {
    const value = Buffer.from(rateLimit, "utf8");
    const subLength = 2 + value.length;
    const subAttr = Buffer.alloc(subLength);
    subAttr.writeUInt8(MIKROTIK_ATTR_RATE_LIMIT, 0);
    subAttr.writeUInt8(subLength, 1);
    value.copy(subAttr, 2);

    const vsaLength = 2 + 4 + subLength;
    const vsa = Buffer.alloc(vsaLength);
    vsa.writeUInt8(ATTR_VENDOR_SPECIFIC, 0);
    vsa.writeUInt8(vsaLength, 1);
    vsa.writeUInt32BE(VENDOR_ID_MIKROTIK, 2);
    subAttr.copy(vsa, 6);
    return vsa;
  }

  encodeIp(value: string): Buffer | null {
    const parts = value.split(".").map((part) => Number(part));
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
      return null;
    }
    return Buffer.from(parts);
  }

  /**
   * Verifies RFC 5176 Response Authenticator:
   * MD5(Code + ID + Length + RequestAuthenticator + ResponseAttributes + Secret).
   */
  verifyResponseAuthenticator(
    response: { code: number; raw: Buffer },
    requestAuthenticator: Buffer,
    secret: string = this.secret,
  ): boolean {
    if (response.raw.length < 20) {
      return false;
    }
    const header = response.raw.subarray(0, 4);
    const receivedAuth = response.raw.subarray(4, 20);
    const responseAttributes = response.raw.subarray(20);
    const expected = crypto
      .createHash("md5")
      .update(
        Buffer.concat([
          header,
          requestAuthenticator,
          responseAttributes,
          Buffer.from(secret, "utf8"),
        ]),
      )
      .digest();
    return crypto.timingSafeEqual(expected, receivedAuth);
  }

  sendTo(
    packet: Buffer,
    host: string,
    port: number,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ): Promise<{ code: number; raw: Buffer }> {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket("udp4");
      const timer = setTimeout(() => {
        socket.close();
        reject(
          new MikrotikCoaClientError("MikroTik CoA request timed out.", "mikrotik_coa_timeout"),
        );
      }, timeoutMs);

      socket.once("message", (message) => {
        clearTimeout(timer);
        socket.close();
        if (message.length < 20) {
          reject(
            new MikrotikCoaClientError(
              "MikroTik returned a malformed RADIUS packet.",
              "mikrotik_coa_invalid_response",
            ),
          );
          return;
        }
        resolve({ code: message[0] ?? 0, raw: message });
      });

      socket.once("error", () => {
        clearTimeout(timer);
        socket.close();
        reject(
          new MikrotikCoaClientError(
            "MikroTik CoA endpoint is unavailable.",
            "mikrotik_coa_unavailable",
          ),
        );
      });

      socket.send(packet, port, host, (error) => {
        if (error) {
          clearTimeout(timer);
          socket.close();
          reject(
            new MikrotikCoaClientError(
              "MikroTik CoA endpoint is unavailable.",
              "mikrotik_coa_unavailable",
            ),
          );
        }
      });
    });
  }
}
