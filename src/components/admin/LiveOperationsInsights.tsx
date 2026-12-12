import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Headset, RefreshCw, UserRoundPlus, Users } from "lucide-react";
import { useEmployeeSession } from "@/contexts/employee-session";
import { backendApi } from "@/services/backend-api";

type LiveCount = { label: string; value: number | null; detail: string };
type CountEnvelope = { total?: number };

function totalOf(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const total = (value as CountEnvelope).total;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}

export function LiveOperationsInsights() {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const [counts, setCounts] = useState<LiveCount[]>([]);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    const sources: Array<{ label: string; detail: string; load: () => Promise<unknown> }> = [];
    if (permissions.has("customers.read")) {
      sources.push({ label: "Customers", detail: "Current customer records", load: () => backendApi.customers.list({ page: 1, limit: 1 }) });
    }
    if (permissions.has("leads.read")) {
      sources.push({ label: "Leads", detail: "Current lead records", load: () => backendApi.leads.list({ page: 1, limit: 1 }) });
    }
    if (permissions.has("tickets.read")) {
      sources.push({ label: "Open tickets", detail: "Tickets in OPEN status", load: () => backendApi.tickets.list({ page: 1, limit: 1, status: "OPEN" }) });
      sources.push({ label: "Escalated tickets", detail: "Tickets in ESCALATED status", load: () => backendApi.tickets.list({ page: 1, limit: 1, status: "ESCALATED" }) });
    }
    if (permissions.has("monitoring.read") && permissions.has("incident.read") && permissions.has("ftth.read")) {
      sources.push({ label: "Active master incidents", detail: "Current NOC incident count", load: () => backendApi.monitoring.fetchNocOverviewMetrics() });
    }
    setLoading(true);
    const results = await Promise.allSettled(sources.map((source) => source.load()));
    setCounts(results.map((result, index) => {
      const source = sources[index]!;
      if (result.status === "rejected") return { label: source.label, value: null, detail: "Source unavailable for this account" };
      if (source.label === "Active master incidents") {
        const envelope = result.value as { data?: { activeMasterIncidents?: number } };
        const value = envelope.data?.activeMasterIncidents;
        return { label: source.label, value: typeof value === "number" ? value : null, detail: source.detail };
      }
      return { label: source.label, value: totalOf(result.value), detail: source.detail };
    }));
    setUpdatedAt(new Date());
    setLoading(false);
  }, [permissions]);

  useEffect(() => { void refresh(); }, [refresh]);

  const iconFor = (label: string) => label.includes("Customer") ? Users : label.includes("Lead") ? UserRoundPlus : label.includes("ticket") ? Headset : Activity;

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6 xl:p-8">
      <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Live operational data</p>
          <h1 className="mt-2 text-3xl font-bold">Operations snapshot</h1>
          <p className="mt-2 text-sm text-muted-foreground">Current counts from authorized backend sources. Historical trends and financial forecasts are not included.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</button>
      </header>
      <p className="text-xs text-muted-foreground">{updatedAt ? `Updated ${updatedAt.toLocaleTimeString()}` : "Loading current data…"}</p>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Live operational counts">
        {counts.map(({ label, value, detail }) => {
          const Icon = iconFor(label);
          return <article key={label} className="rounded-xl border bg-card p-4"><div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">{label}</span><Icon className="h-4 w-4 text-primary" /></div><div className="mt-3 text-3xl font-bold tabular-nums">{value === null ? "—" : value.toLocaleString()}</div><p className="mt-1 text-xs text-muted-foreground">{detail}</p></article>;
        })}
      </section>
      {counts.length === 0 && !loading && <p className="rounded-md border p-4 text-sm text-muted-foreground">No live metrics are available for your current permissions.</p>}
    </main>
  );
}
