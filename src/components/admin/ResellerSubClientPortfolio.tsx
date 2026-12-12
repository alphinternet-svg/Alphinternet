import { ChevronLeft, ChevronRight, RefreshCw, Search, UserRoundPlus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import type {
  ResellerRecord,
  ResellerSubClient,
  ResellerSubClientService,
} from "@/services/backend-api";
import {
  formatDate,
  RESELLER_MONO_CLASS,
  shortId,
  statusClass,
} from "@/components/admin/reseller-utils";

const PAGE_SIZE = 10;
const STATUS_OPTIONS = [
  "ALL",
  "PENDING_ACTIVATION",
  "ACTIVE",
  "GRACE_PERIOD",
  "SUSPENDED",
  "TERMINATED",
] as const;
const INPUT_CLASS =
  "h-9 border-[#475569] bg-[#0F172A] text-xs text-slate-100 placeholder:text-slate-600 focus-visible:border-[#0EA5E9] focus-visible:ring-[#0EA5E9]/30";

type PortfolioRow = {
  client: ResellerSubClient;
  service: ResellerSubClientService | null;
};

type ResellerSubClientPortfolioProps = {
  reseller: ResellerRecord;
  clients: ResellerSubClient[];
  resellerNames: Map<string, string>;
  loading: boolean;
  error: string | null;
  canManage: boolean;
  onRetry: () => void;
  onActivate: (client: ResellerSubClient, service: ResellerSubClientService) => void;
};

function ServiceStatus({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em]",
        statusClass(status),
      )}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ResellerSubClientPortfolio({
  reseller,
  clients,
  resellerNames,
  loading,
  error,
  canManage,
  onRetry,
  onActivate,
}: ResellerSubClientPortfolioProps) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<(typeof STATUS_OPTIONS)[number]>("ALL");
  const [page, setPage] = useState(1);

  const rows = useMemo<PortfolioRow[]>(
    () =>
      clients.flatMap<PortfolioRow>((client) =>
        client.services.length > 0
          ? client.services.map((service) => ({ client, service }))
          : [{ client, service: null }],
      ),
    [clients],
  );
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(({ client, service }) => {
      const rowStatus = service?.status ?? client.status;
      if (status !== "ALL" && rowStatus !== status) return false;
      if (!query) return true;
      return [
        client.name,
        client.business_id,
        client.mobile,
        client.email,
        service?.package_name,
        service?.id,
        service?.radius_entitlements[0]?.radius_user?.username,
      ].some((value) => value?.toLowerCase().includes(query));
    });
  }, [rows, search, status]);

  useEffect(() => {
    setPage(1);
  }, [search, status]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visibleRows = filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-600" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search sub-client, service ID, package…"
            className={cn(INPUT_CLASS, "pl-9")}
            aria-label="Search reseller sub-clients"
          />
        </label>
        <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
          <SelectTrigger
            className={cn(INPUT_CLASS, "w-full sm:w-[190px]")}
            aria-label="Connection status"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-[#334155] bg-[#1E293B] text-slate-100">
            {STATUS_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {option === "ALL" ? "All connection states" : option.replaceAll("_", " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <NocLoading label="Loading sub-client portfolio…" />
      ) : error ? (
        <NocError message={error} onRetry={onRetry} />
      ) : rows.length === 0 ? (
        <NocEmpty
          title="No sub-clients in this portfolio"
          description="Customers owned by this reseller and its descendant channels will appear here."
        />
      ) : filteredRows.length === 0 ? (
        <NocEmpty
          title="No sub-clients match these filters"
          description="Change the search text or connection state to inspect other services."
        />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-[#334155] md:block">
            <Table>
              <TableHeader>
                <TableRow className="border-[#334155] hover:bg-transparent">
                  <TableHead className="text-slate-500">Sub-client</TableHead>
                  <TableHead className="text-slate-500">PPPoE username</TableHead>
                  <TableHead className="text-slate-500">Current package</TableHead>
                  <TableHead className="text-slate-500">Expiry</TableHead>
                  <TableHead className="text-slate-500">Owning reseller</TableHead>
                  <TableHead className="text-slate-500">Connection</TableHead>
                  <TableHead className="text-right text-slate-500">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map(({ client, service }) => {
                  const ownerName = client.reseller_id
                    ? (resellerNames.get(client.reseller_id) ?? shortId(client.reseller_id))
                    : reseller.name;
                  const renewable = service && service.status !== "TERMINATED";
                  const pppoeUsername = service?.radius_entitlements[0]?.radius_user?.username;
                  return (
                    <TableRow
                      key={service?.id ?? client.id}
                      className="border-[#334155] hover:bg-[#0F172A]/60"
                    >
                      <TableCell className="max-w-[210px]">
                        <p className="truncate text-xs font-medium text-slate-200">{client.name}</p>
                        <p
                          className={cn(
                            "mt-1 truncate text-[10px] text-slate-600",
                            RESELLER_MONO_CLASS,
                          )}
                        >
                          {client.business_id}
                        </p>
                      </TableCell>
                      <TableCell>
                        <p className={cn("text-xs text-slate-300", RESELLER_MONO_CLASS)}>
                          {pppoeUsername ?? "Not linked"}
                        </p>
                        {service && (
                          <p
                            className={cn("mt-1 text-[9px] text-slate-600", RESELLER_MONO_CLASS)}
                            title={service.id}
                          >
                            Service {shortId(service.id)}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[170px] text-xs text-slate-300">
                        {service?.package_name ?? client.package_name ?? "Not assigned"}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "whitespace-nowrap text-xs text-slate-400",
                          RESELLER_MONO_CLASS,
                        )}
                      >
                        {formatDate(service?.original_expiry_at)}
                      </TableCell>
                      <TableCell className="max-w-[150px] truncate text-xs text-slate-400">
                        {ownerName}
                      </TableCell>
                      <TableCell>
                        <ServiceStatus status={service?.status ?? client.status} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
                          disabled={!canManage || !renewable}
                          title={
                            !canManage
                              ? "reseller.manage required"
                              : !service
                                ? "No service is linked"
                                : undefined
                          }
                          onClick={() => service && onActivate(client, service)}
                        >
                          <UserRoundPlus className="h-3.5 w-3.5 text-[#5EEAD4]" />
                          {service?.status === "PENDING_ACTIVATION" ? "Activate" : "Renew"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          <div className="space-y-2 md:hidden">
            {visibleRows.map(({ client, service }) => {
              const ownerName = client.reseller_id
                ? (resellerNames.get(client.reseller_id) ?? shortId(client.reseller_id))
                : reseller.name;
              const renewable = service && service.status !== "TERMINATED";
              const pppoeUsername = service?.radius_entitlements[0]?.radius_user?.username;
              return (
                <article
                  key={service?.id ?? client.id}
                  className="rounded-lg border border-[#334155] bg-[#0F172A] p-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-200">{client.name}</p>
                      <p
                        className={cn(
                          "mt-1 truncate text-[10px] text-slate-600",
                          RESELLER_MONO_CLASS,
                        )}
                      >
                        {client.business_id}
                      </p>
                    </div>
                    <ServiceStatus status={service?.status ?? client.status} />
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-[#334155] pt-2 text-xs">
                    <div>
                      <dt className="text-[10px] text-slate-600">PPPoE username</dt>
                      <dd className={cn("mt-0.5 truncate text-slate-300", RESELLER_MONO_CLASS)}>
                        {pppoeUsername ?? "Not linked"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-slate-600">Expiry</dt>
                      <dd className={cn("mt-0.5 text-slate-300", RESELLER_MONO_CLASS)}>
                        {formatDate(service?.original_expiry_at)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-slate-600">Current package</dt>
                      <dd className="mt-0.5 truncate text-slate-300">
                        {service?.package_name ?? client.package_name ?? "Not assigned"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-slate-600">Owning reseller</dt>
                      <dd className="mt-0.5 truncate text-slate-400">{ownerName}</dd>
                    </div>
                  </dl>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-3 h-8 w-full border-[#475569] bg-[#0F172A] text-slate-200 hover:bg-[#334155]"
                    disabled={!canManage || !renewable}
                    onClick={() => service && onActivate(client, service)}
                  >
                    <UserRoundPlus className="h-3.5 w-3.5 text-[#5EEAD4]" />
                    {service?.status === "PENDING_ACTIVATION"
                      ? "Activate package"
                      : "Renew package"}
                  </Button>
                </article>
              );
            })}
          </div>
        </>
      )}

      {filteredRows.length > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] pt-3 text-xs text-slate-500">
          <span className={RESELLER_MONO_CLASS}>
            Page {safePage} of {totalPages} · {filteredRows.length} services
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

      {!loading && !error && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-slate-500 hover:bg-[#334155] hover:text-slate-200"
          onClick={onRetry}
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh portfolio
        </Button>
      )}
    </div>
  );
}
