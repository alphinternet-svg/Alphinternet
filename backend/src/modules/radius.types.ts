export type RadiusDataSource = "database" | "mock";

export type EntitlementState = "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED" | "TERMINATED" | "PENDING";

export type RadiusUserStatus = "ACTIVE" | "DISABLED" | "PENDING" | "SUSPENDED";

export type NasDeviceStatus = "ACTIVE" | "DISABLED" | "MAINTENANCE";

export type AccountingRecordType = "START" | "INTERIM_UPDATE" | "STOP";

export type SessionState = "STARTED" | "STOPPED" | "TERMINATED";

export type RadiusProfileListQuery = {
  status?: string;
  search?: string;
  page: number;
  limit: number;
  sortBy?: "name" | "createdAt" | "status";
  sortOrder?: "asc" | "desc";
};

export type RadiusProfileInput = {
  businessId: string;
  name: string;
  serviceClass?: string;
  bandwidthProfile?: string;
  sessionTimeout?: number;
  ipPool?: string;
  vendorAttributes?: Record<string, unknown>;
  status?: string;
};

export type RadiusProfileUpdateInput = Partial<RadiusProfileInput>;

export type RadiusProfileView = {
  id: string;
  businessId: string;
  name: string;
  serviceClass: string | null;
  bandwidthProfile: string | null;
  sessionTimeout: number | null;
  ipPool: string | null;
  vendorAttributes: Record<string, unknown> | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  userCount: number;
  entitlementCount: number;
};

export type RadiusUserListQuery = {
  customer?: string;
  status?: RadiusUserStatus | string;
  search?: string;
  page: number;
  limit: number;
  sortBy?: "username" | "createdAt" | "lastAuthAt" | "status";
  sortOrder?: "asc" | "desc";
};

export type RadiusUserInput = {
  businessId: string;
  customerId?: string;
  customerBusinessId?: string;
  username: string;
  fullName?: string;
  password?: string;
  radiusProfileId?: string;
  radiusProfileBusinessId?: string;
  status?: RadiusUserStatus | string;
};

export type RadiusUserUpdateInput = Partial<RadiusUserInput> & {
  password?: string;
};

export type RadiusUserView = {
  id: string;
  businessId: string;
  customerId: string | null;
  customerBusinessId: string | null;
  customerName: string | null;
  username: string;
  fullName: string | null;
  status: string;
  radiusProfileId: string | null;
  radiusProfileName: string | null;
  lastAuthAt: string | null;
  createdAt: string;
  updatedAt: string;
  entitlementCount: number;
  activeSessionCount: number;
};

export type NasDeviceListQuery = {
  status?: NasDeviceStatus | string;
  vendor?: string;
  search?: string;
  page: number;
  limit: number;
  sortBy?: "name" | "identifier" | "createdAt" | "status";
  sortOrder?: "asc" | "desc";
};

export type NasDeviceInput = {
  businessId: string;
  identifier: string;
  name: string;
  host?: string;
  vendor?: string;
  sharedSecret?: string;
  secretReference?: string;
  status?: NasDeviceStatus | string;
  enabled?: boolean;
};

export type NasDeviceUpdateInput = Partial<NasDeviceInput> & {
  sharedSecret?: string;
};

export type NasDeviceView = {
  id: string;
  businessId: string;
  identifier: string;
  name: string;
  host: string | null;
  vendor: string;
  status: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  sessionCount: number;
  accountingRecordCount: number;
};

export type RadiusEntitlementListQuery = {
  customer?: string;
  subscription?: string;
  radiusUser?: string;
  state?: EntitlementState | string;
  page: number;
  limit: number;
  sortBy?: "createdAt" | "effectiveFrom" | "state";
  sortOrder?: "asc" | "desc";
};

export type RadiusEntitlementInput = {
  businessId: string;
  customerId?: string;
  customerBusinessId?: string;
  customerServiceId?: string;
  subscriptionId?: string;
  subscriptionBusinessId?: string;
  radiusUserId?: string;
  radiusUserBusinessId?: string;
  radiusProfileId?: string;
  radiusProfileBusinessId?: string;
  state?: EntitlementState | string;
  reason?: string;
  effectiveFrom?: string;
  effectiveUntil?: string;
};

