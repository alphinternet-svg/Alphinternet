import "dotenv/config";

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { env } from "../src/config/env.js";
import { app } from "../src/app.js";
import { InventoryService } from "../src/modules/inventory.service.js";
import { createMockInventoryRepository } from "../src/modules/inventory.mock-repository.js";
import { createPrismaInventoryRepository } from "../src/modules/inventory.prisma-repository.js";
import { InventoryRepositoryError, InventoryServiceError } from "../src/modules/inventory.types.js";

const mockActor = {
  actorType: "EMPLOYEE",
  employeeId: "emp-actor",
  fullName: "Mock Inventory Actor",
} as const;

function errCode(error: unknown): string {
  if (error instanceof InventoryRepositoryError || error instanceof InventoryServiceError) {
    return error.code;
  }
  return "unknown";
}

function errStatus(error: unknown): number {
  if (error instanceof InventoryRepositoryError || error instanceof InventoryServiceError) {
    return error.statusCode;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Mock repository: pure in-memory domain logic (no database, no audit writes)
// ---------------------------------------------------------------------------

test("Inventory (mock) - materials: create, update, duplicate SKU, inactive handling", async (t) => {
  const repo = createMockInventoryRepository();

  await t.test("creates a material with an initial stock row", async () => {
    const material = await repo.createMaterial({
      name: "Test ONT",
      category: "CPE",
      sku: "TST-ONT-1",
      unitOfMeasure: "unit",
      minimumLevel: 2,
      stockLocationId: "loc-central",
      initialQuantity: 5,
    });
    assert.equal(material.name, "Test ONT");
    assert.equal(material.quantity, 5);
    assert.equal(material.available, 5);
    assert.equal(material.status, "IN_STOCK");
  });

  await t.test("rejects a duplicate SKU", async () => {
    await assert.rejects(
      async () =>
        await repo.createMaterial({
          name: "Dup ONT",
          sku: "TST-ONT-1",
          stockLocationId: "loc-central",
        }),
      (error: unknown) => errCode(error) === "sku_exists" && errStatus(error) === 409,
    );
  });

  await t.test("updates a material and hides it when deactivated", async () => {
    const created = await repo.createMaterial({
      name: "Update Me",
      sku: "TST-UPD-1",
      stockLocationId: "loc-central",
    });
    const updated = await repo.updateMaterial(created.id, { name: "Updated Name", active: false });
    assert.equal(updated?.name, "Updated Name");
    const listed = await repo.listMaterials({ page: 1, limit: 100 });
    assert.equal(
      listed.data.some((m) => m.id === created.id),
      false,
    );
  });

  await t.test("returns null when updating a missing material", async () => {
    assert.equal(await repo.updateMaterial("does-not-exist", { name: "x" }), null);
  });
});

test("Inventory (mock) - stock: receipt, adjustment, negative-balance and reason guards", async (t) => {
  const repo = createMockInventoryRepository();
  const actor = "emp-actor";

  await t.test("receives stock and records before/after", async () => {
    const movement = await repo.receiveStock(
      { inventoryItemId: "item-ont", stockLocationId: "loc-central", quantity: 5 },
      actor,
    );
    assert.equal(movement.movement, "RECEIPT");
    assert.equal(movement.quantityBefore, 10);
    assert.equal(movement.quantityAfter, 15);
  });

  await t.test("rejects a non-positive receipt", async () => {
    await assert.rejects(
      async () =>
        await repo.receiveStock(
          { inventoryItemId: "item-ont", stockLocationId: "loc-central", quantity: 0 },
          actor,
        ),
      (error: unknown) => errCode(error) === "invalid_quantity",
    );
  });

  await t.test("requires an adjustment reason", async () => {
    await assert.rejects(
      async () =>
        await repo.adjustStock(
          { inventoryItemId: "item-ont", stockLocationId: "loc-central", delta: 1, reason: "x" },
          actor,
        ),
      (error: unknown) => errCode(error) === "reason_required",
    );
  });

  await t.test("prevents a negative adjusted balance", async () => {
    await assert.rejects(
      async () =>
        await repo.adjustStock(
          {
            inventoryItemId: "item-ont",
            stockLocationId: "loc-central",
            newQuantity: -3,
            reason: "correction",
          },
          actor,
        ),
      (error: unknown) => errCode(error) === "negative_balance",
    );
  });

  await t.test("applies a valid adjustment with traceability", async () => {
    const movement = await repo.adjustStock(
      {
        inventoryItemId: "item-ont",
        stockLocationId: "loc-central",
        newQuantity: 20,
        reason: "stock count correction",
      },
      actor,
    );
    assert.equal(movement.movement, "ADJUSTMENT");
    assert.equal(movement.quantityAfter, 20);
    assert.equal(movement.notes, "stock count correction");
  });
});

test("Inventory (mock) - transfer: moves stock atomically and guards availability", async (t) => {
  const repo = createMockInventoryRepository();
  const actor = "emp-actor";

  await t.test("rejects a transfer to the same location", async () => {
    await assert.rejects(
      async () =>
        await repo.transferStock(
          {
            inventoryItemId: "item-ont",
            fromLocationId: "loc-central",
            toLocationId: "loc-central",
            quantity: 1,
          },
          actor,
        ),
      (error: unknown) => errCode(error) === "same_location",
    );
  });

  await t.test("rejects a transfer exceeding available stock", async () => {
    await assert.rejects(
      async () =>
        await repo.transferStock(
          {
            inventoryItemId: "item-ont",
            fromLocationId: "loc-central",
            toLocationId: "loc-pop-a",
            quantity: 9999,
          },
          actor,
        ),
      (error: unknown) => errCode(error) === "insufficient_stock",
    );
  });

  await t.test("transfers stock between POPs and records both movements", async () => {
    const transfer = await repo.transferStock(
      {
        inventoryItemId: "item-ont",
        fromLocationId: "loc-central",
        toLocationId: "loc-pop-a",
        quantity: 4,
        reason: "rebalance",
      },
      actor,
    );
    assert.equal(transfer.quantity, 4);
    const movements = await repo.listMovements({ item: "item-ont", page: 1, limit: 50 });
    assert.ok(
      movements.data.some((m) => m.movement === "TRANSFER_OUT" && m.referenceId === transfer.id),
    );
    assert.ok(
      movements.data.some((m) => m.movement === "TRANSFER_IN" && m.referenceId === transfer.id),
    );
    const popA = await repo.listStock({
      location: "loc-pop-a",
      item: "item-ont",
      page: 1,
      limit: 10,
    });
    assert.equal(popA.data[0]?.onHand, 4);
  });
});

test("Inventory (mock) - request lifecycle: approve, reserve, issue, consume, return and invalid transitions", async (t) => {
  const repo = createMockInventoryRepository();
  const actor = "emp-actor";

  const request = await repo.createRequest({
    inventoryItemId: "item-ont",
    quantity: 2,
    stockLocationId: "loc-central",
  }, mockActor);

  await t.test("rejects reserving before approval", async () => {
    await assert.rejects(
      async () => await repo.reserveRequest(request.id, actor),
      (error: unknown) => errCode(error) === "invalid_transition",
    );
  });

  await t.test("rejects issuing before reservation", async () => {
    await assert.rejects(
      async () => await repo.issueRequest(request.id, actor, {}),
      (error: unknown) =>
        errCode(error) === "reservation_required" || errCode(error) === "invalid_transition",
    );
  });

  await t.test("validates the issue recipient against the request assignee", async () => {
    const assigned = await repo.createRequest({
      inventoryItemId: "item-ont",
      quantity: 1,
      stockLocationId: "loc-central",
      requestedById: "emp-assign",
    }, { ...mockActor, employeeId: "emp-assign" });
    await repo.approveRequest(assigned.id, actor);
    await repo.reserveRequest(assigned.id, actor);

    await assert.rejects(
      async () => await repo.issueRequest(assigned.id, actor, { toEmployeeId: "emp-other" }),
      (error: unknown) => errCode(error) === "unrelated_recipient",
    );

    const issued = await repo.issueRequest(assigned.id, actor, { toEmployeeId: "emp-assign" });
    assert.equal(issued.status, "ISSUED");
  });

  await t.test("approves, reserves, issues, consumes and returns", async () => {
    const approved = await repo.approveRequest(request.id, actor);
    assert.equal(approved.status, "APPROVED");

    const reservation = await repo.reserveRequest(request.id, actor);
    assert.equal(reservation.status, "ACTIVE");
    const reservedStock = await repo.listStock({
      location: "loc-central",
      item: "item-ont",
      page: 1,
      limit: 5,
    });
    assert.equal(reservedStock.data[0]?.reserved, 2);
    assert.equal(reservedStock.data[0]?.available, (reservedStock.data[0]?.onHand ?? 0) - 2);

    await assert.rejects(
      async () => await repo.reserveRequest(request.id, actor),
      (error: unknown) =>
        errCode(error) === "duplicate_reservation" || errCode(error) === "invalid_transition",
    );

    const issued = await repo.issueRequest(request.id, actor, {});
    assert.equal(issued.status, "ISSUED");

    const consumed = await repo.consumeRequest(request.id, actor);
    assert.equal(consumed.status, "CONSUMED");

    const returned = await repo.returnRequest(request.id, actor, "unused material");
    assert.equal(returned.status, "RETURNED");
  });

  await t.test("rejects consuming a non-issued request", async () => {
    await assert.rejects(
      async () => await repo.consumeRequest(request.id, actor),
      (error: unknown) => errCode(error) === "invalid_transition",
    );
  });
});

test("Inventory (mock) - reservations: over-reservation and release restore availability", async (t) => {
  const repo = createMockInventoryRepository();
  const actor = "emp-actor";

  await t.test("rejects reserving more than available", async () => {
    const big = await repo.createRequest({
      inventoryItemId: "item-ont",
      quantity: 9999,
      stockLocationId: "loc-central",
    }, mockActor);
    await repo.approveRequest(big.id, actor);
    await assert.rejects(
      async () => await repo.reserveRequest(big.id, actor),
      (error: unknown) => errCode(error) === "insufficient_stock",
    );
  });

  await t.test("release returns reserved quantity to available", async () => {
    const request = await repo.createRequest({
      inventoryItemId: "item-cable",
      quantity: 5,
      stockLocationId: "loc-central",
    }, mockActor);
    await repo.approveRequest(request.id, actor);
    const reservation = await repo.reserveRequest(request.id, actor);
    const before = await repo.listStock({
      location: "loc-central",
      item: "item-cable",
      page: 1,
      limit: 5,
    });
    assert.equal(before.data[0]?.reserved, 5);
    await repo.releaseReservation(reservation.id, actor);
    const after = await repo.listStock({
      location: "loc-central",
      item: "item-cable",
      page: 1,
      limit: 5,
    });
    assert.equal(after.data[0]?.reserved, 0);
    const renewedReservation = await repo.reserveRequest(request.id, actor);
    assert.equal(renewedReservation.status, "ACTIVE");
    const releasedAgain = await repo.releaseReservation(renewedReservation.id, actor);
    assert.equal(releasedAgain.status, "RELEASED");
  });
});

test("Inventory (mock) - repository is independently selectable and never leaks into the database", async () => {
  const mock = createMockInventoryRepository();
  const db = createPrismaInventoryRepository();
  const created = await mock.createMaterial({
    businessId: `INV-MOCKONLY-${randomUUID().slice(0, 8)}`,
    name: "Mock Only Material",
    sku: `MOCKONLY-${randomUUID().slice(0, 8)}`,
  });
  assert.notEqual(created.id, undefined);
  await prisma.$connect();
  try {
    const fromDb = await db.getMaterial(created.businessId);
    assert.equal(fromDb, null);
  } finally {
    await prisma.$disconnect();
  }
});

// ---------------------------------------------------------------------------
// Real PostgreSQL: service + prisma repository, audit, transactions, rollback
// ---------------------------------------------------------------------------

type DbFixtures = {
  suffix: string;
  employeeId: string;
  employeeBusinessId: string;
  unrelatedEmployeeId?: string;
  locA: string;
  locB: string;
  materialId: string;
  materialBusinessId: string;
  ticketBusinessId: string;
  requestBusinessIds: string[];
  extraTicketBusinessIds: string[];
};

async function createDbFixtures(): Promise<DbFixtures> {
  const suffix = randomUUID().slice(0, 8);
  const password = `InvTest-${randomUUID()}-Pass`;
  const employee = await prisma.employee.create({
    data: {
      business_id: `EMP-INV-${suffix}`,
      full_name: `Inventory Test Actor ${suffix}`,
      email: `inv-${suffix}@example.invalid`,
      password_hash: await bcrypt.hash(password, env.BCRYPT_ROUNDS),
      status: "ACTIVE",
      access_state: "ACTIVE",
    },
    select: { id: true, business_id: true, full_name: true },
  });
  const locA = await prisma.stockLocation.create({
    data: { name: `POP A ${suffix}`, code: `INV-POPA-${suffix}` },
    select: { id: true },
  });
  const locB = await prisma.stockLocation.create({
    data: { name: `POP B ${suffix}`, code: `INV-POPB-${suffix}` },
    select: { id: true },
  });
  const ticket = await prisma.ticket.create({
    data: {
      business_id: `TKT-INV-${suffix}`,
      customer_name: "Inventory Test Customer",
      status: "IN_PROGRESS",
      assigned_employee_id: employee.id,
    },
    select: { id: true, business_id: true },
  });
  return {
    suffix,
    employeeId: employee.id,
    employeeBusinessId: employee.business_id,
    locA: locA.id,
    locB: locB.id,
    materialId: "",
    materialBusinessId: `INV-DB-${suffix}`,
    ticketBusinessId: ticket.business_id,
    requestBusinessIds: [],
    extraTicketBusinessIds: [],
  };
}

async function cleanupDbFixtures(fx: DbFixtures): Promise<void> {
  const materialIds = fx.materialId ? [fx.materialId] : [];
  if (fx.materialId) {
    await prisma.inventoryTransaction.deleteMany({ where: { item_id: fx.materialId } });
    await prisma.inventoryReservation.deleteMany({ where: { inventory_item_id: fx.materialId } });
    await prisma.inventoryTransfer.deleteMany({ where: { inventory_item_id: fx.materialId } });
    await prisma.materialRequest.deleteMany({ where: { inventory_item_id: fx.materialId } });
    await prisma.inventoryStock.deleteMany({ where: { inventory_item_id: fx.materialId } });
    await prisma.inventoryItem.deleteMany({ where: { id: fx.materialId } });
  }
  void materialIds;
  await prisma.ticket.deleteMany({ where: { business_id: fx.ticketBusinessId } });
  if (fx.extraTicketBusinessIds.length > 0) {
    await prisma.ticketStatusHistory.deleteMany({
      where: { ticket: { business_id: { in: fx.extraTicketBusinessIds } } },
    });
    await prisma.ticket.deleteMany({ where: { business_id: { in: fx.extraTicketBusinessIds } } });
  }
  await prisma.stockLocation.deleteMany({ where: { id: { in: [fx.locA, fx.locB] } } });
  if (fx.employeeId) {
    await prisma.auditLog.deleteMany({ where: { actor_id: fx.employeeId, module: "inventory" } });
    await prisma.employee.deleteMany({ where: { id: fx.employeeId } });
  }
  if (fx.unrelatedEmployeeId) {
    await prisma.employee.deleteMany({ where: { id: fx.unrelatedEmployeeId } });
  }
}

test("Inventory (PostgreSQL) - service persists stock, requests, audit and rolls back failed transactions", async (t) => {
  const repository = createPrismaInventoryRepository();
  const service = new InventoryService(repository);
  const fx = await createDbFixtures();
  const actor = { actorType: "EMPLOYEE" as const, employeeId: fx.employeeId, fullName: `Inventory Test Actor ${fx.suffix}` };

  await prisma.$connect();
  try {
    // 1. create material
    await t.test("1. creates a material persisted in PostgreSQL", async () => {
      const material = await service.createMaterial(
        {
          businessId: fx.materialBusinessId,
          name: `DB Fiber ONT ${fx.suffix}`,
          category: "CPE",
          sku: `DB-ONT-${fx.suffix}`,
          unitOfMeasure: "unit",
          minimumLevel: 3,
          stockLocationId: fx.locA,
        },
        actor,
      );
      fx.materialId = material.id;
      const row = await prisma.inventoryItem.findUnique({ where: { id: material.id } });
      assert.ok(row);
      assert.equal(row?.business_id, fx.materialBusinessId);
    });

    // 2. create POP stock + 3. receive stock
    await t.test("2-3. receives stock into a POP location", async () => {
      const movement = await service.receiveStock(
        {
          inventoryItemId: fx.materialId,
          stockLocationId: fx.locA,
          quantity: 20,
          notes: "initial delivery",
        },
        actor,
      );
      assert.equal(movement.movement, "RECEIPT");
      assert.equal(movement.quantityAfter, 20);
      const stock = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      assert.equal(stock?.on_hand, 20);
      assert.equal(stock?.reserved, 0);
    });

    await t.test("serializes concurrent receipts and enforces stock quantity invariants", async () => {
      await Promise.all([
        service.receiveStock(
          {
            inventoryItemId: fx.materialId,
            stockLocationId: fx.locA,
            quantity: 1,
            notes: "concurrent receipt one",
          },
          actor,
        ),
        service.receiveStock(
          {
            inventoryItemId: fx.materialId,
            stockLocationId: fx.locA,
            quantity: 2,
            notes: "concurrent receipt two",
          },
          actor,
        ),
      ]);
      const stock = await prisma.inventoryStock.findFirstOrThrow({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      assert.equal(stock.on_hand, 23);
      await assert.rejects(
        prisma.inventoryStock.update({
          where: { id: stock.id },
          data: { reserved: stock.on_hand + 1 },
        }),
        (error: unknown) => String(error).includes("InventoryStock_quantity_invariant"),
      );
      await service.adjustStock(
        {
          inventoryItemId: fx.materialId,
          stockLocationId: fx.locA,
          delta: -3,
          reason: "restore test quantity",
        },
        actor,
      );
      assert.equal(
        (
          await prisma.inventoryStock.findUniqueOrThrow({ where: { id: stock.id } })
        ).on_hand,
        20,
      );
    });

    // 4. create ticket-linked material request
    let requestId = "";
    await t.test("4. creates a ticket-linked material request", async () => {
      const ticket = await prisma.ticket.findUnique({
        where: { business_id: fx.ticketBusinessId },
        select: { id: true },
      });
      assert.ok(ticket);
      const request = await service.createRequest(
        {
          businessId: `MR-DB-${fx.suffix}`,
          inventoryItemId: fx.materialId,
          quantity: 5,
          stockLocationId: fx.locA,
          ticketId: ticket.id,
          requestedById: fx.employeeId,
        },
        actor,
      );
      requestId = request.id;
      fx.requestBusinessIds.push(request.businessId);
      assert.equal(request.status, "REQUESTED");
      assert.equal(request.ticketBusinessId, fx.ticketBusinessId);
    });

    // 5. approve request
    await t.test("5. approves the request", async () => {
      const approved = await service.approveRequest(requestId, actor);
      assert.equal(approved.status, "APPROVED");
      assert.equal(approved.approvedById, fx.employeeId);
    });

    // 6. reserve material
    await t.test("6. reserves material and reduces availability", async () => {
      const reservation = await service.reserveRequest(requestId, actor);
      assert.equal(reservation.status, "ACTIVE");
      const stock = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      assert.equal(stock?.reserved, 5);
      assert.equal(stock?.on_hand, 20);
      assert.ok(stock);
      await assert.rejects(
        prisma.inventoryStock.update({
          where: {
            inventory_item_id_stock_location_id: {
              inventory_item_id: fx.materialId,
              stock_location_id: fx.locA,
            },
          },
          data: { on_hand: 4 },
        }),
        /constraint|check/i,
      );
    });

    // 6b. duplicate reservation rejected
    await t.test("rejects a second reservation for the same request", async () => {
      await assert.rejects(
        async () => await service.reserveRequest(requestId, actor),
        (error: unknown) =>
          errCode(error) === "invalid_transition" || errCode(error) === "duplicate_reservation",
      );
    });

    // 7. issue material
    await t.test("7. issues material and decrements on-hand", async () => {
      const issued = await service.issueRequest(requestId, {}, actor);
      assert.equal(issued.status, "ISSUED");
      const stock = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      assert.equal(stock?.on_hand, 15);
      assert.equal(stock?.reserved, 0);
    });

    // 8. consume material
    await t.test("8. consumes issued material", async () => {
      const consumed = await service.consumeRequest(requestId, actor);
      assert.equal(consumed.status, "CONSUMED");
    });

    // 9. return material
    await t.test("9. returns material and increments on-hand", async () => {
      const returned = await service.returnRequest(requestId, "2 units unused", actor);
      assert.equal(returned.status, "RETURNED");
      const stock = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      assert.equal(stock?.on_hand, 20);
    });

    await t.test(
      "manual reservation release reopens the request for safe re-reservation",
      async () => {
        const ticket = await prisma.ticket.findUnique({
          where: { business_id: fx.ticketBusinessId },
          select: { id: true },
        });
        assert.ok(ticket);
        const request = await service.createRequest(
          {
            businessId: `MR-RELEASE-${fx.suffix}`,
            inventoryItemId: fx.materialId,
            quantity: 3,
            stockLocationId: fx.locA,
            ticketId: ticket.id,
            requestedById: fx.employeeId,
          },
          actor,
        );
        fx.requestBusinessIds.push(request.businessId);
        await service.approveRequest(request.id, actor);
        const reservation = await service.reserveRequest(request.id, actor);

        const inconsistentStock = await prisma.inventoryStock.findFirstOrThrow({
          where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
        });
        await prisma.inventoryStock.update({
          where: { id: inconsistentStock.id },
          data: { reserved: inconsistentStock.reserved - reservation.quantity },
        });
        await assert.rejects(
          service.releaseReservation(reservation.id, actor),
          (error: unknown) => errCode(error) === "reservation_stock_inconsistent",
        );
        assert.equal(
          (await prisma.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id } }))
            .status,
          "ACTIVE",
        );
        await prisma.inventoryStock.update({
          where: { id: inconsistentStock.id },
          data: { reserved: inconsistentStock.reserved },
        });

        await service.releaseReservation(reservation.id, actor);
        assert.equal((await service.getRequest(request.id)).status, "APPROVED");
        const replacement = await service.reserveRequest(request.id, actor);
        assert.equal(replacement.status, "ACTIVE");
        await service.releaseReservation(replacement.id, actor);
      },
    );

    // 10. transfer stock between POPs
    await t.test("10. transfers stock between POPs atomically", async () => {
      const transfer = await service.transferStock(
        {
          inventoryItemId: fx.materialId,
          fromLocationId: fx.locA,
          toLocationId: fx.locB,
          quantity: 8,
          reason: "POP rebalance",
        },
        actor,
      );
      assert.equal(transfer.quantity, 8);
      const a = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
      });
      const b = await prisma.inventoryStock.findFirst({
        where: { inventory_item_id: fx.materialId, stock_location_id: fx.locB },
      });
      assert.equal(a?.on_hand, 12);
      assert.equal(b?.on_hand, 8);
      const movements = await prisma.inventoryTransaction.findMany({
        where: { reference_id: transfer.id },
      });
      assert.equal(movements.length, 2);
    });

    // 11. low-stock detection
    await t.test("11. detects low stock against the reorder threshold", async () => {
      await service.adjustStock(
        {
          inventoryItemId: fx.materialId,
          stockLocationId: fx.locA,
          newQuantity: 2,
          reason: "deplete for low-stock test",
        },
        actor,
      );
      const lowStock = await service.listStock({ lowStockOnly: true, page: 1, limit: 200 });
      assert.ok(
        lowStock.data.some(
          (row) => row.inventoryItemId === fx.materialId && row.stockLocationId === fx.locA,
        ),
      );
    });

    // 12. audit verification (persisted PostgreSQL AuditLog rows)
    await t.test("12. persists AuditLog rows for inventory mutations", async () => {
      const audits = await prisma.auditLog.findMany({
        where: { actor_id: fx.employeeId, module: "inventory" },
      });
      assert.ok(audits.length >= 5);
      const actions = new Set(audits.map((a) => a.action));
      assert.ok(actions.has("CREATE"));
      assert.ok(actions.has("APPROVAL"));
      assert.ok(actions.has("UPDATE"));
      assert.ok(audits.every((a) => a.actor_id === fx.employeeId));
    });

    // 13. rollback verification: insufficient stock leaves no partial state
    await t.test(
      "13. rolls back an unavailable reservation without partial stock movement",
      async () => {
        const ticket = await prisma.ticket.findUnique({
          where: { business_id: fx.ticketBusinessId },
          select: { id: true },
        });
        assert.ok(ticket);
        const request = await service.createRequest(
          {
            businessId: `MR-ROLL-${fx.suffix}`,
            inventoryItemId: fx.materialId,
            quantity: 3,
            stockLocationId: fx.locA,
            ticketId: ticket.id,
            requestedById: fx.employeeId,
          },
          actor,
        );
        fx.requestBusinessIds.push(request.businessId);
        await service.approveRequest(request.id, actor);

        const stockBefore = await prisma.inventoryStock.findFirst({
          where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
        });
        const reservedBefore = stockBefore?.reserved ?? 0;

        await assert.rejects(
          async () => await repository.reserveRequest(request.id, fx.employeeId),
        );

        const stockAfter = await prisma.inventoryStock.findFirst({
          where: { inventory_item_id: fx.materialId, stock_location_id: fx.locA },
        });
        assert.equal(
          stockAfter?.reserved,
          reservedBefore,
          "reserved must be unchanged after rollback",
        );
        const requestAfter = await prisma.materialRequest.findUnique({ where: { id: request.id } });
        assert.equal(
          requestAfter?.status,
          "APPROVED",
          "request status must not advance after rollback",
        );
        const activeReservations = await prisma.inventoryReservation.count({
          where: { material_request_id: request.id, status: "ACTIVE" },
        });
        assert.equal(activeReservations, 0, "no orphan ACTIVE reservation after rollback");
      },
    );

    await t.test("allows only one concurrent reservation per request", async () => {
      const ticket = await prisma.ticket.findUnique({
        where: { business_id: fx.ticketBusinessId },
        select: { id: true },
      });
      assert.ok(ticket);
      const request = await service.createRequest(
        {
          businessId: `MR-CONCURRENT-${fx.suffix}`,
          inventoryItemId: fx.materialId,
          quantity: 1,
          stockLocationId: fx.locB,
          ticketId: ticket.id,
          requestedById: fx.employeeId,
        },
        actor,
      );
      fx.requestBusinessIds.push(request.businessId);
      await service.approveRequest(request.id, actor);

      const attempts = await Promise.allSettled([
        repository.reserveRequest(request.id, fx.employeeId),
        repository.reserveRequest(request.id, fx.employeeId),
      ]);
      assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
      assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
      const reservations = await prisma.inventoryReservation.findMany({
        where: { material_request_id: request.id, status: "ACTIVE" },
      });
      assert.equal(reservations.length, 1);
      const finalRequest = await prisma.materialRequest.findUnique({ where: { id: request.id } });
      assert.equal(finalRequest?.status, "RESERVED");
    });

    // service-level validation guards
    await t.test("requires an authenticated actor for stock mutations", async () => {
      await assert.rejects(
        async () =>
          await service.receiveStock({
            inventoryItemId: fx.materialId,
            stockLocationId: fx.locA,
            quantity: 1,
          }),
        (error: unknown) => errCode(error) === "actor_required" && errStatus(error) === 401,
      );
    });

    await t.test("requires an adjustment reason at the service layer", async () => {
      await assert.rejects(
        async () =>
          service.adjustStock(
            { inventoryItemId: fx.materialId, stockLocationId: fx.locA, delta: 1, reason: "" },
            actor,
          ),
        (error: unknown) => errCode(error) === "reason_required",
      );
    });

    await t.test("rejects stock receipt with non-existent location", async () => {
      await assert.rejects(
        async () =>
          await service.receiveStock(
            {
              inventoryItemId: fx.materialId,
              stockLocationId: `non-existent-loc-${fx.suffix}`,
              quantity: 1,
            },
            actor,
          ),
        (error: unknown) => errCode(error) === "location_not_found" && errStatus(error) === 404,
      );
    });

    await t.test(
      "validates recipient on material issue against assigned ticket employee",
      async () => {
        const ticket = await prisma.ticket.findUnique({
          where: { business_id: fx.ticketBusinessId },
        });
        assert.ok(ticket);
        await prisma.ticket.update({
          where: { id: ticket.id },
          data: { assigned_employee_id: fx.employeeId },
        });

        const unrelated = await prisma.employee.create({
          data: {
            business_id: `EMP-UNRELATED-${fx.suffix}`,
            full_name: `Unrelated Employee ${fx.suffix}`,
            email: `unrelated-${fx.suffix}@example.invalid`,
            password_hash: await bcrypt.hash("Password123!", env.BCRYPT_ROUNDS),
            status: "ACTIVE",
            access_state: "ACTIVE",
          },
          select: { id: true, business_id: true },
        });
        fx.unrelatedEmployeeId = unrelated.id;

        const req = await service.createRequest(
          {
            businessId: `MR-RECIP-${fx.suffix}`,
            inventoryItemId: fx.materialId,
            quantity: 1,
            stockLocationId: fx.locA,
            ticketId: ticket.id,
            requestedById: fx.employeeId,
          },
          actor,
        );
        fx.requestBusinessIds.push(req.businessId);
        await service.approveRequest(req.id, actor);
        await service.reserveRequest(req.id, actor);

        // Attempt issuing to unrelated employee -> rejected with 400 unrelated_recipient
        await assert.rejects(
          async () => await service.issueRequest(req.id, { toEmployeeId: unrelated.id }, actor),
          (error: unknown) => errCode(error) === "unrelated_recipient" && errStatus(error) === 400,
        );

        // Issuing to assigned employee -> succeeds
        const issued = await service.issueRequest(req.id, { toEmployeeId: fx.employeeId }, actor);
        assert.equal(issued.status, "ISSUED");
      },
    );

    await t.test(
      "prevents ticket resolution while an unresolved material request exists",
      async () => {
        // Use a dedicated ticket so this guard is isolated from other subtests
        // that intentionally leave requests in non-terminal states on the shared ticket.
        const dedicated = await prisma.ticket.create({
          data: {
            business_id: `TKT-INVRES-${fx.suffix}`,
            customer_name: "Inventory Resolution Guard Customer",
            status: "IN_PROGRESS",
            assigned_employee_id: fx.employeeId,
          },
          select: { id: true, business_id: true },
        });
        fx.extraTicketBusinessIds.push(dedicated.business_id);

        const openReq = await service.createRequest(
          {
            businessId: `MR-OPEN-${fx.suffix}`,
            inventoryItemId: fx.materialId,
            quantity: 1,
            stockLocationId: fx.locA,
            ticketId: dedicated.id,
            requestedById: fx.employeeId,
          },
          actor,
        );
        fx.requestBusinessIds.push(openReq.businessId);

        const { PrismaTicketRepository } =
          await import("../src/modules/ticket.prisma-repository.js");
        const ticketRepo = new PrismaTicketRepository();

        await assert.rejects(
          async () => await ticketRepo.changeStatus(dedicated.id, { status: "RESOLVED" }),
          (error: unknown) => (error as { code?: string }).code === "unresolved_material_requests",
        );

        await service.cancelRequest(openReq.id, "ticket completed without this item", actor);
        const resolved = await ticketRepo.changeStatus(dedicated.id, { status: "RESOLVED" });
        assert.equal(resolved?.status, "RESOLVED");
      },
    );

    await t.test(
      "database mode returns null or throws explicit error and never falls back to mock",
      async () => {
        const nonExistent = await repository.getMaterial("non-existent-uuid-item");
        assert.equal(nonExistent, null);
      },
    );
  } finally {
    await cleanupDbFixtures(fx);
    await prisma.$disconnect();
  }
});

