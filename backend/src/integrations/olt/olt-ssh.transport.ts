import { createHash, timingSafeEqual } from "node:crypto";

import ipaddr from "ipaddr.js";
import { Client, type ClientChannel } from "ssh2";

import { assertSafeOltCommand } from "./olt-command-validation.js";

export type OltSshCredentials = {
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  hostKeySha256: string;
};

export type OltSshConfig = {
  managementCidrs: string[];
  credentialsJson?: string;
  processEnv?: NodeJS.ProcessEnv;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  maxOutputBytes?: number;
};

export type OltSshExecution = {
  host: string;
  port: number;
  credentialRef: string;
  commands: string[];
};

export type OltSshResult = {
  transcript: string;
};

export interface OltSshTransport {
  execute(execution: OltSshExecution): Promise<OltSshResult>;
}

function parseJsonObject(value: string | undefined, label: string): Record<string, unknown> {
  if (!value?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${label} must be a valid JSON object.`, { cause: error });
  }
}

function requiredCredentialString(
  value: unknown,
  label: string,
  maximum: number,
  allowLineBreaks = false,
): string {
  const forbiddenControls = allowLineBreaks
    ? /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/
    : /[\x00-\x1F\x7F]/;
  if (typeof value !== "string" || !value.trim() || value.length > maximum || forbiddenControls.test(value)) {
    throw new Error(`OLT SSH credential ${label} is invalid.`);
  }
  return value;
}

function requiredPrivateKey(value: unknown): string {
  const privateKey = requiredCredentialString(value, "private key", 16_384, true);
  const header = privateKey.match(/^-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----\r?\n/);
  if (!header || !privateKey.trimEnd().endsWith(`-----END ${header[1]}-----`)) {
    throw new Error("OLT SSH private key must be a valid PEM private key.");
  }
  return privateKey;
}

function parseHostKey(value: unknown): string {
  const encoded = requiredCredentialString(value, "host key", 128);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("OLT SSH host key must be base64-encoded SHA256.");
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== encoded) {
    throw new Error("OLT SSH host key must be a 32-byte SHA256 fingerprint.");
  }
  return encoded;
}

export function resolveOltSshCredentials(
  credentialRef: string,
  config: Pick<OltSshConfig, "credentialsJson" | "processEnv">,
): OltSshCredentials {
  if (!/^(env|vault):[A-Za-z0-9._:/-]{1,160}$/.test(credentialRef)) {
    throw new Error("OLT credential_ref must use an env: or vault: reference.");
  }
  const processEnv = config.processEnv ?? process.env;
  let raw: unknown;
  if (credentialRef.startsWith("env:")) {
    const variable = credentialRef.slice(4);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
      throw new Error("OLT env credential reference is invalid.");
    }
    const value = processEnv[variable];
    raw = value ? parseJsonObject(value, `OLT credential ${variable}`) : null;
  } else {
    raw = parseJsonObject(config.credentialsJson, "OLT_SSH_CREDENTIALS_JSON")[credentialRef];
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("OLT SSH credentials could not be resolved.");
  }
  const record = raw as Record<string, unknown>;
  const username = requiredCredentialString(record.username, "username", 128);
  const password =
    record.password === undefined
      ? undefined
      : requiredCredentialString(record.password, "password", 4096);
  const privateKey =
    record.privateKey === undefined
      ? undefined
      : requiredPrivateKey(record.privateKey);
  const passphrase =
    record.passphrase === undefined
      ? undefined
      : requiredCredentialString(record.passphrase, "passphrase", 1024);
  if (!password && !privateKey) {
    throw new Error("OLT SSH credentials require a password or private key.");
  }
  if (password && /sandbox|changeme|^test$/i.test(password.trim())) {
    throw new Error("OLT SSH credentials contain a placeholder secret.");
  }
  return {
    username,
    password,
    privateKey,
    passphrase,
    hostKeySha256: parseHostKey(record.hostKeySha256),
  };
}

export function validateOltManagementCidrs(managementCidrs: string[]): void {
  if (managementCidrs.length === 0) {
    throw new Error("OLT SSH management CIDRs are not configured.");
  }
  managementCidrs.forEach((cidr) => {
    try {
      const [range] = ipaddr.parseCIDR(cidr);
      if (range.kind() !== "ipv4") {
        throw new Error("IPv6 management networks are not supported.");
      }
    } catch (error) {
      throw new Error("OLT_SSH_MANAGEMENT_CIDRS contains an invalid IPv4 CIDR.", { cause: error });
    }
  });
}

export function assertOltManagementHost(host: string, managementCidrs: string[]): void {
  validateOltManagementCidrs(managementCidrs);
  let address: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    address = ipaddr.parse(host);
  } catch (error) {
    throw new Error("OLT management host must be a literal IP address.", { cause: error });
  }
  if (address.kind() !== "ipv4") {
    throw new Error("OLT SSH provisioning requires an IPv4 management address.");
  }
  const ranges = managementCidrs.map((cidr) => {
    try {
      const [range, bits] = ipaddr.parseCIDR(cidr);
      if (range.kind() !== "ipv4") throw new Error("IPv6 management networks are not supported.");
      return [range, bits] as const;
    } catch (error) {
      throw new Error("OLT_SSH_MANAGEMENT_CIDRS contains an invalid IPv4 CIDR.", { cause: error });
    }
  });
  if (ranges.length === 0) {
    throw new Error("OLT SSH management CIDRs are not configured.");
  }
  if (!ranges.some(([range, bits]) => address.match(range, bits))) {
    throw new Error("OLT management host is outside the approved SSH networks.");
  }
}

export function verifyOltHostKey(key: Buffer, expectedBase64: string): boolean {
  const actual = createHash("sha256").update(key).digest();
  const expected = Buffer.from(expectedBase64, "base64");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function redactTranscript(transcript: string, credentials: OltSshCredentials): string {
  let redacted = transcript;
  for (const secret of [credentials.password, credentials.passphrase, credentials.privateKey]) {
    if (secret) redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted.slice(0, 65_536);
}

export class Ssh2OltTransport implements OltSshTransport {
  private readonly connectTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(private readonly config: OltSshConfig) {
    this.connectTimeoutMs = config.connectTimeoutMs ?? 10_000;
    this.commandTimeoutMs = config.commandTimeoutMs ?? 15_000;
    this.maxOutputBytes = config.maxOutputBytes ?? 65_536;
    if (
      !Number.isInteger(this.connectTimeoutMs) ||
      this.connectTimeoutMs < 100 ||
      this.connectTimeoutMs > 30_000 ||
      !Number.isInteger(this.commandTimeoutMs) ||
      this.commandTimeoutMs < 100 ||
      this.commandTimeoutMs > 60_000 ||
      !Number.isInteger(this.maxOutputBytes) ||
      this.maxOutputBytes < 1024 ||
      this.maxOutputBytes > 262_144
    ) {
      throw new Error("OLT SSH timeout or output limits are invalid.");
    }
  }

  async execute(execution: OltSshExecution): Promise<OltSshResult> {
    assertOltManagementHost(execution.host, this.config.managementCidrs);
    if (!Number.isInteger(execution.port) || execution.port < 1 || execution.port > 65_535) {
      throw new Error("OLT SSH port is invalid.");
    }
    if (execution.commands.length === 0 || execution.commands.length > 50) {
      throw new Error("OLT SSH command batch size is invalid.");
    }
    execution.commands.forEach(assertSafeOltCommand);
    const credentials = resolveOltSshCredentials(execution.credentialRef, this.config);
    const client = new Client();
    const transcript: string[] = [];
    let outputBytes = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          client.end();
          reject(new Error("OLT SSH connection timed out."));
        }, this.connectTimeoutMs);
        client
          .once("error", (error) => {
            clearTimeout(timeout);
            reject(error);
          })
          .once("ready", () => {
            clearTimeout(timeout);
            resolve();
          })
          .connect({
            host: execution.host,
            port: execution.port,
            username: credentials.username,
            password: credentials.password,
            privateKey: credentials.privateKey ? Buffer.from(credentials.privateKey) : undefined,
            passphrase: credentials.passphrase,
            readyTimeout: this.connectTimeoutMs,
            keepaliveInterval: 10_000,
            hostVerifier: (key: Buffer) => verifyOltHostKey(key, credentials.hostKeySha256),
          });
      });

      for (const command of execution.commands) {
        const output = await this.runCommand(client, command, this.maxOutputBytes);
        outputBytes += Buffer.byteLength(output);
        if (outputBytes > this.maxOutputBytes) {
          throw new Error("OLT SSH output exceeded the configured limit.");
        }
        transcript.push(`> ${command}\n${output}`.trim());
      }
      return { transcript: redactTranscript(transcript.join("\n"), credentials) };
    } finally {
      client.end();
    }
  }

  private runCommand(client: Client, command: string, maximumOutputBytes: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let output = "";
      let outputBytes = 0;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve(output);
      };
      const append = (data: Buffer) => {
        outputBytes += data.length;
        if (outputBytes > maximumOutputBytes) {
          stream?.destroy();
          finish(new Error("OLT SSH output exceeded the configured limit."));
          return;
        }
        output += data.toString();
      };
      const timeout = setTimeout(() => {
        stream?.destroy();
        finish(new Error(`OLT SSH command timed out: ${command}`));
      }, this.commandTimeoutMs);
      let stream: ClientChannel | undefined;
      client.exec(command, (error, channel) => {
        if (error) {
          finish(error);
          return;
        }
        stream = channel;
        channel.on("data", append);
        channel.stderr.on("data", append);
        channel.once("error", (cause: Error) => finish(cause));
        channel.once("close", (code: number | null) => {
          if (code !== 0) {
            finish(new Error(`OLT SSH command exited with status ${code ?? "unknown"}.`));
            return;
          }
          if (/(^|\n)\s*(error\b|failed\b|failure\b|invalid\b|unknown command\b|unrecognized\b|% bad)/i.test(output)) {
            finish(new Error("OLT rejected the provisioning command."));
            return;
          }
          finish();
        });
      });
    });
  }
}
