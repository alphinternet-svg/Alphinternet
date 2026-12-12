export type OltDeviceContext = {
  id: string;
  businessId?: string;
  name: string;
  vendor: string;
  ipAddress?: string | null;
  managementIp?: string | null;
  sshPort?: number | null;
  snmpCommunity?: string | null;
  credentialRef?: string | null;
  driverMode?: string | null;
};

export type OnuDeviceContext = {
  id: string;
  serialNumber: string;
  macAddress?: string | null;
  model?: string | null;
  ponBoard?: number | null;
  ponPortIndex: number;
  onuIndex?: number | null;
  lineProfile?: string | null;
  serviceProfile?: string | null;
  vlanId?: number | null;
};

export type ProvisionOnuCommand = {
  olt: OltDeviceContext;
  onu: OnuDeviceContext;
  customerId?: string | null;
  serviceId?: string | null;
  dryRun?: boolean;
};

export type DeprovisionOnuCommand = {
  olt: OltDeviceContext;
  onu: OnuDeviceContext;
  dryRun?: boolean;
};

export type SetOnuStateCommand = DeprovisionOnuCommand;

export type OnuPortQuery = {
  olt: OltDeviceContext;
  ponBoard?: number;
  ponPortIndex: number;
  onuIndex: number;
  serialNumber?: string;
  dryRun?: boolean;
};

export type OltCommandResult = {
  success: boolean;
  vendor: string;
  action: "provision" | "deprovision" | "deactivate" | "reactivate" | "bandwidth-change";
  onuIndex: number;
  commandsExecuted: string[];
  rawTranscript: string;
  message: string;
  simulated: boolean;
  executedAt: Date;
};

export type OpticalTelemetryReading = {
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  oltRxPowerDbm?: number | null;
  voltageVolts?: number | null;
  temperatureC?: number | null;
  biasCurrentMa?: number | null;
  status: "ONLINE" | "LOS" | "DEGRADED" | "OFFLINE" | "UNKNOWN";
  message: string;
  polledAt: Date;
  simulated: boolean;
};

export interface OltDriver {
  readonly vendor: string;
  authorizeAndProvisionOnu(command: ProvisionOnuCommand): Promise<OltCommandResult>;
  deprovisionOnu(command: DeprovisionOnuCommand): Promise<OltCommandResult>;
  deactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult>;
  reactivateOnu(command: SetOnuStateCommand): Promise<OltCommandResult>;
  changeBandwidthProfile(command: ProvisionOnuCommand): Promise<OltCommandResult>;
  getOnuOpticalStatus(query: OnuPortQuery): Promise<OpticalTelemetryReading>;
}
