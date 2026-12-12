import * as crypto from "node:crypto";

import type {
  AccountingRecordType,
  AuthenticationRequest,
  AuthenticationResult,
  AuthorizationRequest,
  AuthorizationResult,
  NasDeviceInput,
  NasDeviceListQuery,
  NasDeviceUpdateInput,
  NasDeviceView,
  RadiusAccountingBatchInput,
  RadiusAccountingRecordInput,
  RadiusAccountingRecordListQuery,
  RadiusAccountingRecordView,
  RadiusAccountSessionListQuery,
  RadiusAccountSessionView,
  RadiusEntitlementInput,
  RadiusEntitlementListQuery,
  RadiusEntitlementUpdateInput,
  RadiusEntitlementView,
  RadiusProfileInput,
  RadiusProfileListQuery,
  RadiusProfileUpdateInput,
  RadiusProfileView,
  RadiusRepository,
  RadiusUserInput,
  RadiusUserListQuery,
  RadiusUserUpdateInput,
  RadiusUserView,
  SessionState,
} from "./radius.types.js";

function buildRadiusAttributes(
  entitlement: RadiusEntitlementView,
  profilePool: string | null,
): Record<string, string> {
  const attributes: Record<string, string> = {};
  if (entitlement.framedIpAddress) attributes["Framed-IP-Address"] = entitlement.framedIpAddress;
  if (entitlement.framedIpv6Prefix) attributes["Framed-IPv6-Prefix"] = entitlement.framedIpv6Prefix;
  if (entitlement.delegatedIpv6Prefix) {
    attributes["Delegated-IPv6-Prefix"] = entitlement.delegatedIpv6Prefix;
  }
  const poolName = entitlement.radiusPoolName ?? profilePool;
  if (poolName) attributes["Pool-Name"] = poolName;
  return attributes;
}

class MockRadiusRepository implements RadiusRepository {
  private profiles: Map<string, RadiusProfileView> = new Map();
  private users: Map<string, RadiusUserView> = new Map();
  private passwords: Map<string, string> = new Map();
  private nasDevices: Map<string, NasDeviceView> = new Map();
  private nasSecrets: Map<string, string> = new Map();
  private nasSecretReferences: Map<string, string> = new Map();
  private entitlements: Map<string, RadiusEntitlementView> = new Map();
  private sessions: Map<string, RadiusAccountSessionView> = new Map();
  private accountingRecords: Map<string, RadiusAccountingRecordView> = new Map();

  private generateId(): string {
    return crypto.randomUUID();
  }

  private now(): string {
    return new Date().toISOString();
  }

  private paginate<T>(data: T[], page: number, limit: number): { data: T[]; total: number } {
    const offset = (page - 1) * limit;
    const paginatedData = data.slice(offset, offset + limit);
    return { data: paginatedData, total: data.length };
  }

  private sort<T>(data: T[], sortBy: string, sortOrder: "asc" | "desc"): T[] {
    return [...data].sort((a, b) => {
      const aVal = (a as Record<string, unknown>)[sortBy];
      const bVal = (b as Record<string, unknown>)[sortBy];
      if (aVal == null && bVal == null) return 0;
      if (aVal == null) return 1;
      if (bVal == null) return -1;
      if (aVal < bVal) return sortOrder === "asc" ? -1 : 1;
      if (aVal > bVal) return sortOrder === "asc" ? 1 : -1;
      return 0;
    });
  }

