import type { OpticalPollTarget } from "./optical-poller.types.js";

export const OPTICAL_PROFILE_IDS = [
  "huawei-gpon",
  "zte-c320-gpon",
  "bdcom-gpon",
  "bdcom-epon",
  "vsol-v1600g-gpon",
  "vsol-v1600d-epon",
] as const;

export type OpticalProfileId = (typeof OPTICAL_PROFILE_IDS)[number];
export type OpticalIndexMode = "huawei-gpon" | "zte-gpon" | "onu-ifindex" | "pon-onu";
export type OpticalMetricFormat = "integer" | "octet-string";

export type OpticalProfileOverride = {
  rxOid?: string;
  txOid?: string;
  rxScale?: number;
  rxOffset?: number;
  txScale?: number;
  txOffset?: number;
  rxStringPattern?: string;
  txStringPattern?: string;
  stateOid?: string;
  losValues?: number[];
  dyingGaspValues?: number[];
  healthyValues?: number[];
};

export type OpticalMetricDefinition = {
  oid: string;
  format: OpticalMetricFormat;
  scale: number | null;
  offset: number;
  stringPattern: string | null;
};

export type OpticalStateDefinition = {
  oid: string;
  losValues: number[];
  dyingGaspValues: number[];
  healthyValues: number[];
};

export type OpticalOidProfile = {
  id: OpticalProfileId;
  vendors: string[];
  models?: RegExp[];
  requireExplicit?: boolean;
  indexMode: OpticalIndexMode;
  rx: OpticalMetricDefinition;
  tx: OpticalMetricDefinition;
  state?: OpticalStateDefinition;
};

function integerMetric(oid: string, scale: number | null): OpticalMetricDefinition {
  return { oid, format: "integer", scale, offset: 0, stringPattern: null };
}

function stringMetric(oid: string, stringPattern: string | null): OpticalMetricDefinition {
  return { oid, format: "octet-string", scale: null, offset: 0, stringPattern };
}

const VSOL_GPON_DBM_PATTERN = "^(-?\\d+(?:\\.\\d+)?)\\s*\\(?dBm\\)?$";

export const OPTICAL_OID_PROFILES: OpticalOidProfile[] = [
  {
    id: "huawei-gpon",
    vendors: ["HUAWEI"],
    models: [/MA5608T/i, /MA5800/i],
    indexMode: "huawei-gpon",
    rx: integerMetric("1.3.6.1.4.1.2011.6.128.1.1.2.51.1.4", 0.01),
    tx: integerMetric("1.3.6.1.4.1.2011.6.128.1.1.2.51.1.3", 0.01),
  },
  {
    id: "zte-c320-gpon",
    vendors: ["ZTE"],
    models: [/\bC300\b/i, /\bC320\b/i],
    indexMode: "zte-gpon",
    rx: integerMetric("1.3.6.1.4.1.3902.1012.3.50.12.1.1.10", null),
    tx: integerMetric("1.3.6.1.4.1.3902.1012.3.50.12.1.1.14", null),
  },
  {
    id: "bdcom-gpon",
    vendors: ["BDCOM"],
    requireExplicit: true,
    indexMode: "onu-ifindex",
    rx: integerMetric("1.3.6.1.4.1.3320.10.3.4.1.2", 0.1),
    tx: integerMetric("1.3.6.1.4.1.3320.10.3.4.1.3", 0.1),
  },
  {
    id: "bdcom-epon",
    vendors: ["BDCOM"],
    requireExplicit: true,
    indexMode: "onu-ifindex",
    rx: integerMetric("1.3.6.1.4.1.3320.101.10.5.1.5", 0.1),
    tx: integerMetric("1.3.6.1.4.1.3320.101.10.5.1.6", 0.1),
  },
  {
    id: "vsol-v1600g-gpon",
    vendors: ["VSOL"],
    models: [/V1600G/i],
    indexMode: "pon-onu",
    rx: stringMetric("1.3.6.1.4.1.37950.1.1.6.1.1.3.1.7", VSOL_GPON_DBM_PATTERN),
    tx: stringMetric("1.3.6.1.4.1.37950.1.1.6.1.1.3.1.6", VSOL_GPON_DBM_PATTERN),
    state: {
      oid: "1.3.6.1.4.1.37950.1.1.6.1.1.1.1.5",
      losValues: [1],
      dyingGaspValues: [4],
      healthyValues: [3],
    },
  },
  {
    id: "vsol-v1600d-epon",
    vendors: ["VSOL"],
    models: [/V1600D/i],
    indexMode: "pon-onu",
    rx: stringMetric("1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.7", null),
    tx: stringMetric("1.3.6.1.4.1.37950.1.1.5.12.2.1.8.1.6", null),
  },
];

