import * as http from "node:http";
import * as https from "node:https";
import { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import type { MonitoringHealth, ZabbixEvent, ZabbixHost, ZabbixProblem } from "./zabbix.types.js";

export class ZabbixClientError extends Error {
  constructor(
    message: string,
    readonly code = "zabbix_client_error",
  ) {
    super(message);
    this.name = "ZabbixClientError";
  }
}

export function assertZabbixTransport(
  target: URL,
  verifyTls: boolean,
  nodeEnv: string = env.NODE_ENV,
): void {
  if (nodeEnv === "production" && (target.protocol !== "https:" || !verifyTls)) {
    throw new ZabbixClientError(
      "Production Zabbix connections require HTTPS with certificate verification enabled.",
      "zabbix_insecure_transport",
    );
  }
}

export class ZabbixClient {
  private static readonly requestTimeoutMs = 10_000;
  private authToken?: string;

  constructor(
    private readonly baseUrl: string = env.ZABBIX_URL,
    private readonly apiToken: string = env.ZABBIX_API_TOKEN,
    private readonly username: string = env.ZABBIX_API_USERNAME,
    private readonly password: string = env.ZABBIX_API_PASSWORD,
    private readonly verifyTls: boolean = env.ZABBIX_VERIFY_TLS,
  ) {}

  private async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (!this.baseUrl) {
      throw new ZabbixClientError(
        "Zabbix monitoring is not configured.",
        "monitoring_zabbix_not_configured",
      );
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }

    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
      params,
      id: randomUUID(),
    };

    if (this.authToken) {
      payload.auth = this.authToken;
    }

    const responseText = await new Promise<{ statusCode: number; body: string }>(
      (resolve, reject) => {
        let target: URL;
        try {
          target = new URL(this.baseUrl);
        } catch {
          reject(
            new ZabbixClientError(
              "Monitoring backend is unavailable.",
              "monitoring_zabbix_unavailable",
            ),
          );
          return;
        }

        try {
          assertZabbixTransport(target, this.verifyTls);
        } catch (error) {
          reject(error);
          return;
        }

        const transport =
          target.protocol === "https:" ? https : target.protocol === "http:" ? http : null;
        if (!transport) {
          reject(
            new ZabbixClientError(
              "Monitoring backend is unavailable.",
              "monitoring_zabbix_unavailable",
            ),
          );
          return;
        }

        const requestOptions: https.RequestOptions = {
          method: "POST",
          headers,
          ...(target.protocol === "https:"
            ? { agent: new https.Agent({ rejectUnauthorized: this.verifyTls }) }
            : {}),
        };
        const request = transport.request(target, requestOptions, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            body += chunk;
          });
          response.on("end", () => {
            resolve({ statusCode: response.statusCode ?? 0, body });
          });
        });

        request.setTimeout(ZabbixClient.requestTimeoutMs, () => {
          request.destroy(new Error("Zabbix request timed out."));
        });
        request.on("error", () => {
          reject(
            new ZabbixClientError(
              "Monitoring backend is unavailable.",
              "monitoring_zabbix_unavailable",
            ),
          );
        });
        request.end(JSON.stringify(payload));
      },
    );

    if (responseText.statusCode < 200 || responseText.statusCode >= 300) {
      throw new ZabbixClientError(
        "Monitoring backend is unavailable.",
        "monitoring_zabbix_unavailable",
      );
    }

    let data: { result?: T; error?: { message?: string } };
    try {
      data = JSON.parse(responseText.body) as { result?: T; error?: { message?: string } };
    } catch {
      throw new ZabbixClientError(
        "Monitoring backend is unavailable.",
        "monitoring_zabbix_invalid_response",
      );
    }
    if (data.error) {
      const message = data.error.message ?? "Zabbix rejected the request.";
      if (message.toLowerCase().includes("login") || message.toLowerCase().includes("auth")) {
        throw new ZabbixClientError(
          "Zabbix authentication failed.",
          "monitoring_zabbix_auth_failed",
        );
      }
      throw new ZabbixClientError(
        "Monitoring backend is unavailable.",
        "monitoring_zabbix_request_failed",
      );
    }

    return (data.result ?? ([] as unknown as T)) as T;
  }

  async authenticate(): Promise<void> {
    if (this.apiToken || !this.username || !this.password) {
      return;
    }
    const result = await this.request<string>("user.login", {
      user: this.username,
      password: this.password,
    });
    if (typeof result !== "string" || !result) {
      throw new ZabbixClientError("Zabbix authentication failed.", "monitoring_zabbix_auth_failed");
    }
    this.authToken = result;
  }

  async health(): Promise<MonitoringHealth> {
    try {
      const version = await this.request<string>("apiinfo.version", {});
      const ok = typeof version === "string" && version.length > 0;
      return {
        ok,
        source: "live",
        configured: ok,
        message: ok
          ? "Zabbix is reachable and authenticated."
          : "Monitoring backend is unavailable.",
      };
    } catch (error) {
      if (error instanceof ZabbixClientError) {
        return {
          ok: false,
          source: "live",
          configured: Boolean(this.baseUrl),
          message: error.message,
        };
      }
      return {
        ok: false,
        source: "live",
        configured: Boolean(this.baseUrl),
        message: "Zabbix is unavailable.",
      };
    }
  }

  async listHosts(): Promise<ZabbixHost[]> {
    await this.authenticate();
    const result = await this.request<ZabbixHost[]>("host.get", {
      output: ["hostid", "host", "name", "status", "available"],
      selectInterfaces: ["ip", "dns", "port", "type"],
      sortfield: "name",
      sortorder: "ASC",
    });
    return Array.isArray(result) ? result : [];
  }

  async listProblems(): Promise<ZabbixProblem[]> {
    await this.authenticate();
    const result = await this.request<ZabbixProblem[]>("problem.get", {
      output: "extend",
      sortfield: "lastchange",
      sortorder: "DESC",
    });
    return Array.isArray(result) ? result : [];
  }

  async listEvents(): Promise<ZabbixEvent[]> {
    await this.authenticate();
    const result = await this.request<ZabbixEvent[]>("event.get", {
      output: "extend",
      sortfield: "eventid",
      sortorder: "DESC",
      limit: 100,
    });
    return Array.isArray(result) ? result : [];
  }
}
