import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Cable, RefreshCw } from "lucide-react";
import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type PopOption = { id: string; business_id?: string; name: string; area: string | null };
type FiberRoute = {
  id: string;
  businessId: string;
  code: string;
  name: string;
  sourcePopId: string | null;
  sourcePopName: string | null;
  destinationPopId: string | null;
  destinationPopName: string | null;
  geometry: { type: "LineString"; coordinates: [number, number][] };
  lengthKm: number | null;
  fiberCount: number;
  status: string;
  notes: string | null;
};

function extractRows<T>(value: unknown): T[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as { data?: unknown }).data)) return [];
  return (value as { data: T[] }).data;
}

function routePoints(route: FiberRoute): string {
  const points = route.geometry?.coordinates;
  if (!Array.isArray(points) || points.length < 2) return "";
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const width = Math.max(maxX - minX, 0.000001), height = Math.max(maxY - minY, 0.000001);
  return points.map(([x, y]) => `${8 + ((x - minX) / width) * 84},${34 - ((y - minY) / height) * 26}`).join(" ");
}

export function FiberPlantWorkspace() {
  const employee = useEmployeeSession();
  const canManage = employee.permissions.includes("ftth.manage");
  const [routes, setRoutes] = useState<FiberRoute[]>([]);
  const [pops, setPops] = useState<PopOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [sourcePopId, setSourcePopId] = useState("");
  const [destinationPopId, setDestinationPopId] = useState("");
  const [coordinateText, setCoordinateText] = useState("");
  const [lengthKm, setLengthKm] = useState("");
  const [fiberCount, setFiberCount] = useState("12");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [routeResponse, popResponse] = await Promise.all([
        backendApi.ftth.fiberRoutes(),
        backendApi.ftth.fiberPops(),
      ]);
      setRoutes(extractRows<FiberRoute>(routeResponse));
      setPops(extractRows<PopOption>(popResponse));
      setError("");
    } catch (cause) {
      setError(cause instanceof BackendApiError ? cause.message : cause instanceof Error ? cause.message : "Fiber plant data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const activeCount = useMemo(() => routes.filter((route) => route.status === "ACTIVE").length, [routes]);

  async function createRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const coordinates = coordinateText.split(";").map((pair) => pair.trim().split(",").map(Number));
      if (coordinates.length < 2 || coordinates.some((pair) => pair.length !== 2 || !pair.every(Number.isFinite))) {
        throw new Error("Enter at least two coordinate pairs as longitude,latitude; separated by semicolons.");
      }
      await backendApi.ftth.createFiberRoute({
        code,
        name,
        sourcePopId: sourcePopId || null,
        destinationPopId: destinationPopId || null,
        geometry: { type: "LineString", coordinates },
        ...(lengthKm ? { lengthKm: Number(lengthKm) } : {}),
        fiberCount: Number(fiberCount),
        status: "PLANNED",
      });
      setNotice("Fiber route saved to the plant inventory.");
      setCode(""); setName(""); setCoordinateText(""); setLengthKm("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Fiber route could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function updateStatus(route: FiberRoute, status: string) {
    try {
      await backendApi.ftth.updateFiberRoute(route.id, { status });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Route status could not be changed.");
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">FTTH plant records</p><h1 className="mt-2 text-2xl font-bold">Fiber plant & route map</h1><p className="mt-1 text-sm text-muted-foreground">Georeferenced LineString routes tied to POPs, with status, capacity, and route length.</p></div><button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</button></header>
      <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-lg border bg-card p-4"><p className="text-sm text-muted-foreground">Routes recorded</p><p className="mt-2 text-2xl font-semibold">{routes.length}</p></div><div className="rounded-lg border bg-card p-4"><p className="text-sm text-muted-foreground">Active routes</p><p className="mt-2 text-2xl font-semibold">{activeCount}</p></div><div className="rounded-lg border bg-card p-4"><p className="text-sm text-muted-foreground">Known POPs</p><p className="mt-2 text-2xl font-semibold">{pops.length}</p></div></div>
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-primary/30 p-3 text-sm">{notice}</p>}
      {canManage && <form onSubmit={(event) => void createRoute(event)} className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4"><h2 className="text-base font-semibold sm:col-span-2 xl:col-span-4">Add a fiber route</h2><label className="text-sm">Route code<input required value={code} onChange={(event) => setCode(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><label className="text-sm">Route name<input required value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><label className="text-sm">Source POP<select value={sourcePopId} onChange={(event) => setSourcePopId(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2"><option value="">Unassigned</option>{pops.map((pop) => <option key={pop.id} value={pop.id}>{pop.name}{pop.area ? ` · ${pop.area}` : ""}</option>)}</select></label><label className="text-sm">Destination POP<select value={destinationPopId} onChange={(event) => setDestinationPopId(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2"><option value="">Unassigned</option>{pops.map((pop) => <option key={pop.id} value={pop.id} disabled={pop.id === sourcePopId}>{pop.name}{pop.area ? ` · ${pop.area}` : ""}</option>)}</select></label><label className="text-sm sm:col-span-2">Coordinates (longitude,latitude pairs)<textarea required value={coordinateText} onChange={(event) => setCoordinateText(event.target.value)} placeholder="90.412,23.810; 90.418,23.814" rows={2} className="mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-xs" /></label><label className="text-sm">Length (km)<input type="number" min="0.01" step="0.01" value={lengthKm} onChange={(event) => setLengthKm(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><label className="text-sm">Fiber count<input required type="number" min="1" max="1728" value={fiberCount} onChange={(event) => setFiberCount(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><button disabled={saving} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{saving ? "Saving…" : "Save planned route"}</button></form>}
      {loading ? <p className="text-sm text-muted-foreground">Loading routes…</p> : routes.length === 0 ? <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground"><Cable className="mx-auto mb-3 h-6 w-6" />No fiber routes recorded yet.</div> : <section className="grid gap-4 xl:grid-cols-2">{routes.map((route) => <article key={route.id} className="rounded-xl border bg-card p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-mono text-xs text-muted-foreground">{route.code} · {route.businessId}</p><h2 className="mt-1 text-lg font-semibold">{route.name}</h2><p className="mt-1 text-sm text-muted-foreground">{route.sourcePopName ?? "No source POP"} → {route.destinationPopName ?? "No destination POP"}</p></div>{canManage ? <select aria-label={`Status for ${route.name}`} value={route.status} onChange={(event) => void updateStatus(route, event.target.value)} className="rounded-md border bg-background px-2 py-1 text-xs"><option>PLANNED</option><option>ACTIVE</option><option>DAMAGED</option><option>RETIRED</option></select> : <span className="rounded-full border px-2 py-1 text-xs">{route.status}</span>}</div><div className="mt-4 rounded-lg border bg-muted/20 p-3"><svg viewBox="0 0 100 42" role="img" aria-label={`Schematic trace for ${route.name}`} className="h-28 w-full"><polyline points={routePoints(route)} fill="none" stroke="currentColor" strokeWidth="1.8" vectorEffect="non-scaling-stroke" className="text-primary" /></svg><p className="text-[11px] text-muted-foreground">Route shape schematic · coordinates stored as GeoJSON</p></div><div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground"><span>Length: {route.lengthKm == null ? "not recorded" : `${route.lengthKm} km`}</span><span>Fiber count: {route.fiberCount}</span></div>{route.notes && <p className="mt-2 text-sm text-muted-foreground">{route.notes}</p>}</article>)}</section>}
    </main>
  );
}
