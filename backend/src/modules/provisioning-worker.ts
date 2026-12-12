import { randomUUID } from "node:crypto";
import { AuditAction, Prisma } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { CODE_COA_ACK, CODE_COA_NAK } from "../integrations/mikrotik/mikrotik.client.js";
import type { NasCommandResult } from "../integrations/mikrotik/mikrotik.types.js";
import { getOltDriver } from "../integrations/olt/index.js";
import { getRadiusService } from "./radius.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";
import type { RadiusService } from "./radius.service.js";

const LEASE_MS = 5 * 60 * 1000;
const INITIAL_RETRY_DELAY_MS = 30 * 1000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

export type ProvisioningTask = {
  id: string;
  business_id: string;
  customer_id: string;
  customer_service_id: string | null;
  action: string;
  payload: Prisma.JsonValue | null;
  retry_count: number;
  max_retries: number;
};

export class ProvisioningTaskBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProvisioningTaskBlockedError";
  }
}

export type ProvisioningBatchResult = {
  completed: string[];
  retried: string[];
  failed: string[];
  blocked: string[];
  skipped: string[];
};

export type ProvisioningRadiusClient = Pick<RadiusService, "sendDisconnect"> & {
  sendCoa?: (input: {
    nasDeviceId: string;
    sessionId?: string;
    username?: string;
    framedIp?: string;
    rateLimit?: string;
  }) => Promise<NasCommandResult>;
};

