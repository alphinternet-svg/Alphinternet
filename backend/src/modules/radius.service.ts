import { isIP } from "node:net";
import { AuditAction, Prisma } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { MikrotikCoaClient } from "../integrations/mikrotik/mikrotik.client.js";
import { MockNasCommandClient } from "../integrations/mikrotik/mikrotik.mock.js";
import type {
  NasCommandAction,
  NasCommandClient,
  NasCommandResult,
  RadiusIntegrationHealth,
} from "../integrations/mikrotik/mikrotik.types.js";
import type { AuthenticatedEmployee } from "./auth.types.js";
import type {
  AccountingRecordType,
  AuthenticationRequest,
  AuthenticationResult,
  AuthorizationRequest,
  AuthorizationResult,
  EntitlementState,
  NasDeviceInput,
  NasDeviceUpdateInput,
  NasDeviceView,
  NasCommandInput,
  RadiusAccountingBatchInput,
  RadiusAccountingRecordInput,
  RadiusAccountingRecordView,
  RadiusAccountSessionView,
  RadiusEntitlementInput,
  RadiusEntitlementUpdateInput,
  RadiusEntitlementView,
  RadiusProfileInput,
  RadiusProfileUpdateInput,
  RadiusProfileView,
  RadiusRepository,
  RadiusUserInput,
  RadiusUserStatus,
  RadiusUserUpdateInput,
  RadiusUserView,
  SessionState,
} from "./radius.types.js";

const entitlementStateTransitions: Record<string, readonly string[]> = {
  PENDING: ["ACTIVE", "SUSPENDED", "TERMINATED"],
  ACTIVE: ["GRACE_PERIOD", "SUSPENDED", "TERMINATED"],
  GRACE_PERIOD: ["ACTIVE", "SUSPENDED", "TERMINATED"],
  SUSPENDED: ["ACTIVE", "TERMINATED"],
  TERMINATED: [],
};

const radiusUserStatusTransitions: Record<string, readonly string[]> = {
  PENDING: ["ACTIVE", "DISABLED", "SUSPENDED"],
  ACTIVE: ["DISABLED", "SUSPENDED"],
  DISABLED: ["ACTIVE"],
  SUSPENDED: ["ACTIVE", "DISABLED"],
};

export class RadiusServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "RadiusServiceError";
  }
}

export class RadiusService {
  constructor(
    private readonly repository: RadiusRepository,
    private readonly nasCommands: NasCommandClient = RadiusService.createNasCommandClient(),
  ) {}

  private static createNasCommandClient(): NasCommandClient {
    if (env.RADIUS_COA_DATA_SOURCE === "mock") {
      return new MockNasCommandClient();
    }
    return new MikrotikCoaClient();
  }

  private async writeAudit(
    actor: Pick<AuthenticatedEmployee, "employeeId" | "fullName"> | undefined,
    action: AuditAction,
    entityType: string,
    entityId: string,
    reason?: string,
  ): Promise<void> {
    if (!actor?.employeeId) {
      return;
    }
    await prisma.auditLog.create({
      data: {
        actor_id: actor.employeeId,
        actor_name: actor.fullName,
        action,
        module: "radius",
        entity_type: entityType,
        entity_id: entityId,
        reason,
      },
    });
  }

  listProfiles(query: Parameters<RadiusRepository["listProfiles"]>[0]) {
    return this.repository.listProfiles(query);
  }

  async getProfile(id: string): Promise<RadiusProfileView> {
    const profile = await this.repository.getProfile(id);
    if (!profile) {
      throw new RadiusServiceError("RADIUS profile not found.", 404, "profile_not_found");
    }
    return profile;
  }