// ---------------------------------------------------------------------------
// Security: HTTP surface — anonymous, unauthorized, authorized, actor spoofing
// ---------------------------------------------------------------------------

async function ensurePermission(name: string, module: string, action: string): Promise<string> {
  const existing = await prisma.permission.findUnique({
    where: { name },
    select: { id: true, active: true, deletedAt: true },
  });
  if (!existing) {
    const created = await prisma.permission.create({
      data: { name, module, action },
      select: { id: true },
    });
    return created.id;
  }
  if (!existing.active || existing.deletedAt) {
    await prisma.permission.update({
      where: { id: existing.id },
      data: { active: true, deletedAt: null },
    });
  }
  return existing.id;
}

test("Inventory (security) - enforces authentication, RBAC and session-derived actor identity", async (t) => {
  const suffix = randomUUID().slice(0, 8);
  const inventoryPermissions = [
    "inventory.read",
    "inventory.update",
    "inventory.create",
    "inventory.issue",
    "inventory.return",
    "inventory.transfer",
    "inventory.adjust",
  ];
  const permissionIds: string[] = [];
  for (const name of inventoryPermissions) {
    const [module, action] = name.split(".");
    permissionIds.push(await ensurePermission(name, module as string, action as string));
  }

  const authorizedPassword = `InvAuth-${randomUUID()}-Pass`;
  const limitedPassword = `InvLim-${randomUUID()}-Pass`;
  const authorized = await prisma.employee.create({
    data: {
      business_id: `EMP-INVAUTH-${suffix}`,
      full_name: `Inventory Authorized ${suffix}`,
      email: `inv-auth-${suffix}@example.invalid`,
      password_hash: await bcrypt.hash(authorizedPassword, env.BCRYPT_ROUNDS),
      status: "ACTIVE",
      access_state: "ACTIVE",
      permissions: { create: permissionIds.map((permission_id) => ({ permission_id })) },
    },
    select: { id: true, business_id: true },
  });
  const limited = await prisma.employee.create({
    data: {
      business_id: `EMP-INVLIM-${suffix}`,
      full_name: `Inventory Limited ${suffix}`,
      email: `inv-lim-${suffix}@example.invalid`,
      password_hash: await bcrypt.hash(limitedPassword, env.BCRYPT_ROUNDS),
      status: "ACTIVE",
      access_state: "ACTIVE",
    },
    select: { id: true, business_id: true },
  });
  const loc = await prisma.stockLocation.create({
    data: { name: `SEC POP ${suffix}`, code: `INV-SEC-${suffix}` },
    select: { id: true },
  });
  const material = await prisma.inventoryItem.create({
    data: {
      business_id: `INV-SEC-${suffix}`,
      name: `Sec Material ${suffix}`,
      sku: `SEC-${suffix}`,
      quantity: 0,
      available: 0,
      stock_location_id: loc.id,
    },
    select: { id: true, business_id: true },
  });

  const server = app.listen(0);
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    const origin = env.AUTH_ALLOWED_ORIGINS[0] ?? "";

    async function login(businessId: string, password: string): Promise<string> {
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ identifier: businessId, password }),
      });
      assert.equal(res.status, 200, await res.text());
      const cookieHeader = res.headers.get("set-cookie");
      assert.ok(cookieHeader);
      return cookieHeader.split(";")[0] as string;
    }

    await t.test("anonymous request is rejected with 401", async () => {
      const res = await fetch(`${baseUrl}/inventory/materials`);
      assert.equal(res.status, 401);
    });

    await t.test(
      "authenticated employee without inventory permission is rejected with 403",
      async () => {
        const cookie = await login(limited.business_id, limitedPassword);
        const res = await fetch(`${baseUrl}/inventory/materials`, { headers: { cookie } });
        assert.equal(res.status, 403);
      },
    );

    await t.test("authorized employee reads and mutates inventory successfully", async () => {
      const cookie = await login(authorized.business_id, authorizedPassword);
      const list = await fetch(`${baseUrl}/inventory/materials`, { headers: { cookie } });
      assert.equal(list.status, 200);

      const receive = await fetch(`${baseUrl}/inventory/stock/receive`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin },
        body: JSON.stringify({
          inventoryItemId: material.id,
          stockLocationId: loc.id,
          quantity: 7,
          notes: "sec receive",
        }),
      });
      assert.equal(receive.status, 201, await receive.text());
    });

    await t.test(
      "actor identity comes from the session and body-supplied actor is ignored",
      async () => {
        const cookie = await login(authorized.business_id, authorizedPassword);
        const res = await fetch(`${baseUrl}/inventory/stock/receive`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, origin },
          body: JSON.stringify({
            inventoryItemId: material.id,
            stockLocationId: loc.id,
            quantity: 3,
            employeeId: limited.id,
            requestedBy: limited.id,
            actorId: limited.id,
          }),
        });
        assert.equal(res.status, 201, await res.text());
        const movements = await prisma.inventoryTransaction.findMany({
          where: { item_id: material.id, movement: "RECEIPT" },
          orderBy: { createdAt: "desc" },
          take: 1,
        });
        assert.equal(movements[0]?.employee_id, authorized.id);
        assert.notEqual(movements[0]?.employee_id, limited.id);
        const audit = await prisma.auditLog.findFirst({
          where: { module: "inventory", entity_type: "InventoryStock" },
          orderBy: { createdAt: "desc" },
        });
        assert.equal(audit?.actor_id, authorized.id);
      },
    );
  } finally {
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    }
    await prisma.inventoryTransaction.deleteMany({ where: { item_id: material.id } });
    await prisma.inventoryStock.deleteMany({ where: { inventory_item_id: material.id } });
    await prisma.inventoryItem.deleteMany({ where: { id: material.id } });
    await prisma.stockLocation.deleteMany({ where: { id: loc.id } });
    await prisma.auditLog.deleteMany({ where: { actor_id: authorized.id, module: "inventory" } });
    await prisma.employeePermission.deleteMany({ where: { employee_id: authorized.id } });
    await prisma.employeeSession.deleteMany({
      where: { employee_id: { in: [authorized.id, limited.id] } },
    });
    await prisma.employee.deleteMany({ where: { id: { in: [authorized.id, limited.id] } } });
    await prisma.$disconnect();
  }
});
