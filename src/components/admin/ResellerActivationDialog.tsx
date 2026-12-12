import { Loader2, ShieldAlert, UserRoundPlus, WalletCards } from "lucide-react";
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
import { NocLoading } from "@/components/admin/NocUi";
import { cn } from "@/lib/utils";
import {
  BackendApiError,
  backendApi,
  type ResellerPackageRate,
  type ResellerRecord,
  type ResellerSubClient,
  type ResellerSubClientService,
} from "@/services/backend-api";
import {
  formatBdt,
  RESELLER_MONO_CLASS,
  shortId,
  statusClass,
  tierLabel,
} from "@/components/admin/reseller-utils";

const INPUT_CLASS =
  "border-[#475569] bg-[#0F172A] text-slate-100 placeholder:text-slate-600 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";

type ActivationRequest = {
  resellerId: string;
  client?: ResellerSubClient | undefined;
  service?: ResellerSubClientService | undefined;
};

type ResellerActivationDialogProps = {
  request: ActivationRequest | null;
  resellers: ResellerRecord[];
  canManage: boolean;
  canReadWallet: boolean;
  onClose: () => void;
  onCompleted: () => void;
};

function errorMessage(error: unknown): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) return "You do not have permission to activate reseller services.";
    return error.message;
  }
  return error instanceof Error ? error.message : "The package operation could not be completed.";
}

