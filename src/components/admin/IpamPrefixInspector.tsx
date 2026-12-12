import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Clock3,
  Cpu,
  Link2,
  LoaderCircle,
  Plus,
  RadioTower,
  ShieldAlert,
  UserRoundCheck,
} from "lucide-react";

import {
  backendApi,
  type IpamPrefixRecord,
  type IpamPrefixUtilizationSummary,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import { NocBadge, NocButton, NocError, NocLoading, nocMonoClass } from "@/components/admin/NocUi";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatDateTime } from "@/components/admin/noc-utils";
import {
  buildPrefixMap,
  bigIntRatio,
  canCarveChild,
  delegationLengths,
  firstFramedAddress,
  formatBigInt,
  formatCapacity,
  formatCooldown,
  formatHexBoundary,
  formatPercentage,
  isQuarantineExpired,
  roleLabels,
  statusTones,
} from "@/components/admin/ipam-utils";

type CustomerOption = {
  id: string;
  businessId: string;
  fullName: string;
  mobile: string;
  status: string;
};

type CustomerDetail = CustomerOption & {
  services: Array<{
    id: string;
    serviceType: string;
    packageName: string | null;
    status: string | null;
  }>;
};

type RadiusEntitlement = {
  id: string;
  customerServiceId: string | null;
  radiusUsername: string | null;
  radiusProfileName: string | null;
  prefixAllocationId: string | null;
  framedIpAddress: string | null;
  framedIpv6Prefix: string | null;
  delegatedIpv6Prefix: string | null;
  radiusPoolName: string | null;
  state: string;
};

const mapColors = {
  AVAILABLE: "bg-[#10B981]",
  ALLOCATED: "bg-[#0EA5E9]",
  RESERVED: "bg-[#F59E0B]",
  QUARANTINED: "bg-[#EF4444]",
};

