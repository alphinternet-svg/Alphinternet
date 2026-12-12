import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock3,
  CreditCard,
  Download,
  FileText,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Wifi,
  XCircle,
} from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  backendApi,
  BackendApiError,
  type CustomerGatewayProvider,
  type CustomerInvoice,
  type CustomerInvoiceStatusFilter,
  type CustomerPaymentIntent,
  type CustomerPortalOutage,
  type CustomerPortalUsage,
  type CustomerPortalService,
  type CustomerPortalSnapshot,
} from "@/services/backend-api";

export const PENDING_PAYMENT_INTENT_STORAGE_KEY = "alphinternet_pending_payment_intent";

type SelfCareSection = "Overview" | "Services" | "Usage" | "Outages" | "Invoices" | "Payments";
type InvoiceFilter = "ALL" | "UNPAID" | "PAID" | "OVERDUE";

type SubscriberSelfCareWorkspaceProps = {
  snapshot: CustomerPortalSnapshot;
  section: SelfCareSection;
  initialPaymentIntentId?: string | undefined;
  onRefresh: () => Promise<void>;
  onSessionExpired: () => void;
  onSectionChange: (section: SelfCareSection) => void;
};

const PANEL_CLASS = "min-w-0 rounded-xl border border-[#334155] bg-[#1E293B] p-4 sm:p-5";
const PRIMARY_BUTTON_CLASS =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#0EA5E9] px-4 py-2 text-sm font-semibold text-[#082F49] transition hover:bg-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F172A] disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_BUTTON_CLASS =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm font-medium text-slate-200 transition hover:border-[#64748B] hover:bg-[#334155] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9] disabled:cursor-not-allowed disabled:opacity-50";
const MONO_CLASS = "font-mono tabular-nums";

function formatUsageBytes(value: string): string {
  try {
    const bytes = BigInt(value);
    const units = ["B", "KB", "MB", "GB", "TB"];
    let amount = Number(bytes);
    let unit = 0;
    while (amount >= 1024 && unit < units.length - 1) {
      amount /= 1024;
      unit += 1;
    }
    return `${amount.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
  } catch {
    return "—";
  }
}

const PROVIDERS: Array<{
  id: CustomerGatewayProvider;
  label: string;
  detail: string;
  className: string;
}> = [
  {
    id: "BKASH",
    label: "bKash",
    detail: "Mobile wallet",
    className: "border-[#E2136E] bg-[#E2136E]/10 text-[#F9A8D4]",
  },
  {
    id: "NAGAD",
    label: "Nagad",
    detail: "Mobile wallet",
    className: "border-[#F59E0B] bg-[#F59E0B]/10 text-[#FCD34D]",
  },
  {
    id: "SSLCOMMERZ",
    label: "SSLCommerz",
    detail: "Card / net banking",
    className: "border-[#A78BFA] bg-[#8B5CF6]/10 text-[#C4B5FD]",
  },
];

function money(value: number | string): string {
  const amount = typeof value === "number" ? value : Number(value);
  const formatted = new Intl.NumberFormat("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `BDT ${formatted}`;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "—"
    : parsed.toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function formatCountdown(value: string | null, now: number | null): string {
  if (!value) return "Not recorded";
  const expiry = new Date(value).getTime();
  if (!Number.isFinite(expiry)) return "Not recorded";
  if (now === null) return "Syncing…";
  const remaining = Math.max(0, expiry - now);
  if (remaining === 0) return "Expired";
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${days}d ${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

function statusLabel(value: string | null | undefined): string {
  return value ? value.replaceAll("_", " ") : "NOT RECORDED";
}

function statusTone(value: string | null | undefined): string {
  const normalized = value?.toUpperCase() ?? "";
  if (
    ["SUSPENDED", "OFFLINE", "FAILED", "EXPIRED", "REFUNDED", "CRITICAL_LOS"].some((status) =>
      normalized.includes(status),
    )
  ) {
    return "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]";
  }
  if (
    ["GRACE_PERIOD", "OVERDUE", "REMINDER", "PENDING", "UNPAID", "DUE", "WARNING"].some((status) =>
      normalized.includes(status),
    )
  ) {
    return "border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]";
  }
  if (
    ["ACTIVE", "PAID", "VERIFIED", "ONLINE", "HEALTHY", "PROVISIONED"].some((status) =>
      normalized.includes(status),
    )
  ) {
    return "border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]";
  }
  return "border-[#64748B]/50 bg-[#64748B]/10 text-slate-300";
}

function readStoredPaymentIntent(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(PENDING_PAYMENT_INTENT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storePaymentIntent(intentId: string): void {
  try {
    window.sessionStorage.setItem(PENDING_PAYMENT_INTENT_STORAGE_KEY, intentId);
  } catch {
    return;
  }
}

function clearStoredPaymentIntent(): void {
  try {
    window.sessionStorage.removeItem(PENDING_PAYMENT_INTENT_STORAGE_KEY);
  } catch {
    return;
  }
}

function useCountdownClock(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`${PANEL_CLASS} ${className}`}>{children}</div>;
}

function SectionHeading({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-lg font-semibold text-slate-100">{title}</h2>
      {detail && <p className="mt-1 text-sm text-slate-400">{detail}</p>}
    </div>
  );
}

function StatusPill({ value }: { value: string | null | undefined }) {
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide ${statusTone(value)}`}
    >
      {statusLabel(value)}
    </span>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
        {label}
      </dt>
      <dd className="mt-1.5 break-words text-sm text-slate-200">{children}</dd>
    </div>
  );
}

function MetricCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <Panel>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</p>
      <div className="mt-2 text-xl font-semibold text-slate-100">{value}</div>
      {detail && <p className="mt-1 text-xs text-slate-500">{detail}</p>}
    </Panel>
  );
}

