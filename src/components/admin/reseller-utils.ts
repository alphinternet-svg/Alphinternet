import type {
  ResellerLedgerFilter,
  ResellerStatus,
  ResellerTier,
  ResellerWalletEntryType,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";

export const RESELLER_MONO_CLASS = "font-mono tabular-nums";

export function formatBdt(value: string | number | null | undefined): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  if (amount < 0) {
    return `−৳ ${Math.abs(amount).toLocaleString("en-BD", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  return `৳ ${amount.toLocaleString("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatPercent(value: string | number | null | undefined): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `${amount.toLocaleString("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Dhaka",
  });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Dhaka",
  });
}

export function shortId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

const tierLabels: Record<ResellerTier, string> = {
  MASTER_DISTRIBUTOR: "Master Distributor",
  ZONAL_RESELLER: "Zone Reseller",
  SUB_RESELLER: "Sub-Reseller",
};

const tierClasses: Record<ResellerTier, string> = {
  MASTER_DISTRIBUTOR: "border-[#8B5CF6]/40 bg-[#8B5CF6]/10 text-[#C4B5FD]",
  ZONAL_RESELLER: "border-[#0EA5E9]/40 bg-[#0EA5E9]/10 text-[#7DD3FC]",
  SUB_RESELLER: "border-[#14B8A6]/40 bg-[#14B8A6]/10 text-[#5EEAD4]",
};

export function tierLabel(tier: ResellerTier): string {
  return tierLabels[tier];
}

export function tierClass(tier: ResellerTier): string {
  return tierClasses[tier];
}

export function statusClass(status: ResellerStatus | string): string {
  switch (status.toUpperCase()) {
    case "ACTIVE":
      return "border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]";
    case "SUSPENDED":
    case "GRACE_PERIOD":
      return "border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]";
    case "INACTIVE":
    case "TERMINATED":
    case "DISCONNECTED":
      return "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FDA4AF]";
    default:
      return "border-[#334155] bg-[#0F172A] text-slate-400";
  }
}

export function ledgerDirection(entry: {
  transaction_type: ResellerWalletEntryType;
  balance_before: string;
  balance_after: string;
}): Exclude<ResellerLedgerFilter, "ALL"> {
  if (entry.transaction_type === "MANUAL_ADJUSTMENT") {
    const before = Number(entry.balance_before);
    const after = Number(entry.balance_after);
    if (after > before) return "CREDIT";
    if (after < before) return "DEBIT";
    return "HOLD";
  }
  if (
    entry.transaction_type === "TOPUP_CREDIT" ||
    entry.transaction_type === "COMMISSION_CREDIT" ||
    entry.transaction_type === "REFUND_CREDIT"
  ) {
    return "CREDIT";
  }
  return "DEBIT";
}

export function signedLedgerAmount(entry: {
  transaction_type: ResellerWalletEntryType;
  amount: string;
  balance_before: string;
  balance_after: string;
}): string {
  const direction = ledgerDirection(entry);
  if (direction === "HOLD") return formatBdt(entry.amount);
  return `${direction === "CREDIT" ? "+" : "−"} ${formatBdt(entry.amount)}`;
}

export function ledgerAmountClass(entry: {
  transaction_type: ResellerWalletEntryType;
  balance_before: string;
  balance_after: string;
}): string {
  const direction = ledgerDirection(entry);
  if (direction === "CREDIT") return "text-[#34D399]";
  if (direction === "DEBIT") return "text-[#FB7185]";
  return "text-[#FBBF24]";
}

export function ledgerDescription(entry: {
  transaction_type: ResellerWalletEntryType;
  notes: string | null;
}): string {
  if (entry.notes) return entry.notes;
  switch (entry.transaction_type) {
    case "TOPUP_CREDIT":
      return "Admin wallet top-up";
    case "SUBCLIENT_ACTIVATION_DEBIT":
      return "Sub-client package activation";
    case "SUBCLIENT_RENEWAL_DEBIT":
      return "Sub-client package renewal";
    case "COMMISSION_CREDIT":
      return "Channel commission settled";
    case "REFUND_CREDIT":
      return "Wallet refund";
    case "MANUAL_ADJUSTMENT":
      return "Parent-child wallet transfer";
  }
}

export function ledgerContinuity<
  T extends { id: string; balance_before: string; balance_after: string },
>(entries: T[]): Map<string, boolean> {
  const result = new Map<string, boolean>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    const older = entries[index + 1];
    result.set(
      entry.id,
      older ? Number(entry.balance_before) === Number(older.balance_after) : false,
    );
  }
  return result;
}

export function filterClass(active: boolean): string {
  return cn(
    "inline-flex h-8 items-center justify-center rounded-md border px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40",
    active
      ? "border-[#0EA5E9]/60 bg-[#0EA5E9]/15 text-[#7DD3FC]"
      : "border-[#334155] bg-[#0F172A] text-slate-500 hover:border-[#475569] hover:text-slate-300",
  );
}