function unwrap<T>(response: { data?: T }): T {
  if (response.data === undefined) throw new Error("The IPAM API response did not contain data.");
  return response.data;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 border-b border-[#334155]/70 py-2 last:border-b-0">
      <dt className="text-[0.58rem] uppercase tracking-[0.1em] text-slate-500">{label}</dt>
      <dd
        className={cn("mt-0.5 truncate text-[0.7rem] text-slate-200", mono && nocMonoClass)}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

export function IpamPrefixInspector({
  prefix,
  prefixes,
  popName,
  canManage,
  canAllocate,
  canReadCustomers,
  canReadRadius,
  releasing,
  onRelease,
  onCarve,
  onDelegate,
  onCustomerResolved,
}: {
  prefix: IpamPrefixRecord | null;
  prefixes: IpamPrefixRecord[];
  popName?: string | undefined;
  canManage: boolean;
  canAllocate: boolean;
  canReadCustomers: boolean;
  canReadRadius: boolean;
  releasing: boolean;
  onRelease: (prefix: IpamPrefixRecord, reason: string) => Promise<void>;
  onCarve: (prefix: IpamPrefixRecord) => void;
  onDelegate: (prefix: IpamPrefixRecord) => void;
  onCustomerResolved: (customerId: string, name: string) => void;
}) {
  const [summary, setSummary] = useState<IpamPrefixUtilizationSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [entitlement, setEntitlement] = useState<RadiusEntitlement | null>(null);
  const [radiusLoading, setRadiusLoading] = useState(false);
  const [radiusError, setRadiusError] = useState<string | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseReason, setReleaseReason] = useState("");
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!prefix) {
      setSummary(null);
      setCustomer(null);
      setEntitlement(null);
      return;
    }
    let active = true;
    setSummaryLoading(true);
    setSummaryError(null);
    void backendApi.ipam
      .fetchPrefixUtilizationSummary(prefix.id)
      .then((response) => {
        if (active) setSummary(unwrap(response));
      })
      .catch((error) => {
        if (active) setSummaryError(errorMessage(error, "Unable to load prefix utilization."));
      })
      .finally(() => {
        if (active) setSummaryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [prefix, reloadKey]);

  useEffect(() => {
    setCustomer(null);
    setCustomerError(null);
    if (!prefix?.customer_id || !canReadCustomers) return;
    let active = true;
    void backendApi.customers
      .get<{ data?: CustomerDetail }>(prefix.customer_id)
      .then((response) => {
        if (!active || !response.data) return;
        setCustomer(response.data);
        onCustomerResolved(response.data.id, response.data.fullName);
      })
      .catch((error) => {
        if (active) setCustomerError(errorMessage(error, "Unable to load the linked customer."));
      });
    return () => {
      active = false;
    };
  }, [canReadCustomers, onCustomerResolved, prefix?.customer_id]);

  useEffect(() => {
    setEntitlement(null);
    setRadiusError(null);
    if (!prefix?.customer_id || !canReadRadius) return;
    let active = true;
    setRadiusLoading(true);
    async function loadEntitlement() {
      if (!prefix?.customer_id) return;
      let page = 1;
      while (active) {
        const response = await backendApi.radius.listEntitlements<RadiusEntitlement>({
          customer: prefix.customer_id,
          page,
          limit: 100,
        });
        const rows = response.data ?? [];
        const match = rows.find((row) => row.prefixAllocationId === prefix.id);
        if (match) {
          if (active) setEntitlement(match);
          return;
        }
        if (rows.length === 0 || page * 100 >= (response.total ?? rows.length)) return;
        page += 1;
      }
    }
    void loadEntitlement()
      .catch((error) => {
        if (active) setRadiusError(errorMessage(error, "Unable to load RADIUS bindings."));
      })
      .finally(() => {
        if (active) setRadiusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canReadRadius, prefix?.customer_id, prefix?.id, reloadKey]);

  const mapSegments = useMemo(
    () => (prefix ? buildPrefixMap(prefix, prefixes) : []),
    [prefix, prefixes],
  );
  const mapTotalCapacity = useMemo(
    () => mapSegments.reduce((sum, segment) => sum + segment.capacity, 0n),
    [mapSegments],
  );
  const childCount = useMemo(
    () => (prefix ? prefixes.filter((item) => item.parent_prefix_id === prefix.id).length : 0),
    [prefix, prefixes],
  );

  if (!prefix) {
    return (
      <div className="flex min-h-[420px] flex-col items-center justify-center px-6 text-center">
        <span className="grid h-11 w-11 place-items-center rounded-full border border-[#334155] bg-[#0F172A] text-slate-500">
          <Cpu className="h-5 w-5" />
        </span>
        <h3 className="mt-4 text-sm font-semibold text-slate-200">Select a prefix to inspect</h3>
        <p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">
          Capacity, contiguous free ranges, subscriber links, and RADIUS reply attributes appear
          here.
        </p>
      </div>
    );
  }

  const expired = isQuarantineExpired(prefix);
  const service = customer?.services.find((item) => item.id === prefix.customer_service_id) ?? null;
  const canRelease =
    canAllocate &&
    !releasing &&
    childCount === 0 &&
    (prefix.status === "ALLOCATED" || prefix.status === "RESERVED");
  const expectedFramed = firstFramedAddress(prefix);
  const showExpectedBinding = Boolean(prefix.customer_id) && prefix.status !== "QUARANTINED";
  const framedIp = entitlement?.framedIpAddress ?? (showExpectedBinding ? expectedFramed : "—");
  const delegatedPrefix =
    entitlement?.delegatedIpv6Prefix ??
    (showExpectedBinding && prefix.family === "IPV6" && prefix.role === "PD_DELEGATION"
      ? prefix.cidr
      : null);
  const framedIpv6Prefix =
    entitlement?.framedIpv6Prefix ??
    (showExpectedBinding && prefix.family === "IPV6" ? prefix.cidr : null);
  const allocatedPercentage = summary
    ? bigIntRatio(BigInt(summary.allocatedCapacity), BigInt(summary.capacity)) * 100
    : 0;
  const quarantinedPercentage = summary
    ? bigIntRatio(BigInt(summary.quarantinedCapacity), BigInt(summary.capacity)) * 100
    : 0;

  async function confirmRelease() {
    if (!prefix) return;
    setReleaseError(null);
    try {
      await onRelease(prefix, releaseReason.trim() || "Released from IPAM prefix workspace");
      setReleaseOpen(false);
      setReleaseReason("");
    } catch (error) {
      setReleaseError(errorMessage(error, "Unable to release this prefix."));
    }
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className={cn("truncate text-lg font-semibold text-slate-50", nocMonoClass)}>
              {prefix.cidr}
            </h3>
            <NocBadge tone={prefix.family === "IPV4" ? "sky" : "violet"}>{prefix.family}</NocBadge>
            <NocBadge tone={statusTones[prefix.status]}>
              {prefix.status === "QUARANTINED" && <Clock3 className="h-3 w-3" />}
              {expired ? "Reclaimable" : prefix.status}
            </NocBadge>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {roleLabels[prefix.role]} · <span className={nocMonoClass}>{prefix.business_id}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {canManage && canCarveChild(prefix) && (
            <NocButton size="sm" onClick={() => onCarve(prefix)}>
              <Plus className="h-3 w-3" /> Carve
            </NocButton>
          )}
          {canAllocate &&
            delegationLengths(prefix).length > 0 &&
            prefix.status !== "QUARANTINED" && (
              <NocButton size="sm" onClick={() => onDelegate(prefix)}>
                <UserRoundCheck className="h-3 w-3" /> Delegate
              </NocButton>
            )}
          {canRelease && (
            <NocButton size="sm" variant="danger" onClick={() => setReleaseOpen(true)}>
              <ShieldAlert className="h-3 w-3" /> Release
            </NocButton>
          )}
        </div>
      </div>

      {prefix.status === "QUARANTINED" && (
        <div className="flex items-start gap-2 rounded-md border border-[#EF4444]/35 bg-[#EF4444]/5 px-3 py-2 text-[0.68rem] text-[#FCA5A5]">
          <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {formatCooldown(prefix)} · until {formatDateTime(prefix.quarantine_until)}. Expired rows
            remain quarantined until the backend reclaims the same CIDR.
          </span>
        </div>
      )}
      {!canRelease && canAllocate && childCount > 0 && (
        <p className="text-[0.65rem] text-slate-500">
          Release is blocked while {childCount} direct{" "}
          {childCount === 1 ? "child exists" : "children exist"}.
        </p>
      )}

      {summaryLoading ? (
        <NocLoading label="Calculating BigInt capacity…" />
      ) : summaryError ? (
        <NocError message={summaryError} onRetry={() => setReloadKey((value) => value + 1)} />
      ) : summary ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            {[
              {
                label: "Total capacity",
                value: summary.capacity,
                tone: "text-slate-100",
                detail: `${formatBigInt(BigInt(summary.totalSlots))} /${summary.slotPrefixLength} slots`,
              },
              {
                label: "Allocated",
                value: summary.allocatedCapacity,
                tone: "text-[#38BDF8]",
                detail: `${formatPercentage(allocatedPercentage)} of prefix`,
              },
              {
                label: "Available",
                value: summary.remainingCapacity,
                tone: "text-[#34D399]",
                detail: `${formatBigInt(BigInt(summary.remainingSlots))} slots free`,
              },
              {
                label: "Quarantined",
                value: summary.quarantinedCapacity,
                tone: "text-[#F87171]",
                detail: `${formatPercentage(quarantinedPercentage)} of prefix`,
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-md border border-[#334155] bg-[#0F172A] p-2.5"
              >
                <p className="text-[0.56rem] uppercase tracking-[0.09em] text-slate-500">
                  {item.label}
                </p>
                <p className={cn("mt-1 text-xs font-medium", item.tone, nocMonoClass)}>
                  {formatCapacity(item.value, summary.family)}
                </p>
                <p className={cn("mt-0.5 text-[0.56rem] text-slate-600", nocMonoClass)}>
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[0.62rem] text-slate-400">
              <span>Descendant leaf utilization</span>
              <span className={nocMonoClass}>{formatPercentage(allocatedPercentage)}</span>
            </div>
            <div
              className="flex h-2 overflow-hidden rounded-full bg-[#0F172A]"
              role="img"
              aria-label={`${formatPercentage(allocatedPercentage)} allocated`}
            >
              <span className="h-full bg-[#0EA5E9]" style={{ width: `${allocatedPercentage}%` }} />
              <span
                className="h-full bg-[#EF4444]"
                style={{ width: `${quarantinedPercentage}%` }}
              />
            </div>
            <p className={cn("mt-1.5 text-[0.58rem] text-slate-500", nocMonoClass)}>
              {formatBigInt(BigInt(summary.allocatedSlots))} /{" "}
              {formatBigInt(BigInt(summary.totalSlots))} /{summary.slotPrefixLength} slots ·{" "}
              {summary.allocationCount} allocated leaves
            </p>
          </div>
        </>
      ) : null}

      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-slate-400">
            Contiguous block map
          </h4>
          <span className="font-mono text-[0.55rem] text-slate-600">address ordered</span>
        </div>
        <div
          className="flex min-h-8 overflow-hidden rounded-md border border-[#334155] bg-[#0F172A]"
          role="img"
          aria-label={`${mapSegments.length} contiguous allocated, reserved, quarantined, and free ranges`}
        >
          {mapSegments.map((segment) => (
            <span
              key={segment.key}
              className={cn(
                "min-w-1 border-r border-[#1E293B]/70 last:border-r-0",
                mapColors[segment.status],
              )}
              style={{
                flex: `1 1 0`,
                flexGrow: Math.max(
                  1,
                  Math.sqrt(bigIntRatio(segment.capacity, mapTotalCapacity)) * 100,
                ),
              }}
              title={`${segment.label} · ${segment.status} · ${formatCapacity(segment.capacity, prefix.family)}`}
            />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[0.55rem] text-slate-500">
          <span className="flex items-center gap-1">
            <i className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
            Free gap
          </span>
          <span className="flex items-center gap-1">
            <i className="h-1.5 w-1.5 rounded-full bg-[#0EA5E9]" />
            Allocated
          </span>
          <span className="flex items-center gap-1">
            <i className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
            Reserved
          </span>
          <span className="flex items-center gap-1">
            <i className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" />
            Quarantine
          </span>
        </div>
        <div className="mt-2 max-h-32 space-y-1 overflow-y-auto pr-1">
          {mapSegments.slice(0, 40).map((segment) => (
            <div key={`detail-${segment.key}`} className="flex items-center gap-2 text-[0.58rem]">
              <span
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", mapColors[segment.status])}
              />
              <span
                className={cn("min-w-0 flex-1 truncate text-slate-400", nocMonoClass)}
                title={segment.label}
              >
                {segment.label}
              </span>
              <span className="shrink-0 text-slate-600">
                {formatCapacity(segment.capacity, prefix.family)}
              </span>
            </div>
          ))}
          {mapSegments.length > 40 && (
            <p className="text-[0.58rem] text-slate-600">+ {mapSegments.length - 40} more ranges</p>
          )}
        </div>
      </section>

      <section>
        <h4 className="mb-2 flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-slate-400">
          <Link2 className="h-3.5 w-3.5 text-[#38BDF8]" /> Subscriber & RADIUS binding
        </h4>
        <dl className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1">
          <DetailRow
            label="Customer"
            value={customer?.fullName ?? prefix.customer_id ?? "Not subscriber-bound"}
            mono={!customer}
          />
          <DetailRow
            label="Customer service"
            value={
              service
                ? `${service.serviceType}${service.packageName ? ` · ${service.packageName}` : ""}`
                : (prefix.customer_service_id ?? "—")
            }
            mono={!service}
          />
          <DetailRow label="PPPoE username" value={entitlement?.radiusUsername ?? "—"} mono />
          <DetailRow label="Framed-IP-Address" value={framedIp} mono />
          <DetailRow label="Framed-IPv6-Prefix" value={framedIpv6Prefix ?? "—"} mono />
          <DetailRow label="Delegated-IPv6-Prefix" value={delegatedPrefix ?? "—"} mono />
          <DetailRow label="RADIUS pool" value={entitlement?.radiusPoolName ?? "—"} mono />
        </dl>
        {customerError && <NocError message={customerError} />}
        {radiusLoading && <NocLoading label="Loading linked RADIUS entitlement…" />}
        {radiusError && (
          <NocError message={radiusError} onRetry={() => setReloadKey((value) => value + 1)} />
        )}
        {!canReadRadius && prefix.customer_id && (
          <p className="mt-1.5 text-[0.6rem] text-slate-600">
            RADIUS read permission is unavailable; values show the expected binding for this prefix.
          </p>
        )}
        {canReadRadius && !radiusLoading && !entitlement && !radiusError && prefix.customer_id && (
          <p className="mt-1.5 text-[0.6rem] text-[#FBBF24]">
            No non-terminated RADIUS entitlement is linked to this prefix. Delegation updates
            existing service entitlements only.
          </p>
        )}
      </section>

      <section>
        <h4 className="mb-2 flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-slate-400">
          <RadioTower className="h-3.5 w-3.5 text-[#A78BFA]" /> Prefix metadata
        </h4>
        <dl className="grid gap-x-4 sm:grid-cols-2">
          <DetailRow label="PoP" value={popName ?? prefix.pop_id ?? "Unassigned"} mono={!popName} />
          <DetailRow label="Direct children" value={String(childCount)} mono />
          <DetailRow
            label="Network start"
            value={formatHexBoundary(prefix.network_start_hex)}
            mono
          />
          <DetailRow label="Network end" value={formatHexBoundary(prefix.network_end_hex)} mono />
          <DetailRow label="Created" value={formatDateTime(prefix.createdAt)} />
          <DetailRow label="Updated" value={formatDateTime(prefix.updatedAt)} />
        </dl>
        {prefix.notes && (
          <p className="mt-2 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-[0.65rem] leading-5 text-slate-400">
            {prefix.notes}
          </p>
        )}
      </section>

      <AlertDialog
        open={releaseOpen}
        onOpenChange={(open) => {
          if (!releasing) setReleaseOpen(open);
        }}
      >
        <AlertDialogContent className="z-[100] max-w-md border-[#334155] bg-[#1E293B] text-slate-100">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-[#F87171]" /> Release {prefix.cidr}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-5 text-slate-400">
              This immediately clears the linked RADIUS prefix binding and disconnects prefix-based
              authorization for the subscriber. The block enters quarantine and cannot be reused
              until the server-assigned cooldown expires. The exact deadline is returned after
              release.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <textarea
            aria-label="Release reason"
            className="min-h-20 w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-[#EF4444]"
            placeholder="Reason for release (audit trail)"
            value={releaseReason}
            onChange={(event) => setReleaseReason(event.target.value)}
            maxLength={2000}
          />
          {releaseError && (
            <div
              role="alert"
              className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]"
            >
              {releaseError}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel
              className="border-[#334155] bg-[#0F172A] text-slate-300"
              disabled={releasing}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="border-[#EF4444]/50 bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25"
              disabled={releasing}
              onClick={(event) => {
                event.preventDefault();
                void confirmRelease();
              }}
            >
              {releasing ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" />
              )}
              Release & quarantine
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
