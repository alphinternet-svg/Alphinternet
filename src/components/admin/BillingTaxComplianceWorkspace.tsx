import {
  BadgeDollarSign,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  FilePlus2,
  FileText,
  Hash,
  Loader2,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  StickyNote,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import {
  BackendApiError,
  backendApi,
  type FiscalSequence,
  type InvoiceCreditNotePayload,
  type InvoiceCreditNoteView,
  type ManualTaxInvoicePayload,
  type TaxInvoice,
  type TaxProfile,
  type TaxProfilePayload,
} from "@/services/backend-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 25;
const PANEL_CLASS = "border-[#334155] bg-[#1E293B] text-slate-100 shadow-none";
const INPUT_CLASS =
  "border-[#475569] bg-[#0F172A] text-slate-100 placeholder:text-slate-500 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";
const SELECT_CLASS = cn(INPUT_CLASS, "h-10");
const STATUS_OPTIONS = ["PAID", "UNPAID", "GRACE_PERIOD", "OVERDUE", "CREDITED"] as const;

type Notice = { kind: "ok" | "err"; text: string } | null;
type LedgerFilters = { search: string; status: string; fiscalYear: string };

function fiscalYearFor(date: Date): string {
  const year = date.getUTCFullYear();
  const startYear = date.getUTCMonth() >= 6 ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

function money(value: string | number | null | undefined): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  return `৳${amount.toLocaleString("en-BD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function text(value: string | number | null | undefined): string {
  return value == null || value === "" ? "—" : String(value);
}

function displayDate(value: string | null | undefined, includeTime = false): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return text(value);
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit" } : {}),
    timeZone: "Asia/Dhaka",
  });
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403) return "You do not have permission to perform this billing action.";
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

function statusClass(status: string): string {
  switch (status.toUpperCase()) {
    case "PAID":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
    case "GRACE_PERIOD":
      return "border-amber-500/30 bg-amber-500/10 text-amber-300";
    case "OVERDUE":
      return "border-rose-500/30 bg-rose-500/10 text-rose-300";
    case "CREDITED":
      return "border-slate-500/40 bg-slate-500/10 text-slate-300";
    default:
      return "border-sky-500/30 bg-sky-500/10 text-sky-300";
  }
}

function InvoiceStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={cn("font-mono text-[10px]", statusClass(status))}>
      {status.replaceAll("_", " ")}
    </Badge>
  );
}

function Field({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-xs font-medium text-slate-400">
        {label}
      </Label>
      {children}
    </div>
  );
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0 border-b border-[#334155] py-2.5 last:border-b-0">
      <dt className="text-[11px] uppercase tracking-[0.12em] text-slate-500">{label}</dt>
      <dd className={cn("mt-1 break-words text-sm text-slate-200", mono && "font-mono")}>
        {value}
      </dd>
    </div>
  );
}

function KpiCard({
  label,
  value,
  detail,
  icon: Icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof ReceiptText;
}) {
  return (
    <Card className={cn(PANEL_CLASS, "overflow-hidden")}>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
              {label}
            </p>
            <p className="mt-2 truncate font-mono text-xl font-semibold tabular-nums text-slate-50 sm:text-2xl">
              {value}
            </p>
          </div>
          <span className="rounded-lg border border-[#334155] bg-[#0F172A] p-2 text-[#38BDF8]">
            <Icon className="h-4 w-4" />
          </span>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-slate-500">{detail}</p>
      </CardContent>
    </Card>
  );
}

function previousSequenceNumber(value: string): string {
  try {
    return (BigInt(value) - 1n).toString().padStart(6, "0");
  } catch {
    return "000000";
  }
}

function InvoiceDrawer({
  invoice,
  canUpdate,
  downloading,
  onClose,
  onDownload,
  onCredit,
}: {
  invoice: TaxInvoice | null;
  canUpdate: boolean;
  downloading: boolean;
  onClose: () => void;
  onDownload: (invoice: TaxInvoice) => void;
  onCredit: (invoice: TaxInvoice) => void;
}) {
  return (
    <Sheet open={invoice !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className={cn(
          "z-[60] w-full border-[#334155] bg-[#1E293B] p-0 text-slate-100 sm:max-w-2xl",
          "data-[state=open]:duration-300 data-[state=closed]:duration-300",
        )}
      >
        {invoice && (
          <div className="flex h-full flex-col">
            <SheetHeader className="border-b border-[#334155] bg-[#172033] px-5 py-4 text-left">
              <div className="flex flex-wrap items-center justify-between gap-3 pr-8">
                <div>
                  <SheetTitle className="font-mono text-lg text-slate-50">
                    {invoice.taxInvoiceNumber ?? invoice.businessId}
                  </SheetTitle>
                  <SheetDescription className="text-slate-400">
                    Immutable Mushak-6.3 invoice record
                  </SheetDescription>
                </div>
                <InvoiceStatusBadge status={invoice.effectiveStatus} />
              </div>
              <div className="flex flex-wrap gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
                  disabled={!invoice.taxInvoiceNumber || downloading}
                  onClick={() => onDownload(invoice)}
                >
                  {downloading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  Download PDF
                </Button>
                {canUpdate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
                    disabled={!invoice.taxInvoiceNumber}
                    onClick={() => onCredit(invoice)}
                  >
                    <StickyNote className="h-4 w-4" />
                    Issue credit note
                  </Button>
                )}
              </div>
            </SheetHeader>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Subscriber & service
                </h3>
                <dl className="grid gap-x-5 sm:grid-cols-2">
                  <DetailRow
                    label="Subscriber ID"
                    value={invoice.customerBusinessId ?? invoice.customerId}
                    mono
                  />
                  <DetailRow label="Customer" value={invoice.customerName} />
                  <DetailRow label="PPPoE username" value={invoice.pppoeUsername} mono />
                  <DetailRow label="Package" value={invoice.packageName} />
                  <DetailRow label="Billing cycle" value={invoice.period ?? invoice.fiscalYear} />
                  <DetailRow
                    label="Issue date"
                    value={displayDate(invoice.taxIssuedAt ?? invoice.createdAt)}
                  />
                  <DetailRow label="Due date" value={displayDate(invoice.dueDate)} />
                  <DetailRow label="Fiscal year" value={invoice.fiscalYear} mono />
                </dl>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Financial breakdown
                </h3>
                <div className="overflow-hidden rounded-lg border border-[#334155]">
                  <Table>
                    <TableBody>
                      {[
                        ["Base fee", money(invoice.amount)],
                        ["Supplementary duty (SD)", money(invoice.sdAmount)],
                        ["Taxable value", money(invoice.taxableAmount)],
                        ["Telecom VAT", money(invoice.vatAmount)],
                        ["Levy", money(invoice.levyAmount)],
                        ["Discount", `− ${money(invoice.discount)}`],
                        ["Previous dues / adjustment", money(invoice.adjustment)],
                        ["Credit notes", `− ${money(invoice.creditedAmount)}`],
                        ["Payments allocated", `− ${money(invoice.paidAmount)}`],
                      ].map(([label, value]) => (
                        <TableRow key={label} className="border-[#334155] hover:bg-[#0F172A]/50">
                          <TableCell className="text-slate-400">{label}</TableCell>
                          <TableCell className="text-right font-mono tabular-nums text-slate-200">
                            {value}
                          </TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="border-[#334155] bg-[#0F172A] hover:bg-[#0F172A]">
                        <TableCell className="font-semibold text-slate-100">
                          Total payable
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold tabular-nums text-[#38BDF8]">
                          {money(invoice.netPayable)}
                        </TableCell>
                      </TableRow>
                      <TableRow className="border-[#334155] bg-[#0F172A] hover:bg-[#0F172A]">
                        <TableCell className="font-semibold text-slate-100">
                          Outstanding due
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold tabular-nums text-slate-100">
                          {money(invoice.dueAmount)}
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Invoice items
                </h3>
                {invoice.items.length === 0 ? (
                  <p className="text-sm text-slate-500">No invoice items were recorded.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-[#334155]">
                    <Table>
                      <TableHeader className="bg-[#0F172A]">
                        <TableRow className="border-[#334155]">
                          <TableHead className="text-slate-400">Description</TableHead>
                          <TableHead className="text-right text-slate-400">Base</TableHead>
                          <TableHead className="text-right text-slate-400">Taxable</TableHead>
                          <TableHead className="text-right text-slate-400">VAT</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {invoice.items.map((item) => (
                          <TableRow key={item.id} className="border-[#334155]">
                            <TableCell className="text-slate-200">{item.description}</TableCell>
                            <TableCell className="text-right font-mono tabular-nums">
                              {money(item.amount)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums">
                              {money(item.taxableAmount)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums">
                              {money(item.vatAmount)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Payment verification
                </h3>
                <dl className="grid gap-x-5 sm:grid-cols-2">
                  <DetailRow
                    label="Gateway transaction ID"
                    value={invoice.gatewayTransactionId}
                    mono
                  />
                  <DetailRow label="Paid amount" value={money(invoice.paidAmount)} />
                </dl>
                {invoice.allocations.length > 0 && (
                  <div className="mt-2 overflow-x-auto rounded-lg border border-[#334155]">
                    <Table>
                      <TableHeader className="bg-[#0F172A]">
                        <TableRow className="border-[#334155]">
                          <TableHead className="text-slate-400">Payment</TableHead>
                          <TableHead className="text-slate-400">Gateway TrxID</TableHead>
                          <TableHead className="text-right text-slate-400">Allocated</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {invoice.allocations.map((allocation) => (
                          <TableRow key={allocation.id} className="border-[#334155]">
                            <TableCell className="font-mono text-xs">
                              {allocation.paymentBusinessId}
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              {allocation.gatewayTransactionId ?? allocation.reference ?? "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums">
                              {money(allocation.amount)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Linked credit notes
                </h3>
                {invoice.creditNotes.length === 0 ? (
                  <p className="text-sm text-slate-500">No credit notes have been issued.</p>
                ) : (
                  <div className="space-y-2">
                    {invoice.creditNotes.map((note) => (
                      <div
                        key={note.id}
                        className="rounded-lg border border-[#334155] bg-[#0F172A] p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-sm text-slate-100">
                            {note.creditNoteNumber}
                          </span>
                          <span className="font-mono text-sm text-slate-300">
                            − {money(note.adjustmentAmount)}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-slate-400">{note.reason}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          {displayDate(note.createdAt, true)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Immutable tax_snapshot_json
                </h3>
                <pre className="max-h-72 overflow-auto rounded-lg border border-[#334155] bg-[#0F172A] p-3 font-mono text-[11px] leading-relaxed text-slate-400">
                  {invoice.taxSnapshot
                    ? JSON.stringify(invoice.taxSnapshot, null, 2)
                    : "No snapshot recorded"}
                </pre>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#38BDF8]">
                  Lifecycle history
                </h3>
                {invoice.lifecycleHistory.length === 0 ? (
                  <p className="text-sm text-slate-500">No lifecycle events were recorded.</p>
                ) : (
                  <ol className="space-y-2 border-l border-[#475569] pl-4">
                    {[...invoice.lifecycleHistory].reverse().map((event) => (
                      <li
                        key={event.id}
                        className="relative text-sm before:absolute before:-left-[21px] before:top-1.5 before:h-2 before:w-2 before:rounded-full before:bg-[#0EA5E9]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-200">
                            {event.type}
                            {event.status ? ` · ${event.status.replaceAll("_", " ")}` : ""}
                          </span>
                          <span className="font-mono text-xs text-slate-500">
                            {displayDate(event.createdAt, true)}
                          </span>
                        </div>
                        {event.reason && <p className="text-slate-400">{event.reason}</p>}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CreditNoteDialog({
  invoice,
  onClose,
  onCredited,
}: {
  invoice: TaxInvoice;
  onClose: () => void;
  onCredited: (note: InvoiceCreditNoteView) => void;
}) {
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const availableCredit = Math.max(0, invoice.total - invoice.creditedAmount);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const adjustmentAmount = Number(amount);
    if (reason.trim().length < 5) {
      setError("Enter a reason of at least 5 characters.");
      return;
    }
    if (!Number.isFinite(adjustmentAmount) || adjustmentAmount <= 0) {
      setError("Enter a credit amount greater than zero.");
      return;
    }
    if (adjustmentAmount > availableCredit) {
      setError(`Credit cannot exceed the uncredited invoice total of ${money(availableCredit)}.`);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const payload: InvoiceCreditNotePayload = { reason: reason.trim(), adjustmentAmount };
      const response = await backendApi.billing.createInvoiceCreditNote(invoice.id, payload);
      if (!response.data) throw new Error("The credit-note response was empty.");
      onCredited(response.data);
    } catch (cause) {
      setError(errorMessage(cause, "The credit note could not be issued."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={cn(PANEL_CLASS, "border-[#334155]")}>
        <DialogHeader>
          <DialogTitle className="text-slate-50">Issue immutable credit note</DialogTitle>
          <DialogDescription className="text-slate-400">
            The original tax invoice and consecutive number remain unchanged. This action is audited
            and cannot be deleted.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-slate-200">
                {invoice.taxInvoiceNumber ?? invoice.businessId}
              </span>
              <InvoiceStatusBadge status={invoice.effectiveStatus} />
            </div>
            <p className="mt-2 text-slate-400">
              Uncredited invoice total:{" "}
              <span className="font-mono text-slate-200">{money(availableCredit)}</span>
            </p>
          </div>
          <Field label="Reason" htmlFor="credit-reason">
            <Textarea
              id="credit-reason"
              className={INPUT_CLASS}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Billing correction approved by finance"
              maxLength={1000}
              required
            />
          </Field>
          <Field label="Adjustment amount (BDT)" htmlFor="credit-amount">
            <Input
              id="credit-amount"
              className={cn(INPUT_CLASS, "font-mono tabular-nums")}
              type="number"
              min="0.01"
              max={availableCredit}
              step="0.01"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.00"
              required
            />
          </Field>
          {Number(amount) > Number(invoice.dueAmount) && Number(amount) > 0 && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200">
              This credit exceeds the current outstanding due. It does not create or settle a
              refund; payment allocation remains unchanged.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-200"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="border-[#475569] bg-transparent text-slate-300"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
              disabled={busy}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Issue credit note
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IssueInvoiceDialog({
  open,
  profiles,
  onOpenChange,
  onIssued,
}: {
  open: boolean;
  profiles: TaxProfile[];
  onOpenChange: (open: boolean) => void;
  onIssued: (invoiceNumber: string) => void;
}) {
  const defaultProfileId = profiles.find((profile) => profile.active)?.id ?? profiles[0]?.id ?? "";
  const [form, setForm] = useState({
    customerId: "",
    customerBusinessId: "",
    subscriptionId: "",
    taxProfileId: defaultProfileId,
    taxPricingMode: "TAX_EXCLUSIVE",
    period: "",
    amount: "",
    discount: "0",
    adjustment: "0",
    dueDate: "",
    description: "Recurring telecom service",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const dueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    setForm({
      customerId: "",
      customerBusinessId: "",
      subscriptionId: "",
      taxProfileId: defaultProfileId,
      taxPricingMode: "TAX_EXCLUSIVE",
      period: new Date().toISOString().slice(0, 7),
      amount: "",
      discount: "0",
      adjustment: "0",
      dueDate,
      description: "Recurring telecom service",
    });
    setError(null);
  }, [defaultProfileId, open]);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.customerId.trim() && !form.customerBusinessId.trim()) {
      setError("Enter a customer UUID or customer business ID.");
      return;
    }
    if (!form.taxProfileId) {
      setError("Select a tax profile before issuing the invoice.");
      return;
    }
    const amount = Number(form.amount);
    const discount = Number(form.discount || 0);
    const adjustment = Number(form.adjustment || 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Base amount must be greater than zero.");
      return;
    }
    if (
      !Number.isFinite(discount) ||
      discount < 0 ||
      !Number.isFinite(adjustment) ||
      adjustment < 0
    ) {
      setError("Discount and adjustment must be zero or greater.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const payload: ManualTaxInvoicePayload = {
        taxProfileId: form.taxProfileId,
        taxPricingMode: form.taxPricingMode as ManualTaxInvoicePayload["taxPricingMode"],
        amount,
        discount,
        adjustment,
        ...(form.customerId.trim() ? { customerId: form.customerId.trim() } : {}),
        ...(form.customerBusinessId.trim()
          ? { customerBusinessId: form.customerBusinessId.trim() }
          : {}),
        ...(form.subscriptionId.trim() ? { subscriptionId: form.subscriptionId.trim() } : {}),
        ...(form.period.trim() ? { period: form.period.trim() } : {}),
        ...(form.dueDate ? { dueDate: form.dueDate } : {}),
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
      };
      const response = await backendApi.billing.issueManualTaxInvoice(payload);
      if (!response.data) throw new Error("The invoice response was empty.");
      onIssued(response.data.taxInvoiceNumber ?? response.data.businessId);
    } catch (cause) {
      setError(errorMessage(cause, "The tax invoice could not be issued."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !busy && onOpenChange(nextOpen)}>
      <DialogContent className={cn(PANEL_CLASS, "max-h-[90vh] overflow-y-auto sm:max-w-2xl")}>
        <DialogHeader>
          <DialogTitle className="text-slate-50">Issue manual tax invoice</DialogTitle>
          <DialogDescription className="text-slate-400">
            Issues the next gapless Mushak-6.3 number and stores an immutable seller and tax
            snapshot.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Customer UUID" htmlFor="invoice-customer-id">
              <Input
                id="invoice-customer-id"
                className={INPUT_CLASS}
                value={form.customerId}
                onChange={(event) => update("customerId", event.target.value)}
                placeholder="Customer UUID"
              />
            </Field>
            <Field label="Customer business ID" htmlFor="invoice-customer-business-id">
              <Input
                id="invoice-customer-business-id"
                className={INPUT_CLASS}
                value={form.customerBusinessId}
                onChange={(event) => update("customerBusinessId", event.target.value)}
                placeholder="CUS-000123"
              />
            </Field>
          </div>
          <Field label="Subscription UUID (optional)" htmlFor="invoice-subscription-id">
            <Input
              id="invoice-subscription-id"
              className={INPUT_CLASS}
              value={form.subscriptionId}
              onChange={(event) => update("subscriptionId", event.target.value)}
              placeholder="Subscription UUID"
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Tax profile" htmlFor="invoice-tax-profile">
              <Select
                value={form.taxProfileId}
                onValueChange={(value) => update("taxProfileId", value)}
              >
                <SelectTrigger id="invoice-tax-profile" className={SELECT_CLASS}>
                  <SelectValue placeholder="Select profile" />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  {profiles.map((profile) => (
                    <SelectItem key={profile.id} value={profile.id}>
                      {profile.name} · VAT {profile.vatRate}% / SD {profile.sdRate}%
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Pricing mode" htmlFor="invoice-pricing-mode">
              <Select
                value={form.taxPricingMode}
                onValueChange={(value) => update("taxPricingMode", value)}
              >
                <SelectTrigger id="invoice-pricing-mode" className={SELECT_CLASS}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                  <SelectItem value="TAX_EXCLUSIVE">Tax exclusive</SelectItem>
                  <SelectItem value="TAX_INCLUSIVE">Tax inclusive</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Billing period" htmlFor="invoice-period">
              <Input
                id="invoice-period"
                className={INPUT_CLASS}
                value={form.period}
                onChange={(event) => update("period", event.target.value)}
                placeholder="2026-11"
              />
            </Field>
            <Field label="Due date" htmlFor="invoice-due-date">
              <Input
                id="invoice-due-date"
                type="date"
                className={INPUT_CLASS}
                value={form.dueDate}
                onChange={(event) => update("dueDate", event.target.value)}
              />
            </Field>
            <Field label="Base amount (BDT)" htmlFor="invoice-amount">
              <Input
                id="invoice-amount"
                type="number"
                min="0.01"
                step="0.01"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.amount}
                onChange={(event) => update("amount", event.target.value)}
                placeholder="0.00"
                required
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Discount (BDT)" htmlFor="invoice-discount">
              <Input
                id="invoice-discount"
                type="number"
                min="0"
                step="0.01"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.discount}
                onChange={(event) => update("discount", event.target.value)}
              />
            </Field>
            <Field label="Previous dues / adjustment (BDT)" htmlFor="invoice-adjustment">
              <Input
                id="invoice-adjustment"
                type="number"
                min="0"
                step="0.01"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.adjustment}
                onChange={(event) => update("adjustment", event.target.value)}
              />
            </Field>
          </div>
          <Field label="Line description" htmlFor="invoice-description">
            <Input
              id="invoice-description"
              className={INPUT_CLASS}
              value={form.description}
              onChange={(event) => update("description", event.target.value)}
            />
          </Field>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-200"
            >
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="border-[#475569] bg-transparent text-slate-300"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
              disabled={busy || profiles.length === 0}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Issue tax invoice
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TaxProfileForm({
  canUpdate,
  onSaved,
}: {
  canUpdate: boolean;
  onSaved: (profileName: string) => void;
}) {
  const [form, setForm] = useState({
    businessId: "",
    name: "",
    legalName: "",
    registeredAddress: "",
    binNumber: "",
    vatRate: "15",
    sdRate: "5",
    levyRate: "0",
    vatOnSd: true,
    invoicePrefix: "TAX",
    active: true,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const vatRate = Number(form.vatRate);
    const sdRate = Number(form.sdRate);
    const levyRate = Number(form.levyRate);
    if (
      ![vatRate, sdRate, levyRate].every(
        (rate) => Number.isFinite(rate) && rate >= 0 && rate <= 100,
      )
    ) {
      setError("VAT, SD, and levy rates must be between 0 and 100.");
      return;
    }
    if (!/^[A-Z0-9-]{2,20}$/.test(form.invoicePrefix.trim().toUpperCase())) {
      setError("Invoice prefix must be 2–20 uppercase letters, numbers, or hyphens.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const payload: TaxProfilePayload = {
        businessId: form.businessId.trim(),
        name: form.name.trim(),
        legalName: form.legalName.trim(),
        registeredAddress: form.registeredAddress.trim(),
        binNumber: form.binNumber.trim(),
        vatRate,
        sdRate,
        levyRate,
        vatOnSd: form.vatOnSd,
        invoicePrefix: form.invoicePrefix.trim().toUpperCase(),
        active: form.active,
      };
      const response = await backendApi.billing.upsertTaxProfile(payload);
      if (!response.data) throw new Error("The tax-profile response was empty.");
      onSaved(response.data.name);
      setForm((current) => ({
        ...current,
        businessId: "",
        name: "",
        legalName: "",
        registeredAddress: "",
        binNumber: "",
      }));
    } catch (cause) {
      setError(errorMessage(cause, "The tax profile could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className={PANEL_CLASS}>
      <CardHeader>
        <CardTitle className="text-base text-slate-100">Tax profile</CardTitle>
        <CardDescription className="text-slate-400">
          Seller identity and rates are frozen into each issued invoice. Creating an active profile
          deactivates the previous active profile.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Business ID" htmlFor="tax-business-id">
              <Input
                id="tax-business-id"
                className={INPUT_CLASS}
                value={form.businessId}
                onChange={(event) => update("businessId", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
            <Field label="Profile name" htmlFor="tax-profile-name">
              <Input
                id="tax-profile-name"
                className={INPUT_CLASS}
                value={form.name}
                onChange={(event) => update("name", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
          </div>
          <Field label="ISP legal name" htmlFor="tax-legal-name">
            <Input
              id="tax-legal-name"
              className={INPUT_CLASS}
              value={form.legalName}
              onChange={(event) => update("legalName", event.target.value)}
              disabled={!canUpdate}
              required
            />
          </Field>
          <Field label="Registered address" htmlFor="tax-registered-address">
            <Textarea
              id="tax-registered-address"
              className={INPUT_CLASS}
              value={form.registeredAddress}
              onChange={(event) => update("registeredAddress", event.target.value)}
              disabled={!canUpdate}
              required
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="BIN / VAT registration number" htmlFor="tax-bin">
              <Input
                id="tax-bin"
                className={cn(INPUT_CLASS, "font-mono")}
                value={form.binNumber}
                onChange={(event) => update("binNumber", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
            <Field label="Invoice prefix" htmlFor="tax-prefix">
              <Input
                id="tax-prefix"
                className={cn(INPUT_CLASS, "font-mono uppercase")}
                value={form.invoicePrefix}
                onChange={(event) => update("invoicePrefix", event.target.value.toUpperCase())}
                disabled={!canUpdate}
                maxLength={20}
                required
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="VAT %" htmlFor="tax-vat">
              <Input
                id="tax-vat"
                type="number"
                min="0"
                max="100"
                step="0.000001"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.vatRate}
                onChange={(event) => update("vatRate", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
            <Field label="SD %" htmlFor="tax-sd">
              <Input
                id="tax-sd"
                type="number"
                min="0"
                max="100"
                step="0.000001"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.sdRate}
                onChange={(event) => update("sdRate", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
            <Field label="Levy %" htmlFor="tax-levy">
              <Input
                id="tax-levy"
                type="number"
                min="0"
                max="100"
                step="0.000001"
                className={cn(INPUT_CLASS, "font-mono tabular-nums")}
                value={form.levyRate}
                onChange={(event) => update("levyRate", event.target.value)}
                disabled={!canUpdate}
                required
              />
            </Field>
          </div>
          <div className="flex flex-col gap-3 rounded-lg border border-[#334155] bg-[#0F172A] p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Label htmlFor="tax-vat-on-sd" className="text-sm text-slate-200">
                Apply VAT to SD
              </Label>
              <p className="text-xs text-slate-500">
                Includes supplementary duty in the VAT taxable base.
              </p>
            </div>
            <Switch
              id="tax-vat-on-sd"
              checked={form.vatOnSd}
              onCheckedChange={(checked) => update("vatOnSd", checked)}
              disabled={!canUpdate}
            />
          </div>
          <div className="flex flex-col gap-3 rounded-lg border border-[#334155] bg-[#0F172A] p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Label htmlFor="tax-active" className="text-sm text-slate-200">
                Set as active profile
              </Label>
              <p className="text-xs text-slate-500">
                Used by default for newly issued tax invoices.
              </p>
            </div>
            <Switch
              id="tax-active"
              checked={form.active}
              onCheckedChange={(checked) => update("active", checked)}
              disabled={!canUpdate}
            />
          </div>
          {!canUpdate && (
            <p className="flex items-center gap-2 text-xs text-amber-300">
              <ShieldAlert className="h-4 w-4" /> billing.update permission is required to create
              tax profiles.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-200"
            >
              {error}
            </p>
          )}
          <Button
            type="submit"
            className="w-full bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
            disabled={!canUpdate || busy}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Save tax profile
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function BillingTaxComplianceWorkspace() {
  const employee = useEmployeeSession();
  const canRead = employee.permissions.includes("billing.read");
  const canUpdate = employee.permissions.includes("billing.update");
  const currentFiscalYear = useMemo(() => fiscalYearFor(new Date()), []);
  const [tab, setTab] = useState<"ledger" | "configuration">("ledger");
  const [filters, setFilters] = useState<LedgerFilters>({
    search: "",
    status: "",
    fiscalYear: currentFiscalYear,
  });
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [invoices, setInvoices] = useState<TaxInvoice[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [profiles, setProfiles] = useState<TaxProfile[]>([]);
  const [sequences, setSequences] = useState<FiscalSequence[]>([]);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<TaxInvoice | null>(null);
  const [creditInvoice, setCreditInvoice] = useState<TaxInvoice | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setAppliedSearch(filters.search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [filters.search]);

  const loadInvoices = useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const response = await backendApi.billing.fetchTaxInvoices({
        status: filters.status || undefined,
        fiscalYear: filters.fiscalYear || undefined,
        search: appliedSearch || undefined,
        page,
        limit: PAGE_SIZE,
      });
      if (!response.data) throw new Error("The invoice ledger response was empty.");
      setInvoices(response.data);
      setTotal(response.total ?? response.data.length);
    } catch (cause) {
      setLoadError(errorMessage(cause, "The tax invoice ledger is unavailable."));
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, canRead, filters.fiscalYear, filters.status, page]);

  const loadConfiguration = useCallback(async () => {
    if (!canRead) {
      setConfigLoading(false);
      return;
    }
    setConfigLoading(true);
    setConfigError(null);
    try {
      const [profileResponse, sequenceResponse] = await Promise.all([
        backendApi.billing.fetchTaxProfiles(),
        backendApi.billing.fetchFiscalSequences(),
      ]);
      if (!profileResponse.data || !sequenceResponse.data) {
        throw new Error("The tax configuration response was empty.");
      }
      setProfiles(profileResponse.data);
      setSequences(sequenceResponse.data);
    } catch (cause) {
      setConfigError(errorMessage(cause, "Tax configuration is unavailable."));
    } finally {
      setConfigLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices, refreshKey]);

  useEffect(() => {
    void loadConfiguration();
  }, [loadConfiguration, refreshKey]);

  const fiscalYears = useMemo(
    () =>
      Array.from(
        new Set([
          currentFiscalYear,
          filters.fiscalYear,
          ...sequences.map((sequence) => sequence.fiscalYear),
        ]),
      )
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a)),
    [currentFiscalYear, filters.fiscalYear, sequences],
  );

  const metrics = useMemo(() => {
    const billed = invoices.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0);
    const collectedTax = invoices.reduce((sum, invoice) => {
      if (invoice.effectiveStatus !== "PAID") return sum;
      return sum + Number(invoice.vatAmount || 0) + Number(invoice.sdAmount || 0);
    }, 0);
    const unpaid = invoices.filter((invoice) =>
      ["UNPAID", "GRACE_PERIOD", "OVERDUE"].includes(invoice.effectiveStatus),
    );
    const unpaidDue = unpaid.reduce((sum, invoice) => sum + Number(invoice.dueAmount || 0), 0);
    return { billed, collectedTax, unpaidCount: unpaid.length, unpaidDue };
  }, [invoices]);

  const activeSequence = useMemo(() => {
    const activeProfileIds = new Set(
      profiles.filter((profile) => profile.active).map((profile) => profile.id),
    );
    return (
      sequences.find(
        (sequence) =>
          sequence.fiscalYear === currentFiscalYear && activeProfileIds.has(sequence.taxProfileId),
      ) ?? sequences.find((sequence) => sequence.fiscalYear === currentFiscalYear)
    );
  }, [currentFiscalYear, profiles, sequences]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  async function downloadInvoice(invoice: TaxInvoice) {
    setDownloadingId(invoice.id);
    setNotice(null);
    try {
      const filename = await backendApi.billing.downloadTaxInvoicePdf(invoice.id);
      setNotice({ kind: "ok", text: `Downloaded ${filename}.` });
    } catch (cause) {
      setNotice({
        kind: "err",
        text: errorMessage(cause, "The invoice PDF could not be downloaded."),
      });
    } finally {
      setDownloadingId(null);
    }
  }

  async function refreshSelectedInvoice(invoiceId: string) {
    try {
      const response = await backendApi.billing.getInvoice(invoiceId);
      if (response.data) setSelectedInvoice(response.data);
    } catch {
      setSelectedInvoice(null);
    }
  }

  function handleIssued(invoiceNumber: string) {
    setIssueOpen(false);
    setPage(1);
    setRefreshKey((current) => current + 1);
    setNotice({ kind: "ok", text: `Tax invoice ${invoiceNumber} issued successfully.` });
  }

  function handleCredited(note: InvoiceCreditNoteView) {
    const invoiceId = creditInvoice?.id;
    setCreditInvoice(null);
    setRefreshKey((current) => current + 1);
    setNotice({
      kind: "ok",
      text: `Credit note ${note.creditNoteNumber} issued. The original invoice number is unchanged.`,
    });
    if (invoiceId) void refreshSelectedInvoice(invoiceId);
  }

  function handleProfileSaved(profileName: string) {
    setRefreshKey((current) => current + 1);
    setNotice({ kind: "ok", text: `Tax profile ${profileName} saved.` });
  }

  if (!canRead) {
    return (
      <section className="min-h-[70vh] bg-[#0F172A] p-6">
        <Card className={cn(PANEL_CLASS, "mx-auto max-w-lg p-6 text-center")}>
          <ShieldAlert className="mx-auto h-8 w-8 text-rose-400" />
          <h1 className="mt-3 text-lg font-semibold text-slate-100">Billing access required</h1>
          <p className="mt-2 text-sm text-slate-400">
            Your employee account does not have billing.read permission.
          </p>
        </Card>
      </section>
    );
  }

  return (
    <section className="min-h-full bg-[#0F172A] p-4 text-slate-100 sm:p-6">
      <div className="mx-auto max-w-[1600px] space-y-5">
        <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.2em] text-[#38BDF8]">
              Finance · Mushak-6.3 compliance
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
              Billing & Tax Compliance
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-400">
              Consecutive telecom tax invoices, immutable credit adjustments, and fiscal sequence
              audit.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="border-[#475569] bg-[#1E293B] text-slate-200 hover:bg-[#334155]"
              onClick={() => setRefreshKey((current) => current + 1)}
            >
              <RefreshCw className="h-4 w-4" /> Refresh
            </Button>
            <Button
              type="button"
              className="bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]"
              disabled={!canUpdate || configLoading || profiles.length === 0}
              onClick={() => setIssueOpen(true)}
            >
              <FilePlus2 className="h-4 w-4" /> Issue manual tax invoice
            </Button>
          </div>
        </header>

        {profiles.length === 0 && !configLoading && !configError && (
          <div className="flex flex-col justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200 sm:flex-row sm:items-center">
            <span>
              Create a tax profile with legal name, registered address, and BIN before issuing
              invoices.
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-amber-400/40 text-amber-100"
              onClick={() => setTab("configuration")}
            >
              Open tax configuration
            </Button>
          </div>
        )}

        {notice && (
          <div
            role={notice.kind === "err" ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-4 py-3 text-sm",
              notice.kind === "err"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
            )}
          >
            {notice.kind === "err" ? (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Total billed"
            value={money(metrics.billed)}
            detail={`${filters.fiscalYear || "All fiscal years"} · ${invoices.length} loaded ledger ${invoices.length === 1 ? "row" : "rows"}`}
            icon={ReceiptText}
          />
          <KpiCard
            label="Collected VAT & SD"
            value={money(metrics.collectedTax)}
            detail="VAT plus supplementary duty on paid invoices in the loaded ledger."
            icon={BadgeDollarSign}
          />
          <KpiCard
            label="Unpaid / grace period"
            value={`${metrics.unpaidCount} ${metrics.unpaidCount === 1 ? "invoice" : "invoices"}`}
            detail={`${money(metrics.unpaidDue)} outstanding, including overdue balances.`}
            icon={Clock3}
          />
          <KpiCard
            label="Active consecutive sequence"
            value={
              activeSequence
                ? `${activeSequence.prefix}-${activeSequence.fiscalYear}-${previousSequenceNumber(activeSequence.nextNumber)}`
                : "No sequence yet"
            }
            detail={
              activeSequence
                ? `${activeSequence.fiscalYear} · next invoice ${activeSequence.nextNumber.padStart(6, "0")} · next CN ${activeSequence.creditNoteNextNumber.padStart(6, "0")}`
                : "The first issued invoice will initialize the fiscal sequence."
            }
            icon={Hash}
          />
        </div>

        <Tabs value={tab} onValueChange={(value) => setTab(value as "ledger" | "configuration")}>
          <TabsList className="h-auto border border-[#334155] bg-[#1E293B] p-1">
            <TabsTrigger
              value="ledger"
              className="data-[state=active]:bg-[#0EA5E9] data-[state=active]:text-[#082F49]"
            >
              <FileText className="mr-2 h-4 w-4" /> Tax invoice ledger
            </TabsTrigger>
            <TabsTrigger
              value="configuration"
              className="data-[state=active]:bg-[#0EA5E9] data-[state=active]:text-[#082F49]"
            >
              <Hash className="mr-2 h-4 w-4" /> Tax profiles & sequences
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ledger" className="mt-4">
            <Card className={PANEL_CLASS}>
              <CardHeader className="border-b border-[#334155]">
                <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                  <div>
                    <CardTitle className="text-base text-slate-100">
                      Consecutive tax invoice ledger
                    </CardTitle>
                    <CardDescription className="text-slate-400">
                      Issued invoices are immutable. Use credit notes for approved financial
                      corrections.
                    </CardDescription>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <div className="relative sm:w-64">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                      <Input
                        aria-label="Search tax invoices"
                        className={cn(INPUT_CLASS, "pl-9")}
                        value={filters.search}
                        onChange={(event) =>
                          setFilters((current) => ({ ...current, search: event.target.value }))
                        }
                        placeholder="Invoice, customer, PPPoE…"
                      />
                    </div>
                    <Select
                      value={filters.status || "ALL"}
                      onValueChange={(value) => {
                        setFilters((current) => ({
                          ...current,
                          status: value === "ALL" ? "" : value,
                        }));
                        setPage(1);
                      }}
                    >
                      <SelectTrigger
                        aria-label="Filter by invoice status"
                        className={cn(SELECT_CLASS, "sm:w-40")}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                        <SelectItem value="ALL">All statuses</SelectItem>
                        {STATUS_OPTIONS.map((status) => (
                          <SelectItem key={status} value={status}>
                            {status.replaceAll("_", " ")}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={filters.fiscalYear || "ALL"}
                      onValueChange={(value) => {
                        setFilters((current) => ({
                          ...current,
                          fiscalYear: value === "ALL" ? "" : value,
                        }));
                        setPage(1);
                      }}
                    >
                      <SelectTrigger
                        aria-label="Filter by fiscal year"
                        className={cn(SELECT_CLASS, "sm:w-40")}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
                        <SelectItem value="ALL">All fiscal years</SelectItem>
                        {fiscalYears.map((year) => (
                          <SelectItem key={year} value={year}>
                            {year}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                {loadError ? (
                  <div
                    role="alert"
                    className="m-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200"
                  >
                    {loadError}
                  </div>
                ) : loading ? (
                  <div className="flex items-center justify-center gap-2 p-12 text-sm text-slate-400">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading tax invoices…
                  </div>
                ) : invoices.length === 0 ? (
                  <div className="p-12 text-center">
                    <ReceiptText className="mx-auto h-8 w-8 text-slate-600" />
                    <p className="mt-3 text-sm font-medium text-slate-300">No tax invoices found</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Adjust the filters or issue a manual tax invoice.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table className="min-w-[1380px]">
                      <TableHeader className="bg-[#0F172A]">
                        <TableRow className="border-[#334155] hover:bg-transparent">
                          <TableHead className="text-slate-400">Tax invoice</TableHead>
                          <TableHead className="text-slate-400">Customer / PPPoE</TableHead>
                          <TableHead className="text-slate-400">Cycle</TableHead>
                          <TableHead className="text-right text-slate-400">Base</TableHead>
                          <TableHead className="text-right text-slate-400">SD</TableHead>
                          <TableHead className="text-right text-slate-400">VAT</TableHead>
                          <TableHead className="text-right text-slate-400">Total</TableHead>
                          <TableHead className="text-slate-400">Status</TableHead>
                          <TableHead className="text-slate-400">Gateway TrxID</TableHead>
                          <TableHead className="text-right text-slate-400">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {invoices.map((invoice) => (
                          <TableRow
                            key={invoice.id}
                            className="cursor-pointer border-[#334155] hover:bg-[#0F172A]/70"
                            onClick={() => setSelectedInvoice(invoice)}
                          >
                            <TableCell>
                              <button
                                type="button"
                                className="text-left font-mono text-sm font-medium text-[#38BDF8] hover:underline"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedInvoice(invoice);
                                }}
                              >
                                {invoice.taxInvoiceNumber ?? invoice.businessId}
                              </button>
                              <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                                {invoice.businessId}
                              </p>
                            </TableCell>
                            <TableCell>
                              <p className="max-w-48 truncate text-sm text-slate-200">
                                {invoice.customerName ?? "Unnamed customer"}
                              </p>
                              <p className="mt-0.5 max-w-48 truncate font-mono text-[10px] text-slate-500">
                                {invoice.pppoeUsername ??
                                  invoice.customerBusinessId ??
                                  invoice.customerId}
                              </p>
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-sm text-slate-300">
                              {invoice.period ?? invoice.fiscalYear ?? "—"}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-slate-300">
                              {money(invoice.amount)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-slate-300">
                              {money(invoice.sdAmount)}
                            </TableCell>
                            <TableCell className="text-right font-mono tabular-nums text-slate-300">
                              {money(invoice.vatAmount)}
                            </TableCell>
                            <TableCell className="text-right font-mono font-semibold tabular-nums text-slate-100">
                              {money(invoice.total)}
                            </TableCell>
                            <TableCell>
                              <InvoiceStatusBadge status={invoice.effectiveStatus} />
                            </TableCell>
                            <TableCell
                              className="max-w-40 truncate font-mono text-xs text-slate-400"
                              title={invoice.gatewayTransactionId ?? undefined}
                            >
                              {invoice.gatewayTransactionId ?? "—"}
                            </TableCell>
                            <TableCell>
                              <div
                                className="flex justify-end gap-1"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-8 w-8 text-slate-400 hover:bg-[#334155] hover:text-[#38BDF8]"
                                  aria-label={`Download ${invoice.taxInvoiceNumber ?? invoice.businessId} PDF`}
                                  title="Download PDF"
                                  disabled={
                                    !invoice.taxInvoiceNumber || downloadingId === invoice.id
                                  }
                                  onClick={() => void downloadInvoice(invoice)}
                                >
                                  {downloadingId === invoice.id ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Download className="h-4 w-4" />
                                  )}
                                </Button>
                                {canUpdate && (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 text-slate-400 hover:bg-[#334155] hover:text-amber-300"
                                    aria-label={`Issue credit note for ${invoice.taxInvoiceNumber ?? invoice.businessId}`}
                                    title="Issue credit note"
                                    disabled={!invoice.taxInvoiceNumber}
                                    onClick={() => setCreditInvoice(invoice)}
                                  >
                                    <StickyNote className="h-4 w-4" />
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
                <div className="flex flex-col items-center justify-between gap-3 border-t border-[#334155] px-4 py-3 sm:flex-row">
                  <p className="text-xs text-slate-500">
                    {total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1}–
                    {Math.min(page * PAGE_SIZE, total)} of {total}{" "}
                    {total === 1 ? "invoice" : "invoices"}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="border-[#475569] bg-[#0F172A] text-slate-300"
                      disabled={page <= 1 || loading}
                      onClick={() => setPage((current) => Math.max(1, current - 1))}
                    >
                      <ChevronLeft className="h-4 w-4" /> Previous
                    </Button>
                    <span className="font-mono text-xs tabular-nums text-slate-400">
                      Page {page} / {totalPages}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="border-[#475569] bg-[#0F172A] text-slate-300"
                      disabled={page >= totalPages || loading}
                      onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                    >
                      Next <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="configuration" className="mt-4 space-y-5">
            {configError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200"
              >
                {configError}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-rose-400/30 text-rose-100"
                  onClick={() => void loadConfiguration()}
                >
                  Retry
                </Button>
              </div>
            )}
            {configLoading ? (
              <Card
                className={cn(
                  PANEL_CLASS,
                  "flex items-center justify-center gap-2 p-12 text-sm text-slate-400",
                )}
              >
                <Loader2 className="h-4 w-4 animate-spin" /> Loading tax configuration…
              </Card>
            ) : (
              <>
                <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
                  <TaxProfileForm canUpdate={canUpdate} onSaved={handleProfileSaved} />
                  <Card className={PANEL_CLASS}>
                    <CardHeader>
                      <CardTitle className="text-base text-slate-100">Profile register</CardTitle>
                      <CardDescription className="text-slate-400">
                        Seller identities and tax rates retained for audit.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="p-0">
                      {profiles.length === 0 ? (
                        <p className="p-6 text-sm text-slate-500">
                          No tax profiles have been configured.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader className="bg-[#0F172A]">
                              <TableRow className="border-[#334155]">
                                <TableHead className="text-slate-400">Profile</TableHead>
                                <TableHead className="text-slate-400">BIN</TableHead>
                                <TableHead className="text-right text-slate-400">
                                  VAT / SD
                                </TableHead>
                                <TableHead className="text-right text-slate-400">State</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {profiles.map((profile) => (
                                <TableRow key={profile.id} className="border-[#334155]">
                                  <TableCell>
                                    <p className="text-sm text-slate-200">{profile.name}</p>
                                    <p className="font-mono text-[10px] text-slate-500">
                                      {profile.businessId} · {profile.invoicePrefix}
                                    </p>
                                  </TableCell>
                                  <TableCell className="font-mono text-xs text-slate-400">
                                    {profile.binNumber ?? "—"}
                                  </TableCell>
                                  <TableCell className="text-right font-mono text-xs tabular-nums text-slate-300">
                                    {profile.vatRate}% / {profile.sdRate}%
                                  </TableCell>
                                  <TableCell className="text-right">
                                    <Badge
                                      variant="outline"
                                      className={
                                        profile.active
                                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                          : "border-slate-500/30 bg-slate-500/10 text-slate-400"
                                      }
                                    >
                                      {profile.active ? "ACTIVE" : "INACTIVE"}
                                    </Badge>
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>

                <Card className={PANEL_CLASS}>
                  <CardHeader>
                    <CardTitle className="text-base text-slate-100">
                      Fiscal sequence audit
                    </CardTitle>
                    <CardDescription className="text-slate-400">
                      Read-only consecutive counters. Credit notes use an independent sequence and
                      never consume tax invoice numbers.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-0">
                    {sequences.length === 0 ? (
                      <p className="p-6 text-sm text-slate-500">
                        No fiscal sequences have been initialized.
                      </p>
                    ) : (
                      <div className="overflow-x-auto">
                        <Table className="min-w-[900px]">
                          <TableHeader className="bg-[#0F172A]">
                            <TableRow className="border-[#334155]">
                              <TableHead className="text-slate-400">Fiscal year</TableHead>
                              <TableHead className="text-slate-400">Tax profile</TableHead>
                              <TableHead className="text-slate-400">Prefix</TableHead>
                              <TableHead className="text-right text-slate-400">
                                Last invoice
                              </TableHead>
                              <TableHead className="text-right text-slate-400">
                                Next invoice
                              </TableHead>
                              <TableHead className="text-right text-slate-400">
                                Last credit note
                              </TableHead>
                              <TableHead className="text-right text-slate-400">
                                Next credit note
                              </TableHead>
                              <TableHead className="text-right text-slate-400">Updated</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sequences.map((sequence) => (
                              <TableRow key={sequence.id} className="border-[#334155]">
                                <TableCell className="font-mono text-sm text-slate-200">
                                  {sequence.fiscalYear}
                                </TableCell>
                                <TableCell className="text-slate-300">
                                  {sequence.taxProfileName}
                                </TableCell>
                                <TableCell className="font-mono text-xs text-slate-400">
                                  {sequence.prefix}
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums text-slate-300">
                                  {previousSequenceNumber(sequence.nextNumber)}
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums text-[#38BDF8]">
                                  {sequence.nextNumber.padStart(6, "0")}
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums text-slate-300">
                                  {previousSequenceNumber(sequence.creditNoteNextNumber)}
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums text-[#38BDF8]">
                                  {sequence.creditNoteNextNumber.padStart(6, "0")}
                                </TableCell>
                                <TableCell className="text-right text-xs text-slate-500">
                                  {displayDate(sequence.updatedAt, true)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </TabsContent>
        </Tabs>
      </div>

      <InvoiceDrawer
        invoice={selectedInvoice}
        canUpdate={canUpdate}
        downloading={selectedInvoice !== null && downloadingId === selectedInvoice.id}
        onClose={() => setSelectedInvoice(null)}
        onDownload={(invoice) => void downloadInvoice(invoice)}
        onCredit={setCreditInvoice}
      />
      {creditInvoice && (
        <CreditNoteDialog
          invoice={creditInvoice}
          onClose={() => setCreditInvoice(null)}
          onCredited={handleCredited}
        />
      )}
      <IssueInvoiceDialog
        open={issueOpen}
        profiles={profiles}
        onOpenChange={setIssueOpen}
        onIssued={handleIssued}
      />
    </section>
  );
}
