import {
  NetworkAlertProblemState,
  NetworkAlertSeverity,
  NetworkAlertSource,
  OpticalSignalStatus,
  Prisma,
} from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { createOpticalPoller } from "../integrations/snmp/optical-poller.js";
import type {
  OpticalPoller,
  OpticalPollResult,
  OpticalPollTarget,
  TelemetryMode,
} from "../integrations/snmp/optical-poller.types.js";
import { classifyOpticalSignal, isOpticalFault } from "../integrations/snmp/optical-thresholds.js";
import {
  addInternalTicketNote,
  createNetworkTicket,
  networkTicketBusinessId,
} from "./network-ticket.service.js";

const OPTICAL_LOCK_NAMESPACE = 74101;
const OPEN_TICKET_STATUSES = [
  "NEW",
  "OPEN",
  "DIAGNOSING",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_MATERIAL",
  "CUSTOMER_CONFIRMATION",
  "REOPENED",
  "ESCALATED",
  "ON_HOLD",
] as const;

export class OpticalTelemetryServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "optical_telemetry_error",
  ) {
    super(message);
    this.name = "OpticalTelemetryServiceError";
  }
}

export type OpticalSweepResult = {
  polled: number;
  unreachable: number;
  alertsCreated: number;
  recoveries: number;
};

function finiteOrNull(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? value : null;
}

function triggerKey(status: OpticalSignalStatus): string {
  if (status === "CRITICAL_LOS") return "optical_los";
  if (status === "DYING_GASP_POWER_OFF") return "optical_dying_gasp";
  return "optical_rx_attenuation";
}

function severity(status: OpticalSignalStatus): NetworkAlertSeverity {
  if (status === "CRITICAL_LOS") return NetworkAlertSeverity.DISASTER;
  if (status === "DYING_GASP_POWER_OFF") return NetworkAlertSeverity.HIGH;
  return NetworkAlertSeverity.WARNING;
}

const OPTICAL_TRIGGER_KEYS = [
  "optical_rx_attenuation",
  "optical_los",
  "optical_dying_gasp",
] as const;

async function findActiveOpticalAlerts(transaction: Prisma.TransactionClient, onuId: string) {
  const active = [] as Array<{
    trigger_key: string;
    ticket_id: string;
    ticket: { id: string; business_id: string };
  }>;
  for (const triggerKey of OPTICAL_TRIGGER_KEYS) {
    const event = await transaction.networkAlertEvent.findFirst({
      where: {
        source: NetworkAlertSource.SNMP_OPTICAL,
        onu_id: onuId,
        trigger_key: triggerKey,
      },
      orderBy: { processed_at: "desc" },
      select: {
        trigger_key: true,
        problem_state: true,
        ticket_id: true,
        ticket: { select: { id: true, business_id: true, status: true, deletedAt: true } },
      },
    });
    if (
      event?.problem_state === NetworkAlertProblemState.PROBLEM &&
      event.ticket &&
      event.ticket.deletedAt === null &&
      OPEN_TICKET_STATUSES.includes(event.ticket.status as (typeof OPEN_TICKET_STATUSES)[number])
    ) {
      active.push({
        trigger_key: event.trigger_key,
        ticket_id: event.ticket_id!,
        ticket: event.ticket,
      });
    }
  }
  return active;
}

async function createOpticalFaultTicket(
  transaction: Prisma.TransactionClient,
  onu: {
    id: string;
    business_id: string;
    customer_id: string | null;
    olt: { id: string; name: string; pop_id: string | null } | null;
  },
  status: OpticalSignalStatus,
  reading: OpticalPollResult,
) {
  const critical = status === "CRITICAL_LOS";
  const dyingGasp = status === "DYING_GASP_POWER_OFF";
  const prefix = critical ? "NET-LOS" : dyingGasp ? "NET-POWER" : "NET-OPTICAL";
  const issue = critical
    ? `Physical optical LOS on ONU ${onu.business_id} at OLT ${onu.olt?.name ?? onu.id}.`
    : dyingGasp
      ? `ONU ${onu.business_id} reported dying gasp/power-off at OLT ${onu.olt?.name ?? onu.id}.`
      : `High Optical Attenuation Alert: Rx ${reading.rxPowerDbm?.toFixed(1)} dBm (ONU ${onu.business_id} at OLT ${onu.olt?.name ?? onu.id}).`;
  return createNetworkTicket(transaction, {
    businessId: networkTicketBusinessId(prefix),
    customerId: onu.customer_id,
    popId: onu.olt?.pop_id ?? null,
    issueType: critical ? "PHYSICAL_LINE" : dyingGasp ? "POWER_ISSUE" : "ONU_ISSUE",
    issue,
    category: critical || dyingGasp ? "NETWORK_OUTAGE" : "NETWORK_MAINTENANCE",
    priority: critical ? "CRITICAL" : "HIGH",
    assignedStage: critical ? "POP_ENGINEER" : "NOC_L2",
    routeToPop: critical,
  });
}

