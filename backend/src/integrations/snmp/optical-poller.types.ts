export type TelemetryMode = "mock" | "live";

export type OpticalPollTarget = {
  oltId: string;
  onuId: string;
  vendor: string | null;
  ipAddress: string | null;
  snmpCommunity: string | null;
  snmpProfile?: string | null;
  oltModel?: string | null;
  serialNumber?: string | null;
  ponBoard: number;
  ponPortIndex: number;
  ponIfIndex?: number | null;
  onuIndex: number;
  onuIfIndex?: number | null;
};

export type OpticalPollResult = {
  target: OpticalPollTarget;
  reachable: boolean;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  oltRxPowerDbm: number | null;
  temperatureC: number | null;
  voltageV: number | null;
  los: boolean | null;
  dyingGasp: boolean | null;
  polledAt: Date;
  error?: string;
};

export interface OpticalPoller {
  poll(targets: OpticalPollTarget[]): Promise<OpticalPollResult[]>;
}
