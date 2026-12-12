CREATE TABLE "FiberRoute" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source_pop_id" TEXT,
    "destination_pop_id" TEXT,
    "geometry" JSONB NOT NULL,
    "length_km" DOUBLE PRECISION,
    "fiber_count" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "notes" TEXT,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FiberRoute_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FiberRoute_business_id_key" ON "FiberRoute"("business_id");
CREATE UNIQUE INDEX "FiberRoute_code_key" ON "FiberRoute"("code");
CREATE INDEX "FiberRoute_source_pop_id_status_idx" ON "FiberRoute"("source_pop_id", "status");
CREATE INDEX "FiberRoute_destination_pop_id_status_idx" ON "FiberRoute"("destination_pop_id", "status");
CREATE INDEX "FiberRoute_status_name_idx" ON "FiberRoute"("status", "name");

ALTER TABLE "FiberRoute" ADD CONSTRAINT "FiberRoute_source_pop_id_fkey"
FOREIGN KEY ("source_pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FiberRoute" ADD CONSTRAINT "FiberRoute_destination_pop_id_fkey"
FOREIGN KEY ("destination_pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "payment_terms" TEXT,
    "lead_time_days" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Supplier_business_id_key" ON "Supplier"("business_id");
CREATE UNIQUE INDEX "Supplier_code_key" ON "Supplier"("code");
CREATE INDEX "Supplier_status_name_idx" ON "Supplier"("status", "name");

CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "expected_at" TIMESTAMP(3),
    "approved_by_id" TEXT,
    "created_by_id" TEXT,
    "received_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PurchaseOrder_business_id_key" ON "PurchaseOrder"("business_id");
CREATE UNIQUE INDEX "PurchaseOrder_order_number_key" ON "PurchaseOrder"("order_number");
CREATE INDEX "PurchaseOrder_supplier_id_created_at_idx" ON "PurchaseOrder"("supplier_id", "created_at");
CREATE INDEX "PurchaseOrder_status_expected_at_idx" ON "PurchaseOrder"("status", "expected_at");
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_supplier_id_fkey"
FOREIGN KEY ("supplier_id") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PurchaseOrderLine" (
    "id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "received_quantity" INTEGER NOT NULL DEFAULT 0,
    "unit_cost" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PurchaseOrderLine_quantity_check" CHECK ("quantity" > 0),
    CONSTRAINT "PurchaseOrderLine_received_quantity_check" CHECK ("received_quantity" >= 0 AND "received_quantity" <= "quantity"),
    CONSTRAINT "PurchaseOrderLine_unit_cost_check" CHECK ("unit_cost" >= 0)
);

CREATE UNIQUE INDEX "PurchaseOrderLine_purchase_order_id_inventory_item_id_key"
ON "PurchaseOrderLine"("purchase_order_id", "inventory_item_id");
CREATE INDEX "PurchaseOrderLine_inventory_item_id_idx" ON "PurchaseOrderLine"("inventory_item_id");
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_purchase_order_id_fkey"
FOREIGN KEY ("purchase_order_id") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_inventory_item_id_fkey"
FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
