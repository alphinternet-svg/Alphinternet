import { randomUUID } from "node:crypto";
import {
  AuditAction,
  AssetCustodyStatus,
  Prisma,
  TechnicianMaterialTransactionType,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";

export class TechnicianAssetsError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "TechnicianAssetsError";
  }
}

async function auditTechnicianMaterial(
  transaction: Prisma.TransactionClient,
  ledger: { id: string; transaction_type: TechnicianMaterialTransactionType; quantity: Prisma.Decimal },
  recordedById: string,
): Promise<void> {
  await transaction.auditLog.create({
    data: {
      actor_id: recordedById,
      action: AuditAction.CREATE,
      module: "technicians",
      entity_type: "TECHNICIAN_MATERIAL_LEDGER",
      entity_id: ledger.id,
      new_value: {
        transactionType: ledger.transaction_type,
        quantity: ledger.quantity.toString(),
      },
    },
  });
}

function assertPositive(value: Prisma.Decimal): void {
  if (!value.isPositive()) {
    throw new TechnicianAssetsError("Quantity must be greater than zero.", 400, "invalid_quantity");
  }
}

async function lockTechnician(
  transaction: Prisma.TransactionClient,
  technicianId: string,
): Promise<void> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Technician" WHERE id = ${technicianId} FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new TechnicianAssetsError("Technician was not found.", 404, "technician_not_found");
  }
}

async function findTechnicianMaterial(
  transaction: Prisma.TransactionClient,
  inventoryItemId: string,
): Promise<{
  id: string;
  business_id: string;
  name: string;
  sku: string | null;
  unit_of_measure: string | null;
  deletedAt: Date | null;
}> {
  const item = await transaction.inventoryItem.findUnique({
    where: { id: inventoryItemId },
    select: {
      id: true,
      business_id: true,
      name: true,
      sku: true,
      unit_of_measure: true,
      deletedAt: true,
    },
  });
  if (!item || item.deletedAt) {
    throw new TechnicianAssetsError("Inventory item was not found.", 404, "item_not_found");
  }
  return item;
}

async function recomputeInventoryAggregate(
  transaction: Prisma.TransactionClient,
  itemId: string,
): Promise<void> {
  const rows = await transaction.inventoryStock.findMany({
    where: { inventory_item_id: itemId },
    select: { on_hand: true, reserved: true, minimum_level: true },
  });
  const quantity = rows.reduce((sum, row) => sum + row.on_hand, 0);
  const reserved = rows.reduce((sum, row) => sum + row.reserved, 0);
  const minimumLevel = rows.reduce((max, row) => Math.max(max, row.minimum_level), 0);
  await transaction.inventoryItem.update({
    where: { id: itemId },
    data: {
      quantity,
      reserved,
      available: Math.max(0, quantity - reserved),
      minimum_level: minimumLevel,
      status: quantity <= 0 ? "OUT_OF_STOCK" : quantity <= minimumLevel ? "LOW_STOCK" : "IN_STOCK",
    },
  });
}

async function existingIdempotentLedger(
  transaction: Prisma.TransactionClient,
  idempotencyKey: string,
  expected: {
    technicianId: string;
    transactionType: TechnicianMaterialTransactionType;
    itemCode?: string;
    inventoryItemId?: string;
    stockLocationId?: string;
    ticketId?: string;
    quantity?: Prisma.Decimal;
    serialNumber?: string;
  },
) {
  const existing = await transaction.technicianMaterialLedger.findUnique({
    where: { idempotency_key: idempotencyKey },
  });
  if (!existing) return null;
  if (
    existing.technician_id !== expected.technicianId ||
    existing.transaction_type !== expected.transactionType ||
    (expected.itemCode !== undefined && existing.item_code !== expected.itemCode) ||
    (expected.inventoryItemId !== undefined &&
      existing.inventory_item_id !== expected.inventoryItemId) ||
    (expected.stockLocationId !== undefined &&
      existing.stock_location_id !== expected.stockLocationId) ||
    (expected.ticketId !== undefined && existing.ticket_id !== expected.ticketId) ||
    (expected.quantity !== undefined && !existing.quantity.equals(expected.quantity)) ||
    (expected.serialNumber !== undefined &&
      existing.serial_number !== expected.serialNumber)
  ) {
    throw new TechnicianAssetsError(
      "The idempotency key was already used for a different material transaction.",
      409,
      "idempotency_key_conflict",
    );
  }
  return existing;
}

