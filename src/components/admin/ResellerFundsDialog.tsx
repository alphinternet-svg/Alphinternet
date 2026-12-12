import { ArrowRight, Loader2, ShieldAlert, WalletCards } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { BackendApiError, backendApi, type ResellerRecord } from "@/services/backend-api";
import { formatBdt, RESELLER_MONO_CLASS } from "@/components/admin/reseller-utils";

const INPUT_CLASS =
  "border-[#475569] bg-[#0F172A] text-slate-100 placeholder:text-slate-600 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";

type FundsRequest = {
  mode: "topup" | "transfer";
  resellerId: string;
};

type ResellerFundsDialogProps = {
  request: FundsRequest | null;
  resellers: ResellerRecord[];
  canManageWallet: boolean;
  canReadWallet: boolean;
  onClose: () => void;
  onCompleted: (message: string) => void;
};

function errorMessage(error: unknown): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) return "You do not have permission to manage reseller wallets.";
    return error.message;
  }
  return error instanceof Error ? error.message : "The wallet operation could not be completed.";
}

export function ResellerFundsDialog({
  request,
  resellers,
  canManageWallet,
  canReadWallet,
  onClose,
  onCompleted,
}: ResellerFundsDialogProps) {
  const [mode, setMode] = useState<"topup" | "transfer">("topup");
  const [fromResellerId, setFromResellerId] = useState("");
  const [toResellerId, setToResellerId] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeResellers = useMemo(
    () => resellers.filter((reseller) => reseller.status === "ACTIVE"),
    [resellers],
  );
  const directChildren = useMemo(
    () => activeResellers.filter((reseller) => reseller.parent_reseller_id === fromResellerId),
    [activeResellers, fromResellerId],
  );
  const source = resellers.find((reseller) => reseller.id === fromResellerId) ?? null;
  const destination = resellers.find((reseller) => reseller.id === toResellerId) ?? null;
  const numericAmount = Number(amount);
  const validAmount = /^\d{1,12}(\.\d{1,2})?$/.test(amount) && numericAmount > 0;
  const sourceWalletVisible = canReadWallet && source?.wallet != null;
  const sourceBalance = Number(source?.wallet?.available_balance ?? 0);
  const insufficientTransfer =
    mode === "transfer" && validAmount && sourceWalletVisible && numericAmount > sourceBalance;

  useEffect(() => {
    if (!request) return;
    const children = activeResellers.filter(
      (reseller) => reseller.parent_reseller_id === request.resellerId,
    );
    setMode(request.mode);
    setFromResellerId(request.resellerId);
    setToResellerId(request.mode === "transfer" ? (children[0]?.id ?? "") : request.resellerId);
    setAmount("");
    setNotes("");
    setIdempotencyKey(crypto.randomUUID());
    setError(null);
  }, [activeResellers, request]);

  function changeMode(nextMode: "topup" | "transfer") {
    setMode(nextMode);
    setError(null);
    if (nextMode === "transfer") {
      setFromResellerId(request?.resellerId ?? "");
      const children = activeResellers.filter(
        (reseller) => reseller.parent_reseller_id === request?.resellerId,
      );
      setToResellerId(children[0]?.id ?? "");
    } else {
      setFromResellerId("");
      setToResellerId(request?.resellerId ?? "");
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageWallet || !validAmount || !toResellerId || insufficientTransfer) return;
    if (mode === "transfer" && (!fromResellerId || !sourceWalletVisible || directChildren.length === 0))
      return;
    setSubmitting(true);
    setError(null);
    try {
      await backendApi.transferResellerWalletFunds({
        ...(mode === "transfer" ? { fromResellerId } : {}),
        toResellerId,
        amount: numericAmount.toFixed(2),
        ...(mode === "topup" && notes.trim() ? { notes: notes.trim() } : {}),
        idempotencyKey,
      });
      onCompleted(
        mode === "topup"
          ? `Wallet top-up of ${formatBdt(numericAmount)} completed.`
          : `Transfer of ${formatBdt(numericAmount)} completed.`,
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-[calc(100vw-2rem)] overflow-y-auto border-[#334155] bg-[#1E293B] p-5 text-slate-100 sm:max-w-lg sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg text-slate-50">
            <WalletCards className="h-5 w-5 text-[#34D399]" />
            Reseller Wallet Funds
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Admin top-ups and direct parent-child transfers are atomic and idempotent.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={submit}>
          <div className="grid grid-cols-2 gap-2" aria-label="Wallet operation type">
            <button
              type="button"
              className={cn(
                "h-9 rounded-md border text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40",
                mode === "topup"
                  ? "border-[#10B981]/50 bg-[#10B981]/10 text-[#6EE7B7]"
                  : "border-[#334155] bg-[#0F172A] text-slate-500 hover:text-slate-300",
              )}
              aria-pressed={mode === "topup"}
              onClick={() => changeMode("topup")}
            >
              Admin Top-Up
            </button>
            <button
              type="button"
              className={cn(
                "h-9 rounded-md border text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40",
                mode === "transfer"
                  ? "border-[#0EA5E9]/50 bg-[#0EA5E9]/10 text-[#7DD3FC]"
                  : "border-[#334155] bg-[#0F172A] text-slate-500 hover:text-slate-300",
              )}
              aria-pressed={mode === "transfer"}
              onClick={() => changeMode("transfer")}
            >
              Parent → Child Transfer
            </button>
          </div>

          {mode === "transfer" && (
            <div className="space-y-1.5">
              <Label htmlFor="transfer-from" className="text-xs text-slate-400">
                From reseller
              </Label>
              <Select
                value={fromResellerId}
                onValueChange={(value) => {
                  const children = activeResellers.filter(
                    (reseller) => reseller.parent_reseller_id === value,
                  );
                  setFromResellerId(value);
                  setToResellerId(children[0]?.id ?? "");
                  setError(null);
                }}
                disabled={submitting}
              >
                <SelectTrigger id="transfer-from" className={cn(INPUT_CLASS, "h-10 w-full")}>
                  <SelectValue placeholder="Select parent reseller" />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  {activeResellers
                    .filter((reseller) => reseller.tier !== "SUB_RESELLER")
                    .map((reseller) => (
                      <SelectItem key={reseller.id} value={reseller.id}>
                        {reseller.name} · {reseller.code}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {source && (
                <p className={cn("text-[10px] text-slate-500", RESELLER_MONO_CLASS)}>
                  Available balance: {sourceWalletVisible ? formatBdt(sourceBalance) : "Restricted"}
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="funds-to" className="text-xs text-slate-400">
              {mode === "topup" ? "Top-up reseller" : "To direct child reseller"}
            </Label>
            <Select
              value={toResellerId}
              onValueChange={(value) => {
                setToResellerId(value);
                setError(null);
              }}
              disabled={submitting}
            >
              <SelectTrigger id="funds-to" className={cn(INPUT_CLASS, "h-10 w-full")}>
                <SelectValue placeholder="Select destination reseller" />
              </SelectTrigger>
              <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                {(mode === "transfer" ? directChildren : activeResellers).map((reseller) => (
                  <SelectItem key={reseller.id} value={reseller.id}>
                    {reseller.name} · {reseller.code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {mode === "transfer" && directChildren.length === 0 && (
              <p className="text-[10px] text-amber-300">
                The selected parent has no active direct child reseller.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="funds-amount" className="text-xs text-slate-400">
              Amount (BDT)
            </Label>
            <Input
              id="funds-amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.00"
              className={cn(INPUT_CLASS, "h-10 font-mono tabular-nums")}
              disabled={submitting}
              required
            />
          </div>

          {mode === "topup" && (
            <div className="space-y-1.5">
              <Label htmlFor="funds-notes" className="text-xs text-slate-400">
                Notes <span className="text-slate-600">(optional)</span>
              </Label>
              <Textarea
                id="funds-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                maxLength={2000}
                placeholder="Settlement or adjustment reference"
                className={cn(INPUT_CLASS, "min-h-20 resize-none")}
                disabled={submitting}
              />
            </div>
          )}

          <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-500">
                {mode === "topup" ? "Top-up destination" : "Transfer route"}
              </span>
              <span className="min-w-0 truncate text-right text-slate-300">
                {mode === "topup"
                  ? (destination?.name ?? "Select a reseller")
                  : `${source?.name ?? "Select parent"} → ${destination?.name ?? "Select child"}`}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 border-t border-[#334155] pt-2">
              <span className="text-slate-500">Wallet movement</span>
              <span className={cn("font-semibold text-[#34D399]", RESELLER_MONO_CLASS)}>
                + {formatBdt(validAmount ? numericAmount : 0)}
              </span>
            </div>
            {mode === "transfer" && validAmount && (
              <>
                <div className="mt-2 flex items-center justify-between gap-3 border-t border-[#334155] pt-2">
                  <span className="text-slate-500">Parent wallet debit</span>
                  <span className={cn("font-semibold text-[#FB7185]", RESELLER_MONO_CLASS)}>
                    − {formatBdt(numericAmount)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="text-slate-500">Child wallet credit</span>
                  <span className={cn("font-semibold text-[#34D399]", RESELLER_MONO_CLASS)}>
                    + {formatBdt(numericAmount)}
                  </span>
                </div>
              </>
            )}
          </div>

          {mode === "transfer" && !sourceWalletVisible && (
            <p
              role="alert"
              className="rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/5 p-2 text-xs text-amber-200"
            >
              reseller.wallet.read permission and wallet data are required to confirm a transfer.
            </p>
          )}
          {insufficientTransfer && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-xs text-[#FDA4AF]"
            >
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Insufficient source wallet balance for this transfer.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-xs text-[#FDA4AF]"
            >
              {error}
            </p>
          )}

          <Input type="hidden" value={idempotencyKey} readOnly aria-hidden="true" tabIndex={-1} />
          <p
            className={cn("truncate text-[9px] text-slate-600", RESELLER_MONO_CLASS)}
            title={idempotencyKey}
          >
            Session idempotency key: {idempotencyKey || "Generating…"}
          </p>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              className="border-[#475569] bg-[#0F172A] text-slate-300 hover:bg-[#334155]"
              disabled={submitting}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
              disabled={
                !canManageWallet ||
                submitting ||
                !validAmount ||
                !toResellerId ||
                insufficientTransfer ||
                (mode === "transfer" && (!sourceWalletVisible || directChildren.length === 0))
              }
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              {submitting
                ? "Processing…"
                : mode === "topup"
                  ? "Confirm Top-Up"
                  : "Confirm Transfer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
