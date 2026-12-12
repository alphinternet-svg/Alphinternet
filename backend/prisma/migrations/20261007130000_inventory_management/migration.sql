-- AlterEnum (additive: new movement types for consumption and paired POP transfers)
ALTER TYPE "InventoryMovementType" ADD VALUE 'CONSUMPTION';
ALTER TYPE "InventoryMovementType" ADD VALUE 'TRANSFER_IN';
ALTER TYPE "InventoryMovementType" ADD VALUE 'TRANSFER_OUT';

-- AlterEnum (additive: reservation / consumption / cancellation lifecycle states)
ALTER TYPE "MaterialRequestStatus" ADD VALUE 'RESERVED';
ALTER TYPE "MaterialRequestStatus" ADD VALUE 'CONSUMED';
ALTER TYPE "MaterialRequestStatus" ADD VALUE 'CANCELLED';

-- AlterTable (additive: unit of measure on the material catalog)
ALTER TABLE "InventoryItem" ADD COLUMN "unit_of_measure" TEXT;

-- AlterTable (additive: before/after traceability for controlled adjustments)
ALTER TABLE "InventoryTransaction" ADD COLUMN "quantity_before" INTEGER;
ALTER TABLE "InventoryTransaction" ADD COLUMN "quantity_after" INTEGER;

-- CreateTable (authoritative per item + location stock balance)
CREATE TABLE "InventoryStock" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "stock_location_id" TEXT NOT NULL,
    "on_hand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "minimum_level" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable (reservation ledger: one row per material request)
CREATE TABLE "InventoryReservation" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "material_request_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "stock_location_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" TEXT,
    "released_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable (POP-to-POP transfer header for traceable transfer history)
CREATE TABLE "InventoryTransfer" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "from_location_id" TEXT NOT NULL,
    "to_location_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "reason" TEXT,
    "moved_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryStock_business_id_key" ON "InventoryStock"("business_id");
CREATE UNIQUE INDEX "InventoryStock_inventory_item_id_stock_location_id_key" ON "InventoryStock"("inventory_item_id", "stock_location_id");
CREATE INDEX "InventoryStock_inventory_item_id_idx" ON "InventoryStock"("inventory_item_id");
CREATE INDEX "InventoryStock_stock_location_id_idx" ON "InventoryStock"("stock_location_id");
CREATE INDEX "InventoryStock_active_on_hand_idx" ON "InventoryStock"("active", "on_hand");

CREATE UNIQUE INDEX "InventoryReservation_business_id_key" ON "InventoryReservation"("business_id");
CREATE UNIQUE INDEX "InventoryReservation_material_request_id_key" ON "InventoryReservation"("material_request_id");
CREATE INDEX "InventoryReservation_material_request_id_status_idx" ON "InventoryReservation"("material_request_id", "status");
CREATE INDEX "InventoryReservation_inventory_item_id_stock_location_id_status_idx" ON "InventoryReservation"("inventory_item_id", "stock_location_id", "status");

CREATE UNIQUE INDEX "InventoryTransfer_business_id_key" ON "InventoryTransfer"("business_id");
CREATE INDEX "InventoryTransfer_inventory_item_id_idx" ON "InventoryTransfer"("inventory_item_id");
CREATE INDEX "InventoryTransfer_from_location_id_created_at_idx" ON "InventoryTransfer"("from_location_id", "created_at");
CREATE INDEX "InventoryTransfer_to_location_id_created_at_idx" ON "InventoryTransfer"("to_location_id", "created_at");

-- AddForeignKey
ALTER TABLE "InventoryStock" ADD CONSTRAINT "InventoryStock_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryStock" ADD CONSTRAINT "InventoryStock_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_material_request_id_fkey" FOREIGN KEY ("material_request_id") REFERENCES "MaterialRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_released_by_id_fkey" FOREIGN KEY ("released_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_from_location_id_fkey" FOREIGN KEY ("from_location_id") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_to_location_id_fkey" FOREIGN KEY ("to_location_id") REFERENCES "StockLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryTransfer" ADD CONSTRAINT "InventoryTransfer_moved_by_id_fkey" FOREIGN KEY ("moved_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