async function processReading(
  transaction: Prisma.TransactionClient,
  target: OpticalPollTarget,
  result: OpticalPollResult,
): Promise<"alert" | "recovery" | null> {
  const onu = await transaction.onuDevice.findUnique({
    where: { id: target.onuId },
    select: {
      id: true,
      business_id: true,
      customer_id: true,
      customer_service_id: true,
      optical_status: true,
      olt: { select: { id: true, name: true, pop_id: true } },
    },
  });
  if (!onu) return null;

  const normalized: OpticalPollResult = {
    ...result,
    rxPowerDbm: finiteOrNull(result.rxPowerDbm),
    txPowerDbm: finiteOrNull(result.txPowerDbm),
    oltRxPowerDbm: finiteOrNull(result.oltRxPowerDbm),
    temperatureC: finiteOrNull(result.temperatureC),
    voltageV: finiteOrNull(result.voltageV),
  };
  const status = classifyOpticalSignal(normalized, onu.optical_status);
  const reading = await transaction.opticalTelemetryReading.create({
    data: {
      olt_id: target.oltId,
      onu_id: target.onuId,
      customer_service_id: onu.customer_service_id,
      rx_power_dbm: normalized.rxPowerDbm,
      tx_power_dbm: normalized.txPowerDbm,
      olt_rx_power_dbm: normalized.oltRxPowerDbm,
      temperature_c: normalized.temperatureC,
      voltage_v: normalized.voltageV,
      signal_status: status,
      dying_gasp: normalized.dyingGasp === true,
      polled_at: normalized.polledAt,
    },
  });
  await transaction.onuDevice.update({
    where: { id: onu.id },
    data: {
      last_rx_dbm: normalized.rxPowerDbm,
      last_tx_dbm: normalized.txPowerDbm,
      optical_status: status,
      last_polled_at: normalized.polledAt,
    },
  });

  const key = triggerKey(status);
  const activeAlerts = await findActiveOpticalAlerts(transaction, onu.id);
  const openAlert =
    activeAlerts.find((alert) => alert.trigger_key === key) ??
    (status === "WARNING_HIGH_ATTENUATION"
      ? activeAlerts.find(
          (alert) =>
            alert.trigger_key === "optical_los" || alert.trigger_key === "optical_dying_gasp",
        )
      : undefined);
  const rawPayload = {
    oltId: target.oltId,
    onuId: target.onuId,
    rxPowerDbm: normalized.rxPowerDbm,
    txPowerDbm: normalized.txPowerDbm,
    oltRxPowerDbm: normalized.oltRxPowerDbm,
    los: normalized.los,
    dyingGasp: normalized.dyingGasp,
    reachable: normalized.reachable,
    polledAt: normalized.polledAt.toISOString(),
    ...(normalized.error ? { error: normalized.error } : {}),
  };

  if (isOpticalFault(status)) {
    let ticket = openAlert?.ticket ?? null;
    if (!ticket) {
      ticket = await createOpticalFaultTicket(transaction, onu, status, normalized);
    } else if (onu.optical_status !== status && ticket) {
      await addInternalTicketNote(
        transaction,
        ticket.id,
        `Optical state changed from ${onu.optical_status} to ${status}; Rx ${normalized.rxPowerDbm?.toFixed(1) ?? "unknown"} dBm. Existing ticket retained for investigation.`,
      );
    }
    if (!ticket) return null;

    if (!openAlert) {
      await transaction.networkAlertEvent.create({
        data: {
          source: NetworkAlertSource.SNMP_OPTICAL,
          external_event_id: `optical:${reading.id}:${key}`,
          trigger_key: key,
          host_identifier: target.oltId,
          olt_id: target.oltId,
          onu_id: onu.id,
          severity: severity(status),
          problem_state: NetworkAlertProblemState.PROBLEM,
          raw_payload: rawPayload,
          ticket_id: ticket.id,
          processed_at: normalized.polledAt,
        },
      });
    }
    return openAlert ? null : "alert";
  }

  if (status === "HEALTHY" && activeAlerts.length > 0) {
    for (const alert of activeAlerts) {
      await transaction.networkAlertEvent.create({
        data: {
          source: NetworkAlertSource.SNMP_OPTICAL,
          external_event_id: `optical:${reading.id}:recovery:${alert.trigger_key}`,
          trigger_key: alert.trigger_key,
          host_identifier: target.oltId,
          olt_id: target.oltId,
          onu_id: onu.id,
          severity: NetworkAlertSeverity.INFO,
          problem_state: NetworkAlertProblemState.RESOLVED,
          raw_payload: rawPayload,
          ticket_id: alert.ticket.id,
          processed_at: normalized.polledAt,
        },
      });
      await addInternalTicketNote(
        transaction,
        alert.ticket.id,
        `Optical telemetry recovered above -26 dBm (Rx ${normalized.rxPowerDbm?.toFixed(1)} dBm). Monitoring recovery recorded; Support verification is still required before closure.`,
      );
    }
    return "recovery";
  }
  return null;
}

