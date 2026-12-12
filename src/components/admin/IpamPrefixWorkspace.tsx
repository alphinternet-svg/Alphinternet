import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  ChevronsDownUp,
  ChevronsUpDown,
  FilterX,
  GitBranch,
  Layers3,
  LoaderCircle,
  Network,
  Plus,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  UserRoundCheck,
  X,
} from "lucide-react";

import {
  BackendApiError,
  backendApi,
  type BackendEnvelope,
  type IpamAddressFamily,
  type IpamPrefixRecord,
  type IpamPrefixRole,
  type IpamPrefixStatus,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import {
  NocBadge,
  NocButton,
  NocEmpty,
  NocError,
  NocLoading,
  NocPanel,
  nocControlClass,
  nocMonoClass,
} from "@/components/admin/NocUi";
import { IpamPrefixTree } from "@/components/admin/IpamPrefixTree";
import {
  IpamCreatePrefixDialog,
  IpamDelegatePrefixDialog,
  type IpamPopOption,
} from "@/components/admin/IpamPrefixDialogs";
import { IpamPrefixInspector } from "@/components/admin/IpamPrefixInspector";
import {
  formatBigInt,
  formatCapacity,
  formatDelegationPool,
  isQuarantineExpired,
  parseCidr,
  recordCapacity,
  roleLabels,
} from "@/components/admin/ipam-utils";
import { formatDateTime } from "@/components/admin/noc-utils";

type FamilyFilter = "ALL" | IpamAddressFamily;
type RoleFilter = "ALL" | IpamPrefixRole;
type StatusFilter = "ALL" | IpamPrefixStatus;
type Notice = { kind: "ok" | "err"; text: string } | null;

type CustomerOption = {
  id: string;
  businessId: string;
  fullName: string;
  mobile: string;
  status: string;
};

type CustomerSearchResponse = BackendEnvelope<CustomerOption[]> & { total?: number };

type FieldJobOptionsResponse = BackendEnvelope<{
  pops: Array<{ id: string; businessId: string; name: string; area: string | null }>;
}>;

type OltListRecord = {
  id: string;
  name: string;
  pop_id: string | null;
  pop: { id: string; name: string } | null;
};

const ROLES: IpamPrefixRole[] = [
  "ROOT_RIR_BLOCK",
  "POP_AGGREGATE",
  "DYNAMIC_POOL",
  "STATIC_SUBSCRIBER",
  "PD_DELEGATION",
  "INFRA_LOOPBACK",
];

const STATUSES: IpamPrefixStatus[] = ["AVAILABLE", "ALLOCATED", "RESERVED", "QUARANTINED"];

function shortId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) return "You do not have permission to access this IPAM data.";
    if (error.message) return error.message;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

function KpiCard({
  label,
  value,
  secondary,
  detail,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  secondary?: string;
  detail: string;
  icon: typeof Network;
  tone: "sky" | "violet" | "emerald" | "rose";
}) {
  const toneClass = {
    sky: "text-[#38BDF8]",
    violet: "text-[#A78BFA]",
    emerald: "text-[#34D399]",
    rose: "text-[#F87171]",
  }[tone];

  return (
    <section className="min-w-0 rounded-xl border border-[#334155] bg-[#1E293B] p-4 shadow-[0_18px_50px_-30px_rgba(0,0,0,0.85)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.62rem] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {label}
          </p>
          <p
            className={cn(
              "mt-2 font-mono text-xl font-semibold tabular-nums text-slate-50",
              toneClass,
            )}
          >
            {value}
          </p>
          {secondary && (
            <p className={cn("mt-0.5 font-mono text-[0.68rem] tabular-nums", toneClass)}>
              {secondary}
            </p>
          )}
        </div>
        <span
          className={cn(
            "grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[#334155] bg-[#0F172A]",
            toneClass,
          )}
        >
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-3 text-[0.68rem] leading-5 text-slate-500">{detail}</p>
    </section>
  );
}

function FilterLabel({ children, htmlFor }: { children: ReactNode; htmlFor: string }) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 block text-[0.58rem] font-semibold uppercase tracking-[0.1em] text-slate-500"
    >
      {children}
    </label>
  );
}

