import { MockOpticalPoller } from "./mock-optical-poller.js";
import type { OpticalPoller, TelemetryMode } from "./optical-poller.types.js";

export async function createOpticalPoller(mode: TelemetryMode): Promise<OpticalPoller> {
  if (mode === "mock") return new MockOpticalPoller();
  if (mode !== "live") throw new Error(`Unsupported telemetry mode: ${String(mode)}.`);
  const { LiveSnmpOpticalPoller } = await import("./live-snmp-optical-poller.js");
  return new LiveSnmpOpticalPoller();
}
