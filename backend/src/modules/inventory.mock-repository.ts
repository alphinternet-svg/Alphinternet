import { randomUUID } from "node:crypto";

import {
  InventoryRepositoryError,
  type AdjustInput,
  type InventoryActor,
  type InventoryRepository,
  type IssueInput,
  type MaterialInput,
  type MaterialListQuery,
  type MaterialRequestInput,
  type MaterialRequestView,
  type MaterialUpdateInput,
  type MaterialView,
  type MovementListQuery,
  type ReceiveInput,
  type RequestListQuery,
  type ReservationView,
  type StockBalanceView,
  type StockListQuery,
  type StockLocationInput,
  type StockLocationView,
  type StockMovementView,
  type TransferInput,
  type TransferView,
} from "./inventory.types.js";

function createBizId(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function itemStatusFor(
  onHand: number,
  minimumLevel: number,
): "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" {
  if (onHand <= 0) return "OUT_OF_STOCK";
  if (onHand <= minimumLevel) return "LOW_STOCK";
  return "IN_STOCK";
}

type Location = {
  id: string;
  name: string;
  code: string | null;
  createdAt: string;
  updatedAt: string;
};
type Item = {
  id: string;
  businessId: string;
  name: string;
  category: string | null;
  sku: string | null;
  unitOfMeasure: string | null;
  minimumLevel: number;
  stockLocationId: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};
type StockRow = {
  id: string;
  businessId: string;
  itemId: string;
  locationId: string;
  onHand: number;
  reserved: number;
  minimumLevel: number;
  active: boolean;
  updatedAt: string;
};
type Movement = {
  id: string;
  itemId: string;
  locationId: string | null;
  movement: StockMovementView["movement"];
  quantity: number;
  quantityBefore: number | null;
  quantityAfter: number | null;
  employeeId: string | null;
  referenceId: string | null;
  notes: string | null;
  createdAt: string;
};
type Reservation = {
  id: string;
  businessId: string;
  requestId: string;
  itemId: string;
  locationId: string;
  quantity: number;
  status: string;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
};
type Transfer = {
  id: string;
  businessId: string;
  itemId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  status: string;
  reason: string | null;
  movedById: string | null;
  createdAt: string;
};
type Request = {
  id: string;
  businessId: string;
  itemId: string;
  quantity: number;
  requestedById: string | null;
  ticketId: string | null;
  fieldJobId: string | null;
  assignedEmployeeId: string | null;
  locationId: string | null;
  status: MaterialRequestView["status"];
  approvedById: string | null;
  issuedById: string | null;
  createdAt: string;
  updatedAt: string;
};

export function createMockInventoryRepository(): InventoryRepository {
  const now = () => new Date().toISOString();

  const locations: Location[] = [
    {
      id: "loc-central",
      name: "Central Store",
      code: "MOCK-STORE-01",
      createdAt: now(),
      updatedAt: now(),
    },
    {
      id: "loc-pop-a",
      name: "POP A Store",
      code: "MOCK-POP-A",
      createdAt: now(),
      updatedAt: now(),
    },
  ];
  const items: Item[] = [
    {
      id: "item-ont",
      businessId: "INV-000001",
      name: "Optical Network Terminal",
      category: "CPE",
      sku: "MOCK-ONT-001",
      unitOfMeasure: "unit",
      minimumLevel: 2,
      stockLocationId: "loc-central",
      active: true,
      createdAt: now(),
      updatedAt: now(),
    },
    {
      id: "item-cable",
      businessId: "INV-000002",
      name: "Fiber Drop Cable",
      category: "Cable",
      sku: "MOCK-CABLE-001",
      unitOfMeasure: "meter",
      minimumLevel: 10,
      stockLocationId: "loc-central",
      active: true,
      createdAt: now(),
      updatedAt: now(),
    },
  ];
  const stock: StockRow[] = [
    {
      id: "stk-1",
      businessId: "STK-000001",
      itemId: "item-ont",
      locationId: "loc-central",
      onHand: 10,
      reserved: 0,
      minimumLevel: 2,
      active: true,
      updatedAt: now(),
    },
    {
      id: "stk-2",
      businessId: "STK-000002",
      itemId: "item-cable",
      locationId: "loc-central",
      onHand: 40,
      reserved: 0,
      minimumLevel: 10,
      active: true,
      updatedAt: now(),
    },
  ];
  const movements: Movement[] = [];
  const reservations: Reservation[] = [];
  const transfers: Transfer[] = [];
  const requests: Request[] = [];

  function findItem(identifier: string): Item | undefined {
    return items.find((i) => i.id === identifier || i.businessId === identifier);
  }
  function findLocation(identifier: string): Location | undefined {
    return locations.find((l) => l.id === identifier || l.code === identifier);
  }
  function findRequest(identifier: string): Request | undefined {
    return requests.find((r) => r.id === identifier || r.businessId === identifier);
  }
  function stockRow(
    itemId: string,
    locationId: string,
    createIfMissing: boolean,
  ): StockRow | undefined {
    let row = stock.find((s) => s.itemId === itemId && s.locationId === locationId);
    if (!row && createIfMissing) {
      row = {
        id: `stk-${randomUUID()}`,
        businessId: createBizId("STK"),
        itemId,
        locationId,
        onHand: 0,
        reserved: 0,
        minimumLevel: 0,
        active: true,
        updatedAt: now(),
      };
      stock.push(row);
    }
    return row;
  }
  function recompute(itemId: string): void {
    const rows = stock.filter((s) => s.itemId === itemId);
    const onHand = rows.reduce((sum, r) => sum + r.onHand, 0);
    const reserved = rows.reduce((sum, r) => sum + r.reserved, 0);
    const minimumLevel = rows.reduce((max, r) => Math.max(max, r.minimumLevel), 0);
    const item = items.find((i) => i.id === itemId);
    if (item) item.minimumLevel = minimumLevel;
  }
  function materialView(item: Item): MaterialView {
    const rows = stock.filter((s) => s.itemId === item.id);
    const quantity = rows.reduce((sum, r) => sum + r.onHand, 0);
    const reserved = rows.reduce((sum, r) => sum + r.reserved, 0);
    const minimumLevel = rows.reduce((max, r) => Math.max(max, r.minimumLevel), 0);
    return {
      id: item.id,
      businessId: item.businessId,
      name: item.name,
      category: item.category,
      sku: item.sku,
      unitOfMeasure: item.unitOfMeasure,
      quantity,
      available: Math.max(0, quantity - reserved),
      reserved,
      minimumLevel,
      status: itemStatusFor(quantity, minimumLevel),
      stockLocationId: item.stockLocationId,
      stockLocationName: locations.find((l) => l.id === item.stockLocationId)?.name ?? null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
  function stockView(row: StockRow): StockBalanceView {
    const item = items.find((i) => i.id === row.itemId)!;
    const location = locations.find((l) => l.id === row.locationId)!;
    return {
      id: row.id,
      businessId: row.businessId,
      inventoryItemId: row.itemId,
      inventoryItemName: item.name,
      sku: item.sku,
      unitOfMeasure: item.unitOfMeasure,
      stockLocationId: row.locationId,
      stockLocationName: location.name,
      onHand: row.onHand,
      reserved: row.reserved,
      available: Math.max(0, row.onHand - row.reserved),
      minimumLevel: row.minimumLevel,
      active: row.active,
      lowStock: row.onHand <= row.minimumLevel,
      updatedAt: row.updatedAt,
    };
  }
  function movementView(m: Movement): StockMovementView {
    return {
      id: m.id,
      itemId: m.itemId,
      itemName: items.find((i) => i.id === m.itemId)?.name ?? "",
      movement: m.movement,
      quantity: m.quantity,
      quantityBefore: m.quantityBefore,
      quantityAfter: m.quantityAfter,
      stockLocationId: m.locationId,
      stockLocationName: m.locationId
        ? (locations.find((l) => l.id === m.locationId)?.name ?? null)
        : null,
      employeeId: m.employeeId,
      employeeName: null,
      referenceId: m.referenceId,
      notes: m.notes,
      createdAt: m.createdAt,
    };
  }
  function reservationView(r: Reservation): ReservationView {
    const req = requests.find((x) => x.id === r.requestId);
    return {
      id: r.id,
      businessId: r.businessId,
      materialRequestId: r.requestId,
      materialRequestBusinessId: req?.businessId ?? null,
      inventoryItemId: r.itemId,
      inventoryItemName: items.find((i) => i.id === r.itemId)?.name ?? "",
      stockLocationId: r.locationId,
      stockLocationName: locations.find((l) => l.id === r.locationId)?.name ?? "",
      quantity: r.quantity,
      status: r.status,
      createdById: r.createdById,
      createdByName: null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
  function transferView(t: Transfer): TransferView {
    return {
      id: t.id,
      businessId: t.businessId,
      inventoryItemId: t.itemId,
      inventoryItemName: items.find((i) => i.id === t.itemId)?.name ?? "",
      fromLocationId: t.fromLocationId,
      fromLocationName: locations.find((l) => l.id === t.fromLocationId)?.name ?? "",
      toLocationId: t.toLocationId,
      toLocationName: locations.find((l) => l.id === t.toLocationId)?.name ?? "",
      quantity: t.quantity,
      status: t.status,
      reason: t.reason,
      movedById: t.movedById,
      movedByName: null,
      createdAt: t.createdAt,
    };
  }
  function requestView(r: Request): MaterialRequestView {
    const reservation = reservations.find((x) => x.requestId === r.id && x.status === "ACTIVE");
    return {
      id: r.id,
      businessId: r.businessId,
      inventoryItemId: r.itemId,
      inventoryItemName: items.find((i) => i.id === r.itemId)?.name ?? "",
      sku: items.find((i) => i.id === r.itemId)?.sku ?? null,
      quantity: r.quantity,
      requestedById: r.requestedById,
      requestedByName: null,
      ticketId: r.ticketId,
      ticketBusinessId: null,
      fieldJobId: r.fieldJobId,
      stockLocationId: r.locationId,
      stockLocationName: r.locationId
        ? (locations.find((l) => l.id === r.locationId)?.name ?? null)
        : null,
      status: r.status,
      approvedById: r.approvedById,
      approvedByName: null,
      issuedById: r.issuedById,
      issuedByName: null,
      reservation: reservation ? reservationView(reservation) : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
  function writeMovement(input: Omit<Movement, "id" | "createdAt">): Movement {
    const m: Movement = { ...input, id: `mov-${randomUUID()}`, createdAt: now() };
    movements.unshift(m);
    return m;
  }
  function releaseReservation(requestId: string, actorId: string | null): void {
    const active = reservations.find((x) => x.requestId === requestId && x.status === "ACTIVE");
    if (!active) return;
    const row = stockRow(active.itemId, active.locationId, false);
    if (!row) {
      throw new InventoryRepositoryError(
        "Stock row for the active reservation was not found.",
        409,
        "reservation_stock_not_found",
      );
    }
    if (row.reserved < active.quantity) {
      throw new InventoryRepositoryError(
        "Reserved stock is lower than the active reservation quantity.",
        409,
        "reservation_stock_inconsistent",
      );
    }
    row.reserved -= active.quantity;
    row.updatedAt = now();
    recompute(active.itemId);
    active.status = "RELEASED";
    active.updatedAt = now();
    void actorId;
  }
  function transition(
    r: Request,
    allowedFrom: string[],
    to: MaterialRequestView["status"],
  ): MaterialRequestView {
    if (!allowedFrom.includes(r.status)) {
      throw new InventoryRepositoryError(
        `Cannot move request from ${r.status} to ${to}.`,
        409,
        "invalid_transition",
      );
    }
    r.status = to;
    r.updatedAt = now();
    return requestView(r);
  }

  return {
    async listMaterials(query: MaterialListQuery) {
      let rows = items.filter((i) => i.active);
      if (query.search) {
        const q = query.search.toLowerCase();
        rows = rows.filter(
          (i) =>
            i.name.toLowerCase().includes(q) ||
            (i.sku ?? "").toLowerCase().includes(q) ||
            i.businessId.toLowerCase().includes(q),
        );
      }
      if (query.category) rows = rows.filter((i) => i.category === query.category);
      if (query.status) rows = rows.filter((i) => materialView(i).status === query.status);
      const data = rows
        .slice((query.page - 1) * query.limit, query.page * query.limit)
        .map(materialView);
      return { data, total: rows.length };
    },
    async getMaterial(id) {
      const item = findItem(id);
      return item ? materialView(item) : null;
    },
    async createMaterial(input: MaterialInput) {
      if (input.sku && items.some((i) => i.sku === input.sku && i.active)) {
        throw new InventoryRepositoryError("SKU already exists.", 409, "sku_exists");
      }
      const locationId = input.stockLocationId ?? null;
      if (locationId && !findLocation(locationId)) {
        throw new InventoryRepositoryError("Stock location not found.", 404, "location_not_found");
      }
      const initial = Math.max(0, input.initialQuantity ?? 0);
      const minimumLevel = Math.max(0, input.minimumLevel ?? 0);
      const item: Item = {
        id: `item-${randomUUID()}`,
        businessId: input.businessId || createBizId("INV"),
        name: input.name,
        category: input.category ?? null,
        sku: input.sku ?? null,
        unitOfMeasure: input.unitOfMeasure ?? null,
        minimumLevel,
        stockLocationId: locationId,
        active: true,
        createdAt: now(),
        updatedAt: now(),
      };
      items.push(item);
      if (locationId) {
        stock.push({
          id: `stk-${randomUUID()}`,
          businessId: createBizId("STK"),
          itemId: item.id,
          locationId,
          onHand: initial,
          reserved: 0,
          minimumLevel,
          active: true,
          updatedAt: now(),
        });
        if (initial > 0) {
          writeMovement({
            itemId: item.id,
            locationId,
            movement: "RECEIPT",
            quantity: initial,
            quantityBefore: 0,
            quantityAfter: initial,
            employeeId: null,
            referenceId: null,
            notes: "Initial stock on material creation.",
          });
        }
      }
      return materialView(item);
    },
    async updateMaterial(id, input: MaterialUpdateInput) {
      const item = findItem(id);
      if (!item) return null;
      if (input.sku && items.some((i) => i.sku === input.sku && i.id !== item.id && i.active)) {
        throw new InventoryRepositoryError("SKU already exists.", 409, "sku_exists");
      }
      if (input.name !== undefined) item.name = input.name;
      if (input.category !== undefined) item.category = input.category ?? null;
      if (input.sku !== undefined) item.sku = input.sku ?? null;
      if (input.unitOfMeasure !== undefined) item.unitOfMeasure = input.unitOfMeasure ?? null;
      if (input.active !== undefined) item.active = input.active;
      if (input.minimumLevel !== undefined) {
        item.minimumLevel = input.minimumLevel;
        stock
          .filter((s) => s.itemId === item.id)
          .forEach((s) => (s.minimumLevel = input.minimumLevel as number));
      }
      item.updatedAt = now();
      recompute(item.id);
      return materialView(item);
    },
    async listCategories() {
      return Array.from(
        new Set(items.map((i) => i.category).filter((c): c is string => Boolean(c))),
      ).sort();
    },
    async listLocations() {
      return locations.map((l) => ({ ...l }));
    },
    async createLocation(input: StockLocationInput) {
      if (input.code && locations.some((l) => l.code === input.code)) {
        throw new InventoryRepositoryError(
          "Location code already exists.",
          409,
          "location_code_exists",
        );
      }
      const loc: Location = {
        id: `loc-${randomUUID()}`,
        name: input.name,
        code: input.code ?? null,
        createdAt: now(),
        updatedAt: now(),
      };
      locations.push(loc);
      return { ...loc };
    },
    async listStock(query: StockListQuery) {
      let rows = stock.filter((s) => s.active);
      if (query.location) rows = rows.filter((s) => s.locationId === query.location);
      if (query.item) rows = rows.filter((s) => s.itemId === query.item);
      let data = rows.map(stockView);
      if (query.lowStockOnly) data = data.filter((r) => r.lowStock);
      const paged = data.slice((query.page - 1) * query.limit, query.page * query.limit);
      return { data: paged, total: data.length };
    },
    async listMovements(query: MovementListQuery) {
      let rows = [...movements];
      if (query.item) rows = rows.filter((m) => m.itemId === query.item);
      if (query.location) rows = rows.filter((m) => m.locationId === query.location);
      if (query.type) rows = rows.filter((m) => m.movement === query.type);
      const paged = rows.slice((query.page - 1) * query.limit, query.page * query.limit);
      return { data: paged.map(movementView), total: rows.length };
    },
    async listTransfers(page, limit) {
      const paged = transfers.slice((page - 1) * limit, page * limit);
      return { data: paged.map(transferView), total: transfers.length };
    },
    async listRequests(query: RequestListQuery) {
      let rows = [...requests];
      if (query.status) rows = rows.filter((r) => r.status === query.status);
      if (query.location) rows = rows.filter((r) => r.locationId === query.location);
      if (query.ticket) rows = rows.filter((r) => r.ticketId === query.ticket);
      const paged = rows.slice((query.page - 1) * query.limit, query.page * query.limit);
      return { data: paged.map(requestView), total: rows.length };
    },
    async getRequest(id) {
      const r = findRequest(id);
      return r ? requestView(r) : null;
    },
    async createRequest(input: MaterialRequestInput, actor: InventoryActor, _manageAll = false) {
      if (
        !actor ||
        (actor.actorType !== "EMPLOYEE" && actor.actorType !== "SYSTEM") ||
        (actor.actorType === "EMPLOYEE" && !actor.employeeId.trim())
      ) {
        throw new InventoryRepositoryError("A valid inventory actor is required.", 401, "actor_required");
      }
      if (input.fieldJobId && !input.ticketId) {
        throw new InventoryRepositoryError(
          "A field-job material request requires its parent ticket.",
          400,
          "ticket_required",
        );
      }
      if (input.ticketId || input.fieldJobId) {
        throw new InventoryRepositoryError(
          "The linked ticket or field job was not found in the isolated mock repository.",
          404,
          input.fieldJobId ? "field_job_not_found" : "ticket_not_found",
        );
      }
      const item = findItem(input.inventoryItemId);
      if (!item)
        throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
      let locationId = input.stockLocationId ?? null;
      if (locationId && !findLocation(locationId)) {
        throw new InventoryRepositoryError("Stock location not found.", 404, "location_not_found");
      }
      if (!locationId) locationId = item.stockLocationId;
      const requestedById = actor.actorType === "EMPLOYEE" ? actor.employeeId : null;
      const r: Request = {
        id: `req-${randomUUID()}`,
        businessId: input.businessId || createBizId("MR"),
        itemId: item.id,
        quantity: input.quantity,
        requestedById,
        ticketId: null,
        fieldJobId: null,
        assignedEmployeeId: requestedById,
        locationId,
        status: "REQUESTED",
        approvedById: null,
        issuedById: null,
        createdAt: now(),
        updatedAt: now(),
      };
      requests.unshift(r);
      return requestView(r);
    },
    async receiveStock(input: ReceiveInput, actorId: string | null) {
      if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
        throw new InventoryRepositoryError(
          "Receipt quantity must be a positive integer.",
          400,
          "invalid_quantity",
        );
      }
      const item = findItem(input.inventoryItemId);
      if (!item)
        throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
      const loc = findLocation(input.stockLocationId);
      if (!loc)
        throw new InventoryRepositoryError("Stock location not found.", 404, "location_not_found");
      const row = stockRow(item.id, loc.id, true)!;
      const before = row.onHand;
      const after = before + input.quantity;
      row.onHand = after;
      row.updatedAt = now();
      recompute(item.id);
      return movementView(
        writeMovement({
          itemId: item.id,
          locationId: loc.id,
          movement: "RECEIPT",
          quantity: input.quantity,
          quantityBefore: before,
          quantityAfter: after,
          employeeId: actorId,
          referenceId: null,
          notes: input.notes ?? null,
        }),
      );
    },
    async adjustStock(input: AdjustInput, actorId: string | null) {
      if (!input.reason || input.reason.trim().length < 3) {
        throw new InventoryRepositoryError(
          "An adjustment reason is required.",
          400,
          "reason_required",
        );
      }
      if (input.newQuantity === undefined && input.delta === undefined) {
        throw new InventoryRepositoryError(
          "Provide newQuantity or delta.",
          400,
          "invalid_adjustment",
        );
      }
      const item = findItem(input.inventoryItemId);
      if (!item)
        throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
      const loc = findLocation(input.stockLocationId);
      if (!loc)
        throw new InventoryRepositoryError("Stock location not found.", 404, "location_not_found");
      const row = stockRow(item.id, loc.id, true)!;
      const before = row.onHand;
      const after =
        input.newQuantity !== undefined ? input.newQuantity : before + (input.delta ?? 0);
      if (!Number.isInteger(after) || after < 0) {
        throw new InventoryRepositoryError(
          "Adjusted quantity cannot be negative.",
          400,
          "negative_balance",
        );
      }
      if (after < row.reserved) {
        throw new InventoryRepositoryError(
          "Adjusted quantity cannot fall below the reserved quantity.",
          409,
          "below_reserved",
        );
      }
      row.onHand = after;
      row.updatedAt = now();
      recompute(item.id);
      return movementView(
        writeMovement({
          itemId: item.id,
          locationId: loc.id,
          movement: "ADJUSTMENT",
          quantity: Math.abs(after - before),
          quantityBefore: before,
          quantityAfter: after,
          employeeId: actorId,
          referenceId: null,
          notes: input.reason,
        }),
      );
    },
    async transferStock(input: TransferInput, actorId: string | null) {
      if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
        throw new InventoryRepositoryError(
          "Transfer quantity must be a positive integer.",
          400,
          "invalid_quantity",
        );
      }
      if (input.fromLocationId === input.toLocationId) {
        throw new InventoryRepositoryError(
          "Source and destination locations must differ.",
          400,
          "same_location",
        );
      }
      const item = findItem(input.inventoryItemId);
      if (!item)
        throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
      const from = stockRow(item.id, input.fromLocationId, false);
      if (!from)
        throw new InventoryRepositoryError(
          "Source stock not found.",
          404,
          "source_stock_not_found",
        );
      if (input.quantity > from.onHand - from.reserved) {
        throw new InventoryRepositoryError(
          "Insufficient available stock at the source location.",
          409,
          "insufficient_stock",
        );
      }
      const to = stockRow(item.id, input.toLocationId, true)!;
      const fromBefore = from.onHand;
      const toBefore = to.onHand;
      from.onHand = fromBefore - input.quantity;
      to.onHand = toBefore + input.quantity;
      from.updatedAt = now();
      to.updatedAt = now();
      const t: Transfer = {
        id: `trf-${randomUUID()}`,
        businessId: createBizId("TRF"),
        itemId: item.id,
        fromLocationId: input.fromLocationId,
        toLocationId: input.toLocationId,
        quantity: input.quantity,
        status: "COMPLETED",
        reason: input.reason ?? null,
        movedById: actorId,
        createdAt: now(),
      };
      transfers.unshift(t);
      writeMovement({
        itemId: item.id,
        locationId: input.fromLocationId,
        movement: "TRANSFER_OUT",
        quantity: input.quantity,
        quantityBefore: fromBefore,
        quantityAfter: from.onHand,
        employeeId: actorId,
        referenceId: t.id,
        notes: input.reason ?? null,
      });
      writeMovement({
        itemId: item.id,
        locationId: input.toLocationId,
        movement: "TRANSFER_IN",
        quantity: input.quantity,
        quantityBefore: toBefore,
        quantityAfter: to.onHand,
        employeeId: actorId,
        referenceId: t.id,
        notes: input.reason ?? null,
      });
      recompute(item.id);
      return transferView(t);
    },
    async approveRequest(id, actorId) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      r.approvedById = actorId;
      return transition(r, ["REQUESTED", "PENDING_APPROVAL"], "APPROVED");
    },
    async rejectRequest(id, actorId, reason) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      r.approvedById = actorId;
      releaseReservation(r.id, actorId);
      void reason;
      return transition(r, ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"], "REJECTED");
    },
    async cancelRequest(id, actorId, reason) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      releaseReservation(r.id, actorId);
      void reason;
      return transition(r, ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"], "CANCELLED");
    },
    async reserveRequest(id, actorId) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      if (r.status !== "APPROVED") {
        throw new InventoryRepositoryError(
          `Only APPROVED requests can be reserved (current: ${r.status}).`,
          409,
          "invalid_transition",
        );
      }
      if (reservations.some((x) => x.requestId === r.id && x.status === "ACTIVE")) {
        throw new InventoryRepositoryError(
          "This request already has an active reservation.",
          409,
          "duplicate_reservation",
        );
      }
      if (!r.locationId)
        throw new InventoryRepositoryError(
          "The request has no stock location.",
          409,
          "location_required",
        );
      const row = stockRow(r.itemId, r.locationId, false);
      if (!row)
        throw new InventoryRepositoryError(
          "Stock not found at the request location.",
          404,
          "stock_not_found",
        );
      if (r.quantity > row.onHand - row.reserved) {
        throw new InventoryRepositoryError(
          "Insufficient available stock to reserve the requested quantity.",
          409,
          "insufficient_stock",
        );
      }
      row.reserved += r.quantity;
      row.updatedAt = now();
      const reservation: Reservation = {
        id: `rsv-${randomUUID()}`,
        businessId: createBizId("RSV"),
        requestId: r.id,
        itemId: r.itemId,
        locationId: r.locationId,
        quantity: r.quantity,
        status: "ACTIVE",
        createdById: actorId,
        createdAt: now(),
        updatedAt: now(),
      };
      reservations.push(reservation);
      r.status = "RESERVED";
      r.updatedAt = now();
      recompute(r.itemId);
      return reservationView(reservation);
    },
    async releaseReservation(id, actorId) {
      const reservation = reservations.find((x) => x.id === id || x.businessId === id);
      if (!reservation)
        throw new InventoryRepositoryError("Reservation not found.", 404, "reservation_not_found");
      if (reservation.status !== "ACTIVE") {
        throw new InventoryRepositoryError(
          "Only ACTIVE reservations can be released.",
          409,
          "invalid_transition",
        );
      }
      const row = stockRow(reservation.itemId, reservation.locationId, false);
      if (!row) {
        throw new InventoryRepositoryError(
          "Stock row for the active reservation was not found.",
          409,
          "reservation_stock_not_found",
        );
      }
      if (row.reserved < reservation.quantity) {
        throw new InventoryRepositoryError(
          "Reserved stock is lower than the active reservation quantity.",
          409,
          "reservation_stock_inconsistent",
        );
      }
      row.reserved -= reservation.quantity;
      row.updatedAt = now();
      recompute(reservation.itemId);
      reservation.status = "RELEASED";
      reservation.updatedAt = now();
      const request = findRequest(reservation.requestId);
      if (request?.status === "RESERVED") {
        request.status = "APPROVED";
        request.updatedAt = now();
      }
      void actorId;
      return reservationView(reservation);
    },
    async issueRequest(id, actorId, input: IssueInput) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      if (r.status !== "RESERVED" && r.status !== "APPROVED") {
        throw new InventoryRepositoryError(
          `Only RESERVED or APPROVED requests can be issued (current: ${r.status}).`,
          409,
          "invalid_transition",
        );
      }
      if (input.toEmployeeId) {
        const expected = r.assignedEmployeeId ?? r.requestedById ?? actorId;
        const candidate = input.toEmployeeId.trim();
        if (!candidate) {
          throw new InventoryRepositoryError(
            "Recipient employee is not assigned to this ticket or field job.",
            400,
            "unrelated_recipient",
          );
        }
        if (candidate !== expected && candidate !== actorId) {
          throw new InventoryRepositoryError(
            "Recipient employee is not assigned to this ticket or field job.",
            400,
            "unrelated_recipient",
          );
        }
      }
      const active = reservations.find((x) => x.requestId === r.id && x.status === "ACTIVE");
      if (!active)
        throw new InventoryRepositoryError(
          "An active reservation is required before issuing.",
          409,
          "reservation_required",
        );
      const row = stockRow(r.itemId, active.locationId, false);
      if (!row) throw new InventoryRepositoryError("Stock not found.", 404, "stock_not_found");
      if (row.onHand < r.quantity)
        throw new InventoryRepositoryError(
          "Insufficient on-hand stock to issue.",
          409,
          "insufficient_stock",
        );
      const before = row.onHand;
      const after = before - r.quantity;
      row.onHand = after;
      row.reserved = Math.max(0, row.reserved - r.quantity);
      row.updatedAt = now();
      writeMovement({
        itemId: r.itemId,
        locationId: active.locationId,
        movement: "ISSUE",
        quantity: r.quantity,
        quantityBefore: before,
        quantityAfter: after,
        employeeId: actorId,
        referenceId: r.id,
        notes: input.notes ?? null,
      });
      active.status = "ISSUED";
      active.updatedAt = now();
      r.status = "ISSUED";
      r.issuedById = actorId;
      r.updatedAt = now();
      recompute(r.itemId);
      return requestView(r);
    },
    async consumeRequest(id, actorId) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      if (r.status !== "ISSUED") {
        throw new InventoryRepositoryError(
          `Only ISSUED requests can be consumed (current: ${r.status}).`,
          409,
          "invalid_transition",
        );
      }
      writeMovement({
        itemId: r.itemId,
        locationId: r.locationId,
        movement: "CONSUMPTION",
        quantity: r.quantity,
        quantityBefore: null,
        quantityAfter: null,
        employeeId: actorId,
        referenceId: r.id,
        notes: "Material consumed against the request.",
      });
      r.status = "CONSUMED";
      r.updatedAt = now();
      return requestView(r);
    },
    async returnRequest(id, actorId, notes) {
      const r = findRequest(id);
      if (!r)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      if (r.status !== "ISSUED" && r.status !== "CONSUMED") {
        throw new InventoryRepositoryError(
          `Only ISSUED or CONSUMED requests can be returned (current: ${r.status}).`,
          409,
          "invalid_transition",
        );
      }
      if (!r.locationId)
        throw new InventoryRepositoryError(
          "The request has no stock location.",
          409,
          "location_required",
        );
      const row = stockRow(r.itemId, r.locationId, true)!;
      const before = row.onHand;
      const after = before + r.quantity;
      row.onHand = after;
      row.updatedAt = now();
      writeMovement({
        itemId: r.itemId,
        locationId: r.locationId,
        movement: "RETURN",
        quantity: r.quantity,
        quantityBefore: before,
        quantityAfter: after,
        employeeId: actorId,
        referenceId: r.id,
        notes: notes ?? "Material returned to stock.",
      });
      releaseReservation(r.id, actorId);
      r.status = "RETURNED";
      r.updatedAt = now();
      recompute(r.itemId);
      return requestView(r);
    },
    async summary() {
      const onHand = stock.reduce((sum, s) => sum + s.onHand, 0);
      const reserved = stock.reduce((sum, s) => sum + s.reserved, 0);
      return {
        materials: items.filter((i) => i.active).length,
        stockRows: stock.length,
        locations: locations.length,
        totalOnHand: onHand,
        totalReserved: reserved,
        totalAvailable: Math.max(0, onHand - reserved),
        lowStockRows: stock.filter((s) => s.active && s.onHand <= s.minimumLevel).length,
        openRequests: requests.filter((r) =>
          ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"].includes(r.status),
        ).length,
        pendingApprovals: requests.filter((r) =>
          ["REQUESTED", "PENDING_APPROVAL"].includes(r.status),
        ).length,
        activeReservations: reservations.filter((r) => r.status === "ACTIVE").length,
        recentMovements: movements.slice(0, 10).map(movementView),
      };
    },
  };
}
