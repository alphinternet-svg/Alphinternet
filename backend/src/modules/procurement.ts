import { AuditAction, InventoryMovementType } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { asyncHandler } from "../http/async-handler.js";

const router = Router();
const supplierSchema = z.object({
  name: z.string().trim().min(2).max(180),
  code: z.string().trim().min(2).max(64).optional(),
  contactName: z.string().trim().max(160).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: z.string().trim().max(50).optional(),
  paymentTerms: z.string().trim().max(160).optional(),
  leadTimeDays: z.number().int().min(0).max(3650).optional(),
  notes: z.string().trim().max(5000).optional(),
}).strict();
const orderSchema = z.object({
  supplierId: z.string().trim().min(1).max(100),
  expectedAt: z.coerce.date().optional(),
  notes: z.string().trim().max(5000).optional(),
  currency: z.string().trim().length(3).default("BDT"),
  lines: z.array(z.object({
    inventoryItemId: z.string().trim().min(1).max(100),
    quantity: z.number().int().min(1).max(1_000_000),
    unitCost: z.number().finite().min(0).max(1_000_000_000),
  }).strict()).min(1).max(100),
}).strict().refine((value) => new Set(value.lines.map((line) => line.inventoryItemId)).size === value.lines.length, {
  message: "Each purchase order can contain an inventory item only once.",
  path: ["lines"],
});
const receiveSchema = z.object({
  lines: z.array(z.object({
    lineId: z.string().trim().min(1).max(100),
    quantity: z.number().int().min(1).max(1_000_000),
  }).strict()).min(1).max(100),
}).strict();

router.use((_request, response, next) => {
  if (env.INVENTORY_DATA_SOURCE !== "database") {
    response.status(503).json({ error: "database_required", message: "Procurement requires database-backed inventory." });
    return;
  }
  next();
});

router.get("/suppliers", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT "id", "business_id" AS "businessId", "code", "name", "contact_name" AS "contactName",
      "email", "phone", "payment_terms" AS "paymentTerms", "lead_time_days" AS "leadTimeDays",
      "status", "notes", "created_at" AS "createdAt", "updated_at" AS "updatedAt"
    FROM "Supplier" ORDER BY "status" ASC, "name" ASC
  `;
  response.json({ data, total: data.length });
}));

router.post("/suppliers", asyncHandler(async (request: Request, response: Response) => {
  const parsed = supplierSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_supplier", issues: parsed.error.issues });
    return;
  }
  const id = randomUUID();
  const businessId = `SUP-${randomUUID().slice(0, 8).toUpperCase()}`;
  const code = parsed.data.code ?? businessId;
  const now = new Date();
  const data = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    INSERT INTO "Supplier" (
      "id", "business_id", "code", "name", "contact_name", "email", "phone", "payment_terms",
      "lead_time_days", "status", "notes", "created_at", "updated_at"
    ) VALUES (
      ${id}, ${businessId}, ${code}, ${parsed.data.name}, ${parsed.data.contactName ?? null},
      ${parsed.data.email?.toLowerCase() ?? null}, ${parsed.data.phone ?? null}, ${parsed.data.paymentTerms ?? null},
      ${parsed.data.leadTimeDays ?? null}, 'ACTIVE', ${parsed.data.notes ?? null}, ${now}, ${now}
    ) RETURNING "id", "business_id" AS "businessId", "code", "name", "contact_name" AS "contactName",
      "email", "phone", "payment_terms" AS "paymentTerms", "lead_time_days" AS "leadTimeDays", "status", "notes"
  `;
  response.status(201).json({ data: data[0], message: "Supplier created." });
}));

