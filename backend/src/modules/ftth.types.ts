export type OltStatus = "ACTIVE" | "INACTIVE" | "MAINTENANCE" | "OFFLINE";
export type PonPortStatus = "ACTIVE" | "INACTIVE" | "FULL" | "DEGRADED";
export type OnuStatus =
  "IN_STOCK" | "ASSIGNED" | "PROVISIONED" | "FAULTY" | "SUSPENDED" | "DECOMMISSIONED";
export type OnuAssignmentAction =
  "ASSIGNED" | "REPLACED" | "RELEASED" | "REACTIVATED" | "SUSPENDED";

export type CreateOltInput = {
  name: string;
  popId?: string | null;
  ipAddress?: string | null;
  managementIp?: string | null;
  sshPort?: number | null;
  snmpCommunity?: string | null;
  credentialRef?: string | null;
  driverMode?: string | null;
  snmpProfile?: string | null;
  model?: string | null;
  vendor?: string | null;
  description?: string | null;
  portCount?: number;
};

export type UpdateOltInput = {
  name?: string;
  popId?: string | null;
  ipAddress?: string | null;
  managementIp?: string | null;
  sshPort?: number | null;
  snmpCommunity?: string | null;
  credentialRef?: string | null;
  driverMode?: string | null;
  snmpProfile?: string | null;
  model?: string | null;
  vendor?: string | null;
  status?: OltStatus;
  description?: string | null;
};

export type CreatePonPortInput = {
  oltId: string;
  name: string;
  portIndex: number;
  snmpIfIndex?: number | null;
  capacity?: number;
  description?: string | null;
};

export type CreateSplitterInput = {
  name: string;
  popId?: string | null;
  ponPortId?: string | null;
  ratio?: string;
  capacity?: number;
  location?: string | null;
  status?: string;
};

export type CreateOnuInput = {
  serialNumber: string;
  macAddress?: string | null;
  model?: string | null;
  vendor?: string | null;
  inventoryItemId?: string | null;
  notes?: string | null;
};

export type AssignOnuInput = {
  onuId: string;
  customerId: string;
  customerServiceId?: string | null;
  oltId?: string | null;
  ponPortId?: string | null;
  splitterId?: string | null;
  splitterPort?: number | null;
  ponBoard?: number | null;
  onuIndex?: number | null;
  snmpIfIndex?: number | null;
  lineProfile?: string | null;
  serviceProfile?: string | null;
  vlanId?: number | null;
  reason?: string;
  performedById?: string | null;
};

export type ReplaceOnuInput = {
  currentOnuId: string;
  replacementOnuId: string;
  reason?: string;
  performedById?: string | null;
};

export type ReleaseOnuInput = {
  onuId: string;
  reason?: string;
  targetStatus?: OnuStatus;
  performedById?: string | null;
};
