import {
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Link2,
  Link2Off,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { NocEmpty, NocError, NocLoading } from "@/components/admin/NocUi";
import { cn } from "@/lib/utils";
import type { ResellerLedgerFilter, ResellerWalletTransaction } from "@/services/backend-api";
import {
  filterClass,
  formatBdt,
  formatDateTime,
  ledgerAmountClass,
  ledgerContinuity,
  ledgerDescription,
  ledgerDirection,
  RESELLER_MONO_CLASS,
  shortId,
  signedLedgerAmount,
} from "@/components/admin/reseller-utils";

const PAGE_SIZE = 12;
const LEDGER_FILTERS: ResellerLedgerFilter[] = ["ALL", "CREDIT", "DEBIT", "HOLD"];
const INPUT_CLASS =
  "h-9 border-[#475569] bg-[#0F172A] text-xs text-slate-100 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";

type ResellerWalletLedgerProps = {
  entries: ResellerWalletTransaction[];
  loading: boolean;
  error: string | null;
  canReadWallet: boolean;
  onRetry: () => void;
  onServiceReference: (serviceId: string) => void;
};

function dateBoundary(value: string, end: boolean): number | null {
  if (!value) return null;
  const parsed = new Date(`${value}T${end ? "23:59:59.999" : "00:00:00.000"}+06:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}

export function ResellerWalletLedger({
  entries,
  loading,
  error,
  canReadWallet,
  onRetry,
  onServiceReference,
}: ResellerWalletLedgerProps) {
  const [type, setType] = useState<ResellerLedgerFilter>("ALL");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [page, setPage] = useState(1);

  const orderedEntries = useMemo(
    () => [...entries].sort((left, right) => right.created_at.localeCompare(left.created_at)),
    [entries],
  );
  const continuity = useMemo(() => ledgerContinuity(orderedEntries), [orderedEntries]);
  const filteredEntries = useMemo(() => {
    const start = dateBoundary(startDate, false);
    const end = dateBoundary(endDate, true);
    return orderedEntries.filter((entry) => {
      if (type !== "ALL" && ledgerDirection(entry) !== type) return false;
      const timestamp = new Date(entry.created_at).getTime();
      if (start !== null && timestamp < start) return false;
      if (end !== null && timestamp > end) return false;
      return true;
    });
  }, [endDate, orderedEntries, startDate, type]);

  useEffect(() => {
    setPage(1);
  }, [endDate, startDate, type]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visibleEntries = filteredEntries.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const handoffs = Math.max(0, orderedEntries.length - 1);
  const verifiedHandoffs = orderedEntries
    .slice(0, -1)
    .filter((entry) => continuity.get(entry.id) === true).length;
  const continuous = handoffs > 0 && verifiedHandoffs === handoffs;

  if (!canReadWallet) {
    return (
      <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/5 p-4 text-sm text-amber-200">
        Wallet ledger access requires <span className="font-mono">reseller.wallet.read</span>.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-lg border border-[#334155] bg-[#0F172A] p-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
            Entry direction
          </p>
          <div className="flex flex-wrap gap-1.5" aria-label="Wallet ledger direction filter">
            {LEDGER_FILTERS.map((filter) => (
              <button
                key={filter}
                type="button"
                className={filterClass(type === filter)}
                aria-pressed={type === filter}
                onClick={() => setType(filter)}
              >
                {filter}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1 text-[10px] uppercase tracking-[0.12em] text-slate-500">
            Start date
            <Input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(event) => setStartDate(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1 text-[10px] uppercase tracking-[0.12em] text-slate-500">
            End date
            <Input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(event) => setEndDate(event.target.value)}
              className={INPUT_CLASS}
            />
          </label>
        </div>
      </div>

      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
          continuous
            ? "border-[#10B981]/30 bg-[#10B981]/5 text-[#6EE7B7]"
            : "border-[#334155] bg-[#0F172A] text-slate-400",
        )}
      >
        <span className="inline-flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" />
          {handoffs === 0
            ? "Continuity will appear after the second ledger entry"
            : continuous
              ? "Double-entry balance continuity verified"
              : "A balance handoff needs review"}
        </span>
        <span className={RESELLER_MONO_CLASS}>
          {verifiedHandoffs}/{handoffs} handoffs
        </span>
      </div>

      {loading ? (
        <NocLoading label="Loading immutable wallet ledger…" />
      ) : error ? (
        <NocError message={error} onRetry={onRetry} />
      ) : orderedEntries.length === 0 ? (
        <NocEmpty
          title="No wallet ledger entries"
          description="Top-ups, transfers, activations, renewals, and settled commissions will appear here."
        />
      ) : filteredEntries.length === 0 ? (
        <NocEmpty
          title="No entries match these filters"
          description="Change the direction or date range to inspect other wallet movements."
        />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-[#334155] md:block">
            <Table>
              <TableHeader>
                <TableRow className="border-[#334155] hover:bg-transparent">
                  <TableHead className="text-slate-500">Timestamp</TableHead>
                  <TableHead className="text-slate-500">Reference / idempotency</TableHead>
                  <TableHead className="text-slate-500">Description</TableHead>
                  <TableHead className="text-right text-slate-500">Signed amount</TableHead>
                  <TableHead className="text-right text-slate-500">Balance before</TableHead>
                  <TableHead className="text-right text-slate-500">Balance after</TableHead>
                  <TableHead className="text-center text-slate-500">Chain</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleEntries.map((entry) => {
                  const linked = continuity.get(entry.id) === true;
                  return (
                    <TableRow key={entry.id} className="border-[#334155] hover:bg-[#0F172A]/60">
                      <TableCell className="whitespace-nowrap text-xs text-slate-400">
                        {formatDateTime(entry.created_at)}
                      </TableCell>
                      <TableCell className="max-w-[240px]">
                        <p
                          className={cn("truncate text-[11px] text-slate-300", RESELLER_MONO_CLASS)}
                          title={entry.idempotency_key}
                        >
                          {entry.idempotency_key}
                        </p>
                        <p
                          className="mt-1 truncate font-mono text-[10px] text-slate-600"
                          title={entry.reference_id ?? undefined}
                        >
                          {entry.reference_type}
                          {entry.reference_id ? ` · ${shortId(entry.reference_id)}` : ""}
                        </p>
                      </TableCell>
                      <TableCell className="max-w-[280px] text-xs text-slate-300">
                        {entry.reference_type === "CUSTOMER_SERVICE" && entry.reference_id ? (
                          <button
                            type="button"
                            className="text-left text-[#7DD3FC] underline decoration-[#0EA5E9]/40 underline-offset-2 hover:text-white"
                            onClick={() => onServiceReference(entry.reference_id!)}
                          >
                            {ledgerDescription(entry)}
                          </button>
                        ) : entry.reference_type === "PAYMENT" && entry.reference_id ? (
                          <a
                            href={`/admin/billing?search=${encodeURIComponent(entry.reference_id)}`}
                            className="text-[#7DD3FC] underline decoration-[#0EA5E9]/40 underline-offset-2 hover:text-white"
                          >
                            {ledgerDescription(entry)}
                          </a>
                        ) : (
                          ledgerDescription(entry)
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "whitespace-nowrap text-right text-xs font-semibold",
                          RESELLER_MONO_CLASS,
                          ledgerAmountClass(entry),
                        )}
                      >
                        {signedLedgerAmount(entry)}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "whitespace-nowrap text-right text-xs text-slate-400",
                          RESELLER_MONO_CLASS,
                        )}
                      >
                        {formatBdt(entry.balance_before)}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "whitespace-nowrap text-right text-xs text-slate-200",
                          RESELLER_MONO_CLASS,
                        )}
                      >
                        {formatBdt(entry.balance_after)}
                      </TableCell>
                      <TableCell className="text-center">
                        {linked ? (
                          <Link2
                            className="mx-auto h-4 w-4 text-[#34D399]"
                            aria-label="Continuous with next older entry"
                          />
                        ) : (
                          <Link2Off
                            className="mx-auto h-4 w-4 text-[#FBBF24]"
                            aria-label="No older handoff or continuity needs review"
                          />
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <div className="space-y-2 md:hidden">
            {visibleEntries.map((entry) => {
              const linked = continuity.get(entry.id) === true;
              return (
                <article
                  key={entry.id}
                  className="rounded-lg border border-[#334155] bg-[#0F172A] p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-200">
                        {ledgerDescription(entry)}
                      </p>
                      <p className="mt-1 text-[10px] text-slate-500">
                        {formatDateTime(entry.created_at)}
                      </p>
                    </div>
                    <p
                      className={cn(
                        "shrink-0 text-sm font-semibold",
                        RESELLER_MONO_CLASS,
                        ledgerAmountClass(entry),
                      )}
                    >
                      {signedLedgerAmount(entry)}
                    </p>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#334155] pt-2 text-[11px]">
                    <div>
                      <p className="text-slate-600">Balance before</p>
                      <p className={cn("text-slate-400", RESELLER_MONO_CLASS)}>
                        {formatBdt(entry.balance_before)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-slate-600">Balance after</p>
                      <p className={cn("text-slate-200", RESELLER_MONO_CLASS)}>
                        {formatBdt(entry.balance_after)}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#334155] pt-2">
                    <p
                      className="min-w-0 truncate font-mono text-[9px] text-slate-600"
                      title={entry.idempotency_key}
                    >
                      {entry.idempotency_key}
                    </p>
                    {linked ? (
                      <Link2
                        className="h-3.5 w-3.5 shrink-0 text-[#34D399]"
                        aria-label="Continuous with next older entry"
                      />
                    ) : (
                      <Link2Off
                        className="h-3.5 w-3.5 shrink-0 text-[#FBBF24]"
                        aria-label="No older handoff or continuity needs review"
                      />
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {filteredEntries.length > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] pt-3 text-xs text-slate-500">
          <span className={RESELLER_MONO_CLASS}>
            Page {safePage} of {totalPages} · {filteredEntries.length} entries
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#475569] bg-[#0F172A] text-slate-300"
              disabled={safePage <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Previous
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#475569] bg-[#0F172A] text-slate-300"
              disabled={safePage >= totalPages}
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {orderedEntries.length > 0 && !loading && !error && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-slate-500 hover:bg-[#334155] hover:text-slate-200"
          onClick={onRetry}
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh ledger
        </Button>
      )}
      <p className="flex items-center gap-1.5 text-[10px] leading-4 text-slate-600">
        <CalendarRange className="h-3.5 w-3.5 shrink-0" />
        Date filters use Asia/Dhaka. Amounts are stored as positive values; direction is derived
        from the ledger entry type and balance movement.
      </p>
    </div>
  );
}
