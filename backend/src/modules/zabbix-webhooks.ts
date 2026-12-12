import { createHmac, timingSafeEqual } from "node:crypto";
import ipaddr from "ipaddr.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { ingestZabbixEvent, ZabbixWebhookError } from "./zabbix-webhook.service.js";

const router = Router();
const RATE_WINDOW_MS = 60_000;
const WEBHOOK_LIMIT = 120;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const sourceCidrs = env.ZABBIX_WEBHOOK_IP_CIDRS.map((cidr) => ipaddr.parseCIDR(cidr));

function safeEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function authenticated(request: Request): boolean {
  const authorization = request.get("authorization");
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer && safeEqual(bearer, env.ZABBIX_WEBHOOK_SECRET)) return true;
  const signature = request.get("x-zabbix-signature")?.trim();
  if (!signature || !request.rawBody) return false;
  const supplied = signature.replace(/^sha256=/i, "");
  if (!/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expected = createHmac("sha256", env.ZABBIX_WEBHOOK_SECRET)
    .update(request.rawBody)
    .digest("hex");
  return safeEqual(supplied.toLowerCase(), expected);
}

function sourceAllowed(request: Request): boolean {
  if (sourceCidrs.length === 0) return env.NODE_ENV !== "production";
  if (!request.ip) return false;
  try {
    const address = ipaddr.process(request.ip);
    return sourceCidrs.some(
      ([network, prefix]) => address.kind() === network.kind() && address.match(network, prefix),
    );
  } catch {
    return false;
  }
}

function rateAllowed(request: Request, response: Response): boolean {
  const now = Date.now();
  const key = `zabbix:${request.ip ?? "unknown"}`;
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 10_000) {
    for (const [entryKey, entry] of rateBuckets) {
      if (entry.resetAt <= now) rateBuckets.delete(entryKey);
    }
  }
  if (bucket.count <= WEBHOOK_LIMIT) return true;
  response.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
  return false;
}

router.post("/", (request: Request, response: Response, next: NextFunction) => {
  if (!sourceAllowed(request)) {
    response.status(403).json({
      error: "zabbix_webhook_source_denied",
      message: "The Zabbix webhook source is not allowed.",
    });
    return;
  }
  if (!rateAllowed(request, response)) {
    response.status(429).json({
      error: "zabbix_webhook_rate_limited",
      message: "Too many Zabbix webhook requests.",
    });
    return;
  }
  if (!authenticated(request)) {
    response.status(401).json({
      error: "zabbix_webhook_unauthorized",
      message: "A valid bearer token or HMAC signature is required.",
    });
    return;
  }
  next();
});

router.post("/", async (request: Request, response: Response) => {
  try {
    const result = await ingestZabbixEvent(request.body);
    response.status(200).json({ status: "accepted", ...result });
  } catch (error) {
    if (error instanceof ZabbixWebhookError) {
      response.status(error.statusCode).json({ error: error.code, message: error.message });
      return;
    }
    if (error instanceof z.ZodError) {
      response.status(400).json({ error: "invalid_payload", issues: error.issues });
      return;
    }
    console.error("Zabbix webhook ingestion failed.", error);
    response.status(500).json({
      error: "zabbix_webhook_failed",
      message: "The Zabbix event could not be processed.",
    });
  }
});

export { router as zabbixWebhookRouter };
