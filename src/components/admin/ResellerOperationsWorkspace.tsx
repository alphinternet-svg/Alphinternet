import {
  BadgeDollarSign,
  Loader2,
  Network,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  UserRoundCheck,
  UserRoundPlus,
  UsersRound,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NocEmpty, NocError, NocLoading, NocPanel } from "@/components/admin/NocUi";
import { ResellerActivationDialog } from "@/components/admin/ResellerActivationDialog";
import { ResellerFundsDialog } from "@/components/admin/ResellerFundsDialog";
import { ResellerHierarchyTree } from "@/components/admin/ResellerHierarchyTree";
import { ResellerSubClientPortfolio } from "@/components/admin/ResellerSubClientPortfolio";
import { ResellerWalletLedger } from "@/components/admin/ResellerWalletLedger";
import {
  formatBdt,
  formatPercent,
  RESELLER_MONO_CLASS,
  statusClass,
  tierClass,
  tierLabel,
} from "@/components/admin/reseller-utils";
import { cn } from "@/lib/utils";
import {
  BackendApiError,
  backendApi,
  type ResellerRecord,
  type ResellerStatus,
  type ResellerSubClient,
  type ResellerSubClientService,
  type ResellerTier,
  type ResellerWalletTransaction,
} from "@/services/backend-api";

const PANEL_CLASS = "border-[#334155] bg-[#1E293B] text-slate-100 shadow-none";
const INPUT_CLASS =
  "h-9 border-[#475569] bg-[#0F172A] text-xs text-slate-100 placeholder:text-slate-600 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";
const TIER_OPTIONS: Array<"ALL" | ResellerTier> = [
  "ALL",
  "MASTER_DISTRIBUTOR",
  "ZONAL_RESELLER",
  "SUB_RESELLER",
];
const STATUS_OPTIONS: Array<"ALL" | ResellerStatus> = ["ALL", "ACTIVE", "SUSPENDED", "INACTIVE"];

type Notice = { kind: "ok" | "err"; text: string } | null;
type FundsRequest = { mode: "topup" | "transfer"; resellerId: string } | null;
type ActivationRequest = {
  resellerId: string;
  client?: ResellerSubClient | undefined;
  service?: ResellerSubClientService | undefined;
} | null;

type ResellerOperationsWorkspaceProps = {
  canManage: boolean;
  canReadWallet: boolean;
  canManageWallet: boolean;
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403)
      return "Your employee role does not have permission for this reseller operation.";
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

function KpiCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  detail: string;
  icon: LucideIcon;
  tone: "sky" | "emerald" | "violet" | "amber";
}) {
  const tones = {
    sky: "text-[#38BDF8]",
    emerald: "text-[#34D399]",
    violet: "text-[#A78BFA]",
    amber: "text-[#FBBF24]",
  };
  return (
    <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-slate-400">
              {label}
            </p>
            <p
              className={cn(
                "mt-2 truncate text-xl font-semibold text-slate-50 sm:text-2xl",
                RESELLER_MONO_CLASS,
              )}
            >
              {value}
            </p>
          </div>
          <span className={cn("rounded-lg border border-[#334155] bg-[#0F172A] p-2", tones[tone])}>
            <Icon className="h-4 w-4" />
          </span>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-slate-500">{detail}</p>
      </CardContent>
    </Card>
  );
}