function ConnectionHero({
  service,
  now,
  refreshing,
  onRefresh,
}: {
  service: CustomerPortalService;
  now: number | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const suspended = service.status === "SUSPENDED" || service.entitlement?.state === "SUSPENDED";
  const grace = service.status === "GRACE_PERIOD";
  const online = service.connection.status === "ONLINE";
  const displayStatus = suspended ? "SUSPENDED" : grace ? "GRACE_PERIOD" : service.status;
  const connectionLabel = suspended
    ? "Offline"
    : online
      ? "Online"
      : grace
        ? "Payment Due Soon"
        : "Session not recorded";

  return (
    <Panel className="overflow-hidden bg-[#1E293B] p-0">
      <div className="h-1 w-full bg-gradient-to-r from-[#0EA5E9] via-[#38BDF8] to-[#10B981]" />
      <div className="p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${statusTone(displayStatus)}`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${online && !suspended ? "animate-pulse bg-[#10B981]" : suspended ? "bg-[#EF4444]" : grace ? "bg-[#F59E0B]" : "bg-[#64748B]"}`}
                />
                {statusLabel(displayStatus)}
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
                <Wifi className="h-3.5 w-3.5" aria-hidden="true" /> {connectionLabel}
              </span>
            </div>
            <h2 className="mt-4 break-words text-2xl font-bold text-white sm:text-3xl">
              {service.packageName ?? service.type}
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              {service.type} · {service.billingCycle ?? "Billing cycle not recorded"}
            </p>
          </div>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={onRefresh}
            disabled={refreshing}
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh status
          </button>
        </div>

        {(suspended || grace) && (
          <div
            className={`mt-5 flex items-start gap-3 rounded-lg border p-3 text-sm ${
              suspended
                ? "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FECACA]"
                : "border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FDE68A]"
            }`}
            role="status"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                {suspended ? "Your line is suspended" : "Payment due soon"}
              </p>
              <p className="mt-0.5 text-xs opacity-90">
                {suspended
                  ? "Pay the outstanding invoice through a verified gateway to request automatic reactivation."
                  : `Renew before ${formatDate(service.graceEndsAt ?? service.expiresAt)} to avoid interruption.`}
              </p>
            </div>
          </div>
        )}

        <dl className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Detail label="Package speed">
            <span className={MONO_CLASS}>{service.speed ?? "Not recorded"}</span>
          </Detail>
          <Detail label="PPPoE username">
            <span className={`${MONO_CLASS} break-all text-[#7DD3FC]`}>
              {service.pppoeUsername ?? "Not assigned"}
            </span>
          </Detail>
          <Detail label="Expiry countdown">
            <span className={`${MONO_CLASS} text-[#FCD34D]`}>
              {formatCountdown(service.expiresAt, now)}
            </span>
          </Detail>
          <Detail label="IPv4 address">
            <span className={`${MONO_CLASS} break-all`}>
              {service.ipv4Addresses.join(", ") || "Not assigned"}
            </span>
          </Detail>
          <Detail label="IPv6 prefix">
            <span className={`${MONO_CLASS} break-all`}>
              {service.ipv6Prefixes.join(", ") || "Not delegated"}
            </span>
          </Detail>
          <Detail label="RADIUS pool">
            <span className={MONO_CLASS}>{service.radiusPoolName ?? "Not recorded"}</span>
          </Detail>
        </dl>
      </div>
    </Panel>
  );
}

function ServiceFacts({ service }: { service: CustomerPortalService }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <Detail label="Service expiry">{formatDate(service.expiresAt)}</Detail>
      <Detail label="Last authentication">{formatDate(service.lastAuthenticatedAt)}</Detail>
      <Detail label="Entitlement">
        <StatusPill value={service.entitlement?.state} />
      </Detail>
      <Detail label="RADIUS user">
        <StatusPill value={service.radiusUserStatus} />
      </Detail>
      <Detail label="NAS">
        <span className={MONO_CLASS}>{service.connection.nasIdentifier ?? "Not recorded"}</span>
      </Detail>
      <Detail label="Session started">{formatDate(service.connection.startedAt)}</Detail>
      {service.onu && (
        <>
          <Detail label="ONU serial">
            <span className={`${MONO_CLASS} break-all`}>{service.onu.serialNumber}</span>
          </Detail>
          <Detail label="Optical signal">
            <StatusPill value={service.onu.opticalStatus} />
          </Detail>
          <Detail label="Rx / Tx power">
            <span className={MONO_CLASS}>
              {service.onu.lastRxDbm ?? "—"} / {service.onu.lastTxDbm ?? "—"} dBm
            </span>
          </Detail>
          <Detail label="Last optical poll">{formatDate(service.onu.lastPolledAt)}</Detail>
        </>
      )}
    </dl>
  );
}

function ServiceCard({ service, now }: { service: CustomerPortalService; now: number | null }) {
  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words font-semibold text-slate-100">
            {service.packageName ?? service.type}
          </h3>
          <p className={`mt-1 break-all text-sm text-[#7DD3FC] ${MONO_CLASS}`}>
            {service.pppoeUsername ?? "PPPoE username not assigned"}
          </p>
        </div>
        <StatusPill value={service.status} />
      </div>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <Detail label="Speed">
          <span className={MONO_CLASS}>{service.speed ?? "—"}</span>
        </Detail>
        <Detail label="Expires in">
          <span className={MONO_CLASS}>{formatCountdown(service.expiresAt, now)}</span>
        </Detail>
        <Detail label="IPv4">
          <span className={`${MONO_CLASS} break-all`}>
            {service.ipv4Addresses.join(", ") || "—"}
          </span>
        </Detail>
        <Detail label="IPv6">
          <span className={`${MONO_CLASS} break-all`}>
            {service.ipv6Prefixes.join(", ") || "—"}
          </span>
        </Detail>
      </dl>
    </Panel>
  );
}

