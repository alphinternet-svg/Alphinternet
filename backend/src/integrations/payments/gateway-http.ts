import { timingSafeEqual as safeTimingSafeEqual } from "node:crypto";

import { Prisma } from "@prisma/client";

import { PaymentGatewayError } from "./payment-gateway.interface.js";

export type GatewayHttpConfig = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type GatewayRequestOptions = {
  method?: "GET" | "POST";
  json?: Record<string, unknown>;
  form?: Record<string, string>;
  headers?: Record<string, string>;
  errorCode: string;
  failureMessage: string;
};

function endpoint(config: GatewayHttpConfig, path: string): string {
  let base: URL;
  try {
    base = new URL(config.baseUrl);
  } catch {
    throw new PaymentGatewayError("Payment gateway endpoint is invalid.", 503, "gateway_config_invalid");
  }
  if (!["http:", "https:"].includes(base.protocol)) {
    throw new PaymentGatewayError("Payment gateway endpoint is invalid.", 503, "gateway_config_invalid");
  }
  return new URL(path.replace(/^\/+/, ""), `${base.toString().replace(/\/?$/, "/")}`).toString();
}

export async function gatewayRequest<T>(
  config: GatewayHttpConfig,
  path: string,
  options: GatewayRequestOptions,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 10_000);
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers,
  };
  let body: string | undefined;
  if (options.json) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  }

  try {
    const response = await (config.fetchImpl ?? fetch)(endpoint(config, path), {
      method: options.method ?? "POST",
      headers,
      body,
      signal: controller.signal,
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = text;
      }
    }
    if (!response.ok) {
      throw new PaymentGatewayError(options.failureMessage, 502, options.errorCode);
    }
    if (!payload || typeof payload !== "object") {
      throw new PaymentGatewayError(
        "Payment gateway returned an invalid response.",
        502,
        `${options.errorCode}_invalid_response`,
      );
    }
    return payload as T;
  } catch (error) {
    if (error instanceof PaymentGatewayError) throw error;
    if (controller.signal.aborted) {
      throw new PaymentGatewayError(
        "Payment gateway request timed out.",
        504,
        `${options.errorCode}_timeout`,
      );
    }
    throw new PaymentGatewayError(options.failureMessage, 502, options.errorCode);
  } finally {
    clearTimeout(timeout);
  }
}

export function asRecord(body: unknown, code = "invalid_webhook_body"): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PaymentGatewayError("Webhook body must be an object.", 400, code);
  }
  return body as Record<string, unknown>;
}

export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  const value = entry?.[1];
  if (Array.isArray(value)) return value[0];
  return value;
}

export function timingSafeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && safeTimingSafeEqual(a, b);
}

export function requiredString(
  value: unknown,
  message: string,
  code: string,
  statusCode = 400,
): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new PaymentGatewayError(message, statusCode, code);
  }
  return value.trim();
}

export function moneyString(value: unknown, code: string): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new PaymentGatewayError("Payment gateway returned an invalid amount.", 400, code);
  }
  const raw = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new PaymentGatewayError("Payment gateway returned an invalid amount.", 400, code);
  }
  const amount = new Prisma.Decimal(raw);
  if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 2) {
    throw new PaymentGatewayError("Payment gateway returned an invalid amount.", 400, code);
  }
  return amount.toFixed(2);
}

export function currencyString(value: unknown, fallback = "BDT"): string {
  const currency = typeof value === "string" && value.trim() ? value.trim().toUpperCase() : fallback;
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new PaymentGatewayError("Payment gateway returned an invalid currency.", 400, "invalid_currency");
  }
  return currency;
}
