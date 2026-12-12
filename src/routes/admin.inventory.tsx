import { createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeftRight,
  Package,
  RefreshCw,
  SlidersHorizontal,
  Truck,
  Warehouse,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/admin/inventory")({
  component: InventoryWorkspace,
  validateSearch: (search: Record<string, unknown>): { view?: string | undefined } => ({
    view: typeof search["view"] === "string" ? (search["view"] as string) : undefined,
  }),
});

type MaterialView = {
  id: string;
  businessId: string;
  name: string;
  category: string | null;
  sku: string | null;
  unitOfMeasure: string | null;
  quantity: number;
  available: number;
  reserved: number;
  minimumLevel: number;
  status: string;
  stockLocationId: string | null;
  stockLocationName: string | null;
};

type StockLocationView = {
  id: string;
  name: string;
  code: string | null;
};

type StockBalanceView = {
  id: string;
  inventoryItemId: string;
  inventoryItemName: string;
  sku: string | null;
  stockLocationId: string;
  stockLocationName: string;
  onHand: number;
  reserved: number;
  available: number;
  minimumLevel: number;
  lowStock: boolean;
};

type StockMovementView = {
  id: string;
  itemName: string;
  movement: string;
  quantity: number;
  quantityBefore: number | null;
  quantityAfter: number | null;
  stockLocationName: string | null;
  employeeName: string | null;
  referenceId: string | null;
  notes: string | null;
  createdAt: string;
};

type ReservationView = {
  id: string;
  businessId: string;
  quantity: number;
  status: string;
};

type MaterialRequestView = {
  id: string;
  businessId: string;
  inventoryItemId: string;
  inventoryItemName: string;
  quantity: number;
  requestedByName: string | null;
  ticketBusinessId: string | null;
  stockLocationName: string | null;
  status: string;
  approvedByName: string | null;
  issuedByName: string | null;
  reservation: ReservationView | null;
};

type TransferView = {
  id: string;
  businessId: string;
  inventoryItemName: string;
  fromLocationName: string;
  toLocationName: string;
  quantity: number;
  status: string;
  reason: string | null;
  movedByName: string | null;
  createdAt: string;
};

type InventorySummary = {
  materials: number;
  stockRows: number;
  locations: number;
  totalOnHand: number;
  totalReserved: number;
  totalAvailable: number;
  lowStockRows: number;
  openRequests: number;
  pendingApprovals: number;
  activeReservations: number;
  recentMovements: StockMovementView[];
};

type ListResponse<T> = { data: T[]; total: number };

type TabKey =
  "overview" | "materials" | "stock" | "movements" | "requests" | "transfers" | "adjust";

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "materials", label: "Materials" },
  { key: "stock", label: "POP stock" },
  { key: "movements", label: "Movements" },
  { key: "requests", label: "Material requests" },
  { key: "transfers", label: "Transfers" },
  { key: "adjust", label: "Adjust / receive" },
];