async function assertTicketAssigned(
  transaction: Prisma.TransactionClient,
  input: { ticketId: string; technicianId: string; employeeId: string },
): Promise<void> {
  const ticket = await transaction.ticket.findFirst({
    where: {
      id: input.ticketId,
      status: { notIn: ["RESOLVED", "CUSTOMER_CONFIRMATION", "CLOSED", "CANCELLED"] },
      OR: [
        { assigned_employee_id: input.employeeId },
        { assignments: { some: { employee_id: input.employeeId, unassigned_at: null } } },
        { field_jobs: { some: { technician_id: input.technicianId } } },
      ],
    },
    select: { id: true },
  });
  if (!ticket) {
    throw new TechnicianAssetsError(
      "Material usage can only be recorded on a ticket assigned to this technician.",
      403,
      "ticket_not_assigned",
    );
  }
}

async function lockTicket(
  transaction: Prisma.TransactionClient,
  ticketId: string,
): Promise<void> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Ticket" WHERE id = ${ticketId} FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new TechnicianAssetsError("Ticket was not found.", 404, "ticket_not_found");
  }
}

async function currentBalance(
  transaction: Prisma.TransactionClient,
  technicianId: string,
  itemCode: string,
  unit: string,
): Promise<Prisma.Decimal> {
  const entries = await transaction.technicianMaterialLedger.findMany({
    where: { technician_id: technicianId, item_code: itemCode, unit },
    select: { quantity: true, transaction_type: true },
  });
  return entries.reduce((balance, entry) => {
    if (entry.transaction_type === TechnicianMaterialTransactionType.ISSUED_FROM_STORE) {
      return balance.plus(entry.quantity);
    }
    return balance.minus(entry.quantity);
  }, new Prisma.Decimal(0));
}

async function assertSerialInCustody(
  transaction: Prisma.TransactionClient,
  input: { technicianId: string; serialNumber: string; itemCode: string },
): Promise<void> {
  const entries = await transaction.technicianMaterialLedger.findMany({
    where: {
      technician_id: input.technicianId,
      item_code: input.itemCode,
      serial_number: input.serialNumber,
    },
    select: { transaction_type: true, quantity: true },
  });
  const balance = entries.reduce((sum, entry) => {
    return entry.transaction_type === TechnicianMaterialTransactionType.ISSUED_FROM_STORE
      ? sum.plus(entry.quantity)
      : sum.minus(entry.quantity);
  }, new Prisma.Decimal(0));
  if (!balance.isPositive()) {
    throw new TechnicianAssetsError(
      "The specified serial number is not currently in the technician's custody.",
      409,
      "serial_not_in_custody",
    );
  }
}