export function ResellerOperationsWorkspace({
  canManage,
  canReadWallet,
  canManageWallet,
}: ResellerOperationsWorkspaceProps) {
  const [resellers, setResellers] = useState<ResellerRecord[]>([]);
  const [ledgerByReseller, setLedgerByReseller] = useState<
    Map<string, ResellerWalletTransaction[]>
  >(new Map());
  const [clientsByReseller, setClientsByReseller] = useState<Map<string, ResellerSubClient[]>>(
    new Map(),
  );
  const [ledgerErrors, setLedgerErrors] = useState<Map<string, string>>(new Map());
  const [portfolioErrors, setPortfolioErrors] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [supplementalLoading, setSupplementalLoading] = useState(false);
  const [loadingLedgerId, setLoadingLedgerId] = useState<string | null>(null);
  const [loadingPortfolioId, setLoadingPortfolioId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [walletSnapshotError, setWalletSnapshotError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [tier, setTier] = useState<"ALL" | ResellerTier>("ALL");
  const [status, setStatus] = useState<"ALL" | ResellerStatus>("ALL");
  const [activeTab, setActiveTab] = useState<"ledger" | "portfolio">("ledger");
  const [fundsRequest, setFundsRequest] = useState<FundsRequest>(null);
  const [activationRequest, setActivationRequest] = useState<ActivationRequest>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadHierarchy = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await backendApi.fetchResellerHierarchy();
      if (!response.data) throw new Error("The reseller hierarchy response was empty.");
      const rows = response.data;
      setResellers(rows);
      setLedgerByReseller(new Map());
      setClientsByReseller(new Map());
      setLedgerErrors(new Map());
      setPortfolioErrors(new Map());
      setWalletSnapshotError(null);
      setSelectedId((current) =>
        current && rows.some((reseller) => reseller.id === current)
          ? current
          : ((rows.find((reseller) => !reseller.parent_reseller_id) ?? rows[0])?.id ?? null),
      );
      const parentIds = new Set(
        rows.map((reseller) => reseller.parent_reseller_id).filter(Boolean),
      );
      setExpandedIds(
        new Set(rows.filter((reseller) => parentIds.has(reseller.id)).map(({ id }) => id)),
      );
    } catch (cause) {
      setLoadError(errorMessage(cause, "The reseller hierarchy is unavailable."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHierarchy();
  }, [loadHierarchy, refreshKey]);

  useEffect(() => {
    if (resellers.length === 0) return;
    let active = true;
    setSupplementalLoading(true);
    const roots = resellers.filter((reseller) => !reseller.parent_reseller_id);
    const portfolioOwners = roots.length > 0 ? roots : resellers;

    async function loadSupplemental() {
      const [ledgerResults, portfolioResults] = await Promise.all([
        canReadWallet
          ? Promise.all(
              resellers.map(async (reseller) => {
                try {
                  const response = await backendApi.fetchResellerWalletLedger(reseller.id);
                  return { id: reseller.id, entries: response.data ?? [], error: null };
                } catch (cause) {
                  return {
                    id: reseller.id,
                    entries: [],
                    error: errorMessage(cause, "Wallet ledger unavailable."),
                  };
                }
              }),
            )
          : Promise.resolve([]),
        Promise.all(
          portfolioOwners.map(async (reseller) => {
            try {
              const response = await backendApi.fetchResellerSubClients(reseller.id);
              return { id: reseller.id, clients: response.data ?? [], error: null };
            } catch (cause) {
              return {
                id: reseller.id,
                clients: [],
                error: errorMessage(cause, "Sub-client portfolio unavailable."),
              };
            }
          }),
        ),
      ]);
      if (!active) return;
      setLedgerByReseller((current) => {
        const next = new Map(current);
        for (const result of ledgerResults) next.set(result.id, result.entries);
        return next;
      });
      setClientsByReseller((current) => {
        const next = new Map(current);
        for (const result of portfolioResults) next.set(result.id, result.clients);
        return next;
      });
      setLedgerErrors((current) => {
        const next = new Map(current);
        for (const result of ledgerResults) {
          if (result.error) next.set(result.id, result.error);
          else next.delete(result.id);
        }
        return next;
      });
      setPortfolioErrors((current) => {
        const next = new Map(current);
        for (const result of portfolioResults) {
          if (result.error) next.set(result.id, result.error);
          else next.delete(result.id);
        }
        return next;
      });
      const ledgerFailures = ledgerResults.filter((result) => result.error).length;
      setWalletSnapshotError(
        ledgerFailures > 0
          ? `Wallet KPI snapshot is partial: ${ledgerFailures} ledger ${ledgerFailures === 1 ? "source is" : "sources are"} unavailable.`
          : null,
      );
      setSupplementalLoading(false);
    }

    void loadSupplemental();
    return () => {
      active = false;
    };
  }, [canReadWallet, resellers]);

  const loadLedger = useCallback(async (resellerId: string) => {
    setLoadingLedgerId(resellerId);
    try {
      const response = await backendApi.fetchResellerWalletLedger(resellerId);
      setLedgerByReseller((current) => new Map(current).set(resellerId, response.data ?? []));
      setLedgerErrors((current) => {
        const next = new Map(current);
        next.delete(resellerId);
        return next;
      });
    } catch (cause) {
      setLedgerErrors((current) =>
        new Map(current).set(resellerId, errorMessage(cause, "Wallet ledger unavailable.")),
      );
    } finally {
      setLoadingLedgerId(null);
    }
  }, []);

  const loadPortfolio = useCallback(async (resellerId: string) => {
    setLoadingPortfolioId(resellerId);
    try {
      const response = await backendApi.fetchResellerSubClients(resellerId);
      setClientsByReseller((current) => new Map(current).set(resellerId, response.data ?? []));
      setPortfolioErrors((current) => {
        const next = new Map(current);
        next.delete(resellerId);
        return next;
      });
    } catch (cause) {
      setPortfolioErrors((current) =>
        new Map(current).set(resellerId, errorMessage(cause, "Sub-client portfolio unavailable.")),
      );
    } finally {
      setLoadingPortfolioId(null);
    }
  }, []);

  useEffect(() => {
    if (
      !selectedId ||
      !canReadWallet ||
      supplementalLoading ||
      ledgerByReseller.has(selectedId) ||
      ledgerErrors.has(selectedId) ||
      loadingLedgerId === selectedId
    ) {
      return;
    }
    void loadLedger(selectedId);
  }, [
    canReadWallet,
    ledgerByReseller,
    ledgerErrors,
    loadLedger,
    loadingLedgerId,
    selectedId,
    supplementalLoading,
  ]);

  useEffect(() => {
    if (
      !selectedId ||
      supplementalLoading ||
      clientsByReseller.has(selectedId) ||
      portfolioErrors.has(selectedId) ||
      loadingPortfolioId === selectedId
    ) {
      return;
    }
    void loadPortfolio(selectedId);
  }, [
    clientsByReseller,
    loadPortfolio,
    loadingPortfolioId,
    portfolioErrors,
    selectedId,
    supplementalLoading,
  ]);

  const selectedReseller = resellers.find((reseller) => reseller.id === selectedId) ?? null;
  const selectedLedger = selectedId ? (ledgerByReseller.get(selectedId) ?? []) : [];
  const selectedClients = selectedId ? (clientsByReseller.get(selectedId) ?? []) : [];
  const resellerNames = useMemo(
    () => new Map(resellers.map((reseller) => [reseller.id, reseller.name])),
    [resellers],
  );

  const activeSubClientCounts = useMemo(() => {
    const uniqueClients = new Map<string, ResellerSubClient>();
    for (const clients of clientsByReseller.values()) {
      for (const client of clients) uniqueClients.set(client.id, client);
    }
    const counts = new Map<string, number>();
    for (const client of uniqueClients.values()) {
      if (!client.reseller_id) continue;
      if (!client.services.some((service) => service.status === "ACTIVE")) continue;
      counts.set(client.reseller_id, (counts.get(client.reseller_id) ?? 0) + 1);
    }
    return counts;
  }, [clientsByReseller]);

  const visibleResellers = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = resellers.filter((reseller) => {
      if (tier !== "ALL" && reseller.tier !== tier) return false;
      if (status !== "ALL" && reseller.status !== status) return false;
      if (!query) return true;
      return [
        reseller.name,
        reseller.code,
        reseller.business_id,
        reseller.email,
        reseller.contact_phone,
      ].some((value) => value?.toLowerCase().includes(query));
    });
    if (matches.length === 0) return [];
    const byId = new Map(resellers.map((reseller) => [reseller.id, reseller]));
    const visibleIds = new Set<string>();
    for (const match of matches) {
      let current: ResellerRecord | undefined = match;
      while (current && !visibleIds.has(current.id)) {
        visibleIds.add(current.id);
        current = current.parent_reseller_id ? byId.get(current.parent_reseller_id) : undefined;
      }
    }
    return resellers.filter((reseller) => visibleIds.has(reseller.id));
  }, [resellers, search, status, tier]);

  const metrics = useMemo(() => {
    const activeResellers = resellers.filter((reseller) => reseller.status === "ACTIVE").length;
    const totalFloat = resellers.reduce((sum, reseller) => {
      const wallet = reseller.wallet;
      return sum + Number(wallet?.available_balance ?? 0) + Number(wallet?.locked_balance ?? 0);
    }, 0);
    const allEntries = [...ledgerByReseller.values()].flat();
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const activations24h = allEntries.filter(
      (entry) =>
        entry.transaction_type === "SUBCLIENT_ACTIVATION_DEBIT" &&
        new Date(entry.created_at).getTime() >= cutoff,
    ).length;
    const commissionSettled = allEntries
      .filter((entry) => entry.transaction_type === "COMMISSION_CREDIT")
      .reduce((sum, entry) => sum + Number(entry.amount), 0);
    return { activeResellers, totalFloat, activations24h, commissionSettled };
  }, [ledgerByReseller, resellers]);

  const filtersActive = search.trim() !== "" || tier !== "ALL" || status !== "ALL";
  const walletSnapshotComplete =
    canReadWallet && !walletSnapshotError && ledgerByReseller.size >= resellers.length;

  function selectReseller(reseller: ResellerRecord, tab?: "ledger" | "portfolio") {
    setSelectedId(reseller.id);
    if (tab) setActiveTab(tab);
  }

  function toggleExpanded(resellerId: string) {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(resellerId)) next.delete(resellerId);
      else next.add(resellerId);
      return next;
    });
  }

  function refresh() {
    setNotice(null);
    setRefreshKey((current) => current + 1);
  }

  async function openServiceReference(serviceId: string) {
    if (!selectedId) return;
    let clients = selectedClients;
    let match: { client: ResellerSubClient; service: ResellerSubClientService } | null = null;
    for (const client of clients) {
      const service = client.services.find((candidate) => candidate.id === serviceId);
      if (service) {
        match = { client, service };
        break;
      }
    }
    if (!match) {
      try {
        const response = await backendApi.fetchResellerSubClients(selectedId);
        clients = response.data ?? [];
        setClientsByReseller((current) => new Map(current).set(selectedId, clients));
        for (const client of clients) {
          const service = client.services.find((candidate) => candidate.id === serviceId);
          if (service) {
            match = { client, service };
            break;
          }
        }
      } catch (cause) {
        setNotice({
          kind: "err",
          text: errorMessage(cause, "The linked service could not be loaded."),
        });
        return;
      }
    }
    if (!match) {
      setNotice({
        kind: "err",
        text: "The linked customer service is outside this reseller's scope.",
      });
      return;
    }
    setActivationRequest({
      resellerId: match.client.reseller_id ?? selectedId,
      client: match.client,
      service: match.service,
    });
  }

  if (loading) {
    return (
      <section className="min-h-[70vh] bg-[#0F172A] p-4 sm:p-6">
        <NocLoading label="Loading reseller hierarchy and wallet liabilities…" />
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="min-h-[70vh] bg-[#0F172A] p-4 sm:p-6">
        <NocError message={loadError} onRetry={refresh} />
      </section>
    );
  }

  return (
    <section className="min-h-full bg-[#0F172A] p-4 text-slate-100 sm:p-6">
      <div className="mx-auto max-w-[1700px] space-y-5">
        <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div>
            <p className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#38BDF8]">
              <Network className="h-3.5 w-3.5" /> Channel operations · Wallet control
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
              Reseller & Channel Operations
            </h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-400">
              Multi-tier hierarchy, transactional wallet ledgers, wholesale package activation, and
              direct parent-child fund distribution.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="border-[#475569] bg-[#1E293B] text-slate-200 hover:bg-[#334155]"
              onClick={refresh}
            >
              <RefreshCw
                className={cn("h-4 w-4", (loading || supplementalLoading) && "animate-spin")}
              />
              Refresh
            </Button>
            <Button
              type="button"
              className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
              disabled={!canManageWallet || resellers.length === 0}
              onClick={() =>
                selectedReseller
                  ? setFundsRequest({ mode: "topup", resellerId: selectedReseller.id })
                  : setNotice({
                      kind: "err",
                      text: "Select a reseller before opening the wallet dialog.",
                    })
              }
            >
              <Plus className="h-4 w-4" /> Top-Up Wallet
            </Button>
          </div>
        </header>

        {notice && (
          <div
            role={notice.kind === "err" ? "alert" : "status"}
            className={cn(
              "rounded-lg border px-4 py-3 text-sm",
              notice.kind === "err"
                ? "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FDA4AF]"
                : "border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]",
            )}
          >
            {notice.text}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Active Channel Resellers"
            value={String(metrics.activeResellers)}
            detail={`${resellers.length} total across three tier levels`}
            icon={UsersRound}
            tone="sky"
          />
          <KpiCard
            label="Total Float / Wallet Liability"
            value={walletSnapshotComplete ? formatBdt(metrics.totalFloat) : "Restricted"}
            detail={
              canReadWallet
                ? (walletSnapshotError ?? "Available plus locked balances in BDT")
                : "Requires reseller.wallet.read permission"
            }
            icon={WalletCards}
            tone="emerald"
          />
          <KpiCard
            label="24h Sub-Client Activations"
            value={walletSnapshotComplete ? String(metrics.activations24h) : "Restricted"}
            detail={
              canReadWallet
                ? (walletSnapshotError ?? "Wallet-paid activations in the last 24 hours")
                : "Requires reseller.wallet.read permission"
            }
            icon={UserRoundCheck}
            tone="violet"
          />
          <KpiCard
            label="Total Commission / Margin Settled"
            value={walletSnapshotComplete ? formatBdt(metrics.commissionSettled) : "Restricted"}
            detail={
              canReadWallet
                ? (walletSnapshotError ?? "Commission credits recorded in wallet ledgers")
                : "Requires reseller.wallet.read permission"
            }
            icon={BadgeDollarSign}
            tone="amber"
          />
        </div>

        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(460px,0.85fr)]">
          <NocPanel
            title="Multi-Tier Reseller Hierarchy"
            eyebrow={`${visibleResellers.length} visible · ${resellers.length} total`}
            icon={<Network className="h-4 w-4" />}
            bodyClassName="min-w-0"
          >
            <div className="grid gap-2 border-b border-[#334155] p-3 sm:grid-cols-2 lg:grid-cols-[minmax(220px,1fr)_190px_160px]">
              <label className="relative">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-600" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search name, code, phone…"
                  className={cn(INPUT_CLASS, "pl-9")}
                  aria-label="Search reseller hierarchy"
                />
              </label>
              <Select value={tier} onValueChange={(value) => setTier(value as typeof tier)}>
                <SelectTrigger
                  className={cn(INPUT_CLASS, "w-full")}
                  aria-label="Filter reseller tier"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  {TIER_OPTIONS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option === "ALL" ? "All reseller tiers" : tierLabel(option)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
                <SelectTrigger
                  className={cn(INPUT_CLASS, "w-full")}
                  aria-label="Filter reseller status"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  {STATUS_OPTIONS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option === "ALL" ? "All statuses" : option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ResellerHierarchyTree
              resellers={visibleResellers}
              selectedId={selectedId}
              expandedIds={expandedIds}
              activeSubClientCounts={activeSubClientCounts}
              filtersActive={filtersActive}
              canManage={canManage}
              canReadWallet={canReadWallet}
              canManageWallet={canManageWallet}
              onToggle={toggleExpanded}
              onSelect={selectReseller}
              onFunds={(reseller, mode) => setFundsRequest({ mode, resellerId: reseller.id })}
              onActivate={(reseller) => {
                selectReseller(reseller, "portfolio");
                setActivationRequest({ resellerId: reseller.id });
              }}
              onLedger={(reseller) => selectReseller(reseller, "ledger")}
            />
          </NocPanel>

          <NocPanel
            title="Reseller Inspector"
            eyebrow={
              selectedReseller
                ? `${selectedReseller.code} · ${tierLabel(selectedReseller.tier)}`
                : "No selection"
            }
            icon={<ReceiptText className="h-4 w-4" />}
            bodyClassName="min-w-0"
          >
            {!selectedReseller ? (
              <NocEmpty
                title="Select a reseller"
                description="Choose a hierarchy row to inspect its wallet ledger and sub-client portfolio."
              />
            ) : (
              <div className="min-w-0">
                <div className="border-b border-[#334155] p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold text-slate-50">
                        {selectedReseller.name}
                      </h3>
                      <p className={cn("mt-1 text-[10px] text-slate-500", RESELLER_MONO_CLASS)}>
                        {selectedReseller.business_id}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase",
                          tierClass(selectedReseller.tier),
                        )}
                      >
                        {tierLabel(selectedReseller.tier)}
                      </span>
                      <span
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase",
                          statusClass(selectedReseller.status),
                        )}
                      >
                        {selectedReseller.status}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ["Available", canReadWallet ? (selectedReseller.wallet?.available_balance ?? "0.00") : "Restricted"],
                      ["Locked", canReadWallet ? (selectedReseller.wallet?.locked_balance ?? "0.00") : "Restricted"],
                      ["Credit limit", selectedReseller.credit_limit],
                      ["Commission", selectedReseller.commission_rate],
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        className="rounded-md border border-[#334155] bg-[#0F172A] p-2"
                      >
                        <p className="text-[9px] uppercase tracking-[0.1em] text-slate-600">
                          {label}
                        </p>
                        <p
                          className={cn(
                            "mt-1 truncate text-xs text-slate-200",
                            RESELLER_MONO_CLASS,
                          )}
                        >
                          {label === "Commission" ? formatPercent(value) : formatBdt(value)}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-3 sm:p-4">
                  <Tabs
                    value={activeTab}
                    onValueChange={(value) => setActiveTab(value as typeof activeTab)}
                  >
                    <TabsList className="grid h-auto w-full grid-cols-2 gap-1 border border-[#334155] bg-[#0F172A] p-1">
                      <TabsTrigger
                        value="ledger"
                        className="gap-1.5 py-2 text-xs text-slate-400 data-[state=active]:bg-[#1E293B] data-[state=active]:text-[#7DD3FC]"
                      >
                        <ReceiptText className="h-3.5 w-3.5" /> Wallet Ledger
                      </TabsTrigger>
                      <TabsTrigger
                        value="portfolio"
                        className="gap-1.5 py-2 text-xs text-slate-400 data-[state=active]:bg-[#1E293B] data-[state=active]:text-[#5EEAD4]"
                      >
                        <UserRoundPlus className="h-3.5 w-3.5" /> Sub-Clients
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent value="ledger" className="mt-4">
                      <ResellerWalletLedger
                        key={selectedReseller.id}
                        entries={selectedLedger}
                        loading={
                          loadingLedgerId === selectedReseller.id ||
                          (supplementalLoading && !ledgerByReseller.has(selectedReseller.id))
                        }
                        error={
                          ledgerErrors.get(selectedReseller.id) ??
                          (ledgerByReseller.has(selectedReseller.id) ? null : walletSnapshotError)
                        }
                        canReadWallet={canReadWallet}
                        onRetry={() => void loadLedger(selectedReseller.id)}
                        onServiceReference={(serviceId) => void openServiceReference(serviceId)}
                      />
                    </TabsContent>
                    <TabsContent value="portfolio" className="mt-4">
                      <ResellerSubClientPortfolio
                        reseller={selectedReseller}
                        clients={selectedClients}
                        resellerNames={resellerNames}
                        loading={
                          loadingPortfolioId === selectedReseller.id ||
                          (supplementalLoading && !clientsByReseller.has(selectedReseller.id))
                        }
                        error={
                          portfolioErrors.get(selectedReseller.id) ??
                          (clientsByReseller.has(selectedReseller.id) ? null : walletSnapshotError)
                        }
                        canManage={canManage && canReadWallet}
                        onRetry={() => void loadPortfolio(selectedReseller.id)}
                        onActivate={(client, service) =>
                          setActivationRequest({
                            resellerId: client.reseller_id ?? selectedReseller.id,
                            client,
                            service,
                          })
                        }
                      />
                    </TabsContent>
                  </Tabs>
                </div>
              </div>
            )}
          </NocPanel>
        </div>

        {supplementalLoading && (
          <div
            className="flex items-center justify-center gap-2 text-xs text-slate-500"
            role="status"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0EA5E9]" />
            Refreshing wallet KPI and active sub-client snapshots…
          </div>
        )}

        <ResellerFundsDialog
          request={fundsRequest}
          resellers={resellers}
          canManageWallet={canManageWallet}
          canReadWallet={canReadWallet}
          onClose={() => setFundsRequest(null)}
          onCompleted={(message) => {
            setFundsRequest(null);
            refresh();
            setNotice({ kind: "ok", text: message });
          }}
        />
        <ResellerActivationDialog
          request={activationRequest}
          resellers={resellers}
          canManage={canManage}
          canReadWallet={canReadWallet}
          onClose={() => setActivationRequest(null)}
          onCompleted={() => {
            setActivationRequest(null);
            refresh();
            setNotice({
              kind: "ok",
              text: "Sub-client package operation completed and wallet ledger updated.",
            });
          }}
        />
      </div>
    </section>
  );
}