export type RadiusEntitlementUpdateInput = Partial<RadiusEntitlementInput>;

export type RadiusEntitlementView = {
  id: string;
  businessId: string;
  customerId: string | null;
  customerBusinessId: string | null;
  customerName: string | null;
  customerServiceId: string | null;
  subscriptionId: string | null;
  subscriptionBusinessId: string | null;
  subscriptionPackageName: string | null;
  radiusUserId: string | null;
  radiusUserBusinessId: string | null;
  radiusUsername: string | null;
  radiusProfileId: string | null;
  radiusProfileName: string | null;
  prefixAllocationId: string | null;
  framedIpAddress: string | null;
  framedIpv6Prefix: string | null;
  delegatedIpv6Prefix: string | null;
  radiusPoolName: string | null;
  state: string;
  reason: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RadiusAccountSessionListQuery = {
  radiusUser?: string;
  nasDevice?: string;
  state?: SessionState | string;
  startDate?: string;
  stopDate?: string;
  page: number;
  limit: number;
  sortBy?: "startedAt" | "duration" | "createdAt";
  sortOrder?: "asc" | "desc";
};

export type RadiusAccountSessionView = {
  id: string;
  businessId: string;
  sessionId: string;
  radiusUserId: string;
  radiusUserBusinessId: string | null;
  radiusUsername: string | null;
  nasDeviceId: string | null;
  nasDeviceName: string | null;
  nasDeviceIdentifier: string | null;
  framedIp: string | null;
  state: string;
  startedAt: string | null;
  stoppedAt: string | null;
  durationSeconds: number | null;
  createdAt: string;
  updatedAt: string;
};

export type RadiusAccountingRecordListQuery = {
  radiusUser?: string;
  nasDevice?: string;
  recordType?: AccountingRecordType | string;
  startDate?: string;
  stopDate?: string;
  page: number;
  limit: number;
  sortBy?: "startTime" | "duration" | "bytesIn" | "bytesOut" | "createdAt";
  sortOrder?: "asc" | "desc";
};

export type RadiusAccountingRecordInput = {
  businessId: string;
  acctUniqueId?: string;
  sessionId?: string;
  radiusUserId?: string;
  radiusUserBusinessId?: string;
  nasDeviceId?: string;
  nasDeviceBusinessId?: string;
  recordType: AccountingRecordType | string;
  startTime?: string;
  stopTime?: string;
  durationSeconds?: number;
  bytesIn?: number;
  bytesOut?: number;
  framedIp?: string;
  terminateCause?: string;
  metadata?: Record<string, unknown>;
};

export type RadiusAccountingRecordView = {
  id: string;
  businessId: string;
  acctUniqueId: string | null;
  sessionId: string | null;
  radiusUserId: string;
  radiusUserBusinessId: string | null;
  radiusUsername: string | null;
  nasDeviceId: string | null;
  nasDeviceName: string | null;
  nasDeviceIdentifier: string | null;
  recordType: string;
  startTime: string | null;
  stopTime: string | null;
  durationSeconds: number | null;
  bytesIn: number | null;
  bytesOut: number | null;
  framedIp: string | null;
  terminateCause: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};

export type RadiusAccountingBatchInput = Omit<RadiusAccountingRecordInput, "businessId"> & {
  businessId?: string;
};

export type AuthenticationRequest = {
  username: string;
  password: string;
  nasIdentifier?: string;
  nasIpAddress?: string;
};

export type AuthenticationResult = {
  success: boolean;
  radiusUserId: string | null;
  radiusUserBusinessId: string | null;
  profileId: string | null;
  profileName: string | null;
  bandwidthProfile: string | null;
  sessionTimeout: number | null;
  ipPool: string | null;
  vendorAttributes: Record<string, unknown> | null;
  attributes: Record<string, string>;
  rejectReason?: string;
};

export type AuthorizationRequest = {
  radiusUserId: string;
  radiusUserBusinessId?: string;
  username: string;
  nasIdentifier?: string;
  nasIpAddress?: string;
  serviceType?: string;
};

export type AuthorizationResult = {
  authorized: boolean;
  profileId: string | null;
  profileName: string | null;
  bandwidthProfile: string | null;
  sessionTimeout: number | null;
  ipPool: string | null;
  vendorAttributes: Record<string, unknown> | null;
  attributes: Record<string, string>;
  rejectReason?: string;
};

export type NasCommandInput = {
  nasDeviceId?: string;
  nasIpAddress?: string;
  sessionId?: string;
  username?: string;
  framedIp?: string;
  rateLimit?: string;
};

export interface RadiusRepository {
  listProfiles(
    query: RadiusProfileListQuery,
  ): Promise<{ data: RadiusProfileView[]; total: number }>;
  getProfile(id: string): Promise<RadiusProfileView | null>;
  createProfile(input: RadiusProfileInput): Promise<RadiusProfileView>;
  updateProfile(id: string, input: RadiusProfileUpdateInput): Promise<RadiusProfileView | null>;
  deleteProfile(id: string): Promise<boolean>;

  listUsers(query: RadiusUserListQuery): Promise<{ data: RadiusUserView[]; total: number }>;
  getUser(id: string): Promise<RadiusUserView | null>;
  getUserByUsername(username: string): Promise<RadiusUserView | null>;
  createUser(input: RadiusUserInput): Promise<RadiusUserView>;
  updateUser(id: string, input: RadiusUserUpdateInput): Promise<RadiusUserView | null>;
  deleteUser(id: string): Promise<boolean>;

  listNasDevices(query: NasDeviceListQuery): Promise<{ data: NasDeviceView[]; total: number }>;
  getNasDevice(id: string): Promise<NasDeviceView | null>;
  getNasCommandSecret?(id: string): Promise<string | null>;
  getNasDeviceByHost(host: string): Promise<NasDeviceView | null>;
  getNasDeviceByIdentifier(identifier: string): Promise<NasDeviceView | null>;
  createNasDevice(input: NasDeviceInput): Promise<NasDeviceView>;
  updateNasDevice(id: string, input: NasDeviceUpdateInput): Promise<NasDeviceView | null>;
  deleteNasDevice(id: string): Promise<boolean>;

  listEntitlements(
    query: RadiusEntitlementListQuery,
  ): Promise<{ data: RadiusEntitlementView[]; total: number }>;
  getEntitlement(id: string): Promise<RadiusEntitlementView | null>;
  getActiveEntitlementForUser(radiusUserId: string): Promise<RadiusEntitlementView | null>;
  getActiveEntitlementForSubscription(
    subscriptionId: string,
  ): Promise<RadiusEntitlementView | null>;
  createEntitlement(input: RadiusEntitlementInput): Promise<RadiusEntitlementView>;
  updateEntitlement(
    id: string,
    input: RadiusEntitlementUpdateInput,
  ): Promise<RadiusEntitlementView | null>;
  deleteEntitlement(id: string): Promise<boolean>;

  listSessions(
    query: RadiusAccountSessionListQuery,
  ): Promise<{ data: RadiusAccountSessionView[]; total: number }>;
  getSession(id: string): Promise<RadiusAccountSessionView | null>;
  getSessionBySessionId(sessionId: string): Promise<RadiusAccountSessionView | null>;
  createSession(
    sessionId: string,
    radiusUserId: string,
    nasDeviceId?: string,
    framedIp?: string,
  ): Promise<RadiusAccountSessionView>;
  updateSession(
    id: string,
    data: {
      state?: SessionState;
      stoppedAt?: string;
      durationSeconds?: number;
    },
  ): Promise<RadiusAccountSessionView | null>;

  listAccountingRecords(
    query: RadiusAccountingRecordListQuery,
  ): Promise<{ data: RadiusAccountingRecordView[]; total: number }>;
  getAccountingRecord(id: string): Promise<RadiusAccountingRecordView | null>;
  createAccountingRecord(input: RadiusAccountingRecordInput): Promise<RadiusAccountingRecordView>;
  createAccountingBatch(
    inputs: RadiusAccountingBatchInput[],
  ): Promise<{ created: number; duplicates: number }>;
  updateAccountingRecord(
    id: string,
    input: Partial<RadiusAccountingRecordInput>,
  ): Promise<RadiusAccountingRecordView | null>;

  authenticate(request: AuthenticationRequest): Promise<AuthenticationResult>;
  authorize(request: AuthorizationRequest): Promise<AuthorizationResult>;
}
