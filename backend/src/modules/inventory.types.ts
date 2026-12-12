export type InventoryDataSource = "database" | "mock";

export type InventoryActor =
  | { actorType: "EMPLOYEE"; employeeId: string; fullName: string }
  | { actorType: "SYSTEM" };

export type MaterialRequestLifecycleState =
  | "REQUESTED"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "RESERVED"
  | "ISSUED"
  | "CONSUMED"
  | "RETURNED"
  | "REJECTED"
  | "CANCELLED";

export type StockMovementType =
  | "RECEIPT"
  | "ISSUE"
  | "CONSUMPTION"
  | "RETURN"
  | "TRANSFER_IN"
  | "TRANSFER_OUT"
  | "ADJUSTMENT"
  | "TRANSFER";

export type MaterialView = {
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
  createdAt: string;
  updatedAt: string;
};

export type StockLocationView = {
  id: string;
  name: string;
  code: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StockBalanceView = {
  id: string;
  businessId: string;
  inventoryItemId: string;
  inventoryItemName: string;
  sku: string | null;
  unitOfMeasure: string | null;
  stockLocationId: string;
  stockLocationName: string;
  onHand: number;
  reserved: number;
  available: number;
  minimumLevel: number;
  active: boolean;
  lowStock: boolean;
  updatedAt: string;
};

export type StockMovementView = {
  id: string;
  itemId: string;
  itemName: string;
  movement: StockMovementType;
  quantity: number;
  quantityBefore: number | null;
  quantityAfter: number | null;
  stockLocationId: string | null;
  stockLocationName: string | null;
  employeeId: string | null;
  employeeName: string | null;
  referenceId: string | null;
  notes: string | null;
  createdAt: string;
};

export type ReservationView = {
  id: string;
  businessId: string;
  materialRequestId: string;
  materialRequestBusinessId: string | null;
  inventoryItemId: string;
  inventoryItemName: string;
  stockLocationId: string;
  stockLocationName: string;
  quantity: number;
  status: string;
  createdById: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TransferView = {
  id: string;
  businessId: string;
  inventoryItemId: string;
  inventoryItemName: string;
  fromLocationId: string;
  fromLocationName: string;
  toLocationId: string;
  toLocationName: string;
  quantity: number;
  status: string;
  reason: string | null;
  movedById: string | null;
  movedByName: string | null;
  createdAt: string;
};

export type MaterialRequestView = {
  id: string;
  businessId: string;
  inventoryItemId: string;
  inventoryItemName: string;
  sku: string | null;
  quantity: number;
  requestedById: string | null;
  requestedByName: string | null;
  ticketId: string | null;
  ticketBusinessId: string | null;
  fieldJobId: string | null;
  stockLocationId: string | null;
  stockLocationName: string | null;
  status: MaterialRequestLifecycleState;
  approvedById: string | null;
  approvedByName: string | null;
  issuedById: string | null;
  issuedByName: string | null;
  reservation: ReservationView | null;
  createdAt: string;
  updatedAt: string;
};

export type InventorySummaryView = {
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

export type MaterialListQuery = {
  search?: string;
  category?: string;
  status?: string;
  page: number;
  limit: number;
};

export type StockListQuery = {
  location?: string;
  item?: string;
  lowStockOnly?: boolean;
  page: number;
  limit: number;
};

export type MovementListQuery = {
  item?: string;
  location?: string;
  type?: string;
  page: number;
  limit: number;
};

export type RequestListQuery = {
  status?: string;
  ticket?: string;
  location?: string;
  page: number;
  limit: number;
};

export type MaterialInput = {
  businessId?: string;
  name: string;
  category?: string;
  sku?: string;
  unitOfMeasure?: string;
  minimumLevel?: number;
  stockLocationId?: string;
  initialQuantity?: number;
  status?: string;
};

export type MaterialUpdateInput = Partial<Omit<MaterialInput, "businessId" | "initialQuantity">> & {
  active?: boolean;
};

export type StockLocationInput = {
  name: string;
  code?: string;
};

export type ReceiveInput = {
  inventoryItemId: string;
  stockLocationId: string;
  quantity: number;
  notes?: string;
};

export type AdjustInput = {
  inventoryItemId: string;
  stockLocationId: string;
  newQuantity?: number;
  delta?: number;
  reason: string;
};

export type TransferInput = {
  inventoryItemId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  reason?: string;
};

export type MaterialRequestInput = {
  businessId?: string;
  inventoryItemId: string;
  quantity: number;
  stockLocationId?: string;
  ticketId?: string;
  fieldJobId?: string;
  requestedById?: string;
};

export type IssueInput = {
  toEmployeeId?: string;
  notes?: string;
};

export interface InventoryRepository {
  listMaterials(query: MaterialListQuery): Promise<{ data: MaterialView[]; total: number }>;
  getMaterial(id: string): Promise<MaterialView | null>;
  createMaterial(input: MaterialInput): Promise<MaterialView>;
  updateMaterial(id: string, input: MaterialUpdateInput): Promise<MaterialView | null>;
  listCategories(): Promise<string[]>;

  listLocations(): Promise<StockLocationView[]>;
  createLocation(input: StockLocationInput): Promise<StockLocationView>;

  listStock(query: StockListQuery): Promise<{ data: StockBalanceView[]; total: number }>;
  listMovements(query: MovementListQuery): Promise<{ data: StockMovementView[]; total: number }>;
  listTransfers(page: number, limit: number): Promise<{ data: TransferView[]; total: number }>;

  listRequests(query: RequestListQuery): Promise<{ data: MaterialRequestView[]; total: number }>;
  getRequest(id: string): Promise<MaterialRequestView | null>;
  createRequest(
    input: MaterialRequestInput,
    actor: InventoryActor,
    manageAll?: boolean,
  ): Promise<MaterialRequestView>;

  receiveStock(input: ReceiveInput, actorId: string | null): Promise<StockMovementView>;
  adjustStock(input: AdjustInput, actorId: string | null): Promise<StockMovementView>;
  transferStock(input: TransferInput, actorId: string | null): Promise<TransferView>;

  approveRequest(id: string, actorId: string | null): Promise<MaterialRequestView>;
  rejectRequest(id: string, actorId: string | null, reason?: string): Promise<MaterialRequestView>;
  cancelRequest(id: string, actorId: string | null, reason?: string): Promise<MaterialRequestView>;
  reserveRequest(id: string, actorId: string | null): Promise<ReservationView>;
  releaseReservation(id: string, actorId: string | null): Promise<ReservationView>;
  issueRequest(id: string, actorId: string | null, input: IssueInput): Promise<MaterialRequestView>;
  consumeRequest(id: string, actorId: string | null): Promise<MaterialRequestView>;
  returnRequest(id: string, actorId: string | null, notes?: string): Promise<MaterialRequestView>;

  summary(): Promise<InventorySummaryView>;
}

export class InventoryServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "InventoryServiceError";
  }
}

export class InventoryRepositoryError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "InventoryRepositoryError";
  }
}
