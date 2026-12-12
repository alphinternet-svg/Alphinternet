import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, LoaderCircle, Search, UserRoundCheck, X } from "lucide-react";

import {
  backendApi,
  type IpamAddressFamily,
  type IpamPrefixRecord,
  type IpamPrefixRole,
} from "@/services/backend-api";
import { cn } from "@/lib/utils";
import { NocBadge, NocButton, nocControlClass, nocMonoClass } from "@/components/admin/NocUi";
import {
  CidrValidationError,
  cidrsOverlap,
  containsCidr,
  delegationLengths,
  formatCapacity,
  isQuarantineExpired,
  parseCidr,
  prefixCapacity,
  roleLabels,
  type ParsedCidr,
} from "@/components/admin/ipam-utils";

export type IpamPopOption = { id: string; name: string; area?: string | null };

type CustomerOption = {
  id: string;
  businessId: string;
  fullName: string;
  mobile: string;
  status: string;
};

type CustomerServiceOption = {
  id: string;
  serviceType: string;
  packageName: string | null;
  status: string | null;
};

type CustomerDetail = CustomerOption & { services: CustomerServiceOption[] };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function IpamDialog({
  title,
  description,
  icon,
  onClose,
  busy,
  children,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  onClose: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-[#020617]/85 backdrop-blur-sm" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[90] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-[#334155] bg-[#1E293B] p-5 shadow-2xl outline-none sm:p-6"
          onEscapeKeyDown={(event) => busy && event.preventDefault()}
          onInteractOutside={(event) => busy && event.preventDefault()}
        >
          <div className="flex items-start gap-3 pr-8">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-[#334155] bg-[#0F172A] text-[#38BDF8]">
              {icon}
            </span>
            <div>
              <Dialog.Title className="text-base font-semibold text-slate-100">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-5 text-slate-400">
                {description}
              </Dialog.Description>
            </div>
          </div>
          <Dialog.Close
            className="absolute right-4 top-4 rounded p-1 text-slate-500 hover:bg-[#0F172A] hover:text-slate-100"
            aria-label="Close dialog"
            disabled={busy}
          >
            <X className="h-4 w-4" />
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1.5 block text-[0.68rem] font-medium text-slate-300">
      {children}
    </label>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

const childRoles: IpamPrefixRole[] = ["POP_AGGREGATE", "DYNAMIC_POOL", "INFRA_LOOPBACK"];

export function IpamCreatePrefixDialog({
  parent,
  prefixes,
  popOptions,
  onClose,
  onSaved,
}: {
  parent: IpamPrefixRecord | null;
  prefixes: IpamPrefixRecord[];
  popOptions: IpamPopOption[];
  onClose: () => void;
  onSaved: (prefix: IpamPrefixRecord) => Promise<void> | void;
}) {
  const [family, setFamily] = useState<IpamAddressFamily>(parent?.family ?? "IPV4");
  const [role, setRole] = useState<IpamPrefixRole>(
    parent
      ? parent.role === "ROOT_RIR_BLOCK"
        ? "POP_AGGREGATE"
        : "DYNAMIC_POOL"
      : "ROOT_RIR_BLOCK",
  );
  const [cidr, setCidr] = useState("");
  const [popId, setPopId] = useState(parent?.pop_id ?? "");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const validation = useMemo<{ parsed: ParsedCidr | null; message: string | null }>(() => {
    if (!cidr.trim()) return { parsed: null, message: null };
    let parsed: ParsedCidr;
    try {
      parsed = parseCidr(cidr, family);
    } catch (validationError) {
      return {
        parsed: null,
        message:
          validationError instanceof CidrValidationError
            ? validationError.message
            : "Invalid CIDR.",
      };
    }
    if (!parent) {
      if (role === "ROOT_RIR_BLOCK") {
        const validSize =
          parsed.family === "IPV4"
            ? parsed.prefixLength >= 16 && parsed.prefixLength <= 24
            : parsed.prefixLength >= 32 && parsed.prefixLength <= 48;
        if (!validSize)
          return { parsed, message: "Root RIR blocks must be IPv4 /16–/24 or IPv6 /32–/48." };
      }
    } else {
      if (role === "ROOT_RIR_BLOCK")
        return { parsed, message: "A child block cannot use the root RIR role." };
      const parentParsed = parseCidr(parent.cidr, parent.family);
      if (!containsCidr(parentParsed, parsed)) {
        return { parsed, message: `The CIDR must be strictly contained by ${parent.cidr}.` };
      }
    }
    const overlap = prefixes.find((prefix) => {
      if (prefix.parent_prefix_id !== (parent?.id ?? null)) return false;
      if (isQuarantineExpired(prefix)) return false;
      try {
        return cidrsOverlap(parsed, parseCidr(prefix.cidr, prefix.family));
      } catch {
        return false;
      }
    });
    if (overlap) return { parsed, message: `The CIDR overlaps ${overlap.cidr} in the same scope.` };
    return { parsed, message: null };
  }, [cidr, family, parent, prefixes, role]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!cidr.trim()) {
      setError("Enter an IPv4 or IPv6 CIDR block.");
      return;
    }
    if (validation.message || !validation.parsed) {
      setError(validation.message ?? "The CIDR is invalid.");
      return;
    }
    setBusy(true);
    try {
      const response = await backendApi.ipam.createRootOrChildPrefix({
        ...(parent ? { parentPrefixId: parent.id } : {}),
        cidr: validation.parsed.canonicalCidr,
        family,
        role,
        ...(popId ? { popId } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      if (!response.data) throw new Error("The prefix was created but no record was returned.");
      await onSaved(response.data);
      onClose();
    } catch (submitError) {
      setError(errorMessage(submitError, "Unable to create the prefix block."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <IpamDialog
      title={parent ? `Carve child of ${parent.cidr}` : "Create root prefix block"}
      description={
        parent
          ? "Create an explicitly addressed child. The backend enforces strict containment and sibling overlap rules."
          : "Register a sparse RIR allocation or infrastructure loopback block. No host rows are generated."
      }
      icon={<span className={nocMonoClass}>/</span>}
      onClose={onClose}
      busy={busy}
    >
      <form className="mt-5 space-y-4" onSubmit={submit}>
        {parent && (
          <div className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-slate-400">
            Parent <span className={cn("ml-1 text-slate-100", nocMonoClass)}>{parent.cidr}</span>
            <NocBadge tone={parent.family === "IPV4" ? "sky" : "violet"} className="ml-2">
              {parent.family}
            </NocBadge>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="prefix-family">Address family</FieldLabel>
            <select
              id="prefix-family"
              className={cn(nocControlClass, "w-full")}
              value={family}
              disabled={Boolean(parent)}
              onChange={(event) => setFamily(event.target.value as IpamAddressFamily)}
            >
              <option value="IPV4">IPv4</option>
              <option value="IPV6">IPv6</option>
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="prefix-role">Allocation role</FieldLabel>
            <select
              id="prefix-role"
              className={cn(nocControlClass, "w-full")}
              value={role}
              onChange={(event) => setRole(event.target.value as IpamPrefixRole)}
            >
              {(parent
                ? childRoles
                : (["ROOT_RIR_BLOCK", "INFRA_LOOPBACK"] as IpamPrefixRole[])
              ).map((option) => (
                <option key={option} value={option}>
                  {roleLabels[option]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <FieldLabel htmlFor="prefix-cidr">CIDR block</FieldLabel>
          <input
            id="prefix-cidr"
            className={cn(nocControlClass, "w-full", nocMonoClass)}
            value={cidr}
            onChange={(event) => setCidr(event.target.value)}
            placeholder={family === "IPV4" ? "203.0.113.0/24" : "2406:8401:20::/48"}
            autoComplete="off"
            autoFocus
          />
          {validation.parsed && !validation.message && (
            <p className="mt-1.5 flex items-center gap-1.5 text-[0.65rem] text-[#34D399]">
              <Check className="h-3 w-3" />
              Canonical <span className={nocMonoClass}>
                {validation.parsed.canonicalCidr}
              </span> ·{" "}
              {formatCapacity(prefixCapacity(validation.parsed.prefixLength, family), family)}
            </p>
          )}
        </div>
        <div>
          <FieldLabel htmlFor="prefix-pop">PoP binding</FieldLabel>
          <input
            id="prefix-pop"
            list="ipam-pop-options"
            className={cn(nocControlClass, "w-full", nocMonoClass)}
            value={popId}
            onChange={(event) => setPopId(event.target.value)}
            placeholder={
              parent?.pop_id ? "Inherit parent PoP or enter a PoP ID" : "Select or enter a PoP ID"
            }
            autoComplete="off"
          />
          <datalist id="ipam-pop-options">
            {popOptions.map((pop) => (
              <option key={pop.id} value={pop.id}>
                {pop.name}
                {pop.area ? ` · ${pop.area}` : ""}
              </option>
            ))}
          </datalist>
          <p className="mt-1.5 text-[0.62rem] leading-4 text-slate-500">
            Leave blank to inherit the parent scope or keep the root unassigned.
          </p>
        </div>
        <div>
          <FieldLabel htmlFor="prefix-notes">Notes</FieldLabel>
          <textarea
            id="prefix-notes"
            className={cn(nocControlClass, "min-h-20 w-full py-2")}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="RIR ticket, allocation rationale, or operational notes"
            maxLength={2000}
          />
        </div>
        <FormError message={error ?? validation.message} />
        <div className="flex justify-end gap-2 border-t border-[#334155] pt-4">
          <NocButton onClick={onClose} disabled={busy}>
            Cancel
          </NocButton>
          <NocButton type="submit" variant="primary" disabled={busy || Boolean(validation.message)}>
            {busy ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
            {parent ? "Create child block" : "Create root block"}
          </NocButton>
        </div>
      </form>
    </IpamDialog>
  );
}

export function IpamDelegatePrefixDialog({
  parent,
  canReadCustomers,
  onClose,
  onSaved,
}: {
  parent: IpamPrefixRecord;
  canReadCustomers: boolean;
  onClose: () => void;
  onSaved: (prefix: IpamPrefixRecord) => Promise<void> | void;
}) {
  const lengths = delegationLengths(parent);
  const [targetPrefixLength, setTargetPrefixLength] = useState(lengths[0] ?? 64);
  const [role, setRole] = useState<"STATIC_SUBSCRIBER" | "PD_DELEGATION">(
    parent.family === "IPV6" ? "PD_DELEGATION" : "STATIC_SUBSCRIBER",
  );
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<CustomerOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [customer, setCustomer] = useState<CustomerOption | null>(null);
  const [services, setServices] = useState<CustomerServiceOption[]>([]);
  const [customerServiceId, setCustomerServiceId] = useState("");
  const [manualCustomerId, setManualCustomerId] = useState("");
  const [manualServiceId, setManualServiceId] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canReadCustomers || search.trim().length < 2 || customer) {
      setResults([]);
      setSearching(false);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void backendApi.customers
        .list<{ data?: CustomerOption[]; total?: number }>({
          search: search.trim(),
          status: "ACTIVE",
          limit: 8,
        })
        .then((response) => {
          if (active) setResults(response.data ?? []);
        })
        .catch((searchError) => {
          if (active) setError(errorMessage(searchError, "Unable to search customers."));
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [canReadCustomers, customer, search]);

  async function chooseCustomer(option: CustomerOption) {
    setError(null);
    setCustomer(option);
    setResults([]);
    setSearch(option.fullName);
    setCustomerServiceId("");
    setServices([]);
    try {
      const response = await backendApi.customers.get<{ data?: CustomerDetail }>(option.id);
      const detail = response.data;
      if (!detail) throw new Error("Customer details were not returned.");
      setServices(detail.services.filter((service) => service.status !== "TERMINATED"));
      if (detail.services.filter((service) => service.status !== "TERMINATED").length === 1) {
        setCustomerServiceId(
          detail.services.find((service) => service.status !== "TERMINATED")?.id ?? "",
        );
      }
    } catch (detailError) {
      setError(errorMessage(detailError, "Unable to load customer services."));
    }
  }

  const resolvedCustomerId = customer?.id ?? manualCustomerId.trim();
  const resolvedServiceId = customer ? customerServiceId : manualServiceId.trim();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!resolvedCustomerId || !resolvedServiceId) {
      setError("Select a customer and an active customer service before delegating.");
      return;
    }
    setBusy(true);
    try {
      const response = await backendApi.ipam.delegateSubscriberPrefix({
        parentPrefixId: parent.id,
        targetPrefixLength,
        customerId: resolvedCustomerId,
        customerServiceId: resolvedServiceId,
        role,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      if (!response.data) throw new Error("The prefix was delegated but no record was returned.");
      await onSaved(response.data);
      onClose();
    } catch (submitError) {
      setError(errorMessage(submitError, "Unable to delegate the subscriber prefix."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <IpamDialog
      title={`Delegate from ${parent.cidr}`}
      description="The backend selects the first aligned free block and binds it to the existing customer service. Do not type an IP address manually."
      icon={<UserRoundCheck className="h-4 w-4" />}
      onClose={onClose}
      busy={busy}
    >
      <form className="mt-5 space-y-4" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="delegate-length">Target prefix length</FieldLabel>
            <select
              id="delegate-length"
              className={cn(nocControlClass, "w-full", nocMonoClass)}
              value={targetPrefixLength}
              onChange={(event) => setTargetPrefixLength(Number(event.target.value))}
            >
              {lengths.map((length) => (
                <option key={length} value={length}>
                  /{length} · {formatCapacity(prefixCapacity(length, parent.family), parent.family)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="delegate-role">Subscriber role</FieldLabel>
            <select
              id="delegate-role"
              className={cn(nocControlClass, "w-full")}
              value={role}
              onChange={(event) =>
                setRole(event.target.value as "STATIC_SUBSCRIBER" | "PD_DELEGATION")
              }
            >
              {parent.family === "IPV6" && <option value="PD_DELEGATION">PD delegation</option>}
              <option value="STATIC_SUBSCRIBER">Static subscriber</option>
            </select>
          </div>
        </div>

        {canReadCustomers ? (
          <>
            <div>
              <FieldLabel htmlFor="delegate-customer-search">Customer</FieldLabel>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  id="delegate-customer-search"
                  className={cn(nocControlClass, "w-full pl-8")}
                  value={search}
                  onChange={(event) => {
                    setError(null);
                    setSearch(event.target.value);
                    setCustomer(null);
                    setServices([]);
                    setCustomerServiceId("");
                  }}
                  placeholder="Search name, business ID, mobile…"
                  autoComplete="off"
                />
                {searching && (
                  <LoaderCircle className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-slate-500" />
                )}
              </div>
              {results.length > 0 && (
                <ul className="mt-1 overflow-hidden rounded-md border border-[#334155] bg-[#0F172A]">
                  {results.map((option) => (
                    <li key={option.id}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-2 border-b border-[#334155] px-3 py-2 text-left last:border-b-0 hover:bg-[#1E293B]"
                        onClick={() => void chooseCustomer(option)}
                      >
                        <span>
                          <span className="block text-xs text-slate-200">{option.fullName}</span>
                          <span className={cn("block text-[0.6rem] text-slate-500", nocMonoClass)}>
                            {option.businessId} · {option.mobile}
                          </span>
                        </span>
                        <Check className="h-3.5 w-3.5 text-[#34D399]" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {customer && (
              <div className="rounded-md border border-[#10B981]/30 bg-[#10B981]/5 px-3 py-2 text-xs text-[#A7F3D0]">
                Bound to <strong>{customer.fullName}</strong> ·{" "}
                <span className={nocMonoClass}>{customer.businessId}</span>
              </div>
            )}
            <div>
              <FieldLabel htmlFor="delegate-service">
                Customer service / PPPoE entitlement
              </FieldLabel>
              <select
                id="delegate-service"
                className={cn(nocControlClass, "w-full")}
                value={customerServiceId}
                disabled={!customer}
                onChange={(event) => setCustomerServiceId(event.target.value)}
              >
                <option value="">
                  {customer ? "Select a customer service" : "Select a customer first"}
                </option>
                {services.map((service) => (
                  <option key={service.id} value={service.id}>
                    {service.serviceType}
                    {service.packageName ? ` · ${service.packageName}` : ""} ·{" "}
                    {service.id.slice(0, 8)}
                  </option>
                ))}
              </select>
              {customer && services.length === 0 && (
                <p className="mt-1.5 text-[0.65rem] text-[#FBBF24]">
                  This customer has no active service records to bind.
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="manual-customer-id">Customer ID</FieldLabel>
              <input
                id="manual-customer-id"
                className={cn(nocControlClass, "w-full", nocMonoClass)}
                value={manualCustomerId}
                onChange={(event) => setManualCustomerId(event.target.value)}
                placeholder="Customer UUID"
              />
            </div>
            <div>
              <FieldLabel htmlFor="manual-service-id">Customer service ID</FieldLabel>
              <input
                id="manual-service-id"
                className={cn(nocControlClass, "w-full", nocMonoClass)}
                value={manualServiceId}
                onChange={(event) => setManualServiceId(event.target.value)}
                placeholder="Service UUID"
              />
            </div>
            <p className="text-[0.65rem] leading-5 text-slate-500 sm:col-span-2">
              Customer directory access is not available. Enter existing customer and service IDs;
              the backend verifies that the service belongs to the customer.
            </p>
          </div>
        )}

        <div>
          <FieldLabel htmlFor="delegate-notes">Delegation notes</FieldLabel>
          <textarea
            id="delegate-notes"
            className={cn(nocControlClass, "min-h-16 w-full py-2")}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Change ticket or subscriber activation reference"
            maxLength={2000}
          />
        </div>
        <FormError message={error} />
        <div className="flex justify-end gap-2 border-t border-[#334155] pt-4">
          <NocButton onClick={onClose} disabled={busy}>
            Cancel
          </NocButton>
          <NocButton type="submit" variant="primary" disabled={busy}>
            {busy ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <UserRoundCheck className="h-3.5 w-3.5" />
            )}
            Delegate /{targetPrefixLength} prefix
          </NocButton>
        </div>
      </form>
    </IpamDialog>
  );
}