function PaymentTracker({
  intent,
  polling,
  error,
  onClose,
  onRetry,
  onViewInvoices,
}: {
  intent: CustomerPaymentIntent | null;
  polling: boolean;
  error: string;
  onClose: () => void;
  onRetry: () => void;
  onViewInvoices: () => void;
}) {
  const steps = [
    { label: "Gateway Payment Verified", complete: intent?.steps.gatewayVerified ?? false },
    { label: "Tax Invoice Marked Paid", complete: intent?.steps.invoicePaid ?? false },
    { label: "PPPoE Line Reactivated", complete: intent?.steps.pppoEReactivated ?? false },
  ];
  const activeStep = steps.findIndex((step) => !step.complete);
  const complete = steps.every((step) => step.complete);
  const terminal = intent && ["FAILED", "EXPIRED", "REFUNDED"].includes(intent.status);

  return (
    <Panel className="border-[#0EA5E9]/40">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[#7DD3FC]">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            <h2 className="text-lg font-semibold">Payment confirmation</h2>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            {intent
              ? `${intent.provider} · ${money(intent.amount)} · ${intent.invoice?.taxInvoiceNumber ?? intent.invoice?.number ?? intent.businessId}`
              : "Loading the secure payment status…"}
          </p>
        </div>
        <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={onClose}>
          Dismiss
        </button>
      </div>

      <ol className="mt-5 space-y-3">
        {steps.map((step, index) => {
          const active = !step.complete && index === activeStep && !complete && !terminal;
          return (
            <li
              key={step.label}
              className={`flex items-center gap-3 rounded-lg border p-3 ${
                step.complete
                  ? "border-[#10B981]/40 bg-[#10B981]/10"
                  : active
                    ? "border-[#0EA5E9]/50 bg-[#0EA5E9]/10"
                    : "border-[#334155] bg-[#0F172A]"
              }`}
            >
              {step.complete ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-[#10B981]" aria-hidden="true" />
              ) : active && polling ? (
                <LoaderCircle
                  className="h-5 w-5 shrink-0 animate-spin text-[#38BDF8]"
                  aria-hidden="true"
                />
              ) : (
                <Circle className="h-5 w-5 shrink-0 text-slate-600" aria-hidden="true" />
              )}
              <span
                className={`text-sm font-medium ${step.complete ? "text-[#6EE7B7]" : active ? "text-slate-100" : "text-slate-500"}`}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="mt-4 text-sm" aria-live="polite">
        {complete ? (
          <p className="flex items-start gap-2 text-[#6EE7B7]">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Payment verified, invoice settled, and PPPoE authorization reactivated.
          </p>
        ) : terminal ? (
          <p className="flex items-start gap-2 text-[#FCA5A5]">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            The gateway reported {statusLabel(intent?.status).toLowerCase()}. No payment was
            applied.
          </p>
        ) : polling ? (
          <p className="flex items-start gap-2 text-slate-400">
            <Clock3 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Checking the authenticated status every 3 seconds for up to 30 seconds. Redirect
            parameters are never treated as payment proof.
          </p>
        ) : (
          <p className="text-slate-400">Verification is paused. Check again to query the server.</p>
        )}
      </div>
      {error && (
        <p
          className="mt-3 rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3 text-sm text-[#FDE68A]"
          role="alert"
        >
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {!complete && !terminal && (
          <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={onRetry}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Check again
          </button>
        )}
        {complete && (
          <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={onViewInvoices}>
            <FileText className="h-4 w-4" aria-hidden="true" /> View invoices
          </button>
        )}
      </div>
    </Panel>
  );
}

function CheckoutDialog({
  invoice,
  service,
  onClose,
  onConfirm,
  onSessionExpired,
}: {
  invoice: CustomerInvoice;
  service: CustomerPortalService;
  onClose: () => void;
  onConfirm: (provider: CustomerGatewayProvider) => Promise<void>;
  onSessionExpired: () => void;
}) {
  const [provider, setProvider] = useState<CustomerGatewayProvider | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!provider || busy) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm(provider);
    } catch (cause) {
      if (cause instanceof BackendApiError && cause.status === 401) {
        onSessionExpired();
        return;
      }
      setError(cause instanceof Error ? cause.message : "Checkout could not be started.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-[calc(100vw-2rem)] overflow-y-auto border-[#334155] bg-[#1E293B] p-5 text-slate-100 sm:max-w-lg sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-xl text-white">Pay invoice securely</DialogTitle>
          <DialogDescription className="text-slate-400">
            Choose a verified gateway. You will be redirected to complete payment; no card details
            are collected here.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={`${MONO_CLASS} break-all text-sm text-[#7DD3FC]`}>
              {invoice.taxInvoiceNumber ?? invoice.number}
            </span>
            <StatusPill value={invoice.effectiveStatus} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {invoice.period ?? "Billing period not recorded"} ·{" "}
            {service.pppoeUsername ?? "PPPoE line"}
          </p>
        </div>

        <dl className="space-y-2 rounded-lg border border-[#334155] p-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-slate-400">Base Fee</dt>
            <dd className={MONO_CLASS}>{money(invoice.amount)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-slate-400">SD</dt>
            <dd className={MONO_CLASS}>{money(invoice.sdAmount)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-slate-400">VAT</dt>
            <dd className={MONO_CLASS}>{money(invoice.vatAmount)}</dd>
          </div>
          {Number(invoice.levyAmount) !== 0 && (
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-400">Levy</dt>
              <dd className={MONO_CLASS}>{money(invoice.levyAmount)}</dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-4">
            <dt className="text-slate-400">Credit Applied</dt>
            <dd className={`${MONO_CLASS} text-[#6EE7B7]`}>{money(invoice.creditedAmount)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 border-t border-[#334155] pt-3">
            <dt className="font-semibold text-slate-100">Net Payable</dt>
            <dd className={`${MONO_CLASS} text-lg font-bold text-[#7DD3FC]`}>
              {money(invoice.dueAmount)}
            </dd>
          </div>
        </dl>

        <fieldset>
          <legend className="text-sm font-medium text-slate-200">Payment method</legend>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {PROVIDERS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={provider === option.id}
                onClick={() => setProvider(option.id)}
                disabled={busy}
                className={`rounded-lg border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9] disabled:opacity-50 ${
                  provider === option.id
                    ? `${option.className} ring-1 ring-current`
                    : "border-[#334155] bg-[#0F172A] text-slate-300 hover:border-[#64748B]"
                }`}
              >
                <span className="block text-sm font-semibold">{option.label}</span>
                <span className="mt-0.5 block text-[11px] opacity-75">{option.detail}</span>
              </button>
            ))}
          </div>
        </fieldset>

        {error && (
          <p
            className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-sm text-[#FCA5A5]"
            role="alert"
          >
            {error}
          </p>
        )}

        <button
          type="button"
          className={`${PRIMARY_BUTTON_CLASS} w-full`}
          disabled={!provider || busy}
          onClick={() => void submit()}
        >
          {busy ? (
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <LockKeyhole className="h-4 w-4" aria-hidden="true" />
          )}
          {busy
            ? "Starting secure checkout…"
            : `Continue with ${provider ? PROVIDERS.find((item) => item.id === provider)?.label : "gateway"}`}
        </button>
        <p className="flex items-center justify-center gap-1.5 text-center text-[11px] text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          Payment is confirmed only after server-side gateway verification.
        </p>
      </DialogContent>
    </Dialog>
  );
}

function InvoiceTable({
  invoices,
  loading,
  error,
  downloadingId,
  compact,
  page,
  totalPages,
  onPageChange,
  onPay,
  onDownload,
  canPay,
}: {
  invoices: CustomerInvoice[];
  loading: boolean;
  error: string;
  downloadingId: string | null;
  compact?: boolean;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPay: (invoice: CustomerInvoice) => void;
  onDownload: (invoice: CustomerInvoice) => void;
  canPay: (invoice: CustomerInvoice) => boolean;
}) {
  if (loading && invoices.length === 0) {
    return (
      <div className="space-y-2" aria-label="Loading invoices">
        {[0, 1, 2].map((item) => (
          <div
            key={item}
            className="h-16 animate-pulse rounded-lg border border-[#334155] bg-[#0F172A]"
          />
        ))}
      </div>
    );
  }
  if (error && invoices.length === 0) {
    return (
      <p className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 text-sm text-[#FCA5A5]">
        {error}
      </p>
    );
  }
  if (invoices.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[#475569] p-6 text-center text-sm text-slate-400">
        No invoices match this view.
      </div>
    );
  }

  return (
    <div>
      <div className="hidden overflow-x-auto rounded-lg border border-[#334155] md:block">
        <table className="w-full min-w-[940px] text-left text-sm">
          <thead className="bg-[#0F172A] text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="p-3">Invoice / cycle</th>
              <th className="p-3">SD / VAT</th>
              <th className="p-3">Total</th>
              <th className="p-3">Net due</th>
              <th className="p-3">Status</th>
              <th className="p-3">Gateway TrxID</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id} className="border-t border-[#334155] align-top">
                <td className="p-3">
                  <p className={`${MONO_CLASS} break-all font-medium text-[#7DD3FC]`}>
                    {invoice.taxInvoiceNumber ?? invoice.number}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {invoice.period ?? "Cycle not recorded"}
                  </p>
                </td>
                <td className={`${MONO_CLASS} p-3 text-xs text-slate-300`}>
                  SD {money(invoice.sdAmount)}
                  <br />
                  VAT {money(invoice.vatAmount)}
                </td>
                <td className={`${MONO_CLASS} whitespace-nowrap p-3`}>{money(invoice.total)}</td>
                <td className={`${MONO_CLASS} whitespace-nowrap p-3 font-semibold`}>
                  {money(invoice.dueAmount)}
                </td>
                <td className="p-3">
                  <StatusPill value={invoice.effectiveStatus} />
                </td>
                <td className={`${MONO_CLASS} max-w-[190px] break-all p-3 text-xs text-slate-400`}>
                  {invoice.gatewayTransactionId ?? "—"}
                </td>
                <td className="p-3">
                  <div className="flex flex-wrap gap-2">
                    {canPay(invoice) && (
                      <button
                        type="button"
                        className={`${PRIMARY_BUTTON_CLASS} min-h-8 px-2.5 py-1 text-xs`}
                        onClick={() => onPay(invoice)}
                      >
                        <CreditCard className="h-3.5 w-3.5" aria-hidden="true" /> Pay now
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${SECONDARY_BUTTON_CLASS} min-h-8 px-2.5 py-1 text-xs`}
                      onClick={() => onDownload(invoice)}
                      disabled={downloadingId === invoice.id}
                    >
                      {downloadingId === invoice.id ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      PDF
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-3 md:hidden">
        {invoices.map((invoice) => (
          <article key={invoice.id} className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className={`${MONO_CLASS} min-w-0 break-all text-sm font-semibold text-[#7DD3FC]`}>
                {invoice.taxInvoiceNumber ?? invoice.number}
              </p>
              <StatusPill value={invoice.effectiveStatus} />
            </div>
            <p className="mt-1 text-xs text-slate-500">{invoice.period ?? "Cycle not recorded"}</p>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <Detail label="Base fee">
                <span className={MONO_CLASS}>{money(invoice.amount)}</span>
              </Detail>
              <Detail label="SD / VAT">
                <span className={MONO_CLASS}>
                  {money(invoice.sdAmount)} / {money(invoice.vatAmount)}
                </span>
              </Detail>
              <Detail label="Total">
                <span className={MONO_CLASS}>{money(invoice.total)}</span>
              </Detail>
              <Detail label="Net due">
                <span className={`${MONO_CLASS} font-semibold`}>{money(invoice.dueAmount)}</span>
              </Detail>
            </dl>
            <p className={`${MONO_CLASS} mt-3 break-all text-[11px] text-slate-500`}>
              TrxID: {invoice.gatewayTransactionId ?? "—"}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {canPay(invoice) && (
                <button
                  type="button"
                  className={`${PRIMARY_BUTTON_CLASS} min-h-9 px-3 py-1.5 text-xs`}
                  onClick={() => onPay(invoice)}
                >
                  <CreditCard className="h-3.5 w-3.5" aria-hidden="true" /> Pay now
                </button>
              )}
              <button
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} min-h-9 px-3 py-1.5 text-xs`}
                onClick={() => onDownload(invoice)}
                disabled={downloadingId === invoice.id}
              >
                {downloadingId === invoice.id ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                PDF
              </button>
            </div>
          </article>
        ))}
      </div>

      {!compact && totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between gap-3">
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Previous
          </button>
          <span className={`${MONO_CLASS} text-xs text-slate-400`}>
            Page {page} / {totalPages}
          </span>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => onPageChange(page + 1)}
            disabled={page >= totalPages}
          >
            Next <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function PaymentHistory({ snapshot }: { snapshot: CustomerPortalSnapshot }) {
  if (snapshot.payments.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[#475569] p-6 text-center text-sm text-slate-400">
        No completed payment records are linked to this account.
      </div>
    );
  }
  return (
    <div>
      <div className="hidden overflow-x-auto rounded-lg border border-[#334155] md:block">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="bg-[#0F172A] text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="p-3">Payment</th>
              <th className="p-3">Invoice</th>
              <th className="p-3">Method</th>
              <th className="p-3">Amount</th>
              <th className="p-3">Status</th>
              <th className="p-3">Paid at</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.payments.map((payment) => (
              <tr key={payment.id} className="border-t border-[#334155]">
                <td className={`${MONO_CLASS} p-3 break-all text-[#7DD3FC]`}>{payment.number}</td>
                <td className={`${MONO_CLASS} p-3 break-all`}>{payment.invoiceNumber ?? "—"}</td>
                <td className="p-3">{payment.method ?? "—"}</td>
                <td className={`${MONO_CLASS} p-3 whitespace-nowrap`}>{money(payment.amount)}</td>
                <td className="p-3">
                  <StatusPill value={payment.status} />
                </td>
                <td className="p-3 text-xs text-slate-400">{formatDate(payment.paidAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-3 md:hidden">
        {snapshot.payments.map((payment) => (
          <article key={payment.id} className="rounded-lg border border-[#334155] bg-[#0F172A] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className={`${MONO_CLASS} break-all text-sm text-[#7DD3FC]`}>{payment.number}</p>
              <StatusPill value={payment.status} />
            </div>
            <p className={`${MONO_CLASS} mt-2 text-sm`}>{money(payment.amount)}</p>
            <p className="mt-1 text-xs text-slate-500">
              {payment.method ?? "Method not recorded"} · {formatDate(payment.paidAt)}
            </p>
            <p className={`${MONO_CLASS} mt-2 break-all text-xs text-slate-400`}>
              {payment.invoiceNumber ?? "Invoice not linked"}
            </p>
          </article>
        ))}
      </div>
    </div>
  );
}

export function SubscriberSelfCareWorkspace({
  snapshot,
  section,
  initialPaymentIntentId,
  onRefresh,
  onSessionExpired,
  onSectionChange,
}: SubscriberSelfCareWorkspaceProps) {
  const now = useCountdownClock();
  const primaryService =
    snapshot.services.find((service) => service.id === snapshot.primaryServiceId) ??
    snapshot.services[0] ??
    null;
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>("ALL");
  const [page, setPage] = useState(1);
  const [invoices, setInvoices] = useState<CustomerInvoice[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState("");
  const [invoiceReload, setInvoiceReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<{
    invoice: CustomerInvoice;
    service: CustomerPortalService;
  } | null>(null);
  const [activeIntentId, setActiveIntentId] = useState<string | null>(null);
  const [pollRun, setPollRun] = useState(0);
  const [tracker, setTracker] = useState<CustomerPaymentIntent | null>(null);
  const [trackerError, setTrackerError] = useState("");
  const [polling, setPolling] = useState(false);
  const [usage, setUsage] = useState<CustomerPortalUsage | null>(null);
  const [usageError, setUsageError] = useState("");
  const [usageLoading, setUsageLoading] = useState(false);
  const [outages, setOutages] = useState<CustomerPortalOutage[]>([]);
  const [outageError, setOutageError] = useState("");
  const [packages, setPackages] = useState<Array<{ id: string; name: string; speed: string | null; price: number | string | null }>>([]);
  const [selectedPackageId, setSelectedPackageId] = useState("");
  const [changeNote, setChangeNote] = useState("");
  const [changeBusy, setChangeBusy] = useState(false);
  const [changeNotice, setChangeNotice] = useState("");
  const refreshRef = useRef(onRefresh);
  const sessionExpiredRef = useRef(onSessionExpired);
  refreshRef.current = onRefresh;
  sessionExpiredRef.current = onSessionExpired;

  const invoiceLimit = section === "Overview" ? 5 : 10;
  const totalPages = Math.max(1, Math.ceil(invoiceTotal / invoiceLimit));
  const activeServices = snapshot.services.filter(
    (service) => service.status.toUpperCase() === "ACTIVE",
  ).length;

  const startTracking = useCallback((intentId: string) => {
    const normalized = intentId.trim();
    if (!normalized) return;
    storePaymentIntent(normalized);
    setTracker(null);
    setTrackerError("");
    setPolling(true);
    setActiveIntentId(normalized);
    setPollRun((current) => current + 1);
  }, []);

  useEffect(() => {
    const requested = initialPaymentIntentId?.trim() || readStoredPaymentIntent();
    if (requested) startTracking(requested);
  }, [initialPaymentIntentId, startTracking]);

  useEffect(() => {
    setPage(1);
  }, [section, invoiceFilter]);

  useEffect(() => {
    let cancelled = false;
    if (section === "Usage") {
      setUsageLoading(true);
      setUsageError("");
      void backendApi.customerPortal.usage()
        .then((response) => { if (!cancelled) setUsage(response.data); })
        .catch((cause: unknown) => {
          if (cancelled) return;
          if (cause instanceof BackendApiError && cause.status === 401) sessionExpiredRef.current();
          else setUsageError(cause instanceof Error ? cause.message : "Usage could not be loaded.");
        })
        .finally(() => { if (!cancelled) setUsageLoading(false); });
    }
    if (section === "Outages") {
      setOutageError("");
      void backendApi.customerPortal.outages()
        .then((response) => { if (!cancelled) setOutages(response.data ?? []); })
        .catch((cause: unknown) => {
          if (cancelled) return;
          if (cause instanceof BackendApiError && cause.status === 401) sessionExpiredRef.current();
          else setOutageError(cause instanceof Error ? cause.message : "Network notices could not be loaded.");
        });
    }
    return () => { cancelled = true; };
  }, [section]);

  useEffect(() => {
    if (section !== "Services" || packages.length > 0) return;
    void backendApi.websitePublic.packages().then((response) => {
      setPackages(response.data ?? []);
      setSelectedPackageId(response.data?.[0]?.id ?? "");
    }).catch(() => setPackages([]));
  }, [packages.length, section]);

  async function submitServiceChange(event: FormEvent<HTMLFormElement>, serviceId: string) {
    event.preventDefault();
    if (!selectedPackageId) return;
    setChangeBusy(true);
    setChangeNotice("");
    setError("");
    try {
      const response = await backendApi.customerPortal.requestServiceChange(serviceId, {
        packageId: selectedPackageId,
        ...(changeNote.trim() ? { note: changeNote.trim() } : {}),
      });
      setChangeNotice(`Request ${response.data.businessId} was submitted. Support will review it before any package change.`);
      setChangeNote("");
    } catch (cause) {
      if (cause instanceof BackendApiError && cause.status === 401) sessionExpiredRef.current();
      else setError(cause instanceof Error ? cause.message : "The package change request could not be submitted.");
    } finally {
      setChangeBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setInvoicesLoading(true);
    setInvoiceError("");
    const status: CustomerInvoiceStatusFilter | undefined =
      invoiceFilter === "ALL" ? undefined : invoiceFilter;
    void backendApi.subscriberSelfCare
      .fetchMyInvoices({ status, page, limit: invoiceLimit })
      .then((result) => {
        if (cancelled) return;
        setInvoices(result.data ?? []);
        setInvoiceTotal(result.total ?? result.data?.length ?? 0);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (cause instanceof BackendApiError && cause.status === 401) {
          sessionExpiredRef.current();
          return;
        }
        setInvoiceError(
          cause instanceof Error ? cause.message : "Invoices could not be loaded. Please retry.",
        );
      })
      .finally(() => {
        if (!cancelled) setInvoicesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [invoiceFilter, invoiceLimit, invoiceReload, page]);

  useEffect(() => {
    if (!invoicesLoading && invoiceTotal > 0 && page > totalPages) setPage(totalPages);
  }, [invoiceTotal, invoicesLoading, page, totalPages]);

  useEffect(() => {
    if (!activeIntentId) return;
    let cancelled = false;
    let attempt = 0;
    let timer: number | undefined;

    async function poll() {
      attempt += 1;
      try {
        const result = await backendApi.subscriberSelfCare.fetchPaymentIntentStatus(
          activeIntentId!,
        );
        if (cancelled) return;
        if (!result.data) throw new Error("The payment status response was incomplete.");
        const intent = result.data;
        setTracker(intent);
        setTrackerError("");
        const complete =
          intent.steps.gatewayVerified && intent.steps.invoicePaid && intent.steps.pppoEReactivated;
        const terminal = ["FAILED", "EXPIRED", "REFUNDED"].includes(intent.status);
        if (complete || terminal || attempt >= 10) {
          setPolling(false);
          if (complete) {
            clearStoredPaymentIntent();
            setInvoiceReload((current) => current + 1);
            void refreshRef.current();
          } else if (terminal) {
            clearStoredPaymentIntent();
            setTrackerError(
              `Payment status is ${statusLabel(intent.status).toLowerCase()}. Contact support if you were charged.`,
            );
          } else {
            setTrackerError(
              "The payment is still pending after 30 seconds. Use Check again; the gateway webhook may take a little longer.",
            );
          }
          return;
        }
        timer = window.setTimeout(() => void poll(), 3000);
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof BackendApiError && cause.status === 401) {
          setPolling(false);
          sessionExpiredRef.current();
          return;
        }
        if (attempt >= 10) {
          setPolling(false);
          setTrackerError(
            cause instanceof Error
              ? `${cause.message} Use Check again to retry secure verification.`
              : "Payment status could not be verified. Use Check again to retry.",
          );
          return;
        }
        setTrackerError(
          cause instanceof Error ? cause.message : "Status check failed; retrying shortly.",
        );
        timer = window.setTimeout(() => void poll(), 3000);
      }
    }

    setPolling(true);
    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeIntentId, pollRun]);

  async function refreshNow() {
    setRefreshing(true);
    setError("");
    try {
      await onRefresh();
      setInvoiceReload((current) => current + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The portal could not be refreshed.");
    } finally {
      setRefreshing(false);
    }
  }

  function serviceForInvoice(invoice: CustomerInvoice): CustomerPortalService | null {
    return (
      snapshot.services.find(
        (service) =>
          invoice.packageName &&
          service.packageName?.toLowerCase() === invoice.packageName.toLowerCase(),
      ) ??
      primaryService ??
      null
    );
  }

  function canPay(invoice: CustomerInvoice): boolean {
    return (
      invoice.dueAmount > 0 &&
      !["PAID", "CREDITED"].includes(invoice.effectiveStatus.toUpperCase()) &&
      Boolean(serviceForInvoice(invoice))
    );
  }

  function openCheckout(invoice: CustomerInvoice) {
    const service = serviceForInvoice(invoice);
    if (!service) {
      setError("A customer service is required before online payment can be started.");
      return;
    }
    setError("");
    setCheckout({ invoice, service });
  }

  async function confirmCheckout(provider: CustomerGatewayProvider) {
    if (!checkout) return;
    const result = await backendApi.subscriberSelfCare.initiateCustomerGatewayCheckout(
      {
        invoiceId: checkout.invoice.id,
        customerServiceId: checkout.service.id,
        provider,
      },
      crypto.randomUUID(),
    );
    if (!result.data?.redirectUrl) {
      throw new Error("The gateway did not return a secure checkout URL.");
    }
    const redirectUrl = new URL(result.data.redirectUrl);
    if (redirectUrl.protocol !== "https:" && redirectUrl.protocol !== "http:") {
      throw new Error("The gateway returned an unsupported checkout URL.");
    }
    storePaymentIntent(result.data.id);
    setCheckout(null);
    window.location.assign(redirectUrl.toString());
  }

  async function downloadInvoice(invoice: CustomerInvoice) {
    setDownloadingId(invoice.id);
    setError("");
    try {
      await backendApi.subscriberSelfCare.downloadTaxInvoicePdf(invoice.id);
    } catch (cause) {
      if (cause instanceof BackendApiError && cause.status === 401) {
        sessionExpiredRef.current();
        return;
      }
      setError(cause instanceof Error ? cause.message : "The invoice PDF could not be downloaded.");
    } finally {
      setDownloadingId(null);
    }
  }

  function closeTracker() {
    setActiveIntentId(null);
    setTracker(null);
    setTrackerError("");
    setPolling(false);
    clearStoredPaymentIntent();
  }

  const invoiceTable = (
    <InvoiceTable
      invoices={invoices}
      loading={invoicesLoading}
      error={invoiceError}
      downloadingId={downloadingId}
      compact={section === "Overview"}
      page={page}
      totalPages={totalPages}
      onPageChange={setPage}
      onPay={openCheckout}
      onDownload={(invoice) => void downloadInvoice(invoice)}
      canPay={canPay}
    />
  );

  return (
    <div className="space-y-5 text-slate-100">
      {error && (
        <div
          className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-sm text-[#FCA5A5]"
          role="alert"
        >
          {error}
        </div>
      )}

      {activeIntentId && (
        <PaymentTracker
          intent={tracker}
          polling={polling}
          error={trackerError}
          onClose={closeTracker}
          onRetry={() => setPollRun((current) => current + 1)}
          onViewInvoices={() => onSectionChange("Invoices")}
        />
      )}

      {snapshot.pendingPaymentIntent &&
        snapshot.pendingPaymentIntent.id !== activeIntentId &&
        snapshot.pendingPaymentIntent.businessId !== activeIntentId && (
          <Panel className="flex flex-wrap items-center justify-between gap-3 border-[#F59E0B]/40 bg-[#F59E0B]/10">
            <div className="flex items-start gap-3">
              <Clock3 className="mt-0.5 h-5 w-5 shrink-0 text-[#FCD34D]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#FDE68A]">
                  Checkout verification pending
                </p>
                <p className={`${MONO_CLASS} mt-1 text-xs text-slate-300`}>
                  {snapshot.pendingPaymentIntent.provider} ·{" "}
                  {money(snapshot.pendingPaymentIntent.amount)} ·{" "}
                  {snapshot.pendingPaymentIntent.businessId}
                </p>
              </div>
            </div>
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              onClick={() => startTracking(snapshot.pendingPaymentIntent!.id)}
            >
              <Activity className="h-4 w-4" aria-hidden="true" /> Track payment
            </button>
          </Panel>
        )}

      {section === "Overview" && (
        <>
          {primaryService ? (
            <ConnectionHero
              service={primaryService}
              now={now}
              refreshing={refreshing}
              onRefresh={() => void refreshNow()}
            />
          ) : (
            <Panel>
              <SectionHeading
                title="No service linked"
                detail="Contact support if you expected an active internet service."
              />
            </Panel>
          )}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label="Outstanding"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.totalOutstanding)}</span>}
              detail={snapshot.billing.status}
            />
            <MetricCard
              label="Overdue"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.overdueAmount)}</span>}
              detail="Verified billing balance"
            />
            <MetricCard
              label="Active services"
              value={String(activeServices)}
              detail={snapshot.customer.id}
            />
            <MetricCard
              label="Connection"
              value={<StatusPill value={snapshot.connectionMonitoring.status} />}
              detail={snapshot.connectionMonitoring.message}
            />
          </div>
          <div className="grid gap-5 xl:grid-cols-[1.35fr_0.65fr]">
            <Panel>
              <SectionHeading
                title="Recent tax invoices"
                detail="Pay online or download the verified PDF."
              />
              {invoiceTable}
            </Panel>
            <Panel>
              <SectionHeading title="Line details" detail="Stored RADIUS and optical records." />
              {primaryService ? (
                <ServiceFacts service={primaryService} />
              ) : (
                <p className="text-sm text-slate-400">No service details available.</p>
              )}
            </Panel>
          </div>
        </>
      )}

      {section === "Services" && (
        <>
          {primaryService && (
            <ConnectionHero
              service={primaryService}
              now={now}
              refreshing={refreshing}
              onRefresh={() => void refreshNow()}
            />
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {snapshot.services.map((service) => (
              <div key={service.id} className="space-y-4">
                <ServiceCard service={service} now={now} />
                <Panel>
                  <SectionHeading title="Request a package change" detail="Your current service stays active until the ISP reviews and approves the request." />
                  <form className="space-y-3" onSubmit={(event) => void submitServiceChange(event, service.id)}>
                    <label className="block text-sm text-slate-300">New package
                      <select required value={selectedPackageId} onChange={(event) => setSelectedPackageId(event.target.value)} className="mt-1 w-full rounded-lg border border-[#334155] bg-[#0F172A] px-3 py-2 text-slate-100">
                        {packages.length === 0 && <option value="">No packages available</option>}
                        {packages.filter((item) => item.name !== service.packageName).map((item) => <option key={item.id} value={item.id}>{item.name}{item.speed ? ` · ${item.speed}` : ""}</option>)}
                      </select>
                    </label>
                    <label className="block text-sm text-slate-300">Note (optional)
                      <textarea value={changeNote} onChange={(event) => setChangeNote(event.target.value)} maxLength={2000} rows={2} className="mt-1 w-full rounded-lg border border-[#334155] bg-[#0F172A] px-3 py-2 text-slate-100" />
                    </label>
                    <button type="submit" disabled={changeBusy || !selectedPackageId} className={PRIMARY_BUTTON_CLASS}>{changeBusy ? "Submitting…" : "Submit for review"}</button>
                  </form>
                  {changeNotice && <p role="status" className="mt-3 text-sm text-emerald-300">{changeNotice}</p>}
                </Panel>
              </div>
            ))}
          </div>
          {snapshot.services.length === 0 && (
            <Panel>
              <p className="text-sm text-slate-400">
                No services are linked to this customer account.
              </p>
            </Panel>
          )}
        </>
      )}

      {section === "Usage" && (
        <>
          <Panel>
            <SectionHeading title="Internet usage" detail="Latest cumulative counters are counted once per RADIUS session started in the last 30 days, avoiding repeated interim snapshots. Missing accounting data is not estimated." />
            {usageLoading ? <p className="text-sm text-slate-400">Loading usage records…</p> : usageError ? <p role="alert" className="text-sm text-rose-300">{usageError}</p> : usage ? (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <MetricCard label="Total transferred" value={<span className={MONO_CLASS}>{formatUsageBytes(usage.totalBytes)}</span>} />
                  <MetricCard label="RADIUS bytes in" value={<span className={MONO_CLASS}>{formatUsageBytes(usage.bytesIn)}</span>} />
                  <MetricCard label="RADIUS bytes out" value={<span className={MONO_CLASS}>{formatUsageBytes(usage.bytesOut)}</span>} />
                </div>
                <p className="mt-3 text-xs text-slate-500">{new Date(usage.from).toLocaleDateString()} – {new Date(usage.to).toLocaleDateString()} · {usage.recordCount.toLocaleString()} sessions from {usage.sourceRecordCount.toLocaleString()} accounting snapshots</p>
                <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="py-2">Session start date</th><th className="py-2">Bytes in</th><th className="py-2">Bytes out</th><th className="py-2">Total</th></tr></thead><tbody>{[...usage.daily].reverse().map((day) => <tr key={day.date} className="border-t border-[#334155]"><td className="py-2">{day.date}</td><td className="py-2 font-mono">{formatUsageBytes(day.bytesIn)}</td><td className="py-2 font-mono">{formatUsageBytes(day.bytesOut)}</td><td className="py-2 font-mono">{formatUsageBytes(day.totalBytes)}</td></tr>)}</tbody></table></div>
                {usage.dailyTruncated && <p className="mt-3 text-xs text-amber-300">The source query reached its 20,000-record cap. Session totals and day groups may be incomplete for this period.</p>}
                {usage.recordCount === 0 && <p className="mt-3 text-sm text-amber-300">No usage records were recorded in this period.</p>}
              </>
            ) : <p className="text-sm text-slate-400">Usage data is unavailable.</p>}
          </Panel>
        </>
      )}

      {section === "Outages" && (
        <Panel>
          <SectionHeading title="Service-area network notices" detail="Active incidents are matched through your installed ONU and POP. Incidents without a POP association cannot be matched to your service." />
          {outageError ? <p role="alert" className="text-sm text-rose-300">{outageError}</p> : outages.length === 0 ? <p className="text-sm text-slate-400">No active POP-level incidents currently match your installed service.</p> : <div className="space-y-3">{outages.map((outage) => <article key={outage.id} className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{outage.title}</h3><span className="rounded-full border border-amber-300/40 px-2 py-1 text-xs uppercase text-amber-200">{outage.severity} · {outage.status}</span></div><p className="mt-2 text-sm text-slate-300">{outage.pop ?? "Network area"}{outage.area ? ` · ${outage.area}` : ""} · started {new Date(outage.startedAt).toLocaleString()}</p><p className="mt-1 text-xs text-slate-500">Incident {outage.number}</p></article>)}</div>}
        </Panel>
      )}

      {section === "Invoices" && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricCard
              label="Total outstanding"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.totalOutstanding)}</span>}
            />
            <MetricCard
              label="Overdue amount"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.overdueAmount)}</span>}
            />
            <MetricCard
              label="Invoices in view"
              value={<span className={MONO_CLASS}>{invoiceTotal}</span>}
            />
          </div>
          <Panel>
            <SectionHeading
              title="Tax invoice & payment ledger"
              detail="Invoice tax components, verified gateway transaction IDs, and PDF downloads."
            />
            <div className="mb-4 flex flex-wrap gap-2" aria-label="Filter invoices">
              {(["ALL", "UNPAID", "PAID", "OVERDUE"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={invoiceFilter === filter}
                  onClick={() => setInvoiceFilter(filter)}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9] ${
                    invoiceFilter === filter
                      ? "border-[#0EA5E9] bg-[#0EA5E9]/15 text-[#7DD3FC]"
                      : "border-[#334155] bg-[#0F172A] text-slate-400 hover:border-[#64748B]"
                  }`}
                >
                  {filter === "ALL" ? "All invoices" : statusLabel(filter)}
                </button>
              ))}
              <button
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} ml-auto min-h-8 px-2.5 py-1 text-xs`}
                onClick={() => void refreshNow()}
                disabled={refreshing}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                Refresh
              </button>
            </div>
            {invoiceTable}
          </Panel>
        </>
      )}

      {section === "Payments" && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricCard
              label="Outstanding"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.totalOutstanding)}</span>}
            />
            <MetricCard
              label="Overdue"
              value={<span className={MONO_CLASS}>{money(snapshot.billing.overdueAmount)}</span>}
            />
            <MetricCard
              label="Payment records"
              value={<span className={MONO_CLASS}>{snapshot.payments.length}</span>}
            />
          </div>
          <Panel>
            <SectionHeading
              title="Payment history"
              detail="Only verified customer-owned payment records are shown."
            />
            <PaymentHistory snapshot={snapshot} />
          </Panel>
          <Panel>
            <SectionHeading
              title="Invoices & gateway transactions"
              detail="Use Pay now to renew through bKash, Nagad, or SSLCommerz."
            />
            {invoiceTable}
          </Panel>
        </>
      )}

      {checkout && (
        <CheckoutDialog
          invoice={checkout.invoice}
          service={checkout.service}
          onClose={() => setCheckout(null)}
          onConfirm={confirmCheckout}
          onSessionExpired={onSessionExpired}
        />
      )}
    </div>
  );
}