  async createProfile(
    input: RadiusProfileInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusProfileView> {
    if (!input.businessId || input.businessId.trim().length < 2) {
      throw new RadiusServiceError("businessId is required.", 400, "invalid_business_id");
    }
    if (!input.name || input.name.trim().length < 2) {
      throw new RadiusServiceError("Profile name is required.", 400, "invalid_profile_name");
    }
    const profile = await this.repository.createProfile(input);
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "RadiusProfile",
      profile.id,
      "profile created",
    );
    return profile;
  }

  async updateProfile(
    id: string,
    input: RadiusProfileUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusProfileView> {
    const profile = await this.repository.updateProfile(id, input);
    if (!profile) {
      throw new RadiusServiceError("RADIUS profile not found.", 404, "profile_not_found");
    }
    await this.writeAudit(
      actor,
      AuditAction.UPDATE,
      "RadiusProfile",
      profile.id,
      "profile updated",
    );
    return profile;
  }

  async deleteProfile(
    id: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<void> {
    const deleted = await this.repository.deleteProfile(id);
    if (!deleted) {
      throw new RadiusServiceError("RADIUS profile not found.", 404, "profile_not_found");
    }
    await this.writeAudit(actor, AuditAction.DELETE, "RadiusProfile", id, "profile deleted");
  }

  listUsers(query: Parameters<RadiusRepository["listUsers"]>[0]) {
    return this.repository.listUsers(query);
  }

  async getUser(id: string): Promise<RadiusUserView> {
    const user = await this.repository.getUser(id);
    if (!user) {
      throw new RadiusServiceError("RADIUS user not found.", 404, "user_not_found");
    }
    return user;
  }

  async getUserByUsername(username: string): Promise<RadiusUserView | null> {
    return this.repository.getUserByUsername(username);
  }

  async createUser(
    input: RadiusUserInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusUserView> {
    if (!input.businessId || input.businessId.trim().length < 2) {
      throw new RadiusServiceError("businessId is required.", 400, "invalid_business_id");
    }
    if (!input.username || input.username.trim().length < 3) {
      throw new RadiusServiceError(
        "Username is required (min 3 characters).",
        400,
        "invalid_username",
      );
    }
    const existing = await this.repository.getUserByUsername(input.username);
    if (existing) {
      throw new RadiusServiceError("Username already exists.", 409, "username_exists");
    }
    const user = await this.repository.createUser(input);
    await this.writeAudit(actor, AuditAction.CREATE, "RadiusUser", user.id, "user created");
    return user;
  }

  async updateUser(
    id: string,
    input: RadiusUserUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusUserView> {
    if (input.status) {
      const current = await this.getUser(id);
      if (
        current.status !== input.status &&
        !radiusUserStatusTransitions[current.status ?? ""]?.includes(input.status)
      ) {
        throw new RadiusServiceError(
          `User status cannot transition from ${current.status ?? "UNKNOWN"} to ${input.status}.`,
          400,
          "invalid_user_status_transition",
        );
      }
    }
    if (input.username) {
      const existing = await this.repository.getUserByUsername(input.username);
      if (existing && existing.id !== id) {
        throw new RadiusServiceError("Username already exists.", 409, "username_exists");
      }
    }
    const user = await this.repository.updateUser(id, input);
    if (!user) {
      throw new RadiusServiceError("RADIUS user not found.", 404, "user_not_found");
    }
    await this.writeAudit(
      actor,
      input.status ? AuditAction.STATUS_CHANGE : AuditAction.UPDATE,
      "RadiusUser",
      user.id,
      "user updated",
    );
    return user;
  }

  async deleteUser(
    id: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<void> {
    const deleted = await this.repository.deleteUser(id);
    if (!deleted) {
      throw new RadiusServiceError("RADIUS user not found.", 404, "user_not_found");
    }
    await this.writeAudit(actor, AuditAction.DELETE, "RadiusUser", id, "user deleted");
  }

  listNasDevices(query: Parameters<RadiusRepository["listNasDevices"]>[0]) {
    return this.repository.listNasDevices(query);
  }

  async getNasDevice(id: string): Promise<NasDeviceView> {
    const device = await this.repository.getNasDevice(id);
    if (!device) {
      throw new RadiusServiceError("NAS device not found.", 404, "nas_device_not_found");
    }
    return device;
  }

  async getNasDeviceByIdentifier(identifier: string): Promise<NasDeviceView | null> {
    return this.repository.getNasDeviceByIdentifier(identifier);
  }

  async createNasDevice(
    input: NasDeviceInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<NasDeviceView> {
    if (!input.businessId || input.businessId.trim().length < 2) {
      throw new RadiusServiceError("businessId is required.", 400, "invalid_business_id");
    }
    if (!input.identifier || input.identifier.trim().length < 2) {
      throw new RadiusServiceError("NAS identifier is required.", 400, "invalid_nas_identifier");
    }
    if (!input.name || input.name.trim().length < 2) {
      throw new RadiusServiceError("NAS name is required.", 400, "invalid_nas_name");
    }
    this.validateNasSecretConfiguration(input);
    const existing = await this.repository.getNasDeviceByIdentifier(input.identifier);
    if (existing) {
      throw new RadiusServiceError("NAS identifier already exists.", 409, "nas_identifier_exists");
    }
    const device = await this.repository.createNasDevice(input);
    await this.writeAudit(actor, AuditAction.CREATE, "NasDevice", device.id, "NAS device created");
    return device;
  }

  async updateNasDevice(
    id: string,
    input: NasDeviceUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<NasDeviceView> {
    this.validateNasSecretConfiguration(input);
    if (input.identifier) {
      const existing = await this.repository.getNasDeviceByIdentifier(input.identifier);
      if (existing && existing.id !== id) {
        throw new RadiusServiceError(
          "NAS identifier already exists.",
          409,
          "nas_identifier_exists",
        );
      }
    }
    const device = await this.repository.updateNasDevice(id, input);
    if (!device) {
      throw new RadiusServiceError("NAS device not found.", 404, "nas_device_not_found");
    }
    await this.writeAudit(actor, AuditAction.UPDATE, "NasDevice", device.id, "NAS device updated");
    return device;
  }

  async deleteNasDevice(
    id: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<void> {
    const deleted = await this.repository.deleteNasDevice(id);
    if (!deleted) {
      throw new RadiusServiceError("NAS device not found.", 404, "nas_device_not_found");
    }
    await this.writeAudit(actor, AuditAction.DELETE, "NasDevice", id, "NAS device deleted");
  }

  listEntitlements(query: Parameters<RadiusRepository["listEntitlements"]>[0]) {
    return this.repository.listEntitlements(query);
  }

  async getEntitlement(id: string): Promise<RadiusEntitlementView> {
    const entitlement = await this.repository.getEntitlement(id);
    if (!entitlement) {
      throw new RadiusServiceError("RADIUS entitlement not found.", 404, "entitlement_not_found");
    }
    return entitlement;
  }

  async getActiveEntitlementForUser(radiusUserId: string): Promise<RadiusEntitlementView | null> {
    return this.repository.getActiveEntitlementForUser(radiusUserId);
  }

  async getActiveEntitlementForSubscription(
    subscriptionId: string,
  ): Promise<RadiusEntitlementView | null> {
    return this.repository.getActiveEntitlementForSubscription(subscriptionId);
  }

  async createEntitlement(
    input: RadiusEntitlementInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusEntitlementView> {
    if (!input.businessId || input.businessId.trim().length < 2) {
      throw new RadiusServiceError("businessId is required.", 400, "invalid_business_id");
    }
    const entitlement = await this.repository.createEntitlement(input);
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "RadiusEntitlement",
      entitlement.id,
      "entitlement created",
    );
    return entitlement;
  }

  async updateEntitlement(
    id: string,
    input: RadiusEntitlementUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<RadiusEntitlementView> {
    if (input.state) {
      const current = await this.getEntitlement(id);
      if (
        current.state !== input.state &&
        !entitlementStateTransitions[current.state ?? ""]?.includes(input.state)
      ) {
        throw new RadiusServiceError(
          `Entitlement state cannot transition from ${current.state ?? "UNKNOWN"} to ${input.state}.`,
          400,
          "invalid_entitlement_state_transition",
        );
      }
    }
    const entitlement = await this.repository.updateEntitlement(id, input);
    if (!entitlement) {
      throw new RadiusServiceError("RADIUS entitlement not found.", 404, "entitlement_not_found");
    }
    await this.writeAudit(
      actor,
      input.state ? AuditAction.STATUS_CHANGE : AuditAction.UPDATE,
      "RadiusEntitlement",
      entitlement.id,
      "entitlement updated",
    );
    return entitlement;
  }

  async deleteEntitlement(
    id: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<void> {
    const deleted = await this.repository.deleteEntitlement(id);
    if (!deleted) {
      throw new RadiusServiceError("RADIUS entitlement not found.", 404, "entitlement_not_found");
    }
    await this.writeAudit(
      actor,
      AuditAction.DELETE,
      "RadiusEntitlement",
      id,
      "entitlement deleted",
    );
  }

  listSessions(query: Parameters<RadiusRepository["listSessions"]>[0]) {
    return this.repository.listSessions(query);
  }

  async getSession(id: string): Promise<RadiusAccountSessionView> {
    const session = await this.repository.getSession(id);
    if (!session) {
      throw new RadiusServiceError("RADIUS session not found.", 404, "session_not_found");
    }
    return session;
  }

  async getSessionBySessionId(sessionId: string): Promise<RadiusAccountSessionView | null> {
    return this.repository.getSessionBySessionId(sessionId);
  }

  async createSession(
    sessionId: string,
    radiusUserId: string,
    nasDeviceId?: string,
    framedIp?: string,
  ): Promise<RadiusAccountSessionView> {
    return this.repository.createSession(sessionId, radiusUserId, nasDeviceId, framedIp);
  }

  async updateSession(
    id: string,
    data: Parameters<RadiusRepository["updateSession"]>[1],
  ): Promise<RadiusAccountSessionView> {
    const session = await this.repository.updateSession(id, data);
    if (!session) {
      throw new RadiusServiceError("RADIUS session not found.", 404, "session_not_found");
    }
    return session;
  }

  listAccountingRecords(query: Parameters<RadiusRepository["listAccountingRecords"]>[0]) {
    return this.repository.listAccountingRecords(query);
  }

  async getAccountingRecord(id: string): Promise<RadiusAccountingRecordView> {
    const record = await this.repository.getAccountingRecord(id);
    if (!record) {
      throw new RadiusServiceError(
        "RADIUS accounting record not found.",
        404,
        "accounting_record_not_found",
      );
    }
    return record;
  }

  async createAccountingRecord(
    input: RadiusAccountingRecordInput,
  ): Promise<RadiusAccountingRecordView> {
    return this.repository.createAccountingRecord(input);
  }

  createAccountingBatch(inputs: RadiusAccountingBatchInput[]) {
    if (inputs.length === 0 || inputs.length > env.RADIUS_ACCOUNTING_BATCH_MAX) {
      throw new RadiusServiceError(
        "Invalid accounting batch size.",
        400,
        "invalid_accounting_batch",
      );
    }
    return this.repository.createAccountingBatch(inputs).catch((error: unknown) => {
      if (
        error instanceof Error &&
        (error.message.includes("RADIUS user not found") ||
          error.message.includes("NAS device not found"))
      ) {
        throw new RadiusServiceError(error.message, 400, "accounting_target_not_found");
      }
      throw error;
    });
  }

  async updateAccountingRecord(
    id: string,
    input: Partial<RadiusAccountingRecordInput>,
  ): Promise<RadiusAccountingRecordView> {
    const record = await this.repository.updateAccountingRecord(id, input);
    if (!record) {
      throw new RadiusServiceError(
        "RADIUS accounting record not found.",
        404,
        "accounting_record_not_found",
      );
    }
    return record;
  }

  async authenticate(request: AuthenticationRequest): Promise<AuthenticationResult> {
    return this.repository.authenticate(request);
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    return this.repository.authorize(request);
  }

  async updateEntitlementFromBilling(
    subscriptionId: string,
    billingStatus: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<void> {
    const entitlement = await this.repository.getActiveEntitlementForSubscription(subscriptionId);
    if (!entitlement) {
      return;
    }

    let newState: EntitlementState | null = null;
    switch (billingStatus) {
      case "DUE":
      case "REMINDER":
        newState = "ACTIVE";
        break;
      case "GRACE_PERIOD":
        newState = "GRACE_PERIOD";
        break;
      case "SUSPENDED":
        newState = "SUSPENDED";
        break;
      case "PAID":
        newState = "ACTIVE";
        break;
      default:
        return;
    }

    if (newState && newState !== entitlement.state) {
      const current = await this.repository.getEntitlement(entitlement.id);
      if (current) {
        await this.updateEntitlement(
          entitlement.id,
          { state: newState, reason: `Billing status changed to ${billingStatus}` },
          actor,
        );
      }
    }
  }

  integrationHealth(): Promise<RadiusIntegrationHealth> {
    return this.nasCommands.health();
  }

  async sendCoa(
    input: NasCommandInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<NasCommandResult> {
    return this.dispatchNasCommand("coa", input, actor);
  }

  async sendDisconnect(
    input: NasCommandInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<NasCommandResult> {
    return this.dispatchNasCommand("disconnect", input, actor);
  }

  private async dispatchNasCommand(
    action: NasCommandAction,
    input: NasCommandInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<NasCommandResult> {
    const nasDeviceId = input.nasDeviceId?.trim();
    const nasIpAddress = input.nasIpAddress?.trim();
    if (Boolean(nasDeviceId) === Boolean(nasIpAddress)) {
      throw new RadiusServiceError(
        "Provide exactly one of nasDeviceId or nasIpAddress.",
        400,
        "invalid_nas_device",
      );
    }
    if (nasIpAddress && isIP(nasIpAddress) === 0) {
      throw new RadiusServiceError("nasIpAddress must be an IP address.", 400, "invalid_nas_ip");
    }

    const device = nasDeviceId
      ? await this.repository.getNasDevice(nasDeviceId)
      : await this.repository.getNasDeviceByHost(nasIpAddress!);
    if (!device) {
      throw new RadiusServiceError("NAS device not found.", 404, "nas_device_not_found");
    }
    if (nasIpAddress && device.host !== nasIpAddress) {
      throw new RadiusServiceError(
        "NAS IP address does not match the selected device.",
        409,
        "nas_device_host_mismatch",
      );
    }
    if (!device.enabled) {
      throw new RadiusServiceError("NAS device is disabled.", 409, "nas_device_disabled");
    }
    const maxAttempts = 3;
    const commandLog =
      env.RADIUS_COA_DATA_SOURCE === "mock"
        ? null
        : await prisma.nasCommandLog.create({
            data: {
              nas_device_id: device.id,
              nas_identifier: device.identifier,
              action,
              session_id: input.sessionId ?? null,
              max_attempts: maxAttempts,
            },
            select: { id: true },
          });
    let sharedSecret: string | null;
    try {
      sharedSecret = (await this.repository.getNasCommandSecret?.(device.id)) ?? null;
    } catch (error) {
      if (commandLog) {
        const message = error instanceof Error ? error.message : String(error);
        await prisma.nasCommandLog.update({
          where: { id: commandLog.id },
          data: { status: "DEAD_LETTER", last_error: message, resolved_at: new Date() },
        });
        await this.writeAudit(actor, AuditAction.OTHER, "NasCommandLog", commandLog.id, message);
      }
      throw error;
    }

    let username = input.username ?? null;
    let framedIp = input.framedIp ?? null;
    if (input.sessionId) {
      const session = await this.repository.getSessionBySessionId(input.sessionId);
      if (session) {
        username = username ?? session.radiusUsername;
        framedIp = framedIp ?? session.framedIp;
      }
    }

    if (!sharedSecret?.trim()) {
      const message = "A NAS command requires a configured per-device shared secret.";
      if (commandLog) {
        await prisma.nasCommandLog.update({
          where: { id: commandLog.id },
          data: {
            status: "DEAD_LETTER",
            last_error: message,
            resolved_at: new Date(),
          },
        });
        await this.writeAudit(actor, AuditAction.OTHER, "NasCommandLog", commandLog.id, message);
      }
      throw new RadiusServiceError(message, 409, "nas_device_secret_required");
    }

    let result: NasCommandResult | null = null;
    let lastError: string | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        result = await this.nasCommands.sendCommand({
          target: {
            nasDeviceId: device.id,
            nasIdentifier: device.identifier,
            host: device.host,
            vendor: device.vendor,
            port: env.MIKROTIK_COA_PORT,
            secret: sharedSecret,
          },
          action,
          sessionId: input.sessionId ?? null,
          username,
          framedIp,
          rateLimit: input.rateLimit ?? null,
          retries: 0,
        });
        lastError = result.delivered ? null : result.message;
      } catch (error) {
        result = null;
        lastError = error instanceof Error ? error.message : String(error);
      }

      const completed = Boolean(result?.delivered);
      if (commandLog) {
        await prisma.nasCommandLog.update({
          where: { id: commandLog.id },
          data: {
            attempt_count: attempt,
            status: completed
              ? result?.simulated
                ? "SIMULATED"
                : "ACKNOWLEDGED"
              : attempt === maxAttempts
                ? "DEAD_LETTER"
                : "PENDING",
            last_error: lastError,
            ...(result
              ? {
                  result: {
                    delivered: result.delivered,
                    simulated: result.simulated,
                    action: result.action,
                    nasDeviceId: result.nasDeviceId,
                    nasIdentifier: result.nasIdentifier,
                    source: result.source,
                    message: result.message,
                    ...(result.code === undefined ? {} : { code: result.code }),
                  } satisfies Prisma.InputJsonValue,
                }
              : {}),
            ...(completed || attempt === maxAttempts ? { resolved_at: new Date() } : {}),
          },
        });
      }
      if (completed) break;
    }

    if (!result) {
      const message = lastError ?? "NAS command failed without a response.";
      await this.writeAudit(
        actor,
        AuditAction.OTHER,
        "NasCommandLog",
        commandLog?.id ?? device.id,
        message,
      );
      throw new RadiusServiceError(message, 502, "nas_command_dead_lettered");
    }

    await this.writeAudit(
      actor,
      result.delivered ? AuditAction.UPDATE : AuditAction.OTHER,
      commandLog ? "NasCommandLog" : "NasDevice",
      commandLog?.id ?? device.id,
      `${action} command ended with status=${result.simulated ? "SIMULATED" : result.delivered ? "ACKNOWLEDGED" : "DEAD_LETTER"}`,
    );

    return result;
  }

  private validateNasSecretConfiguration(input: NasDeviceInput | NasDeviceUpdateInput): void {
    if (input.sharedSecret && input.secretReference) {
      throw new RadiusServiceError(
        "Configure either a shared secret or a secret reference, not both.",
        400,
        "invalid_nas_secret_configuration",
      );
    }
    if (
      input.secretReference !== undefined &&
      !/^env:[A-Z0-9_]+$/.test(input.secretReference.trim())
    ) {
      throw new RadiusServiceError(
        "NAS secret references must use the env:VARIABLE_NAME format.",
        400,
        "invalid_nas_secret_reference",
      );
    }
  }
}