export function ResellerActivationDialog({
  request,
  resellers,
  canManage,
  canReadWallet,
  onClose,
  onCompleted,
}: ResellerActivationDialogProps) {
  const [clients, setClients] = useState<ResellerSubClient[]>([]);
  const [rates, setRates] = useState<ResellerPackageRate[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [packageId, setPackageId] = useState("");
  const [billingMonths, setBillingMonths] = useState("1");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!request) return;
    setOwnerId(request.resellerId);
    setServiceId(request.service?.id ?? "");
    setPackageId("");
    setBillingMonths("1");
    setIdempotencyKey(crypto.randomUUID());
    setError(null);
    setLoading(true);
    let active = true;
    backendApi
      .fetchResellerSubClients(request.resellerId)
      .then((response) => {
        if (!active) return;
        const rows = response.data ?? [];
        setClients(rows);
        const initialService =
          request.service ??
          rows
            .flatMap((client) => client.services)
            .find((service) => service.status !== "TERMINATED");
        if (initialService) {
          setServiceId(initialService.id);
          const owner = rows.find((client) =>
            client.services.some((service) => service.id === initialService.id),
          );
          if (owner?.reseller_id) setOwnerId(owner.reseller_id);
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request]);

  useEffect(() => {
    if (!request || !ownerId) return;
    let active = true;
    setRates([]);
    setPackageId("");
    backendApi
      .fetchResellerPackageRates(ownerId)
      .then((response) => {
        if (!active) return;
        const activeRates = (response.data ?? []).filter((rate) => rate.package.active);
        setRates(activeRates);
        setPackageId(activeRates[0]?.package_id ?? "");
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [ownerId, request]);

  const serviceOptions = useMemo(
    () =>
      clients.flatMap((client) =>
        client.services
          .filter((service) => service.status !== "TERMINATED")
          .map((service) => ({ client, service })),
      ),
    [clients],
  );
  const selectedOption = serviceOptions.find(({ service }) => service.id === serviceId) ?? null;
  const selectedRate = rates.find((rate) => rate.package_id === packageId) ?? null;
  const owner = resellers.find((reseller) => reseller.id === ownerId) ?? null;
  const walletVisible = canReadWallet && owner?.wallet != null;
  const currentBalance = Number(owner?.wallet?.available_balance ?? 0);
  const packageCost = Number(selectedRate?.wholesale_price ?? 0);
  const remainingBalance = currentBalance - packageCost;
  const insufficientBalance = walletVisible && Boolean(selectedRate) && currentBalance < packageCost;

  function selectService(nextServiceId: string) {
    const option = serviceOptions.find(({ service }) => service.id === nextServiceId);
    setServiceId(nextServiceId);
    setError(null);
    if (option?.client.reseller_id) setOwnerId(option.client.reseller_id);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !canManage ||
      !walletVisible ||
      !selectedOption ||
      !selectedRate ||
      insufficientBalance
    )
      return;
    setSubmitting(true);
    setError(null);
    try {
      await backendApi.activateOrRenewSubClientPackage({
        resellerId: ownerId,
        customerServiceId: selectedOption.service.id,
        packageId: selectedRate.package_id,
        billingMonths: Number(billingMonths),
        idempotencyKey,
      });
      onCompleted();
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
      <DialogContent className="max-h-[90vh] max-w-[calc(100vw-2rem)] overflow-y-auto border-[#334155] bg-[#1E293B] p-5 text-slate-100 sm:max-w-xl sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg text-slate-50">
            <UserRoundPlus className="h-5 w-5 text-[#5EEAD4]" />
            Activate / Renew Sub-Client Package
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            The wholesale package cost is debited atomically from the owning reseller wallet.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <NocLoading label="Loading sub-client services and wholesale rates…" />
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1.5">
              <Label htmlFor="activation-service" className="text-xs text-slate-400">
                Customer service
              </Label>
              <Select value={serviceId} onValueChange={selectService} disabled={submitting}>
                <SelectTrigger id="activation-service" className={cn(INPUT_CLASS, "h-10 w-full")}>
                  <SelectValue placeholder="Select a service" />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  {serviceOptions.map(({ client, service }) => (
                    <SelectItem key={service.id} value={service.id}>
                      {client.name} · {service.package_name ?? "No package"} ·{" "}
                      {service.status.replaceAll("_", " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedOption && (
                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500">
                  <span
                    className={cn(
                      "rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase",
                      statusClass(selectedOption.service.status),
                    )}
                  >
                    {selectedOption.service.status.replaceAll("_", " ")}
                  </span>
                  <span className={RESELLER_MONO_CLASS}>{shortId(selectedOption.service.id)}</span>
                  {owner && (
                    <span>
                      Wallet owner: {owner.name} · {tierLabel(owner.tier)}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="activation-package" className="text-xs text-slate-400">
                  Wholesale package
                </Label>
                <Select value={packageId} onValueChange={setPackageId} disabled={submitting}>
                  <SelectTrigger id="activation-package" className={cn(INPUT_CLASS, "h-10 w-full")}>
                    <SelectValue placeholder="Select a package rate" />
                  </SelectTrigger>
                  <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                    {rates.map((rate) => (
                      <SelectItem key={rate.id} value={rate.package_id}>
                        {rate.package.name} · {formatBdt(rate.wholesale_price)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="activation-months" className="text-xs text-slate-400">
                  Billing period
                </Label>
                <Select
                  value={billingMonths}
                  onValueChange={setBillingMonths}
                  disabled={submitting}
                >
                  <SelectTrigger id="activation-months" className={cn(INPUT_CLASS, "h-10 w-full")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                    {["1", "3", "6", "12"].map((months) => (
                      <SelectItem key={months} value={months}>
                        {months} {months === "1" ? "month" : "months"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {rates.length === 0 && !loading && (
              <p className="rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/5 p-2 text-xs text-amber-200">
                No active wholesale package rates are configured for the owning reseller.
              </p>
            )}

            <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3">
              <p className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                <WalletCards className="h-3.5 w-3.5 text-[#38BDF8]" /> Wallet debit preview
              </p>
              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Current Balance</dt>
                  <dd className={cn("text-slate-100", RESELLER_MONO_CLASS)}>
                    {walletVisible ? formatBdt(currentBalance) : "Restricted"}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Wholesale Package Cost</dt>
                  <dd className={cn("text-[#FB7185]", RESELLER_MONO_CLASS)}>
                    − {formatBdt(packageCost)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-[#334155] pt-2">
                  <dt className="font-medium text-slate-300">Remaining Balance</dt>
                  <dd
                    className={cn(
                      "text-sm font-semibold",
                      RESELLER_MONO_CLASS,
                      walletVisible && remainingBalance < 0 ? "text-[#FB7185]" : "text-[#34D399]",
                    )}
                  >
                    {walletVisible ? formatBdt(remainingBalance) : "Restricted"}
                  </dd>
                </div>
              </dl>
              <p className="mt-2 text-[10px] leading-4 text-slate-600">
                One wholesale charge per activation or renewal. Each billing month adds 30 days to
                the service expiry.
              </p>
            </div>

            {!walletVisible && (
              <p
                role="alert"
                className="rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/5 p-2 text-xs text-amber-200"
              >
                reseller.wallet.read permission and wallet data are required to preview and confirm
                this debit.
              </p>
            )}
            {insufficientBalance && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-2 text-xs text-[#FDA4AF]"
              >
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Insufficient wallet balance. Top up at least{" "}
                {formatBdt(packageCost - currentBalance)} before submitting.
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
                  !canManage ||
                  !walletVisible ||
                  submitting ||
                  !selectedOption ||
                  !selectedRate ||
                  insufficientBalance
                }
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UserRoundPlus className="h-4 w-4" />
                )}
                {submitting ? "Processing…" : "Activate / Renew"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
