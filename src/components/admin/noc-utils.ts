import type { NocOpticalTelemetry, OpticalSignalStatus } from "@/services/backend-api";
import type { NocTone } from "@/components/admin/NocUi";

export function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatRelativeTime(value?: string | null, now = Date.now()): string {
  if (!value) return "Never";
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "—";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatPower(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)} dBm`;
}

export function getOpticalSignalStatus(
  row: Pick<NocOpticalTelemetry, "rxPowerDbm" | "dyingGasp" | "status">,
): OpticalSignalStatus {
  if (row.dyingGasp) return "DYING_GASP_POWER_OFF";
  if (row.status === "UNREACHABLE") return "UNREACHABLE";
  if (row.rxPowerDbm === null || !Number.isFinite(row.rxPowerDbm)) return row.status;
  if (row.rxPowerDbm <= -32) return "CRITICAL_LOS";
  if (row.rxPowerDbm <= -27) return "WARNING_HIGH_ATTENUATION";
  return "HEALTHY";
}

export function opticalStatusMeta(status: OpticalSignalStatus): {
  label: string;
  tone: NocTone;
  description: string;
} {
  switch (status) {
    case "HEALTHY":
      return { label: "Healthy", tone: "emerald", description: "Rx power is above -27 dBm." };
    case "WARNING_HIGH_ATTENUATION":
      return {
        label: "High attenuation",
        tone: "amber",
        description: "Rx power is between -27 and -31.9 dBm.",
      };
    case "CRITICAL_LOS":
      return {
        label: "Critical LOS",
        tone: "rose",
        description: "Rx power is -32 dBm or lower; inspect the physical fiber path.",
      };
    case "DYING_GASP_POWER_OFF":
      return {
        label: "Dying gasp",
        tone: "violet",
        description:
          "Customer power loss is indicated; do not dispatch a fiber splicer solely for this state.",
      };
    case "UNREACHABLE":
      return {
        label: "Unreachable",
        tone: "slate",
        description: "No usable optical reading is available.",
      };
  }
}

export function formatSlaCountdown(
  dueAt: string | null,
  now = Date.now(),
): {
  label: string;
  breached: boolean;
} {
  if (!dueAt) return { label: "No SLA target", breached: false };
  const due = new Date(dueAt).getTime();
  if (!Number.isFinite(due)) return { label: "SLA unavailable", breached: false };
  const difference = due - now;
  const breached = difference <= 0;
  const totalMinutes = Math.floor(Math.abs(difference) / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const countdown = [
    days > 0 ? `${days}d` : null,
    `${String(hours).padStart(2, "0")}h`,
    `${String(minutes).padStart(2, "0")}m`,
  ]
    .filter(Boolean)
    .join(" ");
  return { label: breached ? `Breached ${countdown}` : countdown, breached };
}