export class OpticalTelemetryService {
  constructor(
    private readonly poller: OpticalPoller,
    private readonly mode: TelemetryMode,
  ) {}

  async getTelemetry(onuId: string) {
    const onu = await prisma.onuDevice.findUnique({
      where: { id: onuId },
      select: {
        id: true,
        business_id: true,
        serial_number: true,
        snmp_if_index: true,
        last_rx_dbm: true,
        last_tx_dbm: true,
        optical_status: true,
        last_polled_at: true,
        olt: { select: { id: true, business_id: true, name: true } },
        pon_port: { select: { id: true, name: true, port_index: true, snmp_if_index: true } },
        optical_readings: {
          orderBy: { polled_at: "desc" },
          take: 50,
        },
      },
    });
    if (!onu) {
      throw new OpticalTelemetryServiceError("ONU was not found.", 404, "onu_not_found");
    }
    return onu;
  }

  async collectReadings(oltId?: string): Promise<OpticalPollResult[]> {
    const oltFilter: Prisma.OltDeviceWhereInput | undefined = oltId
      ? { OR: [{ id: oltId }, { business_id: oltId }] }
      : undefined;
    const onus = await prisma.onuDevice.findMany({
      where: {
        status: { not: "IN_STOCK" },
        onu_index: { not: null },
        pon_port_id: { not: null },
        olt: {
          is: {
            status: "ACTIVE",
            ...(this.mode === "live" ? { driver_mode: "live" } : {}),
            ...(oltFilter ? { AND: [oltFilter] } : {}),
          },
        },
      },
      select: {
        id: true,
        serial_number: true,
        pon_board: true,
        onu_index: true,
        snmp_if_index: true,
        olt: {
          select: {
            id: true,
            vendor: true,
            model: true,
            snmp_profile: true,
            ip_address: true,
            management_ip: true,
            snmp_community: true,
          },
        },
        pon_port: { select: { port_index: true, snmp_if_index: true } },
      },
    });
    const targets: OpticalPollTarget[] = onus.flatMap((onu) =>
      onu.olt && onu.pon_port && onu.onu_index !== null
        ? [
            {
              oltId: onu.olt.id,
              onuId: onu.id,
              vendor: onu.olt.vendor,
              ipAddress: onu.olt.management_ip ?? onu.olt.ip_address,
              snmpCommunity: onu.olt.snmp_community,
              snmpProfile: onu.olt.snmp_profile,
              oltModel: onu.olt.model,
              serialNumber: onu.serial_number,
              ponBoard: onu.pon_board ?? 1,
              ponPortIndex: onu.pon_port.port_index,
              ponIfIndex: onu.pon_port.snmp_if_index,
              onuIndex: onu.onu_index,
              onuIfIndex: onu.snmp_if_index,
            },
          ]
        : [],
    );
    if (targets.length === 0) return [];
    return this.poller.poll(targets);
  }

  async persistReadings(
    readings: OpticalPollResult[],
    transaction?: Prisma.TransactionClient,
  ): Promise<OpticalSweepResult> {
    const summary: OpticalSweepResult = {
      polled: readings.length,
      unreachable: readings.filter((reading) => !reading.reachable).length,
      alertsCreated: 0,
      recoveries: 0,
    };
    for (const reading of readings) {
      const process = async (tx: Prisma.TransactionClient) => {
        const lock = await tx.$queryRaw<Array<{ acquired: boolean }>>`
          SELECT pg_try_advisory_xact_lock(
            ${OPTICAL_LOCK_NAMESPACE}::int,
            hashtext(${reading.target.onuId})::int
          ) AS acquired
        `;
        if (lock[0]?.acquired !== true) return null;
        return processReading(tx, reading.target, reading);
      };
      const outcome = transaction ? await process(transaction) : await prisma.$transaction(process);
      if (outcome === "alert") summary.alertsCreated += 1;
      if (outcome === "recovery") summary.recoveries += 1;
    }
    return summary;
  }

  async pollAll(oltId?: string): Promise<OpticalSweepResult> {
    return this.persistReadings(await this.collectReadings(oltId));
  }
}

export async function createConfiguredOpticalTelemetryService(): Promise<OpticalTelemetryService> {
  return new OpticalTelemetryService(
    await createOpticalPoller(env.TELEMETRY_MODE),
    env.TELEMETRY_MODE,
  );
}
