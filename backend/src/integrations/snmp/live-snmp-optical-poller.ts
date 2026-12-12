import { env } from "../../config/env.js";
import type {
  OpticalPoller,
  OpticalPollResult,
  OpticalPollTarget,
} from "./optical-poller.types.js";
import {
  buildOpticalInstanceIndex,
  resolveOpticalOidProfile,
  type OpticalMetricDefinition,
  type OpticalProfileOverride,
} from "./olt-optical-oids.js";
import { SnmpV2cClient, type SnmpValue } from "./snmp-v2c-client.js";
import { assertOltManagementHost } from "../olt/olt-ssh.transport.js";

type SnmpGetClient = Pick<SnmpV2cClient, "get">;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "SNMP optical polling failed.";
}

function unreachableResult(target: OpticalPollTarget, error: unknown): OpticalPollResult {
  return {
    target,
    reachable: false,
    rxPowerDbm: null,
    txPowerDbm: null,
    oltRxPowerDbm: null,
    temperatureC: null,
    voltageV: null,
    los: null,
    dyingGasp: null,
    polledAt: new Date(),
    error: errorMessage(error),
  };
}

function readNumber(value: SnmpValue | undefined, label: string): number {
  if (typeof value !== "number" && typeof value !== "bigint") {
    throw new Error(`${label} did not return an integer.`);
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error(`${label} returned an invalid integer.`);
  return numeric;
}

function readMetric(
  values: Map<string, SnmpValue>,
  oid: string,
  metric: OpticalMetricDefinition,
  label: string,
): number {
  const value = values.get(oid);
  let numeric: number;
  if (metric.format === "integer") {
    if (metric.scale === null || !Number.isFinite(metric.scale) || metric.scale === 0) {
      throw new Error(`${label} has no validated conversion scale.`);
    }
    numeric = readNumber(value, label) * metric.scale + metric.offset;
  } else {
    if (typeof value !== "string" || !metric.stringPattern) {
      throw new Error(`${label} did not return a supported dBm string.`);
    }
    const match = new RegExp(metric.stringPattern, "i").exec(value.trim());
    if (!match?.[1]) throw new Error(`${label} dBm string could not be parsed.`);
    numeric = Number(match[1]) + metric.offset;
  }
  if (!Number.isFinite(numeric) || numeric < -60 || numeric > 20) {
    throw new Error(`${label} is outside the supported optical power range.`);
  }
  return numeric;
}

export class LiveSnmpOpticalPoller implements OpticalPoller {
  constructor(
    private readonly client: SnmpGetClient = new SnmpV2cClient({
      timeoutMs: env.OPTICAL_SNMP_TIMEOUT_MS,
      retries: env.OPTICAL_SNMP_RETRIES,
    }),
    private readonly overrides: Record<
      string,
      OpticalProfileOverride
    > = env.OPTICAL_PROFILE_OVERRIDES,
    private readonly managementCidrs: string[] = env.OLT_SSH_MANAGEMENT_CIDRS,
  ) {}

  async poll(targets: OpticalPollTarget[]): Promise<OpticalPollResult[]> {
    const results: OpticalPollResult[] = [];
    for (const target of targets) {
      try {
        results.push(await this.pollTarget(target));
      } catch (error) {
        results.push(unreachableResult(target, error));
      }
    }
    return results;
  }

  private async pollTarget(target: OpticalPollTarget): Promise<OpticalPollResult> {
    const profile = resolveOpticalOidProfile(target, this.overrides);
    if (!target.ipAddress) throw new Error("OLT management IP is required for SNMP polling.");
    assertOltManagementHost(target.ipAddress, this.managementCidrs);
    if (!target.snmpCommunity) throw new Error("OLT SNMP community is required.");
    const instance = buildOpticalInstanceIndex(profile, target);
    const rxOid = `${profile.rx.oid}.${instance}`;
    const txOid = `${profile.tx.oid}.${instance}`;
    const stateOid = profile.state ? `${profile.state.oid}.${instance}` : null;
    const values = await this.client.get(
      { host: target.ipAddress },
      target.snmpCommunity,
      stateOid ? [rxOid, txOid, stateOid] : [rxOid, txOid],
    );

    let los: boolean | null = null;
    let dyingGasp: boolean | null = null;
    if (profile.state && stateOid) {
      const state = readNumber(values.get(stateOid), "ONU state");
      if (profile.state.losValues.includes(state)) los = true;
      else if (profile.state.dyingGaspValues.includes(state)) dyingGasp = true;
      else if (profile.state.healthyValues.includes(state)) {
        los = false;
        dyingGasp = false;
      } else {
        throw new Error("ONU returned an unsupported optical state.");
      }
    }

    return {
      target,
      reachable: true,
      rxPowerDbm: readMetric(values, rxOid, profile.rx, "ONU Rx power"),
      txPowerDbm: readMetric(values, txOid, profile.tx, "ONU Tx power"),
      oltRxPowerDbm: null,
      temperatureC: null,
      voltageV: null,
      los,
      dyingGasp,
      polledAt: new Date(),
    };
  }
}
