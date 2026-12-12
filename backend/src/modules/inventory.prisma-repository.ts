import { Prisma, type PrismaClient } from "@prisma/client";
import type { InventoryMovementType, MaterialRequestStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { prisma } from "../database/prisma.js";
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

type Client = PrismaClient | Prisma.TransactionClient;

function identify(identifier: string) {
  return { OR: [{ id: identifier }, { business_id: identifier }] };
}

function identifyLocation(identifier: string) {
  return { OR: [{ id: identifier }, { code: identifier }] };
}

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

type StockRow = {
  id: string;
  business_id: string;
  inventory_item_id: string;
  stock_location_id: string;
  on_hand: number;
  reserved: number;
  minimum_level: number;
  active: boolean;
  updatedAt: Date;
  inventory_item: {
    id: string;
    business_id: string;
    name: string;
    sku: string | null;
    unit_of_measure: string | null;
  };
  stock_location: { id: string; name: string };
};

function mapStock(row: StockRow): StockBalanceView {
  const available = Math.max(0, row.on_hand - row.reserved);
  return {
    id: row.id,
    businessId: row.business_id,
    inventoryItemId: row.inventory_item_id,
    inventoryItemName: row.inventory_item.name,
    sku: row.inventory_item.sku,
    unitOfMeasure: row.inventory_item.unit_of_measure,
    stockLocationId: row.stock_location_id,
    stockLocationName: row.stock_location.name,
    onHand: row.on_hand,
    reserved: row.reserved,
    available,
    minimumLevel: row.minimum_level,
    active: row.active,
    lowStock: row.on_hand <= row.minimum_level,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const stockInclude = {
  inventory_item: {
    select: { id: true, business_id: true, name: true, sku: true, unit_of_measure: true },
  },
  stock_location: { select: { id: true, name: true } },
} satisfies Prisma.InventoryStockInclude;

export function createPrismaInventoryRepository(): InventoryRepository {
  async function recomputeAggregate(tx: Prisma.TransactionClient, itemId: string): Promise<void> {
    const rows = await tx.inventoryStock.findMany({
      where: { inventory_item_id: itemId },
      select: { on_hand: true, reserved: true, minimum_level: true },
    });
    const onHand = rows.reduce((sum, row) => sum + row.on_hand, 0);
    const reserved = rows.reduce((sum, row) => sum + row.reserved, 0);
    const minimumLevel = rows.reduce((max, row) => Math.max(max, row.minimum_level), 0);
    await tx.inventoryItem.update({
      where: { id: itemId },
      data: {
        quantity: onHand,
        reserved,
        available: Math.max(0, onHand - reserved),
        minimum_level: minimumLevel,
        status: itemStatusFor(onHand, minimumLevel),
      },
    });
  }

  async function writeMovement(
    tx: Prisma.TransactionClient,
    input: {
      itemId: string;
      locationId: string | null;
      movement: InventoryMovementType;
      quantity: number;
      before: number | null;
      after: number | null;
      employeeId: string | null;
      referenceId?: string | null;
      notes?: string | null;
    },
  ): Promise<void> {
    await tx.inventoryTransaction.create({
      data: {
        item_id: input.itemId,
        movement: input.movement,
        quantity: input.quantity,
        quantity_before: input.before,
        quantity_after: input.after,
        stock_location_id: input.locationId,
        employee_id: input.employeeId,
        reference_id: input.referenceId ?? null,
        notes: input.notes ?? null,
      },
    });
  }

  async function getStockRow(
    tx: Prisma.TransactionClient,
    itemId: string,
    locationId: string,
    createIfMissing: boolean,
  ): Promise<StockRow | null> {
    const lockedItem = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "InventoryItem" WHERE "id" = ${itemId} FOR UPDATE
    `);
    if (lockedItem.length !== 1) return null;
    if (createIfMissing) {
      await tx.inventoryStock.upsert({
        where: {
          inventory_item_id_stock_location_id: {
            inventory_item_id: itemId,
            stock_location_id: locationId,
          },
        },
        create: {
          business_id: createBizId("STK"),
          inventory_item_id: itemId,
          stock_location_id: locationId,
          on_hand: 0,
          reserved: 0,
          minimum_level: 0,
          active: true,
        },
        update: {},
      });
    }
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "InventoryStock"
      WHERE "inventory_item_id" = ${itemId} AND "stock_location_id" = ${locationId}
      FOR UPDATE
    `);
    if (locked.length !== 1) return null;
    const existing = await tx.inventoryStock.findUnique({
      where: { id: locked[0].id },
      include: stockInclude,
    });
    return existing as StockRow | null;
  }

  function assertAvailable(row: StockRow, quantity: number, code: string, message: string): void {
    const available = row.on_hand - row.reserved;
    if (quantity > available) {
      throw new InventoryRepositoryError(message, 409, code);
    }
  }

  async function loadRequestView(client: Client, id: string): Promise<MaterialRequestView | null> {
    const request = await client.materialRequest.findFirst({
      where: identify(id),
      include: {
        inventory_item: { select: { id: true, name: true, sku: true } },
        requester: { select: { id: true, full_name: true } },
        approver: { select: { id: true, full_name: true } },
        issuer: { select: { id: true, full_name: true } },
        ticket: { select: { id: true, business_id: true } },
        stock_location: { select: { id: true, name: true } },
        reservations: true,
      },
    });
    if (!request) return null;
    const reservation = request.reservations[0];
    return {
      id: request.id,
      businessId: request.business_id,
      inventoryItemId: request.inventory_item_id,
      inventoryItemName: request.inventory_item.name,
      sku: request.inventory_item.sku,
      quantity: request.quantity,
      requestedById: request.requested_by_id,
      requestedByName: request.requester?.full_name ?? null,
      ticketId: request.ticket_id,
      ticketBusinessId: request.ticket?.business_id ?? null,
      fieldJobId: request.field_job_id,
      stockLocationId: request.stock_location_id,
      stockLocationName: request.stock_location?.name ?? null,
      status: request.status as MaterialRequestView["status"],
      approvedById: request.approved_by_id,
      approvedByName: request.approver?.full_name ?? null,
      issuedById: request.issued_by_id,
      issuedByName: request.issuer?.full_name ?? null,
      reservation: reservation
        ? {
            id: reservation.id,
            businessId: reservation.business_id,
            materialRequestId: reservation.material_request_id,
            materialRequestBusinessId: request.business_id,
            inventoryItemId: reservation.inventory_item_id,
            inventoryItemName: request.inventory_item.name,
            stockLocationId: reservation.stock_location_id,
            stockLocationName: request.stock_location?.name ?? "",
            quantity: reservation.quantity,
            status: reservation.status,
            createdById: reservation.created_by_id,
            createdByName: null,
            createdAt: reservation.createdAt.toISOString(),
            updatedAt: reservation.updatedAt.toISOString(),
          }
        : null,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
    };
  }

  return {
    async listMaterials(query) {
      const where: Prisma.InventoryItemWhereInput = { deletedAt: null };
      if (query.search) {
        where.OR = [
          { name: { contains: query.search, mode: "insensitive" } },
          { sku: { contains: query.search, mode: "insensitive" } },
          { business_id: { contains: query.search, mode: "insensitive" } },
        ];
      }
      if (query.category) where.category = query.category;
      if (query.status) where.status = query.status as Prisma.EnumInventoryStatusFilter;
      const [rows, total] = await prisma.$transaction([
        prisma.inventoryItem.findMany({
          where,
          include: { stock_location: { select: { id: true, name: true } } },
          orderBy: { createdAt: "desc" },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
        prisma.inventoryItem.count({ where }),
      ]);
      return {
        total,
        data: rows.map<MaterialView>((row) => ({
          id: row.id,
          businessId: row.business_id,
          name: row.name,
          category: row.category,
          sku: row.sku,
          unitOfMeasure: row.unit_of_measure,
          quantity: row.quantity,
          available: row.available,
          reserved: row.reserved,
          minimumLevel: row.minimum_level,
          status: row.status,
          stockLocationId: row.stock_location_id,
          stockLocationName: row.stock_location?.name ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    },

    async getMaterial(id) {
      const row = await prisma.inventoryItem.findFirst({
        where: { ...identify(id), deletedAt: null },
        include: { stock_location: { select: { id: true, name: true } } },
      });
      if (!row) return null;
      return {
        id: row.id,
        businessId: row.business_id,
        name: row.name,
        category: row.category,
        sku: row.sku,
        unitOfMeasure: row.unit_of_measure,
        quantity: row.quantity,
        available: row.available,
        reserved: row.reserved,
        minimumLevel: row.minimum_level,
        status: row.status,
        stockLocationId: row.stock_location_id,
        stockLocationName: row.stock_location?.name ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },

    async createMaterial(input) {
      return prisma.$transaction(async (tx) => {
        if (input.sku) {
          const dup = await tx.inventoryItem.findFirst({
            where: { sku: input.sku, deletedAt: null },
            select: { id: true },
          });
          if (dup) {
            throw new InventoryRepositoryError("SKU already exists.", 409, "sku_exists");
          }
        }
        let locationId: string | null = null;
        if (input.stockLocationId) {
          const loc = await tx.stockLocation.findFirst({
            where: identifyLocation(input.stockLocationId),
            select: { id: true },
          });
          if (!loc) {
            throw new InventoryRepositoryError(
              "Stock location not found.",
              404,
              "location_not_found",
            );
          }
          locationId = loc.id;
        }
        const initial = Math.max(0, input.initialQuantity ?? 0);
        const minimumLevel = Math.max(0, input.minimumLevel ?? 0);
        const item = await tx.inventoryItem.create({
          data: {
            business_id: input.businessId || createBizId("INV"),
            name: input.name,
            category: input.category ?? null,
            sku: input.sku ?? null,
            unit_of_measure: input.unitOfMeasure ?? null,
            quantity: initial,
            available: initial,
            reserved: 0,
            minimum_level: minimumLevel,
            status: itemStatusFor(initial, minimumLevel),
            stock_location_id: locationId,
          },
        });
        if (locationId) {
          await tx.inventoryStock.create({
            data: {
              business_id: createBizId("STK"),
              inventory_item_id: item.id,
              stock_location_id: locationId,
              on_hand: initial,
              reserved: 0,
              minimum_level: minimumLevel,
              active: true,
            },
          });
          if (initial > 0) {
            await writeMovement(tx, {
              itemId: item.id,
              locationId,
              movement: "RECEIPT",
              quantity: initial,
              before: 0,
              after: initial,
              employeeId: null,
              notes: "Initial stock on material creation.",
            });
          }
        }
        const view = await loadMaterialView(tx, item.id);
        if (!view)
          throw new InventoryRepositoryError("Material not found.", 404, "material_not_found");
        return view;
      });
    },

    async updateMaterial(id, input) {
      return prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({
          where: { ...identify(id), deletedAt: null },
          select: { id: true },
        });
        if (!item) return null;
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "InventoryItem" WHERE "id" = ${item.id} FOR UPDATE
        `);
        if (locked.length !== 1) return null;
        if (input.sku) {
          const dup = await tx.inventoryItem.findFirst({
            where: { sku: input.sku, deletedAt: null, NOT: { id: item.id } },
            select: { id: true },
          });
          if (dup) throw new InventoryRepositoryError("SKU already exists.", 409, "sku_exists");
        }
        await tx.inventoryItem.update({
          where: { id: item.id },
          data: {
            name: input.name,
            category: input.category,
            sku: input.sku,
            unit_of_measure: input.unitOfMeasure,
            minimum_level: input.minimumLevel,
          },
        });
        if (input.minimumLevel !== undefined) {
          await tx.inventoryStock.updateMany({
            where: { inventory_item_id: item.id },
            data: { minimum_level: input.minimumLevel },
          });
        }
        await recomputeAggregate(tx, item.id);
        const view = await loadMaterialView(tx, item.id);
        return view;
      });
    },

    async listCategories() {
      const rows = await prisma.inventoryItem.findMany({
        where: { deletedAt: null, category: { not: null } },
        select: { category: true },
        distinct: ["category"],
      });
      return rows.map((row) => row.category as string).sort();
    },

    async listLocations() {
      const rows = await prisma.stockLocation.findMany({ orderBy: { name: "asc" } });
      return rows.map<StockLocationView>((row) => ({
        id: row.id,
        name: row.name,
        code: row.code,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));
    },

    async createLocation(input) {
      if (input.code) {
        const dup = await prisma.stockLocation.findFirst({
          where: { code: input.code },
          select: { id: true },
        });
        if (dup)
          throw new InventoryRepositoryError(
            "Location code already exists.",
            409,
            "location_code_exists",
          );
      }
      const row = await prisma.stockLocation.create({
        data: { name: input.name, code: input.code ?? null },
      });
      return {
        id: row.id,
        name: row.name,
        code: row.code,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },

    async listStock(query) {
      const where: Prisma.InventoryStockWhereInput = {};
      if (query.location) where.stock_location_id = query.location;
      if (query.item) where.inventory_item_id = query.item;
      const [rows, total] = await prisma.$transaction([
        prisma.inventoryStock.findMany({
          where,
          include: stockInclude,
          orderBy: { updatedAt: "desc" },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
        prisma.inventoryStock.count({ where }),
      ]);
      let data = rows.map((row) => mapStock(row as StockRow));
      if (query.lowStockOnly) data = data.filter((row) => row.lowStock);
      return { data, total };
    },

    async listMovements(query) {
      const where: Prisma.InventoryTransactionWhereInput = {};
      if (query.item) where.item_id = query.item;
      if (query.location) where.stock_location_id = query.location;
      if (query.type) where.movement = query.type as Prisma.EnumInventoryMovementTypeFilter;
      const [rows, total] = await prisma.$transaction([
        prisma.inventoryTransaction.findMany({
          where,
          include: {
            item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            employee: { select: { id: true, full_name: true } },
          },
          orderBy: { createdAt: "desc" },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
        prisma.inventoryTransaction.count({ where }),
      ]);
      return {
        total,
        data: rows.map<StockMovementView>((row) => ({
          id: row.id,
          itemId: row.item_id,
          itemName: row.item.name,
          movement: row.movement as StockMovementView["movement"],
          quantity: row.quantity,
          quantityBefore: row.quantity_before,
          quantityAfter: row.quantity_after,
          stockLocationId: row.stock_location_id,
          stockLocationName: row.stock_location?.name ?? null,
          employeeId: row.employee_id,
          employeeName: row.employee?.full_name ?? null,
          referenceId: row.reference_id,
          notes: row.notes,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },

    async listTransfers(page, limit) {
      const [rows, total] = await prisma.$transaction([
        prisma.inventoryTransfer.findMany({
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * limit,
          take: limit,
          include: {
            inventory_item: { select: { id: true, name: true } },
            from_location: { select: { id: true, name: true } },
            to_location: { select: { id: true, name: true } },
            moved_by: { select: { id: true, full_name: true } },
          },
        }),
        prisma.inventoryTransfer.count(),
      ]);
      return {
        total,
        data: rows.map<TransferView>((row) => ({
          id: row.id,
          businessId: row.business_id,
          inventoryItemId: row.inventory_item_id,
          inventoryItemName: row.inventory_item.name,
          fromLocationId: row.from_location_id,
          fromLocationName: row.from_location.name,
          toLocationId: row.to_location_id,
          toLocationName: row.to_location.name,
          quantity: row.quantity,
          status: row.status,
          reason: row.reason,
          movedById: row.moved_by_id,
          movedByName: row.moved_by?.full_name ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },

    async listRequests(query) {
      const where: Prisma.MaterialRequestWhereInput = {};
      if (query.status) where.status = query.status as Prisma.EnumMaterialRequestStatusFilter;
      if (query.location) where.stock_location_id = query.location;
      if (query.ticket) where.ticket_id = query.ticket;
      const [rows, total] = await prisma.$transaction([
        prisma.materialRequest.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
          include: {
            inventory_item: { select: { id: true, name: true, sku: true } },
            requester: { select: { id: true, full_name: true } },
            approver: { select: { id: true, full_name: true } },
            issuer: { select: { id: true, full_name: true } },
            ticket: { select: { id: true, business_id: true } },
            stock_location: { select: { id: true, name: true } },
            reservations: true,
          },
        }),
        prisma.materialRequest.count({ where }),
      ]);
      const data: MaterialRequestView[] = [];
      for (const row of rows) {
        const view = await loadRequestView(prisma, row.id);
        if (view) data.push(view);
      }
      return { data, total };
    },

    async getRequest(id) {
      return loadRequestView(prisma, id);
    },

    async createRequest(input: MaterialRequestInput, actor: InventoryActor, manageAll = false) {
      if (
        !actor ||
        (actor.actorType !== "EMPLOYEE" && actor.actorType !== "SYSTEM") ||
        (actor.actorType === "EMPLOYEE" && !actor.employeeId.trim())
      ) {
        throw new InventoryRepositoryError("A valid inventory actor is required.", 401, "actor_required");
      }
      return prisma.$transaction(async (tx) => {
        const employee = actor.actorType === "EMPLOYEE"
          ? await tx.employee.findFirst({
              where: {
                ...identify(actor.employeeId),
                status: "ACTIVE",
                access_state: "ACTIVE",
                deletedAt: null,
              },
              select: { id: true, team_id: true, department_id: true },
            })
          : null;
        if (actor.actorType === "EMPLOYEE" && !employee) {
          throw new InventoryRepositoryError(
            "The authenticated inventory actor is not active.",
            403,
            "actor_invalid",
          );
        }
        const item = await tx.inventoryItem.findFirst({
          where: { ...identify(input.inventoryItemId), deletedAt: null },
          select: { id: true },
        });
        if (!item)
          throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
        let locationId = input.stockLocationId ?? null;
        if (locationId) {
          const loc = await tx.stockLocation.findFirst({
            where: identifyLocation(locationId),
            select: { id: true },
          });
          if (!loc)
            throw new InventoryRepositoryError(
              "Stock location not found.",
              404,
              "location_not_found",
            );
          locationId = loc.id;
        } else {
          const home = await tx.inventoryItem.findFirst({
            where: { id: item.id },
            select: { stock_location_id: true },
          });
          locationId = home?.stock_location_id ?? null;
        }
        let ticketId = input.ticketId ?? null;
        if (input.fieldJobId && !ticketId) {
          throw new InventoryRepositoryError(
            "A field-job material request requires its parent ticket.",
            400,
            "ticket_required",
          );
        }
        if (ticketId) {
          const ticket = await tx.ticket.findFirst({
            where: { ...identify(ticketId), deletedAt: null },
            select: {
              id: true,
              assigned_employee_id: true,
              assigned_employee: { select: { id: true, team_id: true, department_id: true } },
              team_id: true,
              assignments: {
                where: { unassigned_at: null },
                select: {
                  employee_id: true,
                  department_id: true,
                  pop: { select: { engineer_id: true } },
                },
              },
            },
          });
          if (!ticket) {
            throw new InventoryRepositoryError("Ticket not found.", 404, "ticket_not_found");
          }
          ticketId = ticket.id;
          const inScope = !employee || manageAll ||
            ticket.assigned_employee_id === employee.id ||
            (employee.team_id !== null &&
              (ticket.team_id === employee.team_id ||
                ticket.assigned_employee?.team_id === employee.team_id)) ||
            (employee.department_id !== null &&
              (ticket.assigned_employee?.department_id === employee.department_id ||
                ticket.assignments.some(
                  (assignment) =>
                    assignment.employee_id === employee.id ||
                    assignment.department_id === employee.department_id ||
                    assignment.pop?.engineer_id === employee.id,
                )));
          if (!inScope) {
            throw new InventoryRepositoryError(
              "The ticket is outside the acting employee's scope.",
              403,
              "ticket_scope_forbidden",
            );
          }
        }
        let fieldJobId = input.fieldJobId ?? null;
        if (fieldJobId) {
          const job = await tx.fieldJob.findFirst({
            where: { ...identify(fieldJobId), ticket_id: ticketId, deletedAt: null },
            select: {
              id: true,
              engineer_id: true,
              technician: { select: { employee_id: true } },
            },
          });
          if (!job) {
            throw new InventoryRepositoryError(
              "The selected field job does not belong to the parent ticket.",
              404,
              "field_job_not_found",
            );
          }
          if (
            employee &&
            !manageAll &&
            job.engineer_id !== employee.id &&
            job.technician?.employee_id !== employee.id
          ) {
            throw new InventoryRepositoryError(
              "The selected field job is not assigned to the requesting technician.",
              403,
              "field_job_technician_forbidden",
            );
          }
          fieldJobId = job.id;
        }
        let requestedById: string | null = null;
        if (actor.actorType === "EMPLOYEE" && !manageAll) {
          requestedById = employee!.id;
        } else if (input.requestedById) {
          const emp = await tx.employee.findFirst({
            where: {
              ...identify(input.requestedById),
              status: "ACTIVE",
              access_state: "ACTIVE",
              deletedAt: null,
            },
            select: { id: true },
          });
          if (!emp) {
            throw new InventoryRepositoryError(
              "The selected requesting employee was not found.",
              404,
              "requester_not_found",
            );
          }
          requestedById = emp.id;
        }
        const created = await tx.materialRequest.create({
          data: {
            business_id: input.businessId || createBizId("MR"),
            inventory_item_id: item.id,
            quantity: input.quantity,
            requested_by_id: requestedById,
            ticket_id: ticketId,
            field_job_id: fieldJobId,
            stock_location_id: locationId,
            status: "REQUESTED",
          },
          select: { id: true },
        });
        const view = await loadRequestView(tx, created.id);
        if (!view)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        return view;
      });
    },

    async receiveStock(input, actorId) {
      if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
        throw new InventoryRepositoryError(
          "Receipt quantity must be a positive integer.",
          400,
          "invalid_quantity",
        );
      }
      return prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({
          where: { ...identify(input.inventoryItemId), deletedAt: null },
          select: { id: true },
        });
        if (!item)
          throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
        const loc = await tx.stockLocation.findFirst({
          where: identifyLocation(input.stockLocationId),
          select: { id: true },
        });
        if (!loc)
          throw new InventoryRepositoryError(
            "Stock location not found.",
            404,
            "location_not_found",
          );
        const row = await getStockRow(tx, item.id, loc.id, true);
        if (!row)
          throw new InventoryRepositoryError("Stock row not found.", 404, "stock_not_found");
        const before = row.on_hand;
        const after = before + input.quantity;
        await tx.inventoryStock.update({ where: { id: row.id }, data: { on_hand: after } });
        await writeMovement(tx, {
          itemId: item.id,
          locationId: loc.id,
          movement: "RECEIPT",
          quantity: input.quantity,
          before,
          after,
          employeeId: actorId,
          notes: input.notes ?? null,
        });
        await recomputeAggregate(tx, item.id);
        const movement = await tx.inventoryTransaction.findFirst({
          where: { item_id: item.id, movement: "RECEIPT", quantity_after: after },
          orderBy: { createdAt: "desc" },
          include: {
            item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            employee: { select: { id: true, full_name: true } },
          },
        });
        if (!movement)
          throw new InventoryRepositoryError("Movement not recorded.", 500, "movement_missing");
        return mapMovement(movement);
      });
    },

    async adjustStock(input, actorId) {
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
      return prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({
          where: { ...identify(input.inventoryItemId), deletedAt: null },
          select: { id: true },
        });
        if (!item)
          throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
        const loc = await tx.stockLocation.findFirst({
          where: identifyLocation(input.stockLocationId),
          select: { id: true },
        });
        if (!loc)
          throw new InventoryRepositoryError(
            "Stock location not found.",
            404,
            "location_not_found",
          );
        const row = await getStockRow(tx, item.id, loc.id, true);
        if (!row)
          throw new InventoryRepositoryError("Stock row not found.", 404, "stock_not_found");
        const before = row.on_hand;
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
        await tx.inventoryStock.update({ where: { id: row.id }, data: { on_hand: after } });
        await writeMovement(tx, {
          itemId: item.id,
          locationId: loc.id,
          movement: "ADJUSTMENT",
          quantity: Math.abs(after - before),
          before,
          after,
          employeeId: actorId,
          notes: input.reason,
        });
        await recomputeAggregate(tx, item.id);
        const movement = await tx.inventoryTransaction.findFirst({
          where: { item_id: item.id, movement: "ADJUSTMENT", quantity_after: after },
          orderBy: { createdAt: "desc" },
          include: {
            item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            employee: { select: { id: true, full_name: true } },
          },
        });
        if (!movement)
          throw new InventoryRepositoryError("Movement not recorded.", 500, "movement_missing");
        return mapMovement(movement);
      });
    },

    async transferStock(input, actorId) {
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
      return prisma.$transaction(async (tx) => {
        const item = await tx.inventoryItem.findFirst({
          where: { ...identify(input.inventoryItemId), deletedAt: null },
          select: { id: true },
        });
        if (!item)
          throw new InventoryRepositoryError("Inventory item not found.", 404, "item_not_found");
        const fromLoc = await tx.stockLocation.findFirst({
          where: identifyLocation(input.fromLocationId),
          select: { id: true },
        });
        if (!fromLoc)
          throw new InventoryRepositoryError(
            "Source stock location not found.",
            404,
            "location_not_found",
          );
        const toLoc = await tx.stockLocation.findFirst({
          where: identifyLocation(input.toLocationId),
          select: { id: true },
        });
        if (!toLoc)
          throw new InventoryRepositoryError(
            "Destination stock location not found.",
            404,
            "location_not_found",
          );
        if (fromLoc.id === toLoc.id) {
          throw new InventoryRepositoryError(
            "Source and destination locations must differ.",
            400,
            "same_location",
          );
        }
        const stockRows = new Map<string, StockRow | null>();
        for (const locationId of [fromLoc.id, toLoc.id].sort()) {
          stockRows.set(
            locationId,
            await getStockRow(tx, item.id, locationId, locationId === toLoc.id),
          );
        }
        const from = stockRows.get(fromLoc.id) ?? null;
        if (!from)
          throw new InventoryRepositoryError(
            "Source stock not found.",
            404,
            "source_stock_not_found",
          );
        assertAvailable(
          from,
          input.quantity,
          "insufficient_stock",
          "Insufficient available stock at the source location.",
        );
        const to = stockRows.get(toLoc.id) ?? null;
        if (!to)
          throw new InventoryRepositoryError(
            "Destination stock not found.",
            404,
            "dest_stock_not_found",
          );
        const transfer = await tx.inventoryTransfer.create({
          data: {
            business_id: createBizId("TRF"),
            inventory_item_id: item.id,
            from_location_id: fromLoc.id,
            to_location_id: toLoc.id,
            quantity: input.quantity,
            status: "COMPLETED",
            reason: input.reason ?? null,
            moved_by_id: actorId,
          },
        });
        await tx.inventoryStock.update({
          where: { id: from.id },
          data: { on_hand: from.on_hand - input.quantity },
        });
        await tx.inventoryStock.update({
          where: { id: to.id },
          data: { on_hand: to.on_hand + input.quantity },
        });
        await writeMovement(tx, {
          itemId: item.id,
          locationId: fromLoc.id,
          movement: "TRANSFER_OUT",
          quantity: input.quantity,
          before: from.on_hand,
          after: from.on_hand - input.quantity,
          employeeId: actorId,
          referenceId: transfer.id,
          notes: input.reason ?? null,
        });
        await writeMovement(tx, {
          itemId: item.id,
          locationId: toLoc.id,
          movement: "TRANSFER_IN",
          quantity: input.quantity,
          before: to.on_hand,
          after: to.on_hand + input.quantity,
          employeeId: actorId,
          referenceId: transfer.id,
          notes: input.reason ?? null,
        });
        await recomputeAggregate(tx, item.id);
        const view = await tx.inventoryTransfer.findFirst({
          where: { id: transfer.id },
          include: {
            inventory_item: { select: { id: true, name: true } },
            from_location: { select: { id: true, name: true } },
            to_location: { select: { id: true, name: true } },
            moved_by: { select: { id: true, full_name: true } },
          },
        });
        if (!view)
          throw new InventoryRepositoryError("Transfer not found.", 404, "transfer_not_found");
        return {
          id: view.id,
          businessId: view.business_id,
          inventoryItemId: view.inventory_item_id,
          inventoryItemName: view.inventory_item.name,
          fromLocationId: view.from_location_id,
          fromLocationName: view.from_location.name,
          toLocationId: view.to_location_id,
          toLocationName: view.to_location.name,
          quantity: view.quantity,
          status: view.status,
          reason: view.reason,
          movedById: view.moved_by_id,
          movedByName: view.moved_by?.full_name ?? null,
          createdAt: view.createdAt.toISOString(),
        };
      });
    },

    async approveRequest(id, actorId) {
      return transitionRequest(
        prisma,
        id,
        ["REQUESTED", "PENDING_APPROVAL"],
        "APPROVED",
        (tx, requestId) =>
          tx.materialRequest.update({
            where: { id: requestId },
            data: { approved_by_id: actorId },
          }),
      );
    },

    async rejectRequest(id, actorId, reason) {
      return transitionRequest(
        prisma,
        id,
        ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"],
        "REJECTED",
        async (tx, requestId) => {
          await tx.materialRequest.update({
            where: { id: requestId },
            data: { approved_by_id: actorId },
          });
          await releaseActiveReservation(tx, requestId, actorId, reason);
        },
      );
    },

    async cancelRequest(id, actorId, reason) {
      return transitionRequest(
        prisma,
        id,
        ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"],
        "CANCELLED",
        async (tx, requestId) => {
          await releaseActiveReservation(tx, requestId, actorId, reason);
        },
      );
    },

    async reserveRequest(id, actorId) {
      return prisma.$transaction(async (tx) => {
        const request = await tx.materialRequest.findFirst({
          where: identify(id),
          include: { reservations: true },
        });
        if (!request)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        if (request.status !== "APPROVED") {
          throw new InventoryRepositoryError(
            `Only APPROVED requests can be reserved (current: ${request.status}).`,
            409,
            "invalid_transition",
          );
        }
        const existing = request.reservations.find((r) => r.status === "ACTIVE");
        if (existing) {
          throw new InventoryRepositoryError(
            "This request already has an active reservation.",
            409,
            "duplicate_reservation",
          );
        }
        const claimed = await tx.materialRequest.updateMany({
          where: { id: request.id, status: "APPROVED" },
          data: { status: "RESERVED" },
        });
        if (claimed.count !== 1) {
          throw new InventoryRepositoryError(
            "The material request is no longer available for reservation.",
            409,
            "invalid_transition",
          );
        }
        const locationId = request.stock_location_id;
        if (!locationId) {
          throw new InventoryRepositoryError(
            "The request has no stock location.",
            409,
            "location_required",
          );
        }
        const row = await getStockRow(tx, request.inventory_item_id, locationId, false);
        if (!row)
          throw new InventoryRepositoryError(
            "Stock not found at the request location.",
            404,
            "stock_not_found",
          );
        assertAvailable(
          row,
          request.quantity,
          "insufficient_stock",
          "Insufficient available stock to reserve the requested quantity.",
        );
        await tx.inventoryStock.update({
          where: { id: row.id },
          data: { reserved: row.reserved + request.quantity },
        });
        const reservation = await tx.inventoryReservation.create({
          data: {
            business_id: createBizId("RSV"),
            material_request_id: request.id,
            inventory_item_id: request.inventory_item_id,
            stock_location_id: locationId,
            quantity: request.quantity,
            status: "ACTIVE",
            created_by_id: actorId,
          },
        });
        await recomputeAggregate(tx, request.inventory_item_id);
        const view = await tx.inventoryReservation.findFirst({
          where: { id: reservation.id },
          include: {
            inventory_item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            created_by: { select: { id: true, full_name: true } },
            material_request: { select: { business_id: true } },
          },
        });
        if (!view)
          throw new InventoryRepositoryError(
            "Reservation not found.",
            404,
            "reservation_not_found",
          );
        return mapReservation(view);
      });
    },

    async releaseReservation(id, actorId) {
      return prisma.$transaction(async (tx) => {
        const reservation = await tx.inventoryReservation.findFirst({ where: identify(id) });
        if (!reservation)
          throw new InventoryRepositoryError(
            "Reservation not found.",
            404,
            "reservation_not_found",
          );
        if (reservation.status !== "ACTIVE") {
          throw new InventoryRepositoryError(
            "Only ACTIVE reservations can be released.",
            409,
            "invalid_transition",
          );
        }
        await applyRelease(tx, reservation.id, actorId);
        await tx.materialRequest.updateMany({
          where: { id: reservation.material_request_id, status: "RESERVED" },
          data: { status: "APPROVED" },
        });
        const view = await tx.inventoryReservation.findFirst({
          where: { id: reservation.id },
          include: {
            inventory_item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            created_by: { select: { id: true, full_name: true } },
            material_request: { select: { business_id: true } },
          },
        });
        if (!view)
          throw new InventoryRepositoryError(
            "Reservation not found.",
            404,
            "reservation_not_found",
          );
        return mapReservation(view);
      });
    },

    async issueRequest(id, actorId, input: IssueInput) {
      return prisma.$transaction(async (tx) => {
        const request = await tx.materialRequest.findFirst({
          where: identify(id),
          include: {
            reservations: true,
            ticket: { select: { id: true, assigned_employee_id: true } },
            field_job: {
              select: {
                id: true,
                engineer_id: true,
                technician_id: true,
                technician: { select: { employee_id: true } },
              },
            },
          },
        });
        if (!request)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        if (request.status !== "RESERVED" && request.status !== "APPROVED") {
          throw new InventoryRepositoryError(
            `Only RESERVED or APPROVED requests can be issued (current: ${request.status}).`,
            409,
            "invalid_transition",
          );
        }

        if (input.toEmployeeId) {
          const recipient = await tx.employee.findFirst({
            where: { ...identify(input.toEmployeeId), deletedAt: null },
            select: { id: true, business_id: true, status: true },
          });
          if (!recipient) {
            throw new InventoryRepositoryError(
              "Recipient employee not found.",
              404,
              "recipient_not_found",
            );
          }
          if (recipient.status !== "ACTIVE") {
            throw new InventoryRepositoryError(
              "Recipient employee must be active.",
              400,
              "recipient_inactive",
            );
          }
          if (request.ticket?.assigned_employee_id) {
            const matchesTicket = request.ticket.assigned_employee_id === recipient.id;
            const matchesJob =
              request.field_job?.engineer_id === recipient.id ||
              request.field_job?.technician?.employee_id === recipient.id;
            if (!matchesTicket && !matchesJob) {
              throw new InventoryRepositoryError(
                "Recipient employee is not assigned to this ticket or field job.",
                400,
                "unrelated_recipient",
              );
            }
          } else if (request.field_job) {
            const matchesJob =
              request.field_job.engineer_id === recipient.id ||
              request.field_job.technician?.employee_id === recipient.id;
            if (
              !matchesJob &&
              (request.field_job.engineer_id || request.field_job.technician?.employee_id)
            ) {
              throw new InventoryRepositoryError(
                "Recipient employee is not assigned to this field job.",
                400,
                "unrelated_recipient",
              );
            }
          }
        }
        const active = request.reservations.find((r) => r.status === "ACTIVE");
        if (!active) {
          throw new InventoryRepositoryError(
            "An active reservation is required before issuing.",
            409,
            "reservation_required",
          );
        }
        const row = await getStockRow(
          tx,
          request.inventory_item_id,
          active.stock_location_id,
          false,
        );
        if (!row) throw new InventoryRepositoryError("Stock not found.", 404, "stock_not_found");
        if (row.on_hand < request.quantity) {
          throw new InventoryRepositoryError(
            "Insufficient on-hand stock to issue.",
            409,
            "insufficient_stock",
          );
        }
        const before = row.on_hand;
        const after = before - request.quantity;
        await tx.inventoryStock.update({
          where: { id: row.id },
          data: { on_hand: after, reserved: Math.max(0, row.reserved - request.quantity) },
        });
        await writeMovement(tx, {
          itemId: request.inventory_item_id,
          locationId: active.stock_location_id,
          movement: "ISSUE",
          quantity: request.quantity,
          before,
          after,
          employeeId: actorId,
          referenceId: request.id,
          notes: input.notes ?? null,
        });
        await tx.inventoryReservation.update({
          where: { id: active.id },
          data: { status: "ISSUED", released_by_id: actorId },
        });
        await tx.materialRequest.update({
          where: { id: request.id },
          data: { status: "ISSUED", issued_by_id: actorId },
        });
        await recomputeAggregate(tx, request.inventory_item_id);
        const view = await loadRequestView(tx, request.id);
        if (!view)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        return view;
      });
    },

    async consumeRequest(id, actorId) {
      return prisma.$transaction(async (tx) => {
        const request = await tx.materialRequest.findFirst({ where: identify(id) });
        if (!request)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        if (request.status !== "ISSUED") {
          throw new InventoryRepositoryError(
            `Only ISSUED requests can be consumed (current: ${request.status}).`,
            409,
            "invalid_transition",
          );
        }
        await writeMovement(tx, {
          itemId: request.inventory_item_id,
          locationId: request.stock_location_id,
          movement: "CONSUMPTION",
          quantity: request.quantity,
          before: null,
          after: null,
          employeeId: actorId,
          referenceId: request.id,
          notes: "Material consumed against the request.",
        });
        await tx.materialRequest.update({
          where: { id: request.id },
          data: { status: "CONSUMED" },
        });
        const view = await loadRequestView(tx, request.id);
        if (!view)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        return view;
      });
    },

    async returnRequest(id, actorId, notes) {
      return prisma.$transaction(async (tx) => {
        const request = await tx.materialRequest.findFirst({
          where: identify(id),
          include: { reservations: true },
        });
        if (!request)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        if (request.status !== "ISSUED" && request.status !== "CONSUMED") {
          throw new InventoryRepositoryError(
            `Only ISSUED or CONSUMED requests can be returned (current: ${request.status}).`,
            409,
            "invalid_transition",
          );
        }
        const locationId = request.stock_location_id;
        if (!locationId)
          throw new InventoryRepositoryError(
            "The request has no stock location.",
            409,
            "location_required",
          );
        const row = await getStockRow(tx, request.inventory_item_id, locationId, true);
        if (!row) throw new InventoryRepositoryError("Stock not found.", 404, "stock_not_found");
        const before = row.on_hand;
        const after = before + request.quantity;
        await tx.inventoryStock.update({ where: { id: row.id }, data: { on_hand: after } });
        await writeMovement(tx, {
          itemId: request.inventory_item_id,
          locationId,
          movement: "RETURN",
          quantity: request.quantity,
          before,
          after,
          employeeId: actorId,
          referenceId: request.id,
          notes: notes ?? "Material returned to stock.",
        });
        await releaseActiveReservation(tx, request.id, actorId, notes);
        await tx.materialRequest.update({
          where: { id: request.id },
          data: { status: "RETURNED" },
        });
        await recomputeAggregate(tx, request.inventory_item_id);
        const view = await loadRequestView(tx, request.id);
        if (!view)
          throw new InventoryRepositoryError(
            "Material request not found.",
            404,
            "request_not_found",
          );
        return view;
      });
    },

    async summary() {
      const [
        materials,
        stockRows,
        locations,
        agg,
        lowRows,
        openRequests,
        pendingApprovals,
        activeReservations,
        movements,
      ] = await prisma.$transaction([
        prisma.inventoryItem.count({ where: { deletedAt: null } }),
        prisma.inventoryStock.count(),
        prisma.stockLocation.count(),
        prisma.inventoryStock.aggregate({ _sum: { on_hand: true, reserved: true } }),
        prisma.inventoryStock.findMany({ where: { active: true }, include: stockInclude }),
        prisma.materialRequest.count({
          where: { status: { in: ["REQUESTED", "PENDING_APPROVAL", "APPROVED", "RESERVED"] } },
        }),
        prisma.materialRequest.count({
          where: { status: { in: ["REQUESTED", "PENDING_APPROVAL"] } },
        }),
        prisma.inventoryReservation.count({ where: { status: "ACTIVE" } }),
        prisma.inventoryTransaction.findMany({
          orderBy: { createdAt: "desc" },
          take: 10,
          include: {
            item: { select: { id: true, name: true } },
            stock_location: { select: { id: true, name: true } },
            employee: { select: { id: true, full_name: true } },
          },
        }),
      ]);
      const onHand = agg._sum.on_hand ?? 0;
      const reserved = agg._sum.reserved ?? 0;
      return {
        materials,
        stockRows,
        locations,
        totalOnHand: onHand,
        totalReserved: reserved,
        totalAvailable: Math.max(0, onHand - reserved),
        lowStockRows: lowRows.filter((row) => row.on_hand <= row.minimum_level).length,
        openRequests,
        pendingApprovals,
        activeReservations,
        recentMovements: movements.map((row) => mapMovement(row)),
      };
    },
  };

  async function loadMaterialView(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<MaterialView | null> {
    const row = await tx.inventoryItem.findFirst({
      where: { id },
      include: { stock_location: { select: { id: true, name: true } } },
    });
    if (!row) return null;
    return {
      id: row.id,
      businessId: row.business_id,
      name: row.name,
      category: row.category,
      sku: row.sku,
      unitOfMeasure: row.unit_of_measure,
      quantity: row.quantity,
      available: row.available,
      reserved: row.reserved,
      minimumLevel: row.minimum_level,
      status: row.status,
      stockLocationId: row.stock_location_id,
      stockLocationName: row.stock_location?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  function mapMovement(row: {
    id: string;
    item_id: string;
    item: { id: string; name: string };
    movement: string;
    quantity: number;
    quantity_before: number | null;
    quantity_after: number | null;
    stock_location_id: string | null;
    stock_location: { id: string; name: string } | null;
    employee_id: string | null;
    employee: { id: string; full_name: string } | null;
    reference_id: string | null;
    notes: string | null;
    createdAt: Date;
  }): StockMovementView {
    return {
      id: row.id,
      itemId: row.item_id,
      itemName: row.item.name,
      movement: row.movement as StockMovementView["movement"],
      quantity: row.quantity,
      quantityBefore: row.quantity_before,
      quantityAfter: row.quantity_after,
      stockLocationId: row.stock_location_id,
      stockLocationName: row.stock_location?.name ?? null,
      employeeId: row.employee_id,
      employeeName: row.employee?.full_name ?? null,
      referenceId: row.reference_id,
      notes: row.notes,
      createdAt: row.createdAt.toISOString(),
    };
  }

  function mapReservation(row: {
    id: string;
    business_id: string;
    material_request_id: string;
    material_request: { business_id: string };
    inventory_item_id: string;
    inventory_item: { id: string; name: string };
    stock_location_id: string;
    stock_location: { id: string; name: string };
    quantity: number;
    status: string;
    created_by_id: string | null;
    created_by: { id: string; full_name: string } | null;
    createdAt: Date;
    updatedAt: Date;
  }): ReservationView {
    return {
      id: row.id,
      businessId: row.business_id,
      materialRequestId: row.material_request_id,
      materialRequestBusinessId: row.material_request.business_id,
      inventoryItemId: row.inventory_item_id,
      inventoryItemName: row.inventory_item.name,
      stockLocationId: row.stock_location_id,
      stockLocationName: row.stock_location.name,
      quantity: row.quantity,
      status: row.status,
      createdById: row.created_by_id,
      createdByName: row.created_by?.full_name ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function applyRelease(
    tx: Prisma.TransactionClient,
    reservationId: string,
    actorId: string | null,
  ): Promise<void> {
    const reservation = await tx.inventoryReservation.findFirst({ where: { id: reservationId } });
    if (!reservation || reservation.status !== "ACTIVE") return;
    const row = await getStockRow(
      tx,
      reservation.inventory_item_id,
      reservation.stock_location_id,
      false,
    );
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
    await tx.inventoryStock.update({
      where: { id: row.id },
      data: { reserved: row.reserved - reservation.quantity },
    });
    await recomputeAggregate(tx, reservation.inventory_item_id);
    await tx.inventoryReservation.update({
      where: { id: reservationId },
      data: { status: "RELEASED", released_by_id: actorId },
    });
  }

  async function releaseActiveReservation(
    tx: Prisma.TransactionClient,
    requestId: string,
    actorId: string | null,
    _reason?: string,
  ): Promise<void> {
    const active = await tx.inventoryReservation.findFirst({
      where: { material_request_id: requestId, status: "ACTIVE" },
      select: { id: true },
    });
    if (active) await applyRelease(tx, active.id, actorId);
  }

  async function transitionRequest(
    client: PrismaClient,
    id: string,
    allowedFrom: string[],
    to: string,
    extra?: (tx: Prisma.TransactionClient, requestId: string) => Promise<unknown>,
  ): Promise<MaterialRequestView> {
    return client.$transaction(async (tx) => {
      const request = await tx.materialRequest.findFirst({ where: identify(id) });
      if (!request)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      if (!allowedFrom.includes(request.status)) {
        throw new InventoryRepositoryError(
          `Cannot move request from ${request.status} to ${to}.`,
          409,
          "invalid_transition",
        );
      }
      await tx.materialRequest.update({
        where: { id: request.id },
        data: { status: to as MaterialRequestStatus },
      });
      if (extra) await extra(tx, request.id);
      if (to === "REJECTED" || to === "CANCELLED") {
        await recomputeAggregate(tx, request.inventory_item_id);
      }
      const view = await loadRequestView(tx, request.id);
      if (!view)
        throw new InventoryRepositoryError("Material request not found.", 404, "request_not_found");
      return view;
    });
  }
}