function payloadString(payload: Prisma.JsonValue | null, key: string): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function payloadNumber(payload: Prisma.JsonValue | null, key: string): number | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseSpeed(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  if (typeof val === "string") {
    const match = val.match(/(\d+)/);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

export function resolveRateLimit(
  payload: Prisma.JsonValue | null,
  servicePackageName?: string | null,
  speedHint?: string | null,
): string {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rawRate = payload["rateLimit"] ?? payload["rate_limit"];
    if (typeof rawRate === "string" && rawRate.trim()) {
      return rawRate.trim();
    }
    const dl = parseSpeed(
      payload["download_mbps"] ?? payload["downloadSpeed"] ?? payload["download"],
    );
    const ul =
      parseSpeed(payload["upload_mbps"] ?? payload["uploadSpeed"] ?? payload["upload"]) ?? dl;
    if (dl) {
      const burstDl = parseSpeed(payload["burst_download_mbps"] ?? payload["burstDownload"]);
      const burstUl = parseSpeed(payload["burst_upload_mbps"] ?? payload["burstUpload"]) ?? burstDl;
      const thDl = parseSpeed(payload["burst_threshold_download_mbps"]);
      const thUl = parseSpeed(payload["burst_threshold_upload_mbps"]) ?? thDl;
      const burstTime = payload["burst_time_seconds"] ?? payload["burstTime"] ?? 10;
      const priority = payload["priority"] ?? 8;
      if (burstDl && thDl) {
        return `${ul}M/${dl}M ${burstUl}M/${burstDl}M ${thUl}M/${thDl}M ${burstTime}/${burstTime} ${priority}`;
      }
      return `${ul}M/${dl}M`;
    }
    const speedField = payload["speed"];
    if (typeof speedField === "string") {
      const fromSpeed = parseSpeed(speedField);
      if (fromSpeed) return `${fromSpeed}M/${fromSpeed}M`;
    }
  }
  const fromHint = parseSpeed(speedHint);
  if (fromHint) return `${fromHint}M/${fromHint}M`;
  if (servicePackageName) {
    const match = servicePackageName.match(/(\d+)\s*(?:Mbps|M|G)?/i);
    if (match) {
      const spd = match[1];
      return `${spd}M/${spd}M`;
    }
  }
  return "20M/20M";
}

async function executeChangePackage(
  task: ProvisioningTask,
  radiusService?: ProvisioningRadiusClient,
): Promise<string> {
  const service = task.customer_service_id
    ? await prisma.customerService.findUnique({
        where: { id: task.customer_service_id },
        select: { id: true, package_name: true, status: true },
      })
    : null;

  const packageName =
    payloadString(task.payload, "newPackage") ??
    payloadString(task.payload, "packageName") ??
    service?.package_name ??
    null;
  const speedHint = payloadString(task.payload, "speed");
  const rateLimit = resolveRateLimit(task.payload, packageName, speedHint);
  const profileIdHint =
    payloadString(task.payload, "profileId") ?? payloadString(task.payload, "radiusProfileId");

  const entitlementFilter = task.customer_service_id
    ? { customer_service_id: task.customer_service_id }
    : {};
  const entitlements = await prisma.radiusEntitlement.findMany({
    where: { customer_id: task.customer_id, ...entitlementFilter },
    select: {
      id: true,
      radius_user_id: true,
      radius_profile_id: true,
      radius_profile: {
        select: { id: true, vendor_attributes: true, bandwidth_profile: true },
      },
      radius_user: { select: { id: true, username: true, radius_profile_id: true } },
    },
  });

  if (entitlements.length === 0) {
    throw new ProvisioningTaskBlockedError(
      "A RADIUS entitlement is required before a package change can complete.",
    );
  }

  const userIds = [
    ...new Set(
      entitlements.flatMap((entry) => (entry.radius_user_id ? [entry.radius_user_id] : [])),
    ),
  ];
  if (userIds.length === 0) {
    throw new ProvisioningTaskBlockedError(
      "A RADIUS user is required before a package change can update subscriber attributes.",
    );
  }

  const updatedProfileIds = new Set<string>();
  for (const entitlement of entitlements) {
    const userId = entitlement.radius_user_id;
    if (!userId) continue;
    const sourceProfileId =
      profileIdHint ?? entitlement.radius_profile_id ?? entitlement.radius_user?.radius_profile_id;
    if (!sourceProfileId) {
      throw new ProvisioningTaskBlockedError(
        "Assign a RADIUS profile before a package change can update subscriber attributes.",
      );
    }
    const sourceProfile = await prisma.radiusProfile.findUnique({
      where: { id: sourceProfileId },
      select: {
        service_class: true,
        session_timeout: true,
        ip_pool: true,
        vendor_attributes: true,
        status: true,
      },
    });
    if (!sourceProfile) {
      throw new ProvisioningTaskBlockedError(
        "The source RADIUS profile no longer exists for this subscriber.",
      );
    }
    const vendorAttributes =
      sourceProfile.vendor_attributes &&
      typeof sourceProfile.vendor_attributes === "object" &&
      !Array.isArray(sourceProfile.vendor_attributes)
        ? { ...(sourceProfile.vendor_attributes as Record<string, unknown>) }
        : {};
    vendorAttributes["Mikrotik-Rate-Limit"] = rateLimit;
    const cloneBusinessId = `PKG-${task.id}-${userId}`;
    const clone = await prisma.radiusProfile.upsert({
      where: { business_id: cloneBusinessId },
      create: {
        business_id: cloneBusinessId,
        name: cloneBusinessId,
        service_class: sourceProfile.service_class,
        bandwidth_profile: rateLimit,
        session_timeout: sourceProfile.session_timeout,
        ip_pool: sourceProfile.ip_pool,
        vendor_attributes: vendorAttributes as Prisma.InputJsonValue,
        status: sourceProfile.status,
      },
      update: {
        service_class: sourceProfile.service_class,
        bandwidth_profile: rateLimit,
        session_timeout: sourceProfile.session_timeout,
        ip_pool: sourceProfile.ip_pool,
        vendor_attributes: vendorAttributes as Prisma.InputJsonValue,
        status: sourceProfile.status,
      },
      select: { id: true },
    });
    await prisma.radiusUser.update({
      where: { id: userId },
      data: { radius_profile_id: clone.id },
    });
    await prisma.radiusEntitlement.update({
      where: { id: entitlement.id },
      data: { radius_profile_id: clone.id },
    });
    updatedProfileIds.add(clone.id);
  }
  await radiusAaaCache.refreshForCustomer(task.customer_id).catch(() => undefined);
  const sessions = await prisma.radiusAccountSession.findMany({
    where: {
      state: "STARTED",
      radius_user_id: { in: userIds },
    },
    select: {
      session_id: true,
      framed_ip: true,
      nas_device_id: true,
      radius_user: { select: { username: true } },
      nas_device: { select: { id: true, host: true, identifier: true, vendor: true } },
    },
  });

  const auditMeta: Record<string, unknown> = {
    rateLimit,
    packageName,
    profilesUpdated: [...updatedProfileIds],
    activeSessions: sessions.length,
    outcome: null as string | null,
    coaResults: [] as Array<Record<string, unknown>>,
  };

  if (sessions.length === 0) {
    auditMeta.outcome = "ACK_PENDING_RECONNECT";
    await prisma.auditLog.create({
      data: {
        action: AuditAction.STATUS_CHANGE,
        module: "provisioning",
        entity_type: "CHANGE_PACKAGE",
        entity_id: task.id,
        new_value: auditMeta as Prisma.InputJsonValue,
        reason: "Package rate updated in RADIUS; no active session — awaiting reconnect.",
      },
    });
    return `Updated Mikrotik-Rate-Limit to ${rateLimit}; ACK_PENDING_RECONNECT (no active NAS session).`;
  }

  let anyLiveAck = false;
  let anyNak = false;

  for (const session of sessions) {
    const username = session.radius_user.username;
    let result: NasCommandResult;

    if (!radiusService?.sendCoa || !session.nas_device_id) {
      throw new ProvisioningTaskBlockedError(
        "A device-bound RADIUS CoA dispatcher and NAS association are required.",
      );
    }
    result = await radiusService.sendCoa({
      nasDeviceId: session.nas_device_id,
      sessionId: session.session_id,
      username,
      framedIp: session.framed_ip ?? undefined,
      rateLimit,
    });

    (auditMeta.coaResults as Array<Record<string, unknown>>).push({
      sessionId: session.session_id,
      delivered: result.delivered,
      simulated: result.simulated,
      code: result.code ?? null,
      message: result.message,
      source: result.source,
    });

    if (result.code === CODE_COA_ACK && result.delivered) {
      if (!result.simulated) anyLiveAck = true;
      continue;
    }

    anyNak = result.code === CODE_COA_NAK || !result.delivered;

    // CoA-NAK / failure: fall back to Packet of Disconnect so the next login picks up the new rate.
    if (!radiusService?.sendDisconnect || !session.nas_device_id) {
      throw new ProvisioningTaskBlockedError(
        "A device-bound RADIUS disconnect dispatcher and NAS association are required.",
      );
    }
    const pod = await radiusService.sendDisconnect({
      nasDeviceId: session.nas_device_id,
      sessionId: session.session_id,
      username,
      framedIp: session.framed_ip ?? undefined,
    });
    (auditMeta.coaResults as Array<Record<string, unknown>>).push({
      sessionId: session.session_id,
      fallback: "disconnect",
      delivered: pod.delivered,
      simulated: pod.simulated,
      code: pod.code ?? null,
      message: pod.message,
      source: pod.source,
    });
    if (pod.delivered && !pod.simulated) {
      anyLiveAck = true;
      continue;
    }
  }

  if (anyLiveAck && !anyNak) {
    auditMeta.outcome = "COA_ACK";
    await prisma.auditLog.create({
      data: {
        action: AuditAction.STATUS_CHANGE,
        module: "provisioning",
        entity_type: "CHANGE_PACKAGE",
        entity_id: task.id,
        new_value: auditMeta as Prisma.InputJsonValue,
        reason: "Package rate updated and NAS acknowledged CoA.",
      },
    });
    return `Updated Mikrotik-Rate-Limit to ${rateLimit}; NAS acknowledged CoA for ${sessions.length} session(s).`;
  }

  // Dry-run / simulated CoA counts as success for local/CI; live NAK without PoD ACK waits for reconnect.
  if (
    env.NODE_ENV !== "production" &&
    (env.HARDWARE_PROVISIONING_MODE === "dry-run" || env.RADIUS_COA_DATA_SOURCE === "mock")
  ) {
    auditMeta.outcome = "COA_SIMULATED";
    await prisma.auditLog.create({
      data: {
        action: AuditAction.STATUS_CHANGE,
        module: "provisioning",
        entity_type: "CHANGE_PACKAGE",
        entity_id: task.id,
        new_value: auditMeta as Prisma.InputJsonValue,
        reason: "Package rate updated; CoA simulated under dry-run/mock hardware mode.",
      },
    });
    return `[SIMULATED] Updated Mikrotik-Rate-Limit to ${rateLimit}; CoA simulated (dry-run) for ${sessions.length} session(s).`;
  }

  auditMeta.outcome = "ACK_PENDING_RECONNECT";
  await prisma.auditLog.create({
    data: {
      action: AuditAction.STATUS_CHANGE,
      module: "provisioning",
      entity_type: "CHANGE_PACKAGE",
      entity_id: task.id,
      new_value: auditMeta as Prisma.InputJsonValue,
      reason: "Package rate updated; CoA/PoD not confirmed — awaiting reconnect.",
    },
  });
  return `Updated Mikrotik-Rate-Limit to ${rateLimit}; ACK_PENDING_RECONNECT after CoA/PoD fallback.`;
}

async function executeOnuHardwareTask(task: ProvisioningTask): Promise<string> {
  const onuId = payloadString(task.payload, "onuId");
  if (!onuId) {
    throw new ProvisioningTaskBlockedError("ONU hardware tasks require an onuId in the payload.");
  }

  const onu = await prisma.onuDevice.findUnique({
    where: { id: onuId },
    include: { olt: true, pon_port: true },
  });
  if (!onu) {
    throw new ProvisioningTaskBlockedError(`ONU ${onuId} was not found.`);
  }
  if (!onu.olt) {
    throw new ProvisioningTaskBlockedError(`ONU ${onu.serial_number} is not assigned to an OLT.`);
  }
  const isProvision = task.action === "PROVISION_ONU";
  const targetPonBoard = payloadNumber(task.payload, "ponBoard");
  const targetOnuIndex = payloadNumber(task.payload, "onuIndex");
  const deprovisionTarget = isProvision ? null : assertOnuDeprovisionTarget(task.payload, onu);
  if (onu.olt.status !== "ACTIVE") {
    throw new ProvisioningTaskBlockedError(
      `ONU ${onu.serial_number} is assigned to an inactive OLT.`,
    );
  }

  const ponPortIndex =
    (deprovisionTarget ? deprovisionTarget.ponPortIndex : undefined) ??
    onu.pon_port?.port_index ??
    payloadNumber(task.payload, "ponPortIndex") ??
    payloadNumber(task.payload, "ponPort") ??
    0;
  if (!ponPortIndex || ponPortIndex < 1) {
    throw new ProvisioningTaskBlockedError(
      `ONU ${onu.serial_number} is missing a valid PON port index for OLT provisioning.`,
    );
  }

  const driver = getOltDriver(onu.olt.vendor, onu.olt.driver_mode);
  const oltContext = {
    id: onu.olt.id,
    businessId: onu.olt.business_id,
    name: onu.olt.name,
    vendor: onu.olt.vendor || "GENERIC",
    ipAddress: onu.olt.ip_address,
    managementIp: onu.olt.management_ip,
    sshPort: onu.olt.ssh_port,
    snmpCommunity: onu.olt.snmp_community,
    credentialRef: onu.olt.credential_ref,
    driverMode: onu.olt.driver_mode,
  };
  const onuContext = {
    id: onu.id,
    serialNumber: deprovisionTarget?.serialNumber ?? onu.serial_number,
    macAddress: onu.mac_address,
    model: onu.model,
    ponBoard: deprovisionTarget?.ponBoard ?? onu.pon_board ?? targetPonBoard ?? 1,
    ponPortIndex,
    onuIndex: deprovisionTarget?.onuIndex ?? onu.onu_index ?? targetOnuIndex ?? 1,
    lineProfile: onu.line_profile ?? payloadString(task.payload, "lineProfile") ?? "DEFAULT-LINE",
    serviceProfile:
      onu.service_profile ?? payloadString(task.payload, "serviceProfile") ?? "DEFAULT-SRV",
    vlanId: onu.vlan_id ?? payloadNumber(task.payload, "vlanId") ?? 100,
  };

  const result = isProvision
    ? await driver.authorizeAndProvisionOnu({
        olt: oltContext,
        onu: onuContext,
        customerId: onu.customer_id,
        serviceId: onu.customer_service_id,
      })
    : await driver.deprovisionOnu({ olt: oltContext, onu: onuContext });

  const nextState = result.success ? (isProvision ? "PROVISIONED" : "DEPROVISIONED") : "FAILED";

  await prisma.onuDevice.update({
    where: { id: onu.id },
    data: {
      provisioning_state: nextState,
      ...(isProvision
        ? {
            onu_index: result.onuIndex,
            ...(result.success ? { status: "PROVISIONED" } : {}),
          }
        : {}),
      updatedAt: new Date(),
    },
  });

  if (!result.success) {
    throw new Error(
      `OLT ${onu.olt.name} rejected ${task.action} for ONU ${onu.serial_number}: ${result.message}`,
    );
  }

  return `${result.simulated ? "[SIMULATED] " : ""}${result.message} | transcript=${result.rawTranscript.slice(0, 500)}`;
}

async function applyOnuAdministrativeState(
  customerServiceId: string | null,
  state: "deactivate" | "reactivate",
): Promise<string> {
  if (!customerServiceId) return "";
  const onus = await prisma.onuDevice.findMany({
    where: { customer_service_id: customerServiceId, olt_id: { not: null } },
    include: { olt: true, pon_port: true },
  });
  let simulated = false;
  for (const onu of onus) {
    if (!onu.olt || onu.olt.status !== "ACTIVE") {
      throw new ProvisioningTaskBlockedError(`ONU ${onu.serial_number} has no active OLT.`);
    }
    const ponPortIndex = onu.pon_port?.port_index ?? 0;
    if (!ponPortIndex || ponPortIndex < 1) {
      throw new ProvisioningTaskBlockedError(
        `ONU ${onu.serial_number} is missing a valid PON port index for OLT provisioning.`,
      );
    }
    const driver = getOltDriver(onu.olt.vendor, onu.olt.driver_mode);
    const command = {
      olt: {
        id: onu.olt.id,
        businessId: onu.olt.business_id,
        name: onu.olt.name,
        vendor: onu.olt.vendor || "GENERIC",
        ipAddress: onu.olt.ip_address,
        managementIp: onu.olt.management_ip,
        sshPort: onu.olt.ssh_port,
        credentialRef: onu.olt.credential_ref,
        driverMode: onu.olt.driver_mode,
      },
      onu: {
        id: onu.id,
        serialNumber: onu.serial_number,
        model: onu.model,
        ponBoard: onu.pon_board ?? 1,
        ponPortIndex,
        onuIndex: onu.onu_index ?? 1,
        lineProfile: onu.line_profile ?? "DEFAULT-LINE",
        serviceProfile: onu.service_profile ?? "DEFAULT-SRV",
        vlanId: onu.vlan_id ?? 100,
      },
    };
    const result =
      state === "deactivate"
        ? await driver.deactivateOnu(command)
        : await driver.reactivateOnu(command);
    if (!result.success) {
      throw new ProvisioningTaskBlockedError(result.message);
    }
    simulated = simulated || result.simulated;
    await prisma.onuDevice.update({
      where: { id: onu.id },
      data: { status: state === "deactivate" ? "SUSPENDED" : "PROVISIONED" },
    });
  }
  const result = onus.length > 0 ? ` OLT ${state} applied to ${onus.length} ONU(s).` : "";
  return simulated ? `[SIMULATED]${result}` : result;
}

export async function executeProvisioningTask(
  task: ProvisioningTask,
  radiusService?: ProvisioningRadiusClient,
): Promise<string> {
  if (task.action === "ACTIVATE") {
    const subscriptionId = payloadString(task.payload, "subscriptionId");
    const [service, entitlements] = await Promise.all([
      task.customer_service_id
        ? prisma.customerService.findUnique({
            where: { id: task.customer_service_id },
            select: { status: true },
          })
        : Promise.resolve(null),
      prisma.radiusEntitlement.findMany({
        where: {
          customer_id: task.customer_id,
          ...(subscriptionId
            ? { subscription_id: subscriptionId }
            : task.customer_service_id
              ? { customer_service_id: task.customer_service_id }
              : {}),
        },
        select: {
          state: true,
          radius_user_id: true,
          radius_profile_id: true,
          radius_profile: { select: { status: true } },
        },
      }),
    ]);
    if (service?.status !== "ACTIVE") {
      throw new ProvisioningTaskBlockedError(
        "The customer service is not active; configure the service before activation.",
      );
    }
    if (entitlements.length === 0 || entitlements.some((entry) => entry.state !== "ACTIVE")) {
      throw new ProvisioningTaskBlockedError(
        "An active RADIUS entitlement is required before activation can complete.",
      );
    }
    const userIds = [...new Set(entitlements.flatMap((entry) => entry.radius_user_id ?? []))];
    const users = await prisma.radiusUser.findMany({
      where: { id: { in: userIds }, deletedAt: null },
      select: {
        status: true,
        password_hash: true,
        radius_profile_id: true,
        radius_profile: { select: { status: true } },
      },
    });
    if (
      users.length !== userIds.length ||
      userIds.length === 0 ||
      users.some(
        (user) =>
          user.status !== "ACTIVE" ||
          !user.password_hash ||
          !user.radius_profile_id ||
          user.radius_profile?.status !== "ACTIVE",
      ) ||
      entitlements.some(
        (entry) => !entry.radius_profile_id || entry.radius_profile?.status !== "ACTIVE",
      )
    ) {
      throw new ProvisioningTaskBlockedError(
        "Assign an active RADIUS user and profile before activation can complete.",
      );
    }
    return "RADIUS user, profile, and entitlement are active; NAS authentication is ready.";
  }

  if (task.action === "CHANGE_PACKAGE") {
    return executeChangePackage(task, radiusService);
  }

  if (task.action === "PROVISION_ONU" || task.action === "DEPROVISION_ONU") {
    return executeOnuHardwareTask(task);
  }

  const serviceFilter = task.customer_service_id
    ? { customer_service_id: task.customer_service_id }
    : {};
  const subscriptionId = payloadString(task.payload, "subscriptionId");
  const entitlementFilter = subscriptionId ? { subscription_id: subscriptionId } : serviceFilter;

  if (task.action === "REACTIVATE" || task.action === "REACTIVATE_PPPOE_USER") {
    const [service, entitlements] = await Promise.all([
      task.customer_service_id
        ? prisma.customerService.findUnique({
            where: { id: task.customer_service_id },
            select: { status: true },
          })
        : Promise.resolve(null),
      prisma.radiusEntitlement.findMany({
        where: { customer_id: task.customer_id, ...entitlementFilter },
        select: { state: true, radius_user_id: true },
      }),
    ]);
    if (service && service.status !== "ACTIVE") {
      throw new ProvisioningTaskBlockedError(
        "The customer service is not active; reconcile billing state before reactivation.",
      );
    }
    if (entitlements.length === 0) {
      throw new ProvisioningTaskBlockedError(
        "An active RADIUS entitlement is required before reactivation can complete.",
      );
    }
    const userIds = [...new Set(entitlements.flatMap((entry) => entry.radius_user_id ?? []))];
    const users = await prisma.radiusUser.findMany({
      where: { id: { in: userIds }, deletedAt: null },
      select: { id: true, status: true },
    });
    if (
      userIds.length === 0 ||
      entitlements.some((entry) => entry.state !== "ACTIVE") ||
      users.length !== userIds.length ||
      users.some((user) => user.status !== "ACTIVE")
    ) {
      throw new ProvisioningTaskBlockedError(
        "An active RADIUS user is required before reactivation can complete.",
      );
    }
    const oltResult = await applyOnuAdministrativeState(task.customer_service_id, "reactivate");
    return `RADIUS user and entitlement are active; NAS reconnection will occur on the next authentication.${oltResult}`;
  }

  if (task.action !== "SUSPEND" && task.action !== "SUSPEND_PPPOE_USER") {
    throw new ProvisioningTaskBlockedError(`Unsupported provisioning action: ${task.action}.`);
  }

  const entitlements = await prisma.radiusEntitlement.findMany({
    where: {
      customer_id: task.customer_id,
      ...entitlementFilter,
    },
    select: { state: true, radius_user_id: true },
  });
  if (entitlements.length === 0 || entitlements.some((entry) => entry.state !== "SUSPENDED")) {
    throw new ProvisioningTaskBlockedError(
      "All affected RADIUS entitlements must be suspended before disconnecting sessions.",
    );
  }
  const affectedUserIds = [...new Set(entitlements.flatMap((entry) => entry.radius_user_id ?? []))];
  const oltResult = await applyOnuAdministrativeState(task.customer_service_id, "deactivate");

  const sessions = await prisma.radiusAccountSession.findMany({
    where: {
      state: "STARTED",
      radius_user_id: { in: affectedUserIds },
    },
    select: {
      session_id: true,
      framed_ip: true,
      nas_device_id: true,
      radius_user: { select: { username: true } },
    },
  });
  if (sessions.length === 0) {
    return `RADIUS entitlement is suspended and there are no active NAS sessions to disconnect.${oltResult}`;
  }

  if (!radiusService) {
    throw new Error("RADIUS service is required to disconnect active NAS sessions.");
  }

  for (const session of sessions) {
    if (!session.nas_device_id) {
      throw new Error(`Active RADIUS session ${session.session_id} has no associated NAS device.`);
    }
    const result = await radiusService.sendDisconnect({
      nasDeviceId: session.nas_device_id,
      sessionId: session.session_id,
      username: session.radius_user.username,
      framedIp: session.framed_ip ?? undefined,
    });
    if (!result.delivered || result.simulated || result.source !== "live") {
      throw new Error(
        `NAS ${result.nasIdentifier} did not confirm disconnect for session ${session.session_id}: ${result.message}`,
      );
    }
  }
  return `NAS acknowledged disconnect for ${sessions.length} active session(s).${oltResult}`;
}

function retryDelay(retryCount: number): number {
  return Math.min(INITIAL_RETRY_DELAY_MS * 2 ** Math.max(0, retryCount - 1), MAX_RETRY_DELAY_MS);
}

type ClaimedProvisioningTask = ProvisioningTask & { status: string; lease_token: string };

class ProvisioningLeaseLostError extends Error {
  constructor(taskId: string) {
    super(`Provisioning task ${taskId} lease was lost before its result could be recorded.`);
    this.name = "ProvisioningLeaseLostError";
  }
}

export function assertOnuDeprovisionTarget(
  payload: ProvisioningTask["payload"],
  onu: {
    serial_number: string;
    olt_id: string | null;
    pon_port_id: string | null;
    customer_id: string | null;
    customer_service_id: string | null;
  },
): {
  serialNumber: string;
  oltId: string;
  ponPortId: string;
  ponPortIndex: number;
  ponBoard: number;
  onuIndex: number;
} {
  const serialNumber = payloadString(payload, "serialNumber");
  const oltId = payloadString(payload, "oltId");
  const ponPortId = payloadString(payload, "ponPortId");
  const ponPortIndex = payloadNumber(payload, "ponPortIndex");
  const ponBoard = payloadNumber(payload, "ponBoard");
  const onuIndex = payloadNumber(payload, "onuIndex");
  if (
    !serialNumber ||
    !oltId ||
    !ponPortId ||
    ponPortIndex === null ||
    !Number.isInteger(ponPortIndex) ||
    ponPortIndex < 1 ||
    ponBoard === null ||
    !Number.isInteger(ponBoard) ||
    ponBoard < 1 ||
    onuIndex === null ||
    !Number.isInteger(onuIndex) ||
    onuIndex < 1
  ) {
    throw new ProvisioningTaskBlockedError(
      "ONU deprovisioning requires a complete immutable hardware target snapshot.",
    );
  }
  if (
    onu.serial_number !== serialNumber ||
    onu.olt_id !== oltId ||
    onu.pon_port_id !== ponPortId ||
    onu.customer_id !== null ||
    onu.customer_service_id !== null
  ) {
    throw new ProvisioningTaskBlockedError(
      "ONU identity, topology, or ownership changed after the deprovisioning task was created.",
    );
  }
  return { serialNumber, oltId, ponPortId, ponPortIndex, ponBoard, onuIndex };
}

function startLeaseHeartbeat(task: ClaimedProvisioningTask): {
  stop: () => void;
  isLost: () => boolean;
} {
  let lost = false;
  let stopped = false;
  const timer = setInterval(
    () => {
      if (stopped || lost) return;
      void prisma.provisioningTask
        .updateMany({
          where: { id: task.id, status: "PROCESSING", lease_token: task.lease_token },
          data: {
            locked_until: new Date(Date.now() + LEASE_MS),
            lease_heartbeat_at: new Date(),
          },
        })
        .then(({ count }) => {
          if (count !== 1) lost = true;
        })
        .catch((error: unknown) => {
          lost = true;
          console.error(`Provisioning task ${task.id} lease heartbeat failed.`, error);
        });
    },
    Math.max(1000, Math.floor(LEASE_MS / 3)),
  );
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    isLost: () => lost,
  };
}