router.get("/purchase-orders", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT po."id", po."business_id" AS "businessId", po."order_number" AS "orderNumber",
      po."supplier_id" AS "supplierId", s."name" AS "supplierName", po."status", po."currency",
      po."total_amount"::text AS "totalAmount", po."expected_at" AS "expectedAt",
      po."received_at" AS "receivedAt", po."notes", po."created_at" AS "createdAt",
      COALESCE(json_agg(json_build_object(
        'id', line."id", 'inventoryItemId', item."id", 'itemName', item."name", 'sku', item."sku",
        'quantity', line."quantity", 'receivedQuantity', line."received_quantity", 'unitCost', line."unit_cost"::text
      )) FILTER (WHERE line."id" IS NOT NULL), '[]'::json) AS "lines"
    FROM "PurchaseOrder" po
    JOIN "Supplier" s ON s."id" = po."supplier_id"
    LEFT JOIN "PurchaseOrderLine" line ON line."purchase_order_id" = po."id"
    LEFT JOIN "InventoryItem" item ON item."id" = line."inventory_item_id"
    GROUP BY po."id", s."name"
    ORDER BY po."created_at" DESC
  `;
  response.json({ data, total: data.length });
}));

router.post("/purchase-orders", asyncHandler(async (request: Request, response: Response) => {
  const parsed = orderSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_purchase_order", issues: parsed.error.issues });
    return;
  }
  const supplier = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Supplier" WHERE ("id" = ${parsed.data.supplierId} OR "business_id" = ${parsed.data.supplierId}) AND "status" = 'ACTIVE' LIMIT 1
  `;
  if (!supplier[0]) {
    response.status(404).json({ error: "supplier_not_found", message: "Choose an active supplier." });
    return;
  }
  const resolvedLines: Array<{ itemId: string; quantity: number; unitCost: number }> = [];
  for (const line of parsed.data.lines) {
    const item = await prisma.inventoryItem.findFirst({
      where: { OR: [{ id: line.inventoryItemId }, { business_id: line.inventoryItemId }], deletedAt: null },
      select: { id: true },
    });
    if (!item) {
      response.status(404).json({ error: "inventory_item_not_found", inventoryItemId: line.inventoryItemId });
      return;
    }
    resolvedLines.push({ itemId: item.id, quantity: line.quantity, unitCost: line.unitCost });
  }
  const id = randomUUID();
  const businessId = `PO-${randomUUID().slice(0, 8).toUpperCase()}`;
  const orderNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const now = new Date();
  const total = resolvedLines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
  await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`
      INSERT INTO "PurchaseOrder" ("id", "business_id", "order_number", "supplier_id", "status", "currency", "total_amount", "expected_at", "created_by_id", "notes", "created_at", "updated_at")
      VALUES (${id}, ${businessId}, ${orderNumber}, ${supplier[0]!.id}, 'DRAFT', ${parsed.data.currency.toUpperCase()}, ${total.toFixed(2)}::decimal, ${parsed.data.expectedAt ?? null}, ${request.auth?.employeeId ?? null}, ${parsed.data.notes ?? null}, ${now}, ${now})
    `;
    for (const line of resolvedLines) {
      await transaction.$executeRaw`
        INSERT INTO "PurchaseOrderLine" ("id", "purchase_order_id", "inventory_item_id", "quantity", "received_quantity", "unit_cost", "created_at", "updated_at")
        VALUES (${randomUUID()}, ${id}, ${line.itemId}, ${line.quantity}, 0, ${line.unitCost.toFixed(2)}::decimal, ${now}, ${now})
      `;
    }
    await transaction.auditLog.create({
      data: { actor_id: request.auth?.employeeId, action: AuditAction.CREATE, module: "inventory", entity_type: "PURCHASE_ORDER", entity_id: id, reason: `Created ${orderNumber}.` },
    });
  });
  response.status(201).json({ data: { id, businessId, orderNumber, status: "DRAFT", totalAmount: total.toFixed(2) }, message: "Purchase order created as a draft." });
}));

router.post("/purchase-orders/:id/submit", asyncHandler(async (request: Request, response: Response) => {
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const rows = await prisma.$queryRaw<Array<{ id: string; status: string; order_number: string }>>`
    UPDATE "PurchaseOrder" SET "status" = 'SUBMITTED', "updated_at" = ${new Date()}
    WHERE ("id" = ${id} OR "business_id" = ${id}) AND "status" = 'DRAFT'
    RETURNING "id", "status", "order_number"
  `;
  if (!rows[0]) {
    response.status(409).json({ error: "purchase_order_not_draft", message: "Only a draft purchase order can be submitted." });
    return;
  }
  response.json({ data: rows[0], message: "Purchase order submitted for approval." });
}));