  async listProfiles(
    query: RadiusProfileListQuery,
  ): Promise<{ data: RadiusProfileView[]; total: number }> {
    let data = Array.from(this.profiles.values());

    if (query.status) {
      data = data.filter((p) => p.status === query.status);
    }
    if (query.search) {
      const search = query.search.toLowerCase();
      data = data.filter((p) => p.name.toLowerCase().includes(search));
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getProfile(id: string): Promise<RadiusProfileView | null> {
    return this.profiles.get(id) ?? null;
  }

  async createProfile(input: RadiusProfileInput): Promise<RadiusProfileView> {
    const id = this.generateId();
    const profile: RadiusProfileView = {
      id,
      businessId: input.businessId,
      name: input.name,
      serviceClass: input.serviceClass ?? null,
      bandwidthProfile: input.bandwidthProfile ?? null,
      sessionTimeout: input.sessionTimeout ?? null,
      ipPool: input.ipPool ?? null,
      vendorAttributes: input.vendorAttributes ?? null,
      status: input.status ?? "ACTIVE",
      createdAt: this.now(),
      updatedAt: this.now(),
      userCount: 0,
      entitlementCount: 0,
    };
    this.profiles.set(id, profile);
    return profile;
  }

  async updateProfile(
    id: string,
    input: RadiusProfileUpdateInput,
  ): Promise<RadiusProfileView | null> {
    const existing = this.profiles.get(id);
    if (!existing) return null;

    const updated: RadiusProfileView = {
      ...existing,
      ...input,
      updatedAt: this.now(),
    };
    this.profiles.set(id, updated);
    return updated;
  }

  async deleteProfile(id: string): Promise<boolean> {
    return this.profiles.delete(id);
  }

  async listUsers(query: RadiusUserListQuery): Promise<{ data: RadiusUserView[]; total: number }> {
    let data = Array.from(this.users.values());

    if (query.customer) {
      data = data.filter((u) => u.customerId === query.customer);
    }
    if (query.status) {
      data = data.filter((u) => u.status === query.status);
    }
    if (query.search) {
      const search = query.search.toLowerCase();
      data = data.filter(
        (u) =>
          u.username.toLowerCase().includes(search) ||
          (u.fullName?.toLowerCase().includes(search) ?? false),
      );
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getUser(id: string): Promise<RadiusUserView | null> {
    return this.users.get(id) ?? null;
  }

  async getUserByUsername(username: string): Promise<RadiusUserView | null> {
    return Array.from(this.users.values()).find((u) => u.username === username) ?? null;
  }

  async createUser(input: RadiusUserInput): Promise<RadiusUserView> {
    const id = this.generateId();
    const user: RadiusUserView = {
      id,
      businessId: input.businessId,
      customerId: input.customerId ?? null,
      customerBusinessId: input.customerBusinessId ?? null,
      customerName: null,
      username: input.username,
      fullName: input.fullName ?? null,
      status: input.status ?? "PENDING",
      radiusProfileId: input.radiusProfileId ?? null,
      radiusProfileName: null,
      lastAuthAt: null,
      createdAt: this.now(),
      updatedAt: this.now(),
      entitlementCount: 0,
      activeSessionCount: 0,
    };
    this.users.set(id, user);
    if (input.password !== undefined) this.passwords.set(id, input.password);
    return user;
  }

  async updateUser(id: string, input: RadiusUserUpdateInput): Promise<RadiusUserView | null> {
    const existing = this.users.get(id);
    if (!existing) return null;

    const updated: RadiusUserView = {
      ...existing,
      ...input,
      customerId: input.customerId ?? existing.customerId,
      customerBusinessId: input.customerBusinessId ?? existing.customerBusinessId,
      radiusProfileId: input.radiusProfileId ?? existing.radiusProfileId,
      updatedAt: this.now(),
    };
    this.users.set(id, updated);
    if (input.password !== undefined) this.passwords.set(id, input.password);
    return updated;
  }

  async deleteUser(id: string): Promise<boolean> {
    this.passwords.delete(id);
    return this.users.delete(id);
  }

  async listNasDevices(
    query: NasDeviceListQuery,
  ): Promise<{ data: NasDeviceView[]; total: number }> {
    let data = Array.from(this.nasDevices.values());

    if (query.status) {
      data = data.filter((d) => d.status === query.status);
    }
    if (query.vendor) {
      data = data.filter((d) => d.vendor === query.vendor);
    }
    if (query.search) {
      const search = query.search.toLowerCase();
      data = data.filter(
        (d) => d.name.toLowerCase().includes(search) || d.identifier.toLowerCase().includes(search),
      );
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getNasDevice(id: string): Promise<NasDeviceView | null> {
    return this.nasDevices.get(id) ?? null;
  }

  async getNasDeviceByHost(host: string): Promise<NasDeviceView | null> {
    return Array.from(this.nasDevices.values()).find((device) => device.host === host) ?? null;
  }

  async getNasCommandSecret(id: string): Promise<string | null> {
    const secret = this.nasSecrets.get(id);
    if (secret) return secret;
    const reference = this.nasSecretReferences.get(id);
    return reference?.startsWith("env:") ? process.env[reference.slice(4)]?.trim() || null : null;
  }

  async getNasDeviceByIdentifier(identifier: string): Promise<NasDeviceView | null> {
    return Array.from(this.nasDevices.values()).find((d) => d.identifier === identifier) ?? null;
  }

  async createNasDevice(input: NasDeviceInput): Promise<NasDeviceView> {
    const id = this.generateId();
    const device: NasDeviceView = {
      id,
      businessId: input.businessId,
      identifier: input.identifier,
      name: input.name,
      host: input.host ?? null,
      vendor: input.vendor ?? "MIKROTIK",
      status: input.status ?? "ACTIVE",
      enabled: input.enabled ?? true,
      createdAt: this.now(),
      updatedAt: this.now(),
      sessionCount: 0,
      accountingRecordCount: 0,
    };
    this.nasDevices.set(id, device);
    if (input.sharedSecret) this.nasSecrets.set(id, input.sharedSecret);
    if (input.secretReference) this.nasSecretReferences.set(id, input.secretReference);
    return device;
  }

  async updateNasDevice(id: string, input: NasDeviceUpdateInput): Promise<NasDeviceView | null> {
    const existing = this.nasDevices.get(id);
    if (!existing) return null;

    const { sharedSecret: _sharedSecret, secretReference: _secretReference, ...safeInput } = input;
    const updated: NasDeviceView = {
      ...existing,
      ...safeInput,
      updatedAt: this.now(),
    };
    this.nasDevices.set(id, updated);
    if (input.sharedSecret) this.nasSecrets.set(id, input.sharedSecret);
    if (input.secretReference !== undefined) {
      this.nasSecretReferences.set(id, input.secretReference);
      this.nasSecrets.delete(id);
    } else if (input.sharedSecret) {
      this.nasSecretReferences.delete(id);
    }
    return updated;
  }

  async deleteNasDevice(id: string): Promise<boolean> {
    this.nasSecrets.delete(id);
    this.nasSecretReferences.delete(id);
    return this.nasDevices.delete(id);
  }

  async listEntitlements(
    query: RadiusEntitlementListQuery,
  ): Promise<{ data: RadiusEntitlementView[]; total: number }> {
    let data = Array.from(this.entitlements.values());

    if (query.customer) {
      data = data.filter((e) => e.customerId === query.customer);
    }
    if (query.subscription) {
      data = data.filter((e) => e.subscriptionId === query.subscription);
    }
    if (query.radiusUser) {
      data = data.filter((e) => e.radiusUserId === query.radiusUser);
    }
    if (query.state) {
      data = data.filter((e) => e.state === query.state);
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getEntitlement(id: string): Promise<RadiusEntitlementView | null> {
    return this.entitlements.get(id) ?? null;
  }

  async getActiveEntitlementForUser(radiusUserId: string): Promise<RadiusEntitlementView | null> {
    return (
      Array.from(this.entitlements.values()).find((e) => e.radiusUserId === radiusUserId) ?? null
    );
  }

  async getActiveEntitlementForSubscription(
    subscriptionId: string,
  ): Promise<RadiusEntitlementView | null> {
    return (
      Array.from(this.entitlements.values()).find((e) => e.subscriptionId === subscriptionId) ??
      null
    );
  }

  async createEntitlement(input: RadiusEntitlementInput): Promise<RadiusEntitlementView> {
    const id = this.generateId();
    const entitlement: RadiusEntitlementView = {
      id,
      businessId: input.businessId,
      customerId: input.customerId ?? null,
      customerBusinessId: input.customerBusinessId ?? null,
      customerName: null,
      customerServiceId: input.customerServiceId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      subscriptionBusinessId: input.subscriptionBusinessId ?? null,
      subscriptionPackageName: null,
      radiusUserId: input.radiusUserId ?? null,
      radiusUserBusinessId: input.radiusUserBusinessId ?? null,
      radiusUsername: null,
      radiusProfileId: input.radiusProfileId ?? null,
      radiusProfileName: null,
      prefixAllocationId: null,
      framedIpAddress: null,
      framedIpv6Prefix: null,
      delegatedIpv6Prefix: null,
      radiusPoolName: null,
      state: input.state ?? "PENDING",
      reason: input.reason ?? null,
      effectiveFrom: input.effectiveFrom ?? null,
      effectiveUntil: input.effectiveUntil ?? null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.entitlements.set(id, entitlement);
    return entitlement;
  }

  async updateEntitlement(
    id: string,
    input: RadiusEntitlementUpdateInput,
  ): Promise<RadiusEntitlementView | null> {
    const existing = this.entitlements.get(id);
    if (!existing) return null;

    const updated: RadiusEntitlementView = {
      ...existing,
      ...input,
      customerId: input.customerId ?? existing.customerId,
      customerBusinessId: input.customerBusinessId ?? existing.customerBusinessId,
      subscriptionId: input.subscriptionId ?? existing.subscriptionId,
      subscriptionBusinessId: input.subscriptionBusinessId ?? existing.subscriptionBusinessId,
      radiusUserId: input.radiusUserId ?? existing.radiusUserId,
      radiusUserBusinessId: input.radiusUserBusinessId ?? existing.radiusUserBusinessId,
      radiusProfileId: input.radiusProfileId ?? existing.radiusProfileId,
      updatedAt: this.now(),
    };
    this.entitlements.set(id, updated);
    return updated;
  }

  async deleteEntitlement(id: string): Promise<boolean> {
    return this.entitlements.delete(id);
  }

  async listSessions(
    query: RadiusAccountSessionListQuery,
  ): Promise<{ data: RadiusAccountSessionView[]; total: number }> {
    let data = Array.from(this.sessions.values());

    if (query.radiusUser) {
      data = data.filter((s) => s.radiusUserId === query.radiusUser);
    }
    if (query.nasDevice) {
      data = data.filter((s) => s.nasDeviceId === query.nasDevice);
    }
    if (query.state) {
      data = data.filter((s) => s.state === query.state);
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getSession(id: string): Promise<RadiusAccountSessionView | null> {
    return this.sessions.get(id) ?? null;
  }

  async getSessionBySessionId(sessionId: string): Promise<RadiusAccountSessionView | null> {
    return Array.from(this.sessions.values()).find((s) => s.sessionId === sessionId) ?? null;
  }

  async createSession(
    sessionId: string,
    radiusUserId: string,
    nasDeviceId?: string,
    framedIp?: string,
  ): Promise<RadiusAccountSessionView> {
    const id = this.generateId();
    const session: RadiusAccountSessionView = {
      id,
      businessId: this.generateId(),
      sessionId,
      radiusUserId,
      radiusUserBusinessId: null,
      radiusUsername: null,
      nasDeviceId: nasDeviceId ?? null,
      nasDeviceName: null,
      nasDeviceIdentifier: null,
      framedIp: framedIp ?? null,
      state: "STARTED",
      startedAt: this.now(),
      stoppedAt: null,
      durationSeconds: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.sessions.set(id, session);
    return session;
  }

  async updateSession(
    id: string,
    data: { state?: SessionState; stoppedAt?: string; durationSeconds?: number },
  ): Promise<RadiusAccountSessionView | null> {
    const existing = this.sessions.get(id);
    if (!existing) return null;

    const updated: RadiusAccountSessionView = {
      ...existing,
      ...data,
      updatedAt: this.now(),
    };
    this.sessions.set(id, updated);
    return updated;
  }

  async listAccountingRecords(
    query: RadiusAccountingRecordListQuery,
  ): Promise<{ data: RadiusAccountingRecordView[]; total: number }> {
    let data = Array.from(this.accountingRecords.values());

    if (query.radiusUser) {
      data = data.filter((r) => r.radiusUserId === query.radiusUser);
    }
    if (query.nasDevice) {
      data = data.filter((r) => r.nasDeviceId === query.nasDevice);
    }
    if (query.recordType) {
      data = data.filter((r) => r.recordType === query.recordType);
    }

    if (query.sortBy) {
      data = this.sort(data, query.sortBy, query.sortOrder ?? "asc");
    }

    return this.paginate(data, query.page, query.limit);
  }

  async getAccountingRecord(id: string): Promise<RadiusAccountingRecordView | null> {
    return this.accountingRecords.get(id) ?? null;
  }

  async createAccountingRecord(
    input: RadiusAccountingRecordInput,
  ): Promise<RadiusAccountingRecordView> {
    const id = this.generateId();
    const record: RadiusAccountingRecordView = {
      id,
      businessId: input.businessId,
      acctUniqueId: input.acctUniqueId ?? null,
      sessionId: input.sessionId ?? null,
      radiusUserId: input.radiusUserId ?? "",
      radiusUserBusinessId: input.radiusUserBusinessId ?? null,
      radiusUsername: null,
      nasDeviceId: input.nasDeviceId ?? null,
      nasDeviceName: null,
      nasDeviceIdentifier: null,
      recordType: input.recordType,
      startTime: input.startTime ?? null,
      stopTime: input.stopTime ?? null,
      durationSeconds: input.durationSeconds ?? null,
      bytesIn: input.bytesIn ?? null,
      bytesOut: input.bytesOut ?? null,
      framedIp: input.framedIp ?? null,
      terminateCause: input.terminateCause ?? null,
      metadata: input.metadata ?? null,
      createdAt: this.now(),
      updatedAt: this.now(),
    };
    this.accountingRecords.set(id, record);
    return record;
  }

  async createAccountingBatch(
    inputs: RadiusAccountingBatchInput[],
  ): Promise<{ created: number; duplicates: number }> {
    let created = 0;
    let duplicates = 0;
    for (const input of inputs) {
      const duplicate = input.acctUniqueId
        ? Array.from(this.accountingRecords.values()).some(
            (record) => record.acctUniqueId === input.acctUniqueId,
          )
        : false;
      if (duplicate) {
        duplicates += 1;
        continue;
      }
      await this.createAccountingRecord({
        ...input,
        businessId: input.businessId ?? `RACC-${this.generateId()}`,
      });
      created += 1;
      if (input.sessionId) {
        const session = await this.getSessionBySessionId(input.sessionId);
        if (input.recordType === "START" && !session) {
          await this.createSession(
            input.sessionId,
            input.radiusUserId ?? "",
            input.nasDeviceId,
            input.framedIp,
          );
        } else if (session && input.recordType === "STOP") {
          await this.updateSession(session.id, {
            state: "STOPPED",
            stoppedAt: input.stopTime ?? this.now(),
            durationSeconds: input.durationSeconds,
          });
        }
      }
    }
    return { created, duplicates };
  }

  async updateAccountingRecord(
    id: string,
    input: Partial<RadiusAccountingRecordInput>,
  ): Promise<RadiusAccountingRecordView | null> {
    const existing = this.accountingRecords.get(id);
    if (!existing) return null;

    const updated: RadiusAccountingRecordView = {
      ...existing,
      ...input,
      radiusUserId: input.radiusUserId ?? existing.radiusUserId,
      recordType: input.recordType ?? existing.recordType,
      updatedAt: this.now(),
    };
    this.accountingRecords.set(id, updated);
    return updated;
  }

  async authenticate(request: AuthenticationRequest): Promise<AuthenticationResult> {
    const user = await this.getUserByUsername(request.username);
    if (!user) {
      return {
        success: false,
        radiusUserId: null,
        radiusUserBusinessId: null,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: "User not found",
      };
    }

    if (user.status !== "ACTIVE") {
      return {
        success: false,
        radiusUserId: null,
        radiusUserBusinessId: null,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: `User status is ${user.status}`,
      };
    }

    const storedPassword = this.passwords.get(user.id);
    const expectedPassword = storedPassword === undefined ? null : Buffer.from(storedPassword);
    const suppliedPassword = Buffer.from(request.password);
    const passwordMatches =
      expectedPassword !== null &&
      expectedPassword.length === suppliedPassword.length &&
      crypto.timingSafeEqual(expectedPassword, suppliedPassword);
    if (!passwordMatches) {
      return {
        success: false,
        radiusUserId: null,
        radiusUserBusinessId: null,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: "Invalid credentials",
      };
    }

    const entitlement = await this.getActiveEntitlementForUser(user.id);
    if (!entitlement) {
      return {
        success: false,
        radiusUserId: null,
        radiusUserBusinessId: null,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: "No active entitlement",
      };
    }

    if (entitlement.state !== "ACTIVE") {
      return {
        success: false,
        radiusUserId: null,
        radiusUserBusinessId: null,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: `Entitlement state is ${entitlement.state}`,
      };
    }

    const profile = entitlement.radiusProfileId
      ? await this.getProfile(entitlement.radiusProfileId)
      : null;

    return {
      success: true,
      radiusUserId: user.id,
      radiusUserBusinessId: user.businessId,
      profileId: profile?.id ?? null,
      profileName: profile?.name ?? null,
      bandwidthProfile: profile?.bandwidthProfile ?? null,
      sessionTimeout: profile?.sessionTimeout ?? null,
      ipPool: profile?.ipPool ?? null,
      vendorAttributes: profile?.vendorAttributes ?? null,
      attributes: buildRadiusAttributes(entitlement, profile?.ipPool ?? null),
    };
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    const user = await this.getUser(request.radiusUserId);
    if (!user) {
      return {
        authorized: false,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: "User not found",
      };
    }

    if (user.status !== "ACTIVE") {
      return {
        authorized: false,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: `User status is ${user.status}`,
      };
    }

    const entitlement = await this.getActiveEntitlementForUser(user.id);
    if (!entitlement) {
      return {
        authorized: false,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: "No active entitlement",
      };
    }

    if (entitlement.state !== "ACTIVE") {
      return {
        authorized: false,
        profileId: null,
        profileName: null,
        bandwidthProfile: null,
        sessionTimeout: null,
        ipPool: null,
        vendorAttributes: null,
        attributes: {},
        rejectReason: `Entitlement state is ${entitlement.state}`,
      };
    }

    const profile = entitlement.radiusProfileId
      ? await this.getProfile(entitlement.radiusProfileId)
      : null;

    return {
      authorized: true,
      profileId: profile?.id ?? null,
      profileName: profile?.name ?? null,
      bandwidthProfile: profile?.bandwidthProfile ?? null,
      sessionTimeout: profile?.sessionTimeout ?? null,
      ipPool: profile?.ipPool ?? null,
      vendorAttributes: profile?.vendorAttributes ?? null,
      attributes: buildRadiusAttributes(entitlement, profile?.ipPool ?? null),
    };
  }
}

export function createMockRadiusRepository(): RadiusRepository {
  return new MockRadiusRepository();
}