async function claimDueProvisioningTasks(options: {
  now: Date;
  limit: number;
  taskIds?: string[];
  leaseExpiresAt: Date;
}): Promise<ClaimedProvisioningTask[]> {
  if (options.taskIds && options.taskIds.length === 0) return [];
  return prisma.$transaction(async (transaction) => {
    const taskFilter = options.taskIds
      ? Prisma.sql`AND "id" IN (${Prisma.join(options.taskIds)})`
      : Prisma.empty;
    const nowTimestamp = options.now.toISOString();
    const tasks = await transaction.$queryRaw<ClaimedProvisioningTask[]>(Prisma.sql`
      SELECT
        "id", "business_id", "customer_id", "customer_service_id", "action", "payload",
        "retry_count", "max_retries", "status"
      FROM "ProvisioningTask"
      WHERE (
        (
          "status" IN ('PENDING', 'RETRY')
          AND ("next_retry_at" IS NULL OR "next_retry_at" <= ${nowTimestamp}::timestamp)
        )
        OR (
          "status" = 'PROCESSING'
          AND ("locked_until" IS NULL OR "locked_until" <= ${nowTimestamp}::timestamp)
        )
      )
      ${taskFilter}
      ORDER BY "created_at" ASC
      LIMIT ${options.limit}
      FOR UPDATE SKIP LOCKED
    `);
    if (tasks.length === 0) return [];
    const claimedTasks: ClaimedProvisioningTask[] = [];
    for (const task of tasks) {
      const leaseToken = randomUUID();
      const claimed = await transaction.provisioningTask.updateMany({
        where: { id: task.id, status: task.status },
        data: {
          status: "PROCESSING",
          locked_until: options.leaseExpiresAt,
          lease_token: leaseToken,
          lease_heartbeat_at: options.now,
          next_retry_at: null,
        },
      });
      if (claimed.count === 1) claimedTasks.push({ ...task, lease_token: leaseToken });
    }
    if (claimedTasks.length === 0) return [];
    await transaction.auditLog.createMany({
      data: claimedTasks.map((task) => ({
        action: AuditAction.STATUS_CHANGE,
        module: "provisioning",
        entity_type: "TASK_PROCESSING",
        entity_id: task.id,
        old_value: { status: task.status },
        new_value: {
          status: "PROCESSING",
          leaseExpiresAt: options.leaseExpiresAt.toISOString(),
        },
        reason: "Provisioning worker claimed task.",
      })),
    });
    return claimedTasks;
  });
}