export async function issueTechnicianMaterial(input: {
  technicianId: string;
  inventoryItemId: string;
  stockLocationId: string;
  quantity: number;
  serialNumber?: string;
  recordedById: string;
  idempotencyKey: string;
}): Promise<Prisma.TechnicianMaterialLedgerGetPayload<object>> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
    throw new TechnicianAssetsError(
      "Store issues must be a positive whole number of inventory units.",
      400,
      "invalid_quantity",
    );
  }
  return prisma.$transaction(
    async (transaction) => {
      const item = await findTechnicianMaterial(transaction, input.inventoryItemId);
      const itemCode = item.sku ?? item.business_id;
      const quantity = new Prisma.Decimal(input.quantity);
      await lockTechnician(transaction, input.technicianId);
      const existing = await existingIdempotentLedger(transaction, input.idempotencyKey, {
        technicianId: input.technicianId,
        transactionType: TechnicianMaterialTransactionType.ISSUED_FROM_STORE,
        itemCode,
        inventoryItemId: item.id,
        stockLocationId: input.stockLocationId,
        quantity,
        serialNumber: input.serialNumber,
      });
      if (existing) return existing;
      const stock = await transaction.inventoryStock.findUnique({
        where: {
          inventory_item_id_stock_location_id: {
            inventory_item_id: item.id,
            stock_location_id: input.stockLocationId,
          },
        },
      });
      if (!stock?.active) {
        throw new TechnicianAssetsError("Stock is not available at this location.", 404, "stock_not_found");
      }
      const claimed = await transaction.inventoryStock.updateMany({
        where: {
          id: stock.id,
          active: true,
          reserved: stock.reserved,
          on_hand: { gte: input.quantity + stock.reserved },
        },
        data: { on_hand: { decrement: input.quantity } },
      });
      if (claimed.count !== 1) {
        throw new TechnicianAssetsError("Insufficient unreserved stock.", 409, "insufficient_stock");
      }
      const ledger = await transaction.technicianMaterialLedger.create({
        data: {
          technician_id: input.technicianId,
          inventory_item_id: item.id,
          stock_location_id: input.stockLocationId,
          item_code: itemCode,
          item_name: item.name,
          unit: item.unit_of_measure ?? "unit",
          quantity,
          serial_number: input.serialNumber,
          transaction_type: TechnicianMaterialTransactionType.ISSUED_FROM_STORE,
          custody_status: AssetCustodyStatus.ISSUED,
          recorded_by_id: input.recordedById,
          idempotency_key: input.idempotencyKey,
        },
      });
      await auditTechnicianMaterial(transaction, ledger, input.recordedById);
      await transaction.inventoryTransaction.create({
        data: {
          item_id: item.id,
          movement: "ISSUE",
          quantity: input.quantity,
          quantity_before: stock.on_hand,
          quantity_after: stock.on_hand - input.quantity,
          stock_location_id: input.stockLocationId,
          employee_id: input.recordedById,
          reference_id: ledger.id,
          notes: `Issued to technician ${input.technicianId}`,
        },
      });
      await recomputeInventoryAggregate(transaction, item.id);
      return ledger;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function consumeTechnicianMaterial(input: {
  technicianId: string;
  employeeId: string;
  ticketId: string;
  inventoryItemId: string;
  quantity: string | number;
  serialNumber?: string;
  recordedById: string;
  idempotencyKey: string;
}): Promise<Prisma.TechnicianMaterialLedgerGetPayload<object>> {
  const quantity = new Prisma.Decimal(input.quantity);
  assertPositive(quantity);
  return prisma.$transaction(
    async (transaction) => {
      const item = await findTechnicianMaterial(transaction, input.inventoryItemId);
      const itemCode = item.sku ?? item.business_id;
      await lockTechnician(transaction, input.technicianId);
      await lockTicket(transaction, input.ticketId);
      const existing = await existingIdempotentLedger(transaction, input.idempotencyKey, {
        technicianId: input.technicianId,
        transactionType: TechnicianMaterialTransactionType.CONSUMED_ON_TICKET,
        itemCode,
        inventoryItemId: item.id,
        ticketId: input.ticketId,
        quantity,
        serialNumber: input.serialNumber,
      });
      if (existing) return existing;
      await assertTicketAssigned(transaction, {
        technicianId: input.technicianId,
        employeeId: input.employeeId,
        ticketId: input.ticketId,
      });
      const balance = await currentBalance(
        transaction,
        input.technicianId,
        itemCode,
        item.unit_of_measure ?? "unit",
      );
      if (balance.lessThan(quantity)) {
        throw new TechnicianAssetsError("Technician has insufficient material stock.", 409, "insufficient_technician_stock");
      }
      if (input.serialNumber) {
        await assertSerialInCustody(transaction, {
          technicianId: input.technicianId,
          serialNumber: input.serialNumber,
          itemCode,
        });
      }
      const ledger = await transaction.technicianMaterialLedger.create({
        data: {
          technician_id: input.technicianId,
          ticket_id: input.ticketId,
          inventory_item_id: item.id,
          item_code: itemCode,
          item_name: item.name,
          unit: item.unit_of_measure ?? "unit",
          quantity,
          serial_number: input.serialNumber,
          transaction_type: TechnicianMaterialTransactionType.CONSUMED_ON_TICKET,
          custody_status: AssetCustodyStatus.CONSUMED,
          recorded_by_id: input.recordedById,
          idempotency_key: input.idempotencyKey,
        },
      });
      await auditTechnicianMaterial(transaction, ledger, input.recordedById);
      return ledger;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function recordNoMaterialsUsed(input: {
  technicianId: string;
  employeeId: string;
  ticketId: string;
  recordedById: string;
  idempotencyKey: string;
}): Promise<{ noMaterialsUsed: true; alreadyRecorded: boolean }> {
  return prisma.$transaction(async (transaction) => {
    await lockTechnician(transaction, input.technicianId);
    await lockTicket(transaction, input.ticketId);
    const existing = await existingIdempotentLedger(transaction, input.idempotencyKey, {
      technicianId: input.technicianId,
      transactionType: TechnicianMaterialTransactionType.CONSUMED_ON_TICKET,
      itemCode: "NO_MATERIALS_USED",
      ticketId: input.ticketId,
      quantity: new Prisma.Decimal(0),
    });
    if (existing) {
      return { noMaterialsUsed: true, alreadyRecorded: true };
    }
    await assertTicketAssigned(transaction, {
      technicianId: input.technicianId,
      employeeId: input.employeeId,
      ticketId: input.ticketId,
    });
    const ledger = await transaction.technicianMaterialLedger.create({
      data: {
        technician_id: input.technicianId,
        ticket_id: input.ticketId,
        item_code: "NO_MATERIALS_USED",
        item_name: "NO_MATERIALS_USED",
        unit: "NONE",
        quantity: new Prisma.Decimal(0),
        transaction_type: TechnicianMaterialTransactionType.CONSUMED_ON_TICKET,
        custody_status: AssetCustodyStatus.CONSUMED,
        recorded_by_id: input.recordedById,
        idempotency_key: input.idempotencyKey,
      },
    });
    await auditTechnicianMaterial(transaction, ledger, input.recordedById);
    return { noMaterialsUsed: true, alreadyRecorded: false };
  });
}

export async function returnOrDamageTechnicianMaterial(input: {
  technicianId: string;
  inventoryItemId: string;
  quantity: number;
  serialNumber?: string;
  stockLocationId?: string;
  transactionType: "RETURNED_TO_STORE" | "DAMAGED";
  recordedById: string;
  idempotencyKey: string;
}): Promise<Prisma.TechnicianMaterialLedgerGetPayload<object>> {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
    throw new TechnicianAssetsError("Quantity must be a positive whole number.", 400, "invalid_quantity");
  }
  return prisma.$transaction(async (transaction) => {
    const item = await findTechnicianMaterial(transaction, input.inventoryItemId);
    const itemCode = item.sku ?? item.business_id;
    const quantity = new Prisma.Decimal(input.quantity);
    await lockTechnician(transaction, input.technicianId);
    const existing = await existingIdempotentLedger(transaction, input.idempotencyKey, {
      technicianId: input.technicianId,
      transactionType: input.transactionType,
      itemCode,
      inventoryItemId: item.id,
      stockLocationId: input.stockLocationId,
      quantity,
      serialNumber: input.serialNumber,
    });
    if (existing) return existing;
    const balance = await currentBalance(
      transaction,
      input.technicianId,
      itemCode,
      item.unit_of_measure ?? "unit",
    );
    if (balance.lessThan(quantity)) {
      throw new TechnicianAssetsError("Technician has insufficient material stock.", 409, "insufficient_technician_stock");
    }
    if (input.serialNumber) {
      await assertSerialInCustody(transaction, {
        technicianId: input.technicianId,
        serialNumber: input.serialNumber,
        itemCode,
      });
    }
    let stockLocationId: string | undefined;
    if (input.transactionType === TechnicianMaterialTransactionType.RETURNED_TO_STORE) {
      const issuedItem = await transaction.technicianMaterialLedger.findFirst({
        where: {
          technician_id: input.technicianId,
          item_code: itemCode,
          transaction_type: TechnicianMaterialTransactionType.ISSUED_FROM_STORE,
          ...(input.serialNumber ? { serial_number: input.serialNumber } : {}),
        },
        orderBy: { created_at: "desc" },
        select: { stock_location_id: true },
      });
      stockLocationId = input.stockLocationId ?? issuedItem?.stock_location_id ?? undefined;
      if (!stockLocationId) {
        throw new TechnicianAssetsError("A return stock location is required.", 400, "stock_location_required");
      }
      const stock = await transaction.inventoryStock.upsert({
        where: {
          inventory_item_id_stock_location_id: {
            inventory_item_id: item.id,
            stock_location_id: stockLocationId,
          },
        },
        create: {
          business_id: `STK-${randomUUID()}`,
          inventory_item_id: item.id,
          stock_location_id: stockLocationId,
          on_hand: input.quantity,
        },
        update: { on_hand: { increment: input.quantity } },
      });
      const ledger = await transaction.technicianMaterialLedger.create({
        data: {
          technician_id: input.technicianId,
          inventory_item_id: item.id,
          stock_location_id: stockLocationId,
          item_code: itemCode,
          item_name: item.name,
          unit: item.unit_of_measure ?? "unit",
          quantity,
          serial_number: input.serialNumber,
          transaction_type: input.transactionType,
          custody_status: AssetCustodyStatus.RETURNED,
          recorded_by_id: input.recordedById,
          idempotency_key: input.idempotencyKey,
        },
      });
      await auditTechnicianMaterial(transaction, ledger, input.recordedById);
      await transaction.inventoryTransaction.create({
        data: {
          item_id: item.id,
          movement: "RETURN",
          quantity: input.quantity,
          quantity_before: stock.on_hand - input.quantity,
          quantity_after: stock.on_hand,
          stock_location_id: stockLocationId,
          employee_id: input.recordedById,
          reference_id: ledger.id,
          notes: `Returned by technician ${input.technicianId}`,
        },
      });
      await recomputeInventoryAggregate(transaction, item.id);
      return ledger;
    }
    const ledger = await transaction.technicianMaterialLedger.create({
      data: {
        technician_id: input.technicianId,
        inventory_item_id: item.id,
        item_code: itemCode,
        item_name: item.name,
        unit: item.unit_of_measure ?? "unit",
        quantity,
        serial_number: input.serialNumber,
        transaction_type: input.transactionType,
        custody_status: AssetCustodyStatus.DAMAGED,
        recorded_by_id: input.recordedById,
        idempotency_key: input.idempotencyKey,
      },
    });
    await auditTechnicianMaterial(transaction, ledger, input.recordedById);
    return ledger;
  });
}

export async function technicianMaterialSummary(technicianId: string): Promise<Array<{
  item_code: string;
  item_name: string;
  unit: string;
  on_hand: string;
}>> {
  const entries = await prisma.technicianMaterialLedger.findMany({
    where: { technician_id: technicianId },
    select: { item_code: true, item_name: true, unit: true, quantity: true, transaction_type: true },
    orderBy: [{ item_name: "asc" }, { created_at: "desc" }],
  });
  const balances = new Map<string, { item_code: string; item_name: string; unit: string; quantity: Prisma.Decimal }>();
  for (const entry of entries) {
    const key = `${entry.item_code}\u0000${entry.unit}`;
    const balance = balances.get(key) ?? {
      item_code: entry.item_code,
      item_name: entry.item_name,
      unit: entry.unit,
      quantity: new Prisma.Decimal(0),
    };
    balance.quantity =
      entry.transaction_type === TechnicianMaterialTransactionType.ISSUED_FROM_STORE
        ? balance.quantity.plus(entry.quantity)
        : balance.quantity.minus(entry.quantity);
    balances.set(key, balance);
  }
  return [...balances.values()]
    .filter(({ quantity }) => quantity.isPositive())
    .map(({ item_code, item_name, unit, quantity }) => ({
      item_code,
      item_name,
      unit,
      on_hand: quantity.toFixed(3),
    }));
}
