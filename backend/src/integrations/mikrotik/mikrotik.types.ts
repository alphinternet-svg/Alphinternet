export type NasCommandAction = "coa" | "disconnect";

export type NasCommandSource = "mock" | "live";

export type RadiusIntegrationHealth = {
  ok: boolean;
  source: NasCommandSource;
  configured: boolean;
  message: string;
};

export type NasCommandTarget = {
  nasDeviceId: string;
  nasIdentifier: string;
  host: string | null;
  vendor: string;
  port?: number | null;
  secret?: string | null;
};

export type NasCommandRequest = {
  target: NasCommandTarget;
  action: NasCommandAction;
  sessionId?: string | null;
  username?: string | null;
  framedIp?: string | null;
  rateLimit?: string | null;
  timeoutMs?: number;
  retries?: number;
};

export type SendCoARequestParams = {
  nasHost?: string;
  nasPort?: number;
  secret?: string;
  username: string;
  framedIp?: string | null;
  acctSessionId?: string | null;
  rateLimit: string;
  nasDeviceId?: string;
  nasIdentifier?: string;
  timeoutMs?: number;
  retries?: number;
};

export type NasCommandResult = {
  delivered: boolean;
  simulated: boolean;
  action: NasCommandAction;
  nasDeviceId: string;
  nasIdentifier: string;
  source: NasCommandSource;
  message: string;
  code?: number;
};

/**
 * Vendor-agnostic boundary for pushing RADIUS Change-of-Authorization and
 * Disconnect messages to a NAS. Vendor-specific attribute encoding lives only
 * inside concrete implementations (for example the MikroTik client) so another
 * NAS/vendor can be supported by adding a new implementer.
 */
export type SendDisconnectRequestParams = {
  nasHost?: string;
  nasPort?: number;
  secret?: string;
  username: string;
  framedIp?: string | null;
  acctSessionId?: string | null;
  nasDeviceId?: string;
  nasIdentifier?: string;
  timeoutMs?: number;
  retries?: number;
};

export interface NasCommandClient {
  health(): Promise<RadiusIntegrationHealth>;
  sendCommand(request: NasCommandRequest): Promise<NasCommandResult>;
  sendCoARequest?(params: SendCoARequestParams): Promise<NasCommandResult>;
  sendDisconnectRequest?(params: SendDisconnectRequestParams): Promise<NasCommandResult>;
}