export function IpamPrefixWorkspace({
  canRead,
  canManage,
  canAllocate,
  canReadCustomers,
  canReadRadius,
  canReadFieldJobs,
  canReadFtth,
}: {
  canRead: boolean;
  canManage: boolean;
  canAllocate: boolean;
  canReadCustomers: boolean;
  canReadRadius: boolean;
  canReadFieldJobs: boolean;
  canReadFtth: boolean;
}) {
  const [prefixes, setPrefixes] = useState<IpamPrefixRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);

  const [family, setFamily] = useState<FamilyFilter>("ALL");
  const [popId, setPopId] = useState("");
  const [role, setRole] = useState<RoleFilter>("ALL");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [directoryCustomerIds, setDirectoryCustomerIds] = useState<Set<string>>(new Set());
  const [directorySearching, setDirectorySearching] = useState(false);
  const [directorySearchError, setDirectorySearchError] = useState<string | null>(null);
  const [customerNames, setCustomerNames] = useState<Map<string, string>>(new Map());

  const [lookupPops, setLookupPops] = useState<IpamPopOption[]>([]);
  const [popLookupWarning, setPopLookupWarning] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createParent, setCreateParent] = useState<IpamPrefixRecord | null>(null);
  const [delegateParent, setDelegateParent] = useState<IpamPrefixRecord | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);

  const loadSequence = useRef(0);
  const initialDataLoaded = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const rememberCustomer = useCallback((customerId: string, name: string) => {
    setCustomerNames((current) => {
      if (current.get(customerId) === name) return current;
      const next = new Map(current);
      next.set(customerId, name);
      return next;
    });
  }, []);

  const loadPrefixes = useCallback(
    async (background = false, preferredId?: string) => {
      if (!canRead) return;
      const sequence = ++loadSequence.current;
      if (background) setRefreshing(true);
      else {
        setLoading(true);
        setError(null);
      }
      try {
        const response = await backendApi.ipam.fetchIpamPrefixTree();
        if (sequence !== loadSequence.current) return;
        const nextPrefixes = response.data ?? [];
        setPrefixes(nextPrefixes);
        setError(null);
        setLastLoadedAt(new Date());
        setSelectedId((current) => {
          if (preferredId && nextPrefixes.some((prefix) => prefix.id === preferredId)) {
            return preferredId;
          }
          if (current && nextPrefixes.some((prefix) => prefix.id === current)) return current;
          const firstRoot = nextPrefixes.find((prefix) => !prefix.parent_prefix_id);
          return (firstRoot ?? nextPrefixes[0])?.id ?? null;
        });
        if (!initialDataLoaded.current) {
          setExpandedIds(
            new Set(
              nextPrefixes.filter((prefix) => !prefix.parent_prefix_id).map((prefix) => prefix.id),
            ),
          );
          initialDataLoaded.current = true;
        }
      } catch (loadError) {
        if (sequence === loadSequence.current) {
          setError(errorMessage(loadError, "Unable to load the IPAM prefix hierarchy."));
        }
      } finally {
        if (sequence === loadSequence.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [canRead],
  );

  useEffect(() => {
    if (canRead) void loadPrefixes();
    else setLoading(false);
  }, [canRead, loadPrefixes]);

  useEffect(() => {
    if (!canRead || (!canReadFieldJobs && !canReadFtth)) return;
    let active = true;
    async function loadPopNames() {
      const [fieldResult, oltResult] = await Promise.allSettled([
        canReadFieldJobs
          ? backendApi.fieldJobs.options<FieldJobOptionsResponse>()
          : Promise.resolve(null),
        canReadFtth
          ? backendApi.ftth.listOlts<BackendEnvelope<OltListRecord[]>>()
          : Promise.resolve(null),
      ]);
      if (!active) return;
      const names = new Map<string, string>();
      const areas = new Map<string, string | null>();
      let succeeded = false;
      let failed = false;
      if (fieldResult.status === "fulfilled") {
        succeeded = true;
        for (const pop of fieldResult.value?.data?.pops ?? []) {
          names.set(pop.id, pop.name);
          areas.set(pop.id, pop.area);
        }
      } else if (canReadFieldJobs) {
        failed = true;
      }
      if (oltResult.status === "fulfilled") {
        succeeded = true;
        for (const olt of oltResult.value?.data ?? []) {
          if (!olt.pop_id) continue;
          names.set(
            olt.pop_id,
            olt.pop?.name ?? names.get(olt.pop_id) ?? `PoP ${shortId(olt.pop_id)}`,
          );
          if (!areas.has(olt.pop_id)) areas.set(olt.pop_id, null);
        }
      } else if (canReadFtth) {
        failed = true;
      }
      setLookupPops(
        [...names.entries()].map(([id, name]) => ({ id, name, area: areas.get(id) ?? null })),
      );
      setPopLookupWarning(failed && !succeeded);
    }
    void loadPopNames();
    return () => {
      active = false;
    };
  }, [canRead, canReadFieldJobs, canReadFtth]);

  useEffect(() => {
    const term = debouncedSearch.trim();
    setDirectoryCustomerIds(new Set());
    setDirectorySearchError(null);
    if (!canReadCustomers || term.length < 2 || term.includes("/")) {
      setDirectorySearching(false);
      return;
    }
    let active = true;
    setDirectorySearching(true);
    async function searchCustomers() {
      const matches = new Set<string>();
      let page = 1;
      while (active) {
        const response = await backendApi.customers.list<CustomerSearchResponse>({
          search: term,
          limit: 100,
          page,
        });
        const rows = response.data ?? [];
        for (const customer of rows) {
          matches.add(customer.id);
          rememberCustomer(customer.id, customer.fullName);
        }
        if (rows.length === 0 || page * 100 >= (response.total ?? rows.length)) break;
        page += 1;
      }
      if (active) setDirectoryCustomerIds(matches);
    }
    void searchCustomers()
      .catch((searchError) => {
        if (active) {
          setDirectorySearchError(
            errorMessage(searchError, "Customer name lookup is unavailable."),
          );
        }
      })
      .finally(() => {
        if (active) setDirectorySearching(false);
      });
    return () => {
      active = false;
    };
  }, [canReadCustomers, debouncedSearch, rememberCustomer]);

  const prefixById = useMemo(
    () => new Map(prefixes.map((prefix) => [prefix.id, prefix])),
    [prefixes],
  );

  const popNames = useMemo(
    () => new Map(lookupPops.map((pop) => [pop.id, pop.name])),
    [lookupPops],
  );

  const popOptions = useMemo<IpamPopOption[]>(() => {
    const options = new Map<string, IpamPopOption>(lookupPops.map((pop) => [pop.id, pop]));
    for (const prefix of prefixes) {
      if (prefix.pop_id && !options.has(prefix.pop_id)) {
        options.set(prefix.pop_id, {
          id: prefix.pop_id,
          name: `PoP ${shortId(prefix.pop_id)}`,
          area: null,
        });
      }
    }
    return [...options.values()].sort((left, right) => left.name.localeCompare(right.name));
  }, [lookupPops, prefixes]);

  const canonicalSearch = useMemo(() => {
    const value = debouncedSearch.trim();
    if (!value.includes("/")) return "";
    try {
      return parseCidr(value).canonicalCidr.toLowerCase();
    } catch {
      return "";
    }
  }, [debouncedSearch]);

  const matchingPrefixes = useMemo(() => {
    const term = debouncedSearch.toLowerCase();
    return prefixes.filter((prefix) => {
      if (family !== "ALL" && prefix.family !== family) return false;
      if (popId && prefix.pop_id !== popId) return false;
      if (role !== "ALL" && prefix.role !== role) return false;
      if (status !== "ALL" && prefix.status !== status) return false;
      if (!term) return true;
      const customerName = prefix.customer_id ? customerNames.get(prefix.customer_id) : null;
      const directMatch = [
        prefix.cidr,
        prefix.business_id,
        prefix.customer_id,
        prefix.customer_service_id,
        customerName,
      ].some((value) => value?.toLowerCase().includes(term));
      const canonicalMatch = Boolean(
        canonicalSearch && prefix.cidr.toLowerCase() === canonicalSearch,
      );
      const directoryMatch = Boolean(
        prefix.customer_id && directoryCustomerIds.has(prefix.customer_id),
      );
      return directMatch || canonicalMatch || directoryMatch;
    });
  }, [
    canonicalSearch,
    customerNames,
    debouncedSearch,
    directoryCustomerIds,
    family,
    popId,
    prefixes,
    role,
    status,
  ]);

  const visibleIds = useMemo(() => {
    const visible = new Set(matchingPrefixes.map((prefix) => prefix.id));
    const pending = [...matchingPrefixes];
    while (pending.length > 0) {
      const current = pending.pop();
      const parentId = current?.parent_prefix_id;
      if (!parentId || visible.has(parentId)) continue;
      visible.add(parentId);
      const parent = prefixById.get(parentId);
      if (parent) pending.push(parent);
    }
    return visible;
  }, [matchingPrefixes, prefixById]);

  useEffect(() => {
    if (loading || refreshing || !canRead) return;
    if (selectedId && visibleIds.has(selectedId)) return;
    const firstRoot = matchingPrefixes.find((prefix) => !prefix.parent_prefix_id);
    setSelectedId((firstRoot ?? matchingPrefixes[0])?.id ?? null);
  }, [canRead, loading, matchingPrefixes, refreshing, selectedId, visibleIds]);

  const selectedPrefix = selectedId ? (prefixById.get(selectedId) ?? null) : null;
  const hasFilters =
    family !== "ALL" ||
    Boolean(popId) ||
    role !== "ALL" ||
    status !== "ALL" ||
    Boolean(searchInput.trim());

  const kpis = useMemo(() => {
    const roots = prefixes.filter(
      (prefix) => !prefix.parent_prefix_id || !prefixById.has(prefix.parent_prefix_id),
    );
    const ipv4Capacity = roots
      .filter((prefix) => prefix.family === "IPV4")
      .reduce((sum, prefix) => sum + recordCapacity(prefix), 0n);
    const ipv6Capacity = roots
      .filter((prefix) => prefix.family === "IPV6")
      .reduce((sum, prefix) => sum + recordCapacity(prefix), 0n);
    const subscribers = prefixes.filter(
      (prefix) =>
        prefix.status === "ALLOCATED" &&
        (prefix.role === "STATIC_SUBSCRIBER" || prefix.role === "PD_DELEGATION"),
    );
    const quarantined = prefixes.filter((prefix) => prefix.status === "QUARANTINED");
    const reclaimable = quarantined.filter((prefix) => isQuarantineExpired(prefix));
    return {
      ipv4Capacity,
      ipv6Capacity,
      ipv4Roots: roots.filter((prefix) => prefix.family === "IPV4").length,
      subscribers,
      quarantined: quarantined.length,
      activeQuarantine: quarantined.length - reclaimable.length,
      reclaimable: reclaimable.length,
    };
  }, [prefixById, prefixes]);

  const delegationPool = formatDelegationPool(kpis.ipv6Capacity);
  const subscriberIpv4 = kpis.subscribers.filter((prefix) => prefix.family === "IPV4").length;
  const subscriberIpv6 = kpis.subscribers.length - subscriberIpv4;

  const toggleExpanded = useCallback((prefixId: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(prefixId)) next.delete(prefixId);
      else next.add(prefixId);
      return next;
    });
  }, []);

  const expandLineage = useCallback(
    (prefix: IpamPrefixRecord) => {
      setExpandedIds((current) => {
        const next = new Set(current);
        let parentId = prefix.parent_prefix_id;
        const visited = new Set<string>();
        while (parentId && !visited.has(parentId)) {
          visited.add(parentId);
          next.add(parentId);
          parentId = prefixById.get(parentId)?.parent_prefix_id ?? null;
        }
        return next;
      });
    },
    [prefixById],
  );

  function clearFilters() {
    setFamily("ALL");
    setPopId("");
    setRole("ALL");
    setStatus("ALL");
    setSearchInput("");
  }

  function openCreate(parent: IpamPrefixRecord | null = null) {
    setCreateParent(parent);
    setCreateOpen(true);
  }

  async function handleSaved(prefix: IpamPrefixRecord, message: string) {
    setSelectedId(prefix.id);
    expandLineage(prefix);
    setNotice({ kind: "ok", text: message });
    await loadPrefixes(true, prefix.id);
  }

  async function releasePrefix(prefix: IpamPrefixRecord, reason: string) {
    if (!canAllocate) throw new Error("You do not have permission to release IPAM prefixes.");
    setReleasingId(prefix.id);
    try {
      const response = await backendApi.ipam.releasePrefixAllocation(prefix.id, { reason });
      if (!response.data) throw new Error("The prefix was released but no record was returned.");
      setPrefixes((current) =>
        current.map((item) => (item.id === response.data?.id ? response.data : item)),
      );
      setSelectedId(prefix.id);
      setNotice({
        kind: "ok",
        text: `${prefix.cidr} released into quarantine. RADIUS prefix authorization was cleared.`,
      });
      await loadPrefixes(true);
    } finally {
      setReleasingId(null);
    }
  }

  return (
    <div className="min-h-full bg-[#0F172A] text-slate-100">
      <div className="space-y-5 p-4 sm:p-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-mono text-[0.62rem] uppercase tracking-[0.18em] text-[#38BDF8]">
              Network / IPAM
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
              Prefix delegation & utilization
            </h1>
            <p className="mt-2 max-w-3xl text-xs leading-5 text-slate-400 sm:text-sm">
              Hierarchical IPv4 and IPv6 address space, PoP aggregates, subscriber delegations,
              quarantine cooldowns, and linked FreeRADIUS bindings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <NocButton
              onClick={() => void loadPrefixes(true)}
              disabled={loading || refreshing}
              title={
                lastLoadedAt
                  ? `Last loaded ${formatDateTime(lastLoadedAt.toISOString())}`
                  : undefined
              }
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              Refresh
            </NocButton>
            {canManage && (
              <NocButton variant="primary" onClick={() => openCreate()}>
                <Plus className="h-3.5 w-3.5" /> New root block
              </NocButton>
            )}
          </div>
        </header>

        {!canManage && !canAllocate && (
          <div className="flex items-start gap-2 rounded-lg border border-[#334155] bg-[#1E293B] px-3 py-2 text-[0.7rem] text-slate-400">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FBBF24]" />
            Read-only access. Prefix creation, subscriber delegation, and release require additional
            IPAM permissions.
          </div>
        )}

        {notice && (
          <div
            role={notice.kind === "ok" ? "status" : "alert"}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
              notice.kind === "ok"
                ? "border-[#10B981]/35 bg-[#10B981]/5 text-[#A7F3D0]"
                : "border-[#EF4444]/35 bg-[#EF4444]/5 text-[#FCA5A5]",
            )}
          >
            {notice.kind === "ok" ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span className="flex-1">{notice.text}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              className="rounded p-0.5 opacity-70 hover:opacity-100"
              onClick={() => setNotice(null)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && <NocError message={error} onRetry={() => void loadPrefixes()} />}

        <section
          aria-label="IP address capacity summary"
          className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4"
        >
          <KpiCard
            label="Total IPv4 Aggregate Capacity"
            value={formatCapacity(kpis.ipv4Capacity, "IPV4")}
            detail={`${formatBigInt(BigInt(kpis.ipv4Roots))} top-level IPv4 ${kpis.ipv4Roots === 1 ? "allocation" : "allocations"} · root capacity without double counting`}
            icon={Network}
            tone="sky"
          />
          <KpiCard
            label="IPv6 /48 & /56 Delegation Pool"
            value={delegationPool.primary}
            secondary={delegationPool.secondary}
            detail="Top-level IPv6 address space expressed as delegation-sized blocks."
            icon={Layers3}
            tone="violet"
          />
          <KpiCard
            label="Allocated Subscriber Prefixes"
            value={formatBigInt(BigInt(kpis.subscribers.length))}
            detail={`${formatBigInt(BigInt(subscriberIpv4))} IPv4 static ${subscriberIpv4 === 1 ? "prefix" : "prefixes"} · ${formatBigInt(BigInt(subscriberIpv6))} IPv6 ${subscriberIpv6 === 1 ? "delegation" : "delegations"}`}
            icon={UserRoundCheck}
            tone="emerald"
          />
          <KpiCard
            label="Quarantined / Cooldown Blocks"
            value={formatBigInt(BigInt(kpis.quarantined))}
            detail={`${formatBigInt(BigInt(kpis.activeQuarantine))} cooling down · ${formatBigInt(BigInt(kpis.reclaimable))} reclaimable`}
            icon={ShieldAlert}
            tone="rose"
          />
        </section>

        <NocPanel
          title="Address space filters"
          eyebrow="Family / PoP / role / status"
          icon={<SlidersHorizontal className="h-4 w-4" />}
          actions={
            hasFilters ? (
              <NocButton size="sm" variant="ghost" onClick={clearFilters}>
                <FilterX className="h-3.5 w-3.5" /> Clear filters
              </NocButton>
            ) : undefined
          }
          bodyClassName="p-4"
        >
          <div className="grid gap-3 lg:grid-cols-[1.25fr_1fr_1fr_1fr]">
            <div>
              <FilterLabel htmlFor="ipam-search">Canonical CIDR or customer</FilterLabel>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  id="ipam-search"
                  className={cn(nocControlClass, "w-full pl-8 pr-8", nocMonoClass)}
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="2406:8401::/32, customer, service…"
                  autoComplete="off"
                />
                {directorySearching && (
                  <LoaderCircle className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-slate-500" />
                )}
              </div>
            </div>
            <div>
              <FilterLabel htmlFor="ipam-pop-filter">PoP</FilterLabel>
              <select
                id="ipam-pop-filter"
                className={cn(nocControlClass, "w-full")}
                value={popId}
                onChange={(event) => setPopId(event.target.value)}
              >
                <option value="">All PoPs</option>
                {popOptions.map((pop) => (
                  <option key={pop.id} value={pop.id} title={pop.id}>
                    {pop.name}
                    {pop.area ? ` · ${pop.area}` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <FilterLabel htmlFor="ipam-role-filter">Role</FilterLabel>
              <select
                id="ipam-role-filter"
                className={cn(nocControlClass, "w-full")}
                value={role}
                onChange={(event) => setRole(event.target.value as RoleFilter)}
              >
                <option value="ALL">All roles</option>
                {ROLES.map((option) => (
                  <option key={option} value={option}>
                    {roleLabels[option]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <FilterLabel htmlFor="ipam-status-filter">Status</FilterLabel>
              <select
                id="ipam-status-filter"
                className={cn(nocControlClass, "w-full")}
                value={status}
                onChange={(event) => setStatus(event.target.value as StatusFilter)}
              >
                <option value="ALL">All statuses</option>
                {STATUSES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#334155] pt-3">
            <div className="flex flex-wrap items-center gap-1" aria-label="Address family filter">
              {(["ALL", "IPV4", "IPV6"] as FamilyFilter[]).map((option) => (
                <NocButton
                  key={option}
                  size="sm"
                  variant={family === option ? "primary" : "secondary"}
                  aria-pressed={family === option}
                  onClick={() => setFamily(option)}
                >
                  {option === "ALL" ? "All families" : option}
                </NocButton>
              ))}
            </div>
            <p className="font-mono text-[0.6rem] tabular-nums text-slate-500">
              {formatBigInt(BigInt(matchingPrefixes.length))}{" "}
              {matchingPrefixes.length === 1 ? "match" : "matches"} ·{" "}
              {formatBigInt(BigInt(visibleIds.size))} {visibleIds.size === 1 ? "row" : "rows"} with
              ancestors · {formatBigInt(BigInt(prefixes.length))} total
            </p>
          </div>
          {(popLookupWarning || directorySearchError) && (
            <p className="mt-2 text-[0.62rem] leading-4 text-[#FBBF24]">
              {popLookupWarning &&
                "PoP names are unavailable; referenced PoP IDs remain selectable. "}
              {directorySearchError &&
                "Customer name lookup is unavailable; CIDR and ID search still work."}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 border-t border-[#334155] pt-3 font-mono text-[0.56rem] text-slate-500">
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#0EA5E9]" /> IPv4
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#8B5CF6]" /> IPv6 /32 /48 /56 /64
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#10B981]" /> Available
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#0EA5E9]" /> Allocated
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" /> Reserved
            </span>
            <span className="flex items-center gap-1.5">
              <i className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" /> Quarantined / cooldown
            </span>
          </div>
        </NocPanel>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(360px,0.9fr)]">
          <NocPanel
            title="Prefix delegation tree"
            eyebrow="ROOT_RIR_BLOCK → POP_AGGREGATE → subscriber / PD"
            icon={<GitBranch className="h-4 w-4" />}
            actions={
              <>
                <NocButton
                  size="sm"
                  variant="ghost"
                  onClick={() => setExpandedIds(new Set(prefixes.map((prefix) => prefix.id)))}
                  disabled={prefixes.length === 0}
                >
                  <ChevronsUpDown className="h-3.5 w-3.5" /> Expand all
                </NocButton>
                <NocButton
                  size="sm"
                  variant="ghost"
                  onClick={() => setExpandedIds(new Set())}
                  disabled={prefixes.length === 0}
                >
                  <ChevronsDownUp className="h-3.5 w-3.5" /> Collapse
                </NocButton>
              </>
            }
          >
            {loading ? (
              <NocLoading label="Loading sparse IPv4 and IPv6 prefix blocks…" />
            ) : prefixes.length === 0 ? (
              error ? null : (
                <NocEmpty
                  title="No root prefix blocks yet"
                  description={
                    canManage
                      ? "Create a root RIR allocation to begin the hierarchy. Sparse blocks do not generate per-address rows."
                      : "An IPAM manager must register the first root RIR allocation."
                  }
                />
              )
            ) : (
              <IpamPrefixTree
                prefixes={prefixes}
                visibleIds={visibleIds}
                selectedId={selectedId}
                expandedIds={expandedIds}
                popNames={popNames}
                customerNames={customerNames}
                canManage={canManage}
                canAllocate={canAllocate}
                onToggle={toggleExpanded}
                onSelect={(prefix) => setSelectedId(prefix.id)}
                onCarve={openCreate}
                onDelegate={(prefix) => setDelegateParent(prefix)}
              />
            )}
          </NocPanel>

          <NocPanel
            title="Prefix inspector"
            eyebrow="BigInt capacity / block map / RADIUS"
            icon={<ScanSearch className="h-4 w-4" />}
          >
            <IpamPrefixInspector
              prefix={selectedPrefix}
              prefixes={prefixes}
              popName={selectedPrefix?.pop_id ? popNames.get(selectedPrefix.pop_id) : undefined}
              canManage={canManage}
              canAllocate={canAllocate}
              canReadCustomers={canReadCustomers}
              canReadRadius={canReadRadius}
              releasing={Boolean(selectedPrefix && releasingId === selectedPrefix.id)}
              onRelease={releasePrefix}
              onCarve={openCreate}
              onDelegate={(prefix) => setDelegateParent(prefix)}
              onCustomerResolved={rememberCustomer}
            />
          </NocPanel>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] pt-3 font-mono text-[0.58rem] text-slate-600">
          <span>
            Capacity arithmetic stays in BigInt; huge IPv6 ranges are never coerced to Number.
          </span>
          <span>
            {lastLoadedAt
              ? `Last synchronized ${formatDateTime(lastLoadedAt.toISOString())}`
              : "Not synchronized"}
          </span>
        </footer>
      </div>

      {createOpen && (
        <IpamCreatePrefixDialog
          parent={createParent}
          prefixes={prefixes}
          popOptions={popOptions}
          onClose={() => setCreateOpen(false)}
          onSaved={(prefix) =>
            handleSaved(
              prefix,
              createParent
                ? `${prefix.cidr} carved beneath ${createParent.cidr}.`
                : `${prefix.cidr} registered as a root prefix block.`,
            )
          }
        />
      )}
      {delegateParent && (
        <IpamDelegatePrefixDialog
          parent={delegateParent}
          canReadCustomers={canReadCustomers}
          onClose={() => setDelegateParent(null)}
          onSaved={(prefix) =>
            handleSaved(prefix, `${prefix.cidr} delegated and bound to the customer service.`)
          }
        />
      )}
    </div>
  );
}