export async function runProvisioningTaskBatch(
  options: {
    now?: Date;
    limit?: number;
    taskIds?: string[];
    execute?: (task: ProvisioningTask) => Promise<string>;
  } = {},
): Promise<ProvisioningBatchResult> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 25)));
  const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
  const dueTasks = await claimDueProvisioningTasks({
    now,
    limit,
    taskIds: options.taskIds,
    leaseExpiresAt,
  });
  const result: ProvisioningBatchResult = {
    completed: [],
    retried: [],
    failed: [],
    blocked: [],
    skipped: [],
  };
  const execute =
    options.execute ??
    (async (task: ProvisioningTask) => {
      if (env.RADIUS_DATA_SOURCE !== "database") {
        throw new ProvisioningTaskBlockedError(
          "Provisioning task execution requires the database-backed RADIUS repository.",
        );
      }
      return executeProvisioningTask(task, getRadiusService());
    });

  for (const candidate of dueTasks) {
    const heartbeat = startLeaseHeartbeat(candidate);
    try {
      const message = await execute(candidate);
      if (heartbeat.isLost()) throw new ProvisioningLeaseLostError(candidate.id);
      await prisma.$transaction(async (transaction) => {
        const updated = await transaction.provisioningTask.updateMany({
          where: {
            id: candidate.id,
            status: "PROCESSING",
            lease_token: candidate.lease_token,
          },
          data: {
            status: "COMPLETED",
            completed_at: now,
            locked_until: null,
            lease_token: null,
            next_retry_at: null,
            error_message: null,
            result_message: message,
            execution_simulated: message.startsWith("[SIMULATED]"),
          },
        });
        if (updated.count !== 1) throw new ProvisioningLeaseLostError(candidate.id);
        await transaction.auditLog.create({
          data: {
            action: AuditAction.STATUS_CHANGE,
            module: "provisioning",
            entity_type: "TASK_COMPLETED",
            entity_id: candidate.id,
            old_value: { status: "PROCESSING" },
            new_value: { status: "COMPLETED" },
            reason: message,
          },
        });
      });
      result.completed.push(candidate.business_id);
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Unknown provisioning failure.";
      if (error instanceof ProvisioningLeaseLostError || heartbeat.isLost()) {
        result.skipped.push(candidate.business_id);
        continue;
      }
      if (error instanceof ProvisioningTaskBlockedError) {
        const transitioned = await prisma.$transaction(async (transaction) => {
          const updated = await transaction.provisioningTask.updateMany({
            where: {
              id: candidate.id,
              status: "PROCESSING",
              lease_token: candidate.lease_token,
            },
            data: {
              status: "BLOCKED",
              locked_until: null,
              lease_token: null,
              error_message: message,
              result_message: null,
            },
          });
          if (updated.count !== 1) return false;
          await transaction.auditLog.create({
            data: {
              action: AuditAction.STATUS_CHANGE,
              module: "provisioning",
              entity_type: "TASK_BLOCKED",
              entity_id: candidate.id,
              old_value: { status: "PROCESSING" },
              new_value: { status: "BLOCKED" },
              reason: message,
            },
          });
          return true;
        });
        (transitioned ? result.blocked : result.skipped).push(candidate.business_id);
        continue;
      }

      const retryCount = candidate.retry_count + 1;
      const exhausted = retryCount >= candidate.max_retries;
      const nextRetryAt = exhausted ? null : new Date(now.getTime() + retryDelay(retryCount));
      const transitioned = await prisma.$transaction(async (transaction) => {
        const updated = await transaction.provisioningTask.updateMany({
          where: {
            id: candidate.id,
            status: "PROCESSING",
            lease_token: candidate.lease_token,
          },
          data: {
            status: exhausted ? "FAILED" : "RETRY",
            retry_count: retryCount,
            locked_until: null,
            lease_token: null,
            next_retry_at: nextRetryAt,
            error_message: message,
            result_message: null,
          },
        });
        if (updated.count !== 1) return false;
        await transaction.auditLog.create({
          data: {
            action: AuditAction.STATUS_CHANGE,
            module: "provisioning",
            entity_type: exhausted ? "TASK_FAILED" : "TASK_RETRY",
            entity_id: candidate.id,
            old_value: { status: "PROCESSING", retryCount: candidate.retry_count },
            new_value: {
              status: exhausted ? "FAILED" : "RETRY",
              retryCount,
              nextRetryAt: nextRetryAt?.toISOString() ?? null,
            },
            reason: message,
          },
        });
        return true;
      });
      if (!transitioned) {
        result.skipped.push(candidate.business_id);
      } else {
        (exhausted ? result.failed : result.retried).push(candidate.business_id);
      }
    } finally {
      heartbeat.stop();
    }
  }
  return result;
}

