import { ChevronRight, ReceiptText, UserRoundPlus, WalletCards } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ResellerRecord } from "@/services/backend-api";
import {
  formatBdt,
  formatPercent,
  RESELLER_MONO_CLASS,
  statusClass,
  tierClass,
  tierLabel,
} from "@/components/admin/reseller-utils";

type ResellerHierarchyTreeProps = {
  resellers: ResellerRecord[];
  selectedId: string | null;
  expandedIds: Set<string>;
  activeSubClientCounts: Map<string, number>;
  filtersActive: boolean;
  canManage: boolean;
  canReadWallet: boolean;
  canManageWallet: boolean;
  onToggle: (resellerId: string) => void;
  onSelect: (reseller: ResellerRecord) => void;
  onFunds: (reseller: ResellerRecord, mode: "topup" | "transfer") => void;
  onActivate: (reseller: ResellerRecord) => void;
  onLedger: (reseller: ResellerRecord) => void;
};

type NodeProps = Omit<ResellerHierarchyTreeProps, "resellers"> & {
  reseller: ResellerRecord;
  children: ResellerRecord[];
  childrenByParent: Map<string, ResellerRecord[]>;
  depth: number;
};

function ResellerNode({
  reseller,
  children,
  childrenByParent,
  depth,
  selectedId,
  expandedIds,
  activeSubClientCounts,
  filtersActive,
  canManage,
  canReadWallet,
  canManageWallet,
  onToggle,
  onSelect,
  onFunds,
  onActivate,
  onLedger,
}: NodeProps) {
  const expanded = filtersActive || expandedIds.has(reseller.id);
  const selected = selectedId === reseller.id;
  const wallet = reseller.wallet;

  return (
    <li>
      <div
        className={cn(
          "border-b border-[#334155]/70 px-3 py-3 transition last:border-b-0",
          selected ? "bg-[#0EA5E9]/10" : "hover:bg-[#0F172A]/55",
        )}
        style={{ boxShadow: selected ? "inset 2px 0 0 #0EA5E9" : undefined }}
      >
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div
            className="flex min-w-0 flex-1 items-start gap-2"
            style={{ paddingLeft: `${depth * 16}px` }}
          >
            <button
              type="button"
              className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-500 transition hover:bg-[#334155] hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 disabled:cursor-default"
              aria-label={
                children.length > 0
                  ? `${expanded ? "Collapse" : "Expand"} ${reseller.name}`
                  : undefined
              }
              aria-expanded={children.length > 0 ? expanded : undefined}
              disabled={children.length === 0}
              onClick={() => onToggle(reseller.id)}
            >
              {children.length > 0 ? (
                <ChevronRight
                  className={cn("h-4 w-4 transition-transform", expanded && "rotate-90")}
                />
              ) : (
                <span className="h-1.5 w-1.5 rounded-full bg-[#475569]" />
              )}
            </button>
            <button
              type="button"
              className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
              aria-pressed={selected}
              onClick={() => onSelect(reseller)}
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-slate-100">
                  {reseller.name}
                </span>
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em]",
                    tierClass(reseller.tier),
                  )}
                >
                  {tierLabel(reseller.tier)}
                </span>
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em]",
                    statusClass(reseller.status),
                  )}
                >
                  {reseller.status}
                </span>
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                <span className={cn("text-slate-400", RESELLER_MONO_CLASS)}>{reseller.code}</span>
                <span aria-hidden="true">·</span>
                <span>{reseller.assigned_pop?.name ?? "No PoP assigned"}</span>
                {reseller.parent_reseller && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">Parent: {reseller.parent_reseller.name}</span>
                  </>
                )}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pl-9 text-xs xl:pl-0">
            <div className="min-w-[132px] rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5">
              <p className="text-[9px] uppercase tracking-[0.12em] text-slate-500">
                Wallet balance
              </p>
              <p className={cn("mt-0.5 text-right text-[#38BDF8]", RESELLER_MONO_CLASS)}>
                {canReadWallet && wallet ? formatBdt(wallet.available_balance) : "Restricted"}
              </p>
            </div>
            <div className="min-w-[92px] rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5">
              <p className="text-[9px] uppercase tracking-[0.12em] text-slate-500">
                Active clients
              </p>
              <p className={cn("mt-0.5 text-right text-slate-200", RESELLER_MONO_CLASS)}>
                {activeSubClientCounts.get(reseller.id) ?? 0}
              </p>
            </div>
            <div className="min-w-[150px] rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5">
              <p className="text-[9px] uppercase tracking-[0.12em] text-slate-500">
                Commission / credit
              </p>
              <p className={cn("mt-0.5 text-right text-slate-300", RESELLER_MONO_CLASS)}>
                {formatPercent(reseller.commission_rate)} · {formatBdt(reseller.credit_limit)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pl-9 xl:pl-0">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
              disabled={!canManageWallet}
              title={
                canManageWallet ? "Top up this reseller wallet" : "reseller.wallet.manage required"
              }
              onClick={() => onFunds(reseller, "topup")}
            >
              <WalletCards className="h-3.5 w-3.5 text-[#34D399]" />
              Top-Up
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
              disabled={!canManageWallet || reseller.tier === "SUB_RESELLER"}
              title={
                reseller.tier === "SUB_RESELLER"
                  ? "Sub-resellers cannot have child resellers"
                  : canManageWallet
                    ? "Transfer funds to a direct child reseller"
                    : "reseller.wallet.manage required"
              }
              onClick={() => onFunds(reseller, "transfer")}
            >
              <WalletCards className="h-3.5 w-3.5 text-[#38BDF8]" />
              Transfer
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
              disabled={!canManage || !canReadWallet}
              title={
                !canManage
                  ? "reseller.manage required"
                  : !canReadWallet
                    ? "reseller.wallet.read required for the debit preview"
                    : "Activate or renew a sub-client package"
              }
              onClick={() => onActivate(reseller)}
            >
              <UserRoundPlus className="h-3.5 w-3.5 text-[#5EEAD4]" />
              Activate
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-slate-400 hover:bg-[#334155] hover:text-slate-100"
              disabled={!canReadWallet}
              title={
                canReadWallet
                  ? "Inspect the immutable wallet ledger"
                  : "reseller.wallet.read required"
              }
              onClick={() => onLedger(reseller)}
            >
              <ReceiptText className="h-3.5 w-3.5" />
              Ledger
            </Button>
          </div>
        </div>
      </div>
      {expanded && children.length > 0 && (
        <ul>
          {children.map((child) => (
            <ResellerNode
              key={child.id}
              reseller={child}
              children={childrenByParent.get(child.id) ?? []}
              childrenByParent={childrenByParent}
              depth={depth + 1}
              selectedId={selectedId}
              expandedIds={expandedIds}
              activeSubClientCounts={activeSubClientCounts}
              filtersActive={filtersActive}
              canManage={canManage}
              canReadWallet={canReadWallet}
              canManageWallet={canManageWallet}
              onToggle={onToggle}
              onSelect={onSelect}
              onFunds={onFunds}
              onActivate={onActivate}
              onLedger={onLedger}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function ResellerHierarchyTree(props: ResellerHierarchyTreeProps) {
  const tree = useMemo(() => {
    const ids = new Set(props.resellers.map((reseller) => reseller.id));
    const childrenByParent = new Map<string, ResellerRecord[]>();
    const roots: ResellerRecord[] = [];
    for (const reseller of props.resellers) {
      if (reseller.parent_reseller_id && ids.has(reseller.parent_reseller_id)) {
        const siblings = childrenByParent.get(reseller.parent_reseller_id) ?? [];
        siblings.push(reseller);
        childrenByParent.set(reseller.parent_reseller_id, siblings);
      } else {
        roots.push(reseller);
      }
    }
    const sort = (left: ResellerRecord, right: ResellerRecord) =>
      left.name.localeCompare(right.name) || left.code.localeCompare(right.code);
    roots.sort(sort);
    for (const siblings of childrenByParent.values()) siblings.sort(sort);
    return { roots, childrenByParent };
  }, [props.resellers]);

  if (tree.roots.length === 0) {
    return (
      <div className="px-5 py-12 text-center">
        <p className="text-sm font-medium text-slate-300">No resellers match these filters</p>
        <p className="mt-1 text-xs text-slate-500">
          Clear a filter to inspect the channel hierarchy.
        </p>
      </div>
    );
  }

  return (
    <ul aria-label="Multi-tier reseller hierarchy" className="max-h-[760px] overflow-auto">
      {tree.roots.map((reseller) => (
        <ResellerNode
          key={reseller.id}
          reseller={reseller}
          children={tree.childrenByParent.get(reseller.id) ?? []}
          childrenByParent={tree.childrenByParent}
          depth={0}
          selectedId={props.selectedId}
          expandedIds={props.expandedIds}
          activeSubClientCounts={props.activeSubClientCounts}
          filtersActive={props.filtersActive}
          canManage={props.canManage}
          canReadWallet={props.canReadWallet}
          canManageWallet={props.canManageWallet}
          onToggle={props.onToggle}
          onSelect={props.onSelect}
          onFunds={props.onFunds}
          onActivate={props.onActivate}
          onLedger={props.onLedger}
        />
      ))}
    </ul>
  );
}
