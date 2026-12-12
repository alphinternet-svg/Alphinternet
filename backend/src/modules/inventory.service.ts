import { AuditAction } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import {
  InventoryRepositoryError,
  InventoryServiceError,
  type AdjustInput,
  type InventoryActor,
  type InventoryRepository,
  type InventorySummaryView,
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

export type { InventoryActor } from "./inventory.types.js";

export class InventoryService {
  constructor(private readonly repository: InventoryRepository) {}

  private async writeAudit(
    actor: InventoryActor | undefined,
    action: AuditAction,
    entityType: string,
    entityId: string,
    reason?: string,
  ): Promise<void> {
    if (!actor) return;
    await prisma.auditLog.create({
      data: {
        actor_id: actor.actorType === "EMPLOYEE" ? actor.employeeId : null,
        actor_name: actor.actorType === "EMPLOYEE" ? actor.fullName : "SYSTEM",
        action,
        module: "inventory",
        entity_type: entityType,
        entity_id: entityId,
        reason,
      },
    });
  }

  private requireActor(actor: InventoryActor | undefined): InventoryActor {
    if (
      !actor ||
      (actor.actorType !== "EMPLOYEE" && actor.actorType !== "SYSTEM") ||
      (actor.actorType === "EMPLOYEE" && !actor.employeeId.trim())
    ) {
      throw new InventoryServiceError(
        "An authenticated employee or trusted system actor is required for this action.",
        401,
        "actor_required",
      );
    }
    return actor;
  }

  private actorEmployeeId(actor: InventoryActor): string | null {
    return actor.actorType === "EMPLOYEE" ? actor.employeeId : null;
  }

  listMaterials(query: MaterialListQuery): Promise<{ data: MaterialView[]; total: number }> {
    return this.repository.listMaterials(query);
  }

  async getMaterial(id: string): Promise<MaterialView> {
    const material = await this.repository.getMaterial(id);
    if (!material)
      throw new InventoryServiceError("Material not found.", 404, "material_not_found");
    return material;
  }

  async createMaterial(input: MaterialInput, actor?: InventoryActor): Promise<MaterialView> {
    if (!input.name || input.name.trim().length < 2) {
      throw new InventoryServiceError("Material name is required.", 400, "invalid_name");
    }
    if (
      input.initialQuantity !== undefined &&
      (!Number.isInteger(input.initialQuantity) || input.initialQuantity < 0)
    ) {
      throw new InventoryServiceError(
        "Initial quantity must be a non-negative integer.",
        400,
        "invalid_quantity",
      );
    }
    this.requireActor(actor);
    const material = await this.repository.createMaterial(input);
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "InventoryItem",
      material.id,
      "material created",
    );
    return material;
  }

  async updateMaterial(
    id: string,
    input: MaterialUpdateInput,
    actor?: InventoryActor,
  ): Promise<MaterialView> {
    this.requireActor(actor);
    const material = await this.repository.updateMaterial(id, input);
    if (!material)
      throw new InventoryServiceError("Material not found.", 404, "material_not_found");
    await this.writeAudit(
      actor,
      AuditAction.UPDATE,
      "InventoryItem",
      material.id,
      "material updated",
    );
    return material;
  }

  listCategories(): Promise<string[]> {
    return this.repository.listCategories();
  }

  listLocations(): Promise<StockLocationView[]> {
    return this.repository.listLocations();
  }

  async createLocation(
    input: StockLocationInput,
    actor?: InventoryActor,
  ): Promise<StockLocationView> {
    this.requireActor(actor);
    if (!input.name || input.name.trim().length < 2) {
      throw new InventoryServiceError("Location name is required.", 400, "invalid_name");
    }
    const location = await this.repository.createLocation(input);
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "StockLocation",
      location.id,
      "stock location created",
    );
    return location;
  }

  listStock(query: StockListQuery): Promise<{ data: StockBalanceView[]; total: number }> {
    return this.repository.listStock(query);
  }

  listMovements(query: MovementListQuery): Promise<{ data: StockMovementView[]; total: number }> {
    return this.repository.listMovements(query);
  }

  listTransfers(page: number, limit: number): Promise<{ data: TransferView[]; total: number }> {
    return this.repository.listTransfers(page, limit);
  }

  listRequests(query: RequestListQuery): Promise<{ data: MaterialRequestView[]; total: number }> {
    return this.repository.listRequests(query);
  }

  async getRequest(id: string): Promise<MaterialRequestView> {
    const request = await this.repository.getRequest(id);
    if (!request)
      throw new InventoryServiceError("Material request not found.", 404, "request_not_found");
    return request;
  }

  async createRequest(
    input: MaterialRequestInput,
    actor?: InventoryActor,
    manageAll = false,
  ): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    if (!input.inventoryItemId || input.inventoryItemId.trim().length < 1) {
      throw new InventoryServiceError("An inventory item is required.", 400, "invalid_item");
    }
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new InventoryServiceError(
        "Request quantity must be a positive integer.",
        400,
        "invalid_quantity",
      );
    }
    const employeeId = this.actorEmployeeId(session);
    const requestedBy = manageAll ? input.requestedById : employeeId;
    const request = await this.repository.createRequest(
      { ...input, requestedById: requestedBy ?? undefined },
      session,
      manageAll,
    );
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "MaterialRequest",
      request.id,
      "material request created",
    );
    return request;
  }

  async receiveStock(input: ReceiveInput, actor?: InventoryActor): Promise<StockMovementView> {
    const session = this.requireActor(actor);
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new InventoryServiceError(
        "Receipt quantity must be a positive integer.",
        400,
        "invalid_quantity",
      );
    }
    const movement = await this.repository.receiveStock(input, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.UPDATE,
      "InventoryStock",
      input.inventoryItemId,
      `received ${input.quantity} (after=${movement.quantityAfter ?? "?"})`,
    );
    return movement;
  }

  async adjustStock(input: AdjustInput, actor?: InventoryActor): Promise<StockMovementView> {
    const session = this.requireActor(actor);
    if (!input.reason || input.reason.trim().length < 3) {
      throw new InventoryServiceError("An adjustment reason is required.", 400, "reason_required");
    }
    if (input.newQuantity === undefined && input.delta === undefined) {
      throw new InventoryServiceError("Provide newQuantity or delta.", 400, "invalid_adjustment");
    }
    const movement = await this.repository.adjustStock(input, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.UPDATE,
      "InventoryStock",
      input.inventoryItemId,
      `adjusted ${movement.quantityBefore ?? "?"} -> ${movement.quantityAfter ?? "?"}: ${input.reason}`,
    );
    return movement;
  }

  async transferStock(input: TransferInput, actor?: InventoryActor): Promise<TransferView> {
    const session = this.requireActor(actor);
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new InventoryServiceError(
        "Transfer quantity must be a positive integer.",
        400,
        "invalid_quantity",
      );
    }
    if (input.fromLocationId === input.toLocationId) {
      throw new InventoryServiceError(
        "Source and destination locations must differ.",
        400,
        "same_location",
      );
    }
    const transfer = await this.repository.transferStock(input, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.UPDATE,
      "InventoryTransfer",
      transfer.id,
      `transferred ${input.quantity} from ${input.fromLocationId} to ${input.toLocationId}`,
    );
    return transfer;
  }

  async approveRequest(id: string, actor?: InventoryActor): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.approveRequest(id, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.APPROVAL,
      "MaterialRequest",
      request.id,
      "request approved",
    );
    return request;
  }

  async rejectRequest(
    id: string,
    reason: string | undefined,
    actor?: InventoryActor,
  ): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.rejectRequest(id, this.actorEmployeeId(session), reason);
    await this.writeAudit(
      actor,
      AuditAction.APPROVAL,
      "MaterialRequest",
      request.id,
      `request rejected${reason ? `: ${reason}` : ""}`,
    );
    return request;
  }

  async cancelRequest(
    id: string,
    reason: string | undefined,
    actor?: InventoryActor,
  ): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.cancelRequest(id, this.actorEmployeeId(session), reason);
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "MaterialRequest",
      request.id,
      `request cancelled${reason ? `: ${reason}` : ""}`,
    );
    return request;
  }

  async reserveRequest(id: string, actor?: InventoryActor): Promise<ReservationView> {
    const session = this.requireActor(actor);
    const reservation = await this.repository.reserveRequest(id, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "InventoryReservation",
      reservation.id,
      "reservation created",
    );
    return reservation;
  }

  async releaseReservation(id: string, actor?: InventoryActor): Promise<ReservationView> {
    const session = this.requireActor(actor);
    const reservation = await this.repository.releaseReservation(id, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "InventoryReservation",
      reservation.id,
      "reservation released",
    );
    return reservation;
  }

  async issueRequest(
    id: string,
    input: IssueInput,
    actor?: InventoryActor,
  ): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.issueRequest(id, this.actorEmployeeId(session), input);
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "MaterialRequest",
      request.id,
      "material issued",
    );
    return request;
  }

  async consumeRequest(id: string, actor?: InventoryActor): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.consumeRequest(id, this.actorEmployeeId(session));
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "MaterialRequest",
      request.id,
      "material consumed",
    );
    return request;
  }

  async returnRequest(
    id: string,
    notes: string | undefined,
    actor?: InventoryActor,
  ): Promise<MaterialRequestView> {
    const session = this.requireActor(actor);
    const request = await this.repository.returnRequest(id, this.actorEmployeeId(session), notes);
    await this.writeAudit(
      actor,
      AuditAction.STATUS_CHANGE,
      "MaterialRequest",
      request.id,
      `material returned${notes ? `: ${notes}` : ""}`,
    );
    return request;
  }

  summary(): Promise<InventorySummaryView> {
    return this.repository.summary();
  }
}

export { InventoryServiceError, InventoryRepositoryError };