function applyMetricOverride(
  metric: OpticalMetricDefinition,
  oid: string | undefined,
  scale: number | undefined,
  offset: number | undefined,
  stringPattern: string | undefined,
): OpticalMetricDefinition {
  return {
    ...metric,
    oid: oid ?? metric.oid,
    scale: scale ?? metric.scale,
    offset: offset ?? metric.offset,
    stringPattern: stringPattern ?? metric.stringPattern,
  };
}

export function applyOpticalProfileOverride(
  profile: OpticalOidProfile,
  override: OpticalProfileOverride = {},
): OpticalOidProfile {
  const state = override.stateOid
    ? {
        oid: override.stateOid,
        losValues: override.losValues ?? profile.state?.losValues ?? [],
        dyingGaspValues: override.dyingGaspValues ?? profile.state?.dyingGaspValues ?? [],
        healthyValues: override.healthyValues ?? profile.state?.healthyValues ?? [],
      }
    : profile.state;
  return {
    ...profile,
    rx: applyMetricOverride(
      profile.rx,
      override.rxOid,
      override.rxScale,
      override.rxOffset,
      override.rxStringPattern,
    ),
    tx: applyMetricOverride(
      profile.tx,
      override.txOid,
      override.txScale,
      override.txOffset,
      override.txStringPattern,
    ),
    ...(state ? { state } : {}),
  };
}

export function resolveOpticalOidProfile(
  target: OpticalPollTarget,
  overrides: Record<string, OpticalProfileOverride> = {},
): OpticalOidProfile {
  const vendor = target.vendor?.trim().toUpperCase() ?? "";
  const model = target.oltModel?.trim() ?? "";
  if (!vendor) throw new Error("OLT vendor is required for live optical polling.");

  let profile: OpticalOidProfile | undefined;
  if (target.snmpProfile) {
    profile = OPTICAL_OID_PROFILES.find((candidate) => candidate.id === target.snmpProfile);
    if (!profile) throw new Error(`Unknown SNMP optical profile: ${target.snmpProfile}.`);
  } else {
    const matches = OPTICAL_OID_PROFILES.filter(
      (candidate) =>
        candidate.vendors.includes(vendor) &&
        (!candidate.models || candidate.models.some((pattern) => pattern.test(model))),
    );
    const explicit = matches.find((candidate) => candidate.requireExplicit);
    if (explicit) {
      throw new Error(`Select an explicit SNMP optical profile for ${vendor} ${model || "OLT"}.`);
    }
    if (matches.length !== 1) {
      throw new Error(`No unique SNMP optical profile for ${vendor} ${model || "OLT"}.`);
    }
    profile = matches[0];
  }

  if (!profile.vendors.includes(vendor)) {
    throw new Error(`SNMP optical profile ${profile.id} does not match OLT vendor ${vendor}.`);
  }
  const resolved = applyOpticalProfileOverride(profile, overrides[profile.id]);
  for (const [direction, metric] of [
    ["Rx", resolved.rx],
    ["Tx", resolved.tx],
  ] as const) {
    if (metric.format === "integer" && metric.scale === null) {
      throw new Error(
        `SNMP optical profile ${resolved.id} requires a validated ${direction} scale.`,
      );
    }
    if (metric.format === "octet-string" && !metric.stringPattern) {
      throw new Error(
        `SNMP optical profile ${resolved.id} requires a validated ${direction} dBm string pattern.`,
      );
    }
  }
  return resolved;
}

function requireIndex(value: number | null | undefined, label: string): number {
  if (!Number.isInteger(value) || (value ?? 0) < 1 || (value ?? 0) > 0xffffffff) {
    throw new Error(`${label} is required for this SNMP optical profile.`);
  }
  return value!;
}

export function buildOpticalInstanceIndex(
  profile: OpticalOidProfile,
  target: OpticalPollTarget,
): string {
  if (profile.indexMode === "huawei-gpon") {
    return `${requireIndex(target.ponIfIndex, "PON SNMP if-index")}.${requireIndex(target.onuIndex, "ONU index")}`;
  }
  if (profile.indexMode === "zte-gpon") {
    const board = requireIndex(target.ponBoard, "PON board");
    const port = requireIndex(target.ponPortIndex, "PON port index");
    if (board > 0xffff || port > 0xff) {
      throw new Error("ZTE PON board or port index is outside the supported range.");
    }
    const oltIndex = (0x10000000 | (board << 16) | (port << 8)) >>> 0;
    return `${oltIndex}.${requireIndex(target.onuIndex, "ONU index")}.${port}`;
  }
  if (profile.indexMode === "onu-ifindex") {
    return String(requireIndex(target.onuIfIndex, "ONU SNMP if-index"));
  }
  return `${requireIndex(target.ponPortIndex, "PON port index")}.${requireIndex(target.onuIndex, "ONU index")}`;
}