function displayDate(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function errorMessage(error: unknown, action: "read" | "write"): string {
  if (error instanceof BackendApiError) {
    if (error.status === 401) return "Your employee session has expired. Please sign in again.";
    if (error.status === 403)
      return action === "write"
        ? "You do not have permission to perform this inventory action."
        : "You do not have permission to view inventory data.";
    return error.message;
  }
  return action === "write"
    ? "The inventory action could not be completed."
    : "The inventory backend is unavailable.";
}

function InventoryWorkspace() {
  const employee = useEmployeeSession();
  const permissions = useMemo(() => new Set(employee.permissions), [employee.permissions]);
  const can = useCallback((permission: string) => permissions.has(permission), [permissions]);

  const canRead = can("inventory.read");
  const canCreate = can("inventory.create");
  const canUpdate = can("inventory.update");
  const canIssue = can("inventory.issue");
  const canReturn = can("inventory.return");
  const canTransfer = can("inventory.transfer");
  const canAdjust = can("inventory.adjust");

  const [tab, setTab] = useState<TabKey>("overview");
  const search = Route.useSearch();
  useEffect(() => {
    const requested = search.view as TabKey | undefined;
    if (requested && TABS.some((entry) => entry.key === requested)) {
      setTab(requested);
    }
  }, [search.view]);
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [materials, setMaterials] = useState<MaterialView[]>([]);
  const [locations, setLocations] = useState<StockLocationView[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [stock, setStock] = useState<StockBalanceView[]>([]);
  const [lowStock, setLowStock] = useState<StockBalanceView[]>([]);
  const [movements, setMovements] = useState<StockMovementView[]>([]);
  const [requests, setRequests] = useState<MaterialRequestView[]>([]);
  const [transfers, setTransfers] = useState<TransferView[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!canRead) {
      setLoadError("You do not have permission to view inventory data.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [
        summaryRes,
        materialsRes,
        locationsRes,
        categoriesRes,
        stockRes,
        lowRes,
        movementsRes,
        requestsRes,
        transfersRes,
      ] = await Promise.all([
        backendApi.inventory.summary<InventorySummary>(),
        backendApi.inventory.listMaterials<ListResponse<MaterialView>>({ limit: 200 }),
        backendApi.inventory.listLocations<ListResponse<StockLocationView>>(),
        backendApi.inventory.listCategories<ListResponse<string>>(),
        backendApi.inventory.listStock<ListResponse<StockBalanceView>>({ limit: 200 }),
        backendApi.inventory.lowStock<ListResponse<StockBalanceView>>({ limit: 200 }),
        backendApi.inventory.listMovements<ListResponse<StockMovementView>>({ limit: 100 }),
        backendApi.inventory.listRequests<ListResponse<MaterialRequestView>>({ limit: 200 }),
        backendApi.inventory.listTransfers<ListResponse<TransferView>>({ limit: 100 }),
      ]);
      setSummary(summaryRes as InventorySummary);
      setMaterials((materialsRes as ListResponse<MaterialView>).data ?? []);
      setLocations((locationsRes as ListResponse<StockLocationView>).data ?? []);
      setCategories((categoriesRes as ListResponse<string>).data ?? []);
      setStock((stockRes as ListResponse<StockBalanceView>).data ?? []);
      setLowStock((lowRes as ListResponse<StockBalanceView>).data ?? []);
      setMovements((movementsRes as ListResponse<StockMovementView>).data ?? []);
      setRequests((requestsRes as ListResponse<MaterialRequestView>).data ?? []);
      setTransfers((transfersRes as ListResponse<TransferView>).data ?? []);
    } catch (error) {
      setLoadError(errorMessage(error, "read"));
    } finally {
      setLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(
    permission: string,
    operation: () => Promise<unknown>,
    successText: string,
  ) {
    if (!can(permission)) {
      setActionMessage({ kind: "err", text: "You do not have permission for this action." });
      return;
    }
    setBusy(true);
    setActionMessage(null);
    try {
      await operation();
      setActionMessage({ kind: "ok", text: successText });
      await load();
    } catch (error) {
      setActionMessage({ kind: "err", text: errorMessage(error, "write") });
    } finally {
      setBusy(false);
    }
  }

  if (!canRead) {
    return (
      <div
        role="alert"
        className="m-4 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive sm:m-6"
      >
        You do not have permission to view inventory data.
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="eyebrow">Field &amp; inventory</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Inventory management</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live backend data — materials, POP stock, material requests and movements.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || busy}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <nav className="flex flex-wrap gap-2" aria-label="Inventory sections">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            onClick={() => setTab(entry.key)}
            aria-current={tab === entry.key ? "page" : undefined}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === entry.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
            }`}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {loadError}
        </div>
      )}
      {actionMessage && (
        <div
          role="status"
          className={`rounded-lg border p-3 text-sm ${
            actionMessage.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-700"
              : "border-destructive/40 bg-destructive/5 text-destructive"
          }`}
        >
          {actionMessage.text}
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Loading inventory data…
        </div>
      ) : (
        <>
          {tab === "overview" && (
            <OverviewTab summary={summary} lowStock={lowStock} requests={requests} />
          )}
          {tab === "materials" && (
            <MaterialsTab
              materials={materials}
              locations={locations}
              categories={categories}
              canCreate={canCreate}
              canUpdate={canUpdate}
              busy={busy}
              onAction={runAction}
            />
          )}
          {tab === "stock" && <StockTab stock={stock} locations={locations} />}
          {tab === "movements" && <MovementsTab movements={movements} />}
          {tab === "requests" && (
            <RequestsTab
              requests={requests}
              materials={materials}
              locations={locations}
              canUpdate={canUpdate}
              canIssue={canIssue}
              canReturn={canReturn}
              busy={busy}
              onAction={runAction}
            />
          )}
          {tab === "transfers" && (
            <TransfersTab
              transfers={transfers}
              materials={materials}
              locations={locations}
              canTransfer={canTransfer}
              busy={busy}
              onAction={runAction}
            />
          )}
          {tab === "adjust" && (
            <AdjustTab
              materials={materials}
              locations={locations}
              canUpdate={canUpdate}
              canAdjust={canAdjust}
              busy={busy}
              onAction={runAction}
            />
          )}
        </>
      )}
    </div>
  );
}

function OverviewTab({
  summary,
  lowStock,
  requests,
}: {
  summary: InventorySummary | null;
  lowStock: StockBalanceView[];
  requests: MaterialRequestView[];
}) {
  const openRequests = requests.filter((request) =>
    ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(request.status),
  );
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Materials"
          value={String(summary?.materials ?? 0)}
          hint={`${summary?.locations ?? 0} stock locations`}
          icon={Package}
          accent="text-blue-500"
        />
        <MetricCard
          label="On hand"
          value={String(summary?.totalOnHand ?? 0)}
          hint={`Reserved ${summary?.totalReserved ?? 0}`}
          icon={Warehouse}
          accent="text-violet-500"
        />
        <MetricCard
          label="Available"
          value={String(summary?.totalAvailable ?? 0)}
          hint="On hand − reserved"
          icon={Truck}
          accent="text-emerald-500"
        />
        <MetricCard
          label="Low stock rows"
          value={String(summary?.lowStockRows ?? 0)}
          hint={`${summary?.pendingApprovals ?? 0} pending approvals`}
          icon={AlertTriangle}
          accent="text-amber-500"
        />
      </div>

      <DataTable
        title="Low stock"
        emptyMessage="No items are below their reorder threshold."
        headers={["Item", "Location", "On hand", "Reserved", "Available", "Reorder at"]}
        rows={lowStock.map((row) => [
          row.inventoryItemName,
          row.stockLocationName,
          String(row.onHand),
          String(row.reserved),
          String(row.available),
          String(row.minimumLevel),
        ])}
        rowKeys={lowStock.map((row) => row.id)}
      />

      <DataTable
        title="Open material requests"
        emptyMessage="There are no open material requests."
        headers={["Request", "Item", "Qty", "Ticket", "Location", "Status"]}
        rows={openRequests.map((request) => [
          request.businessId,
          request.inventoryItemName,
          String(request.quantity),
          request.ticketBusinessId ?? "—",
          request.stockLocationName ?? "—",
          request.status,
        ])}
        rowKeys={openRequests.map((request) => request.id)}
      />

      {summary && summary.recentMovements.length > 0 && (
        <DataTable
          title="Recent movements"
          emptyMessage="No recent movements."
          headers={["Item", "Type", "Qty", "Before", "After", "Location", "When"]}
          rows={summary.recentMovements.map((movement) => [
            movement.itemName,
            movement.movement,
            String(movement.quantity),
            movement.quantityBefore === null ? "—" : String(movement.quantityBefore),
            movement.quantityAfter === null ? "—" : String(movement.quantityAfter),
            movement.stockLocationName ?? "—",
            displayDate(movement.createdAt),
          ])}
          rowKeys={summary.recentMovements.map((movement) => movement.id)}
        />
      )}
    </div>
  );
}

function MaterialsTab({
  materials,
  locations,
  categories,
  canCreate,
  canUpdate,
  busy,
  onAction,
}: {
  materials: MaterialView[];
  locations: StockLocationView[];
  categories: string[];
  canCreate: boolean;
  canUpdate: boolean;
  busy: boolean;
  onAction: (permission: string, operation: () => Promise<unknown>, success: string) => void;
}) {
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  const [category, setCategory] = useState("");
  const [unit, setUnit] = useState("");
  const [minimumLevel, setMinimumLevel] = useState("0");
  const [locationId, setLocationId] = useState("");
  const [initialQuantity, setInitialQuantity] = useState("0");
  const [searchText, setSearchText] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const filteredMaterials = useMemo(() => {
    const normalizedSearch = searchText.trim().toLowerCase();
    return materials.filter(
      (material) =>
        (!normalizedSearch ||
          `${material.name} ${material.sku ?? ""}`.toLowerCase().includes(normalizedSearch)) &&
        (!categoryFilter || material.category === categoryFilter) &&
        (!statusFilter || material.status === statusFilter),
    );
  }, [materials, searchText, categoryFilter, statusFilter]);

  function submitCreate() {
    if (name.trim().length < 2) return;
    onAction(
      "inventory.create",
      () =>
        backendApi.inventory.createMaterial({
          name: name.trim(),
          sku: sku.trim() || undefined,
          category: category.trim() || undefined,
          unitOfMeasure: unit.trim() || undefined,
          minimumLevel: Number(minimumLevel) || 0,
          stockLocationId: locationId || undefined,
          initialQuantity: Number(initialQuantity) || 0,
        }),
      `Material "${name.trim()}" created.`,
    );
    setName("");
    setSku("");
    setCategory("");
    setUnit("");
    setMinimumLevel("0");
    setInitialQuantity("0");
  }

  return (
    <div className="space-y-6">
      {canCreate && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 text-lg font-semibold">New material</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Fiber ONT"
              />
            </Field>
            <Field label="SKU">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={sku}
                onChange={(event) => setSku(event.target.value)}
                placeholder="ONT-1000"
              />
            </Field>
            <Field label="Category">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                list="inventory-categories"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                placeholder="CPE"
              />
              <datalist id="inventory-categories">
                {categories.map((entry) => (
                  <option key={entry} value={entry} />
                ))}
              </datalist>
            </Field>
            <Field label="Unit of measure">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
                placeholder="unit"
              />
            </Field>
            <Field label="Reorder threshold">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={0}
                value={minimumLevel}
                onChange={(event) => setMinimumLevel(event.target.value)}
              />
            </Field>
            <Field label="Initial quantity">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={0}
                value={initialQuantity}
                onChange={(event) => setInitialQuantity(event.target.value)}
              />
            </Field>
            <Field label="Stock location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={locationId}
                onChange={(event) => setLocationId(event.target.value)}
              >
                <option value="">— none —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                    {location.code ? ` (${location.code})` : ""}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <button
            type="button"
            onClick={submitCreate}
            disabled={busy || name.trim().length < 2}
            className="mt-4 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Create material
          </button>
        </section>
      )}

      <section className="rounded-xl border bg-card p-4">
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Field label="Search materials">
            <input
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Name or SKU"
            />
          </Field>
          <Field label="Filter by category">
            <select
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value)}
            >
              <option value="">All categories</option>
              {categories.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Filter by status">
            <select
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">All statuses</option>
              {["IN_STOCK", "LOW_STOCK", "OUT_OF_STOCK"].map((status) => (
                <option key={status} value={status}>
                  {status.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <DataTable
          title="Materials"
          emptyMessage="No materials match these filters."
          headers={["Name", "SKU", "Category", "On hand", "Reserved", "Available", "Status"]}
          rows={filteredMaterials.map((material) => [
            material.name,
            material.sku ?? "—",
            material.category ?? "—",
            String(material.quantity),
            String(material.reserved),
            String(material.available),
            material.status,
          ])}
          rowKeys={filteredMaterials.map((material) => material.id)}
        />
      </section>
    </div>
  );
}

function StockTab({
  stock,
  locations,
}: {
  stock: StockBalanceView[];
  locations: StockLocationView[];
}) {
  const [searchText, setSearchText] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const filteredStock = useMemo(() => {
    const normalizedSearch = searchText.trim().toLowerCase();
    return stock.filter(
      (row) =>
        (!normalizedSearch ||
          `${row.inventoryItemName} ${row.sku ?? ""}`.toLowerCase().includes(normalizedSearch)) &&
        (!locationFilter || row.stockLocationId === locationFilter),
    );
  }, [stock, searchText, locationFilter]);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2">
        <Field label="Search stock">
          <input
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Item name or SKU"
          />
        </Field>
        <Field label="Filter by location">
          <select
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={locationFilter}
            onChange={(event) => setLocationFilter(event.target.value)}
          >
            <option value="">All locations</option>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <DataTable
        title="POP / location stock"
        emptyMessage="No stock balances match these filters."
        headers={[
          "Item",
          "Location",
          "On hand",
          "Reserved",
          "Available",
          "Reorder at",
          "Low stock",
        ]}
        rows={filteredStock.map((row) => [
          row.inventoryItemName,
          row.stockLocationName,
          String(row.onHand),
          String(row.reserved),
          String(row.available),
          String(row.minimumLevel),
          row.lowStock ? "Yes" : "No",
        ])}
        rowKeys={filteredStock.map((row) => row.id)}
      />
    </div>
  );
}

function MovementsTab({ movements }: { movements: StockMovementView[] }) {
  const [searchText, setSearchText] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const movementTypes = useMemo(
    () => [...new Set(movements.map((movement) => movement.movement))].sort(),
    [movements],
  );
  const filteredMovements = useMemo(() => {
    const normalizedSearch = searchText.trim().toLowerCase();
    return movements.filter(
      (movement) =>
        (!normalizedSearch ||
          `${movement.itemName} ${movement.stockLocationName ?? ""} ${movement.employeeName ?? ""}`
            .toLowerCase()
            .includes(normalizedSearch)) &&
        (!typeFilter || movement.movement === typeFilter),
    );
  }, [movements, searchText, typeFilter]);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2">
        <Field label="Search movements">
          <input
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Item, location, or actor"
          />
        </Field>
        <Field label="Filter by movement type">
          <select
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
          >
            <option value="">All movement types</option>
            {movementTypes.map((movement) => (
              <option key={movement} value={movement}>
                {movement.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <DataTable
        title="Stock movements"
        emptyMessage="No stock movements match these filters."
        headers={["Item", "Type", "Qty", "Before", "After", "Location", "Actor", "When"]}
        rows={filteredMovements.map((movement) => [
          movement.itemName,
          movement.movement,
          String(movement.quantity),
          movement.quantityBefore === null ? "—" : String(movement.quantityBefore),
          movement.quantityAfter === null ? "—" : String(movement.quantityAfter),
          movement.stockLocationName ?? "—",
          movement.employeeName ?? "—",
          displayDate(movement.createdAt),
        ])}
        rowKeys={filteredMovements.map((movement) => movement.id)}
      />
    </div>
  );
}

function RequestsTab({
  requests,
  materials,
  locations,
  canUpdate,
  canIssue,
  canReturn,
  busy,
  onAction,
}: {
  requests: MaterialRequestView[];
  materials: MaterialView[];
  locations: StockLocationView[];
  canUpdate: boolean;
  canIssue: boolean;
  canReturn: boolean;
  busy: boolean;
  onAction: (permission: string, operation: () => Promise<unknown>, success: string) => void;
}) {
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [locationId, setLocationId] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const visibleRequests = useMemo(
    () => requests.filter((request) => !statusFilter || request.status === statusFilter),
    [requests, statusFilter],
  );

  function submitCreate() {
    if (!itemId) return;
    onAction(
      "inventory.update",
      () =>
        backendApi.inventory.createRequest({
          inventoryItemId: itemId,
          quantity: Number(quantity) || 1,
          stockLocationId: locationId || undefined,
        }),
      "Material request created.",
    );
    setItemId("");
    setQuantity("1");
  }

  return (
    <div className="space-y-6">
      {canUpdate && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 text-lg font-semibold">New material request</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Item">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={itemId}
                onChange={(event) => setItemId(event.target.value)}
              >
                <option value="">— select —</option>
                {materials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Quantity">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={1}
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </Field>
            <Field label="Stock location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={locationId}
                onChange={(event) => setLocationId(event.target.value)}
              >
                <option value="">— none —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <button
            type="button"
            onClick={submitCreate}
            disabled={busy || !itemId}
            className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Create request
          </button>
        </section>
      )}

      <section className="rounded-xl border bg-card p-4">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2 className="text-lg font-semibold">Material requests</h2>
          <Field label="Filter by status">
            <select
              className="h-10 min-w-48 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">All statuses</option>
              {[
                "REQUESTED",
                "PENDING_APPROVAL",
                "APPROVED",
                "RESERVED",
                "ISSUED",
                "CONSUMED",
                "RETURNED",
                "REJECTED",
                "CANCELLED",
              ].map((status) => (
                <option key={status} value={status}>
                  {status.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {visibleRequests.length === 0 ? (
          <p className="text-sm text-muted-foreground">No material requests exist.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  {["Request", "Item", "Qty", "Ticket", "Location", "Status", "Actions"].map(
                    (header) => (
                      <th
                        key={header}
                        scope="col"
                        className="whitespace-nowrap px-3 py-2 font-medium"
                      >
                        {header}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {visibleRequests.map((request) => (
                  <tr key={request.id} className="border-b last:border-0">
                    <td className="px-3 py-3 align-top">{request.businessId}</td>
                    <td className="px-3 py-3 align-top">{request.inventoryItemName}</td>
                    <td className="px-3 py-3 align-top">{request.quantity}</td>
                    <td className="px-3 py-3 align-top">{request.ticketBusinessId ?? "—"}</td>
                    <td className="px-3 py-3 align-top">{request.stockLocationName ?? "—"}</td>
                    <td className="px-3 py-3 align-top">{request.status}</td>
                    <td className="px-3 py-3 align-top">
                      <div className="flex flex-wrap gap-2">
                        {canUpdate && request.status === "REQUESTED" && (
                          <ActionButton
                            label="Approve"
                            disabled={busy}
                            onClick={() =>
                              onAction(
                                "inventory.update",
                                () => backendApi.inventory.approveRequest(request.id),
                                `Request ${request.businessId} approved.`,
                              )
                            }
                          />
                        )}
                        {canUpdate && request.status === "REQUESTED" && (
                          <ActionButton
                            label="Reject"
                            disabled={busy}
                            onClick={() =>
                              onAction(
                                "inventory.update",
                                () =>
                                  backendApi.inventory.rejectRequest(request.id, {
                                    reason: "Rejected from inventory workspace",
                                  }),
                                `Request ${request.businessId} rejected.`,
                              )
                            }
                          />
                        )}
                        {canUpdate && request.status === "APPROVED" && (
                          <ActionButton
                            label="Reserve"
                            disabled={busy}
                            onClick={() =>
                              onAction(
                                "inventory.update",
                                () => backendApi.inventory.reserveRequest(request.id),
                                `Request ${request.businessId} reserved.`,
                              )
                            }
                          />
                        )}
                        {canIssue &&
                          (request.status === "RESERVED" || request.status === "APPROVED") && (
                            <ActionButton
                              label="Issue"
                              disabled={busy}
                              onClick={() =>
                                onAction(
                                  "inventory.issue",
                                  () => backendApi.inventory.issueRequest(request.id, {}),
                                  `Request ${request.businessId} issued.`,
                                )
                              }
                            />
                          )}
                        {canUpdate && request.status === "ISSUED" && (
                          <ActionButton
                            label="Consume"
                            disabled={busy}
                            onClick={() =>
                              onAction(
                                "inventory.update",
                                () => backendApi.inventory.consumeRequest(request.id),
                                `Request ${request.businessId} consumed.`,
                              )
                            }
                          />
                        )}
                        {canReturn && request.status === "ISSUED" && (
                          <ActionButton
                            label="Return"
                            disabled={busy}
                            onClick={() =>
                              onAction(
                                "inventory.return",
                                () =>
                                  backendApi.inventory.returnRequest(request.id, {
                                    notes: "Returned from inventory workspace",
                                  }),
                                `Request ${request.businessId} returned.`,
                              )
                            }
                          />
                        )}
                        {canUpdate &&
                          request.reservation?.status === "ACTIVE" &&
                          request.status === "RESERVED" && (
                            <ActionButton
                              label="Release"
                              disabled={busy}
                              onClick={() =>
                                onAction(
                                  "inventory.update",
                                  () =>
                                    backendApi.inventory.releaseReservation(
                                      request.reservation!.id,
                                    ),
                                  `Reservation for ${request.businessId} released.`,
                                )
                              }
                            />
                          )}
                        {canUpdate &&
                          ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(
                            request.status,
                          ) && (
                            <ActionButton
                              label="Cancel"
                              disabled={busy}
                              onClick={() =>
                                onAction(
                                  "inventory.update",
                                  () =>
                                    backendApi.inventory.cancelRequest(request.id, {
                                      reason: "Cancelled from inventory workspace",
                                    }),
                                  `Request ${request.businessId} cancelled.`,
                                )
                              }
                            />
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function TransfersTab({
  transfers,
  materials,
  locations,
  canTransfer,
  busy,
  onAction,
}: {
  transfers: TransferView[];
  materials: MaterialView[];
  locations: StockLocationView[];
  canTransfer: boolean;
  busy: boolean;
  onAction: (permission: string, operation: () => Promise<unknown>, success: string) => void;
}) {
  const [itemId, setItemId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [searchText, setSearchText] = useState("");
  const filteredTransfers = useMemo(() => {
    const normalizedSearch = searchText.trim().toLowerCase();
    return transfers.filter(
      (transfer) =>
        !normalizedSearch ||
        `${transfer.businessId} ${transfer.inventoryItemName} ${transfer.fromLocationName} ${transfer.toLocationName}`
          .toLowerCase()
          .includes(normalizedSearch),
    );
  }, [transfers, searchText]);

  function submit() {
    if (!itemId || !from || !to || from === to) return;
    onAction(
      "inventory.transfer",
      () =>
        backendApi.inventory.transferStock({
          inventoryItemId: itemId,
          fromLocationId: from,
          toLocationId: to,
          quantity: Number(quantity) || 1,
          reason: reason.trim() || undefined,
        }),
      "Stock transferred between locations.",
    );
    setQuantity("1");
    setReason("");
  }

  return (
    <div className="space-y-6">
      {canTransfer && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
            <ArrowLeftRight className="h-4 w-4" /> Transfer stock
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Item">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={itemId}
                onChange={(event) => setItemId(event.target.value)}
              >
                <option value="">— select —</option>
                {materials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="From location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
              >
                <option value="">— select —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="To location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={to}
                onChange={(event) => setTo(event.target.value)}
              >
                <option value="">— select —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Quantity">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={1}
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </Field>
            <Field label="Reason">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="POP rebalance"
              />
            </Field>
          </div>
          <button
            type="button"
            onClick={submit}
            disabled={busy || !itemId || !from || !to || from === to}
            className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Transfer
          </button>
        </section>
      )}

      <section className="space-y-4 rounded-xl border bg-card p-4">
        <Field label="Search transfers">
          <input
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-w-sm"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Transfer ID, item, or location"
          />
        </Field>
        <DataTable
          title="Transfer history"
          emptyMessage="No transfers match this search."
          headers={["Transfer", "Item", "From", "To", "Qty", "Status", "By", "When"]}
          rows={filteredTransfers.map((transfer) => [
            transfer.businessId,
            transfer.inventoryItemName,
            transfer.fromLocationName,
            transfer.toLocationName,
            String(transfer.quantity),
            transfer.status,
            transfer.movedByName ?? "—",
            displayDate(transfer.createdAt),
          ])}
          rowKeys={filteredTransfers.map((transfer) => transfer.id)}
        />
      </section>
    </div>
  );
}

function AdjustTab({
  materials,
  locations,
  canUpdate,
  canAdjust,
  busy,
  onAction,
}: {
  materials: MaterialView[];
  locations: StockLocationView[];
  canUpdate: boolean;
  canAdjust: boolean;
  busy: boolean;
  onAction: (permission: string, operation: () => Promise<unknown>, success: string) => void;
}) {
  const [receiveItem, setReceiveItem] = useState("");
  const [receiveLocation, setReceiveLocation] = useState("");
  const [receiveQty, setReceiveQty] = useState("1");
  const [receiveNotes, setReceiveNotes] = useState("");

  const [adjustItem, setAdjustItem] = useState("");
  const [adjustLocation, setAdjustLocation] = useState("");
  const [adjustNewQty, setAdjustNewQty] = useState("");
  const [adjustReason, setAdjustReason] = useState("");

  function submitReceive() {
    if (!receiveItem || !receiveLocation) return;
    onAction(
      "inventory.update",
      () =>
        backendApi.inventory.receiveStock({
          inventoryItemId: receiveItem,
          stockLocationId: receiveLocation,
          quantity: Number(receiveQty) || 1,
          notes: receiveNotes.trim() || undefined,
        }),
      "Stock received.",
    );
    setReceiveQty("1");
    setReceiveNotes("");
  }

  function submitAdjust() {
    if (!adjustItem || !adjustLocation || adjustReason.trim().length < 3) return;
    onAction(
      "inventory.adjust",
      () =>
        backendApi.inventory.adjustStock({
          inventoryItemId: adjustItem,
          stockLocationId: adjustLocation,
          newQuantity: adjustNewQty === "" ? undefined : Number(adjustNewQty),
          reason: adjustReason.trim(),
        }),
      "Stock adjusted.",
    );
    setAdjustNewQty("");
    setAdjustReason("");
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {canUpdate && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
            <Truck className="h-4 w-4" /> Receive stock
          </h2>
          <div className="grid gap-3">
            <Field label="Item">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={receiveItem}
                onChange={(event) => setReceiveItem(event.target.value)}
              >
                <option value="">— select —</option>
                {materials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={receiveLocation}
                onChange={(event) => setReceiveLocation(event.target.value)}
              >
                <option value="">— select —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Quantity">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={1}
                value={receiveQty}
                onChange={(event) => setReceiveQty(event.target.value)}
              />
            </Field>
            <Field label="Notes">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={receiveNotes}
                onChange={(event) => setReceiveNotes(event.target.value)}
                placeholder="Initial delivery"
              />
            </Field>
          </div>
          <button
            type="button"
            onClick={submitReceive}
            disabled={busy || !receiveItem || !receiveLocation}
            className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Receive
          </button>
        </section>
      )}

      {canAdjust && (
        <section className="rounded-xl border bg-card p-4">
          <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
            <SlidersHorizontal className="h-4 w-4" /> Adjust stock
          </h2>
          <div className="grid gap-3">
            <Field label="Item">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={adjustItem}
                onChange={(event) => setAdjustItem(event.target.value)}
              >
                <option value="">— select —</option>
                {materials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Location">
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={adjustLocation}
                onChange={(event) => setAdjustLocation(event.target.value)}
              >
                <option value="">— select —</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="New on-hand quantity">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                type="number"
                min={0}
                value={adjustNewQty}
                onChange={(event) => setAdjustNewQty(event.target.value)}
                placeholder="Absolute count"
              />
            </Field>
            <Field label="Reason (required)">
              <input
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={adjustReason}
                onChange={(event) => setAdjustReason(event.target.value)}
                placeholder="Stock count correction"
              />
            </Field>
          </div>
          <button
            type="button"
            onClick={submitAdjust}
            disabled={busy || !adjustItem || !adjustLocation || adjustReason.trim().length < 3}
            className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            Adjust
          </button>
        </section>
      )}
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {label}
    </button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  accent,
}: {
  label: string;
  value: string;
  hint: string;
  icon: typeof Package;
  accent: string;
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{label}</span>
        <Icon className={`h-4 w-4 ${accent}`} />
      </div>
      <div className="mt-3 text-2xl font-semibold">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function DataTable({
  title,
  emptyMessage,
  headers,
  rows,
  rowKeys,
}: {
  title: string;
  emptyMessage: string;
  headers: string[];
  rows: string[][];
  rowKeys: string[];
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                {headers.map((header, index) => (
                  <th
                    key={`${header}-${index}`}
                    scope="col"
                    className="whitespace-nowrap px-3 py-2 font-medium"
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowKeys[rowIndex]} className="border-b last:border-0">
                  {row.map((value, columnIndex) => (
                    <td
                      key={`${rowKeys[rowIndex]}-${columnIndex}`}
                      className="max-w-72 px-3 py-3 align-top"
                    >
                      <span className="block whitespace-normal break-words">{value || "—"}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
