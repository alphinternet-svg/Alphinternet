import type { OpticalSignalStatus } from "@prisma/client";

export const OPTICAL_WARNING_THRESHOLD_DBM = -27;
export const OPTICAL_CRITICAL_THRESHOLD_DBM = -32;
export const OPTICAL_RECOVERY_THRESHOLD_DBM = -26;

export type OpticalClassificationInput = {
  reachable: boolean;
  rxPowerDbm: number | null;
  los: boolean | null;
  dyingGasp: boolean | null;
};

export function classifyOpticalSignal(
  reading: OpticalClassificationInput,
  previousStatus: OpticalSignalStatus = "HEALTHY",
): OpticalSignalStatus {
  if (!reading.reachable) return "UNREACHABLE";
  if (reading.dyingGasp === true) return "DYING_GASP_POWER_OFF";
  if (reading.los === true) return "CRITICAL_LOS";
  if (reading.rxPowerDbm === null) return "UNREACHABLE";
  if (reading.rxPowerDbm <= OPTICAL_CRITICAL_THRESHOLD_DBM) return "CRITICAL_LOS";

  const recovering =
    previousStatus === "WARNING_HIGH_ATTENUATION" ||
    previousStatus === "CRITICAL_LOS" ||
    previousStatus === "DYING_GASP_POWER_OFF";
  if (recovering && reading.rxPowerDbm <= OPTICAL_RECOVERY_THRESHOLD_DBM) {
    return "WARNING_HIGH_ATTENUATION";
  }
  if (reading.rxPowerDbm <= OPTICAL_WARNING_THRESHOLD_DBM) {
    return "WARNING_HIGH_ATTENUATION";
  }
  return "HEALTHY";
}

export function isOpticalFault(status: OpticalSignalStatus): boolean {
  return (
    status === "WARNING_HIGH_ATTENUATION" ||
    status === "CRITICAL_LOS" ||
    status === "DYING_GASP_POWER_OFF"
  );
}
