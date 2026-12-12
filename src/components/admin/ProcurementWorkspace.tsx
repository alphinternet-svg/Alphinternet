import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { PackageCheck, Plus, RefreshCw, Truck } from "lucide-react";
import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type Row = Record<string, unknown>;
type InventoryOption = { id: string; name: string; sku?: string | null; unitOfMeasure?: string | null };
type OrderLine = { id: string; inventoryItemId: string; itemName: string; sku: string | null; quantity: number; receivedQuantity: number; unitCost: string };
type PurchaseOrder = { id: string; businessId: string; orderNumber: string; supplierId: string; supplierName: string; status: string; currency: string; totalAmount: string; expectedAt: string | null; notes: string | null; lines: OrderLine[] };

function rowsFrom(value: unknown): Row[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as { data?: unknown }).data)) return [];
  return (value as { data: Row[] }).data;
}

function displayError(error: unknown) {
  return error instanceof BackendApiError ? error.message : error instanceof Error ? error.message : "The procurement request failed.";
}

export function ProcurementWorkspace() {
  const employee = useEmployeeSession();
  const canManage = employee.permissions.includes("inventory.manage");
  const canCreateSupplier = employee.permissions.includes("inventory.create");
  const canWrite = employee.permissions.includes("inventory.update");
  const [suppliers, setSuppliers] = useState<Row[]>([]);
  const [items, setItems] = useState<InventoryOption[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [supplierEmail, setSupplierEmail] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitCost, setUnitCost] = useState("0");
  const [draftLines, setDraftLines] = useState<Array<{ inventoryItemId: string; quantity: number; unitCost: number }>>([]);
  const supplierOptions = useMemo(() => suppliers.filter((supplier) => supplier["status"] === "ACTIVE"), [suppliers]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [supplierResult, itemResult, orderResult] = await Promise.all([
        backendApi.procurement.suppliers(),
        backendApi.inventory.listMaterials({ page: 1, limit: 100 }),
        backendApi.procurement.purchaseOrders(),
      ]);
      const loadedSuppliers = rowsFrom(supplierResult);
      setSuppliers(loadedSuppliers);
      setItems(rowsFrom(itemResult) as InventoryOption[]);
      setOrders(rowsFrom(orderResult) as PurchaseOrder[]);
      setSupplierId((current) => current || String(loadedSuppliers[0]?.["id"] ?? ""));
      setError("");
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function createSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const response = await backendApi.procurement.createSupplier({ name: supplierName, ...(supplierEmail ? { email: supplierEmail } : {}), ...(supplierPhone ? { phone: supplierPhone } : {}) });
      const data = (response as { data?: Row }).data;
      if (data?.["id"]) setSupplierId(String(data["id"]));
      setSupplierName(""); setSupplierEmail(""); setSupplierPhone("");
      setNotice("Supplier added."); await refresh();
    } catch (cause) { setError(displayError(cause)); }
    finally { setBusy(false); }
  }

  function addLine() {
    if (!itemId || Number(quantity) < 1 || Number(unitCost) < 0) return;
    setDraftLines((current) => {
      const existing = current.find((line) => line.inventoryItemId === itemId);
      if (existing) return current.map((line) => line.inventoryItemId === itemId ? { ...line, quantity: line.quantity + Number(quantity), unitCost: Number(unitCost) } : line);
      return [...current, { inventoryItemId: itemId, quantity: Number(quantity), unitCost: Number(unitCost) }];
    });
  }

  async function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supplierId || draftLines.length === 0) { setError("Choose a supplier and add at least one inventory item."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await backendApi.procurement.createPurchaseOrder({ supplierId, lines: draftLines, currency: "BDT" });
      setDraftLines([]); setNotice("Draft purchase order created. Submit it for manager approval."); await refresh();
    } catch (cause) { setError(displayError(cause)); }
    finally { setBusy(false); }
  }

  async function action(run: () => Promise<unknown>, success: string) {
    setBusy(true); setError(""); setNotice("");
    try { await run(); setNotice(success); await refresh(); }
    catch (cause) { setError(displayError(cause)); }
    finally { setBusy(false); }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Inventory & supply chain</p><h1 className="mt-2 text-2xl font-bold">Suppliers & procurement</h1><p className="mt-1 text-sm text-muted-foreground">Draft, submit, approve, and receive purchase orders into tracked inventory stock.</p></div><button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />Refresh</button></header>
      {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}{notice && <p role="status" className="rounded-md border border-primary/30 p-3 text-sm">{notice}</p>}
      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        {canCreateSupplier ? <form onSubmit={(event) => void createSupplier(event)} className="space-y-3 rounded-xl border bg-card p-4"><h2 className="font-semibold">Add supplier</h2><label className="block text-sm">Supplier name<input required minLength={2} value={supplierName} onChange={(event) => setSupplierName(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><label className="block text-sm">Email<input type="email" value={supplierEmail} onChange={(event) => setSupplierEmail(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><label className="block text-sm">Phone<input value={supplierPhone} onChange={(event) => setSupplierPhone(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2" /></label><button disabled={busy} className="rounded-md border px-4 py-2 text-sm disabled:opacity-60">Add supplier</button><p className="text-xs text-muted-foreground">{suppliers.length} suppliers recorded</p></form> : <div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">Supplier records: {suppliers.length}. Supplier creation requires inventory.create.</div>}
        {canWrite ? <form onSubmit={(event) => void createOrder(event)} className="space-y-3 rounded-xl border bg-card p-4"><h2 className="font-semibold">Create purchase order</h2><label className="block text-sm">Supplier<select required value={supplierId} onChange={(event) => setSupplierId(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2"><option value="">Select a supplier</option>{supplierOptions.map((supplier) => <option key={String(supplier["id"])} value={String(supplier["id"])}>{String(supplier["name"])}</option>)}</select></label><div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_100px_130px_auto]"><label className="text-sm">Inventory item<select value={itemId} onChange={(event) => setItemId(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-2 py-2"><option value="">Select item</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name}{item.sku ? ` · ${item.sku}` : ""}</option>)}</select></label><label className="text-sm">Qty<input type="number" min="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-2 py-2" /></label><label className="text-sm">Unit cost<input type="number" min="0" step="0.01" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-2 py-2" /></label><button type="button" onClick={addLine} className="mt-6 inline-flex h-10 items-center gap-1 rounded-md border px-3 text-sm"><Plus className="h-4 w-4" />Add</button></div>{draftLines.length > 0 && <ul className="space-y-1 rounded-md bg-muted/30 p-3 text-sm">{draftLines.map((line) => <li key={line.inventoryItemId} className="flex justify-between gap-2"><span>{items.find((item) => item.id === line.inventoryItemId)?.name ?? line.inventoryItemId} × {line.quantity}</span><button type="button" className="text-destructive" onClick={() => setDraftLines((current) => current.filter((item) => item.inventoryItemId !== line.inventoryItemId))}>Remove</button></li>)}</ul>}<button disabled={busy || draftLines.length === 0} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">Create draft order</button></form> : <div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">Purchase orders are read-only for your account.</div>}
      </section>
      <section className="space-y-3"><h2 className="text-lg font-semibold">Purchase orders</h2>{loading ? <p className="text-sm text-muted-foreground">Loading purchase records…</p> : orders.length === 0 ? <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No purchase orders recorded.</div> : orders.map((order) => {
        const unreceived = order.lines.map((line) => ({ lineId: line.id, quantity: line.quantity - line.receivedQuantity })).filter((line) => line.quantity > 0);
        return <article key={order.id} className="space-y-3 rounded-xl border bg-card p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-mono text-xs text-muted-foreground">{order.orderNumber} · {order.businessId}</p><h3 className="mt-1 font-semibold">{order.supplierName}</h3><p className="mt-1 text-sm text-muted-foreground">{order.currency} {order.totalAmount} · {order.lines.length} line items</p></div><span className="rounded-full border px-2.5 py-1 text-xs uppercase">{order.status}</span></div><div className="flex flex-wrap gap-2">{order.status === "DRAFT" && <button disabled={busy} onClick={() => void action(() => backendApi.procurement.submitPurchaseOrder(order.id), "Order submitted for approval.")} className="rounded-md border px-3 py-2 text-xs">Submit for approval</button>}{order.status === "SUBMITTED" && canManage && <button disabled={busy} onClick={() => void action(() => backendApi.procurement.approvePurchaseOrder(order.id), "Purchase order approved.")} className="rounded-md border px-3 py-2 text-xs">Approve order</button>}{["APPROVED", "PARTIALLY_RECEIVED"].includes(order.status) && canManage && unreceived.length > 0 && <button disabled={busy} onClick={() => void action(() => backendApi.procurement.receivePurchaseOrder(order.id, unreceived), "Remaining quantities received into stock.")} className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground"><PackageCheck className="h-4 w-4" />Receive remaining</button>}</div><ul className="grid gap-2 border-t pt-3 text-sm sm:grid-cols-2">{order.lines.map((line) => <li key={line.id} className="flex items-center gap-2 text-muted-foreground"><Truck className="h-4 w-4 shrink-0" /><span>{line.itemName} · ordered {line.quantity}, received {line.receivedQuantity}, unit {line.unitCost}</span></li>)}</ul></article>;
      })}</section>
    </main>
  );
}
