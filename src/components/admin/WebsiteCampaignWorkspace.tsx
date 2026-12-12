import { useCallback, useEffect, useState, type FormEvent } from "react";
import { backendApi, BackendApiError } from "@/services/backend-api";
import { useEmployeeSession } from "@/contexts/employee-session";

type RecordRow = Record<string, unknown>;
type WorkspaceKind = "campaigns" | "offers";

function message(error: unknown): string {
  if (error instanceof BackendApiError) return error.message;
  return error instanceof Error ? error.message : "Unable to complete the request.";
}

export function WebsiteCampaignWorkspace({ kind }: { kind: WorkspaceKind }) {
  const employee = useEmployeeSession();
  const canEdit = employee.permissions.includes("website.update");
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [packageName, setPackageName] = useState("");
  const [discount, setDiscount] = useState("10");
  const [targetSegment, setTargetSegment] = useState("ALL");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const title = kind === "campaigns" ? "Marketing campaigns" : "Package offers";
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = kind === "campaigns" ? await backendApi.website.campaigns() : await backendApi.website.offers();
      setRows(Array.isArray(response.data) ? response.data : []);
      setError(null);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setLoading(false);
    }
  }, [kind]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === "campaigns") {
        await backendApi.website.createCampaign({
          name,
          status: "DRAFT",
          targetSegment,
          startDate: new Date(startDate).toISOString(),
          endDate: new Date(endDate).toISOString(),
          packageName: packageName || undefined,
          discount: Number(discount),
        });
      } else {
        await backendApi.website.createOffer({
          packageName,
          discountPercent: Number(discount),
          status: "ACTIVE",
          targetSegment,
        });
      }
      setNotice(kind === "campaigns" ? "Draft campaign saved." : "Offer created.");
      setName("");
      await refresh();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(row: RecordRow, status: string) {
    const id = String(row["id"] ?? "");
    if (!id) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === "campaigns") await backendApi.website.updateCampaign(id, { status });
      else await backendApi.website.updateOffer(id, { status });
      setNotice("Status updated.");
      await refresh();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Live website API</p>
        <h1 className="mt-2 text-2xl font-bold">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Records are loaded from the production database. Campaigns are saved as drafts for review.
        </p>
      </header>
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-primary/30 p-3 text-sm">{notice}</p>}
      {canEdit ? <form onSubmit={(event) => void submit(event)} className="grid gap-3 rounded-xl border bg-card p-4 md:grid-cols-2 xl:grid-cols-4">
        {kind === "campaigns" && <label className="text-sm">Campaign name<input required minLength={2} value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label>}
        <label className="text-sm">Package name<input required minLength={2} value={packageName} onChange={(event) => setPackageName(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label>
        <label className="text-sm">Discount (%)<input required type="number" min="0" max="100" value={discount} onChange={(event) => setDiscount(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label>
        <label className="text-sm">Target segment<select value={targetSegment} onChange={(event) => setTargetSegment(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2"><option>ALL</option><option>HOME</option><option>SME</option><option>CORPORATE</option></select></label>
        {kind === "campaigns" && <>
          <label className="text-sm">Starts<input required type="datetime-local" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label>
          <label className="text-sm">Ends<input required type="datetime-local" value={endDate} onChange={(event) => setEndDate(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label>
        </>}
        <div className="flex items-end"><button disabled={busy} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy ? "Saving…" : kind === "campaigns" ? "Save draft" : "Create offer"}</button></div>
      </form> : <p className="rounded-md border p-3 text-sm text-muted-foreground">Read-only access. Website updates require website.update.</p>}
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b px-4 py-3 font-semibold">Current {kind}</div>
        {loading ? <p className="p-4 text-sm text-muted-foreground">Loading live records…</p> : rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No {kind} have been created.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-muted/40 text-xs uppercase text-muted-foreground"><tr><th className="px-4 py-3">Name / package</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Target</th><th className="px-4 py-3">Discount</th><th className="px-4 py-3">Schedule</th></tr></thead><tbody>{rows.map((row, index) => <tr key={String(row["id"] ?? index)} className="border-t"><td className="px-4 py-3 font-medium">{String(row["name"] ?? row["packageName"] ?? "—")}</td><td className="px-4 py-3">{canEdit ? <select value={String(row["status"] ?? "DRAFT")} disabled={busy} aria-label={`Change status for ${String(row["name"] ?? row["packageName"] ?? "record")}`} onChange={(event) => void changeStatus(row, event.target.value)} className="rounded-md border bg-background px-2 py-1 text-xs">{(kind === "campaigns" ? ["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED"] : ["ACTIVE", "EXPIRED"]).map((status) => <option key={status}>{status}</option>)}</select> : String(row["status"] ?? "—")}</td><td className="px-4 py-3">{String(row["targetSegment"] ?? "ALL")}</td><td className="px-4 py-3">{String(row["discountPercent"] ?? row["discount"] ?? "—")}{(row["discountPercent"] !== undefined || row["discount"] !== undefined) ? "%" : ""}</td><td className="px-4 py-3">{kind === "campaigns" ? `${String(row["startDate"] ?? "")} → ${String(row["endDate"] ?? "")}` : "—"}</td></tr>)}</tbody></table></div>}
      </section>
    </main>
  );
}
