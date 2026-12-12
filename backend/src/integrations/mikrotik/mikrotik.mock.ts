import type {
  NasCommandClient,
  NasCommandRequest,
  NasCommandResult,
  RadiusIntegrationHealth,
  SendCoARequestParams,
  SendDisconnectRequestParams,
} from "./mikrotik.types.js";

export class MockNasCommandClient implements NasCommandClient {
  async health(): Promise<RadiusIntegrationHealth> {
    return {
      ok: true,
      source: "mock",
      configured: true,
      message:
        "Mock RADIUS CoA mode is enabled. LIVE EXTERNAL VALIDATION PENDING: no MikroTik NAS credentials are configured.",
    };
  }

  async sendCommand(request: NasCommandRequest): Promise<NasCommandResult> {
    return {
      delivered: true,
      simulated: true,
      action: request.action,
      nasDeviceId: request.target.nasDeviceId,
      nasIdentifier: request.target.nasIdentifier,
      source: "mock",
      message: `Simulated ${request.action.toUpperCase()} for ${request.target.nasIdentifier}. LIVE EXTERNAL VALIDATION PENDING.`,
      code: request.action === "coa" ? 44 : 41,
    };
  }

  async sendCoARequest(params: SendCoARequestParams): Promise<NasCommandResult> {
    return {
      delivered: true,
      simulated: true,
      action: "coa",
      nasDeviceId: params.nasDeviceId ?? "mock-nas",
      nasIdentifier: params.nasIdentifier ?? "mock-identifier",
      source: "mock",
      message: `Simulated CoA for user ${params.username} with rateLimit ${params.rateLimit}. LIVE EXTERNAL VALIDATION PENDING.`,
      code: 44, // CoA-ACK
    };
  }

  async sendDisconnectRequest(params: SendDisconnectRequestParams): Promise<NasCommandResult> {
    return {
      delivered: true,
      simulated: true,
      action: "disconnect",
      nasDeviceId: params.nasDeviceId ?? "mock-nas",
      nasIdentifier: params.nasIdentifier ?? "mock-identifier",
      source: "mock",
      message: `Simulated Disconnect for user ${params.username}. LIVE EXTERNAL VALIDATION PENDING.`,
      code: 41, // Disconnect-ACK
    };
  }
}