let immediatePoll: Promise<void> | null = null;
let immediatePollRequested = false;
let prioritizedTaskIds: string[] = [];
let workerInterval: NodeJS.Timeout | null = null;

export async function triggerImmediatePoll(options: { taskIds?: string[] } = {}): Promise<void> {
  prioritizedTaskIds = [
    ...new Set([...prioritizedTaskIds, ...(options.taskIds ?? []).filter(Boolean)]),
  ];
  immediatePollRequested = true;
  if (immediatePoll) return immediatePoll;

  immediatePoll = drainImmediatePolls();
  return immediatePoll;
}

async function drainImmediatePolls(): Promise<void> {
  try {
    do {
      immediatePollRequested = false;
      const taskIds = prioritizedTaskIds.splice(0);
      const result = await runProvisioningTaskBatch({
        ...(taskIds.length > 0 ? { taskIds } : {}),
        limit: 100,
      });
      if (result.failed.length || result.blocked.length) {
        console.warn(
          `Immediate provisioning poll completed with ${result.failed.length} failed and ${result.blocked.length} blocked task(s).`,
        );
      }
    } while (immediatePollRequested || prioritizedTaskIds.length > 0);
  } catch (error) {
    console.error("Immediate provisioning poll failed.", error);
  } finally {
    immediatePoll = null;
    if (immediatePollRequested || prioritizedTaskIds.length > 0) {
      void triggerImmediatePoll();
    }
  }
}

export function startProvisioningWorker(
  intervalMs = env.PROVISIONING_WORKER_INTERVAL_MS,
): () => void {
  if (workerInterval) return stopProvisioningWorker;
  if (intervalMs <= 0) return () => undefined;
  workerInterval = setInterval(() => void triggerImmediatePoll(), intervalMs);
  workerInterval.unref();
  return stopProvisioningWorker;
}

export function stopProvisioningWorker(): void {
  if (!workerInterval) return;
  clearInterval(workerInterval);
  workerInterval = null;
}

export const provisioningWorker = {
  triggerImmediatePoll,
  start: startProvisioningWorker,
  stop: stopProvisioningWorker,
};