router.post("/purchase-orders/:id/approve", asyncHandler(async (request: Request, response: Response) => {
  if (!request.auth?.permissions.includes("inventory.manage")) {
    response.status(403).json({ error: "forbidden", message: "inventory.manage permission is required to approve purchases." });
    return;
  }
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const rows = await prisma.$queryRaw<Array<{ id: string; status: string; order_number: string }>>`
    UPDATE "PurchaseOrder" SET "status" = 'APPROVED', "approved_by_id" = ${request.auth.employeeId}, "updated_at" = ${new Date()}
    WHERE ("id" = ${id} OR "business_id" = ${id}) AND "status" = 'SUBMITTED'
    RETURNING "id", "status", "order_number"
  `;
  if (!rows[0]) {
    response.status(409).json({ error: "purchase_order_not_submitted", message: "Only submitted orders can be approved." });
    return;
  }
  await prisma.auditLog.create({ data: { actor_id: request.auth.employeeId, action: AuditAction.UPDATE, module: "inventory", entity_type: "PURCHASE_ORDER_APPROVED", entity_id: rows[0].id, reason: `Approved ${rows[0].order_number}.` } });
  response.json({ data: rows[0], message: "Purchase order approved." });
}));

router.post("/purchase-orders/:id/receive", asyncHandler(async (request: Request, response: Response) => {
  if (!request.auth?.permissions.includes("inventory.manage")) {
    response.status(403).json({ error: "forbidden", message: "inventory.manage permission is required to receive purchases." });
    return;
  }
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const parsed = receiveSchema.safeParse(request.body);
  if (!id || !parsed.success || new Set(parsed.data?.lines.map((line) => line.lineId)).size !== parsed.data?.lines.length) {
    response.status(400).json({ error: "invalid_purchase_receipt", issues: parsed.success ? undefined : parsed.error.issues });
    return;
  }
  const result = await prisma.$transaction(async (transaction) => {
    const orders = await transaction.$queryRaw<Array<{ id: string; status: string; order_number: string }>>`
      SELECT "id", "status", "order_number" FROM "PurchaseOrder"
      WHERE "id" = ${id} OR "business_id" = ${id} OR "order_number" = ${id}
      FOR UPDATE
    `;
    const order = orders[0];
    if (!order || !["APPROVED", "PARTIALLY_RECEIVED"].includes(order.status)) {
      throw Object.assign(new Error("Only approved purchase orders can be received."), { statusCode: 409, code: "purchase_order_not_approved" });
    }
    for (const receipt of parsed.data.lines) {
      const lineRows = await transaction.$queryRaw<Array<{ id: string; inventory_item_id: string; quantity: number; received_quantity: number }>>`
        SELECT "id", "inventory_item_id", "quantity", "received_quantity" FROM "PurchaseOrderLine"
        WHERE "id" = ${receipt.lineId} AND "purchase_order_id" = ${order.id}
        FOR UPDATE
      `;
      const line = lineRows[0];
      if (!line || receipt.quantity > line.quantity - line.received_quantity) {
        throw Object.assign(new Error("Receipt quantity exceeds the unreceived order quantity."), { statusCode: 409, code: "purchase_receipt_quantity_invalid" });
      }
      const item = await transaction.inventoryItem.findUnique({
        where: { id: line.inventory_item_id },
        select: {
          id: true,
          minimum_level: true,
          stock_location_id: true,
          stock_rows: { orderBy: { updatedAt: "desc" }, take: 1, select: { stock_location_id: true } },
        },
      });
      const stockLocationId = item?.stock_location_id ?? item?.stock_rows[0]?.stock_location_id;
      if (!item || !stockLocationId) {
        throw Object.assign(new Error("Assign a stock location to every ordered item before receiving."), { statusCode: 409, code: "purchase_item_location_required" });
      }
      await transaction.$queryRaw`SELECT "id" FROM "InventoryItem" WHERE "id" = ${item.id} FOR UPDATE`;
      const stock = await transaction.inventoryStock.findUnique({
        where: { inventory_item_id_stock_location_id: { inventory_item_id: item.id, stock_location_id: stockLocationId } },
        select: { id: true, on_hand: true, reserved: true, minimum_level: true },
      });
      const before = stock?.on_hand ?? 0;
      const now = new Date();
      await transaction.inventoryStock.upsert({
        where: { inventory_item_id_stock_location_id: { inventory_item_id: item.id, stock_location_id: stockLocationId } },
        create: { business_id: `STK-${randomUUID()}`, inventory_item_id: item.id, stock_location_id: stockLocationId, on_hand: receipt.quantity, reserved: 0, minimum_level: item.minimum_level, active: true },
        update: { on_hand: { increment: receipt.quantity }, active: true },
      });
      const stocks = await transaction.inventoryStock.findMany({ where: { inventory_item_id: item.id }, select: { on_hand: true, reserved: true, minimum_level: true } });
      const onHand = stocks.reduce((sum, row) => sum + row.on_hand, 0);
      const reserved = stocks.reduce((sum, row) => sum + row.reserved, 0);
      const minimum = stocks.reduce((max, row) => Math.max(max, row.minimum_level), 0);
      const inventoryStatus = onHand <= 0 ? "OUT_OF_STOCK" : onHand <= minimum ? "LOW_STOCK" : "IN_STOCK";
      await transaction.inventoryItem.update({ where: { id: item.id }, data: { quantity: onHand, available: Math.max(0, onHand - reserved), reserved, minimum_level: minimum, status: inventoryStatus } });
      await transaction.inventoryTransaction.create({
        data: { item_id: item.id, movement: InventoryMovementType.RECEIPT, quantity: receipt.quantity, quantity_before: before, quantity_after: before + receipt.quantity, stock_location_id: stockLocationId, employee_id: request.auth?.employeeId, reference_id: order.id, notes: `Purchase receipt ${order.order_number}` },
      });
      await transaction.$executeRaw`
        UPDATE "PurchaseOrderLine" SET "received_quantity" = "received_quantity" + ${receipt.quantity}, "updated_at" = ${now}
        WHERE "id" = ${line.id}
      `;
    }
    const lines = await transaction.$queryRaw<Array<{ quantity: number; received_quantity: number }>>`
      SELECT "quantity", "received_quantity" FROM "PurchaseOrderLine" WHERE "purchase_order_id" = ${order.id}
    `;
    const allReceived = lines.length > 0 && lines.every((line) => line.received_quantity === line.quantity);
    const someReceived = lines.some((line) => line.received_quantity > 0);
    const status = allReceived ? "RECEIVED" : someReceived ? "PARTIALLY_RECEIVED" : "APPROVED";
    const now = new Date();
    await transaction.$executeRaw`
      UPDATE "PurchaseOrder" SET "status" = ${status}, "received_at" = ${allReceived ? now : null}, "updated_at" = ${now}
      WHERE "id" = ${order.id}
    `;
    await transaction.auditLog.create({ data: { actor_id: request.auth?.employeeId, action: AuditAction.UPDATE, module: "inventory", entity_type: "PURCHASE_ORDER_RECEIPT", entity_id: order.id, reason: `Received goods for ${order.order_number}.` } });
    return { id: order.id, orderNumber: order.order_number, status };
  }).catch((error: unknown) => {
    const statusCode = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 500;
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : "purchase_receipt_failed";
    response.status(statusCode).json({ error: code, message: error instanceof Error ? error.message : "Unable to receive purchase order." });
    return null;
  });
  if (result) response.json({ data: result, message: "Received quantities were added to inventory." });
}));

export const procurementRouter = router;
