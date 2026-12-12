import { AuditAction } from "@prisma/client";
import ipaddr from "ipaddr.js";
import type { NextFunction, Request, Response } from "express";

import { env } from "../config/env.js";
import { securityAudit } from "../modules/auth-session.js";

type Cidr = ReturnType<typeof ipaddr.parseCIDR>;

function parseCidrs(cidrs: string[], setting: string): Cidr[] {
  return cidrs.map((cidr) => {
    try {
      return ipaddr.parseCIDR(cidr);
    } catch {
      throw new Error(`${setting} contains an invalid CIDR: ${cidr}`);
    }
  });
}

const trustedNetworks = parseCidrs(env.TRUSTED_NETWORKS, "TRUSTED_NETWORKS");
const vpnNetworks = parseCidrs(env.VPN_NETWORKS, "VPN_NETWORKS");
const trustedProxies = parseCidrs(env.TRUSTED_PROXY_CIDRS, "TRUSTED_PROXY_CIDRS");

function matches(address: string, cidrs: Cidr[]): boolean {
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.process(address);
  } catch {
    return false;
  }
  return cidrs.some(([network, prefix]) => {
    return parsed.kind() === network.kind() && parsed.match(network, prefix);
  });
}

export function isTrustedProxy(address: string): boolean {
  return matches(address, trustedProxies);
}

export function networkAccess(request: Request, response: Response, next: NextFunction): void {
  const address = request.ip;
  if (
    !env.NETWORK_ACCESS_ENABLED ||
    (address && matches(address, [...trustedNetworks, ...vpnNetworks]))
  ) {
    next();
    return;
  }
  void securityAudit(request, {
    action: AuditAction.OTHER,
    entityType: "NETWORK_ACCESS_DENIED",
    reason: "Request source is outside configured trusted and VPN networks.",
  })
    .then(() => {
      response.status(403).json({
        error: "network_access_denied",
        message: "Access is not allowed from this network.",
      });
    })
    .catch(next);
}

export function requestIsAllowedOrigin(request: Request): boolean {
  const origin = request.get("origin");
  return !origin || env.AUTH_ALLOWED_ORIGINS.includes(origin);
}
