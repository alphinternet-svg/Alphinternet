-- CreateEnum
CREATE TYPE "IpFamily" AS ENUM ('IPV4', 'IPV6');

-- CreateEnum
CREATE TYPE "IpAddressStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'ASSIGNED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "IpAllocationStrategy" AS ENUM ('FIRST_AVAILABLE', 'LAST_AVAILABLE');

-- CreateEnum
CREATE TYPE "IpAssignmentAction" AS ENUM ('CREATED', 'RESERVED', 'ASSIGNED', 'RELEASED', 'REASSIGNED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "OltStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'MAINTENANCE', 'OFFLINE');

-- CreateEnum
CREATE TYPE "PonPortStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'FULL', 'DEGRADED');

-- CreateEnum
CREATE TYPE "OnuStatus" AS ENUM ('IN_STOCK', 'ASSIGNED', 'PROVISIONED', 'FAULTY', 'SUSPENDED', 'DECOMMISSIONED');

-- CreateEnum
CREATE TYPE "OnuAssignmentAction" AS ENUM ('ASSIGNED', 'REPLACED', 'RELEASED', 'REACTIVATED', 'SUSPENDED');

-- CreateTable
CREATE TABLE "IpPool" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "family" "IpFamily" NOT NULL,
    "cidr" TEXT NOT NULL,
    "allocation_strategy" "IpAllocationStrategy" NOT NULL DEFAULT 'FIRST_AVAILABLE',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IpPool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IpAddress" (
    "id" TEXT NOT NULL,
    "pool_id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "family" "IpFamily" NOT NULL,
    "status" "IpAddressStatus" NOT NULL DEFAULT 'AVAILABLE',
    "reserved_until" TIMESTAMP(3),
    "customer_id" TEXT,
    "customer_service_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IpAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IpAssignmentHistory" (
    "id" TEXT NOT NULL,
    "pool_id" TEXT NOT NULL,
    "ip_address_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "customer_service_id" TEXT,
    "action" "IpAssignmentAction" NOT NULL,
    "from_status" "IpAddressStatus",
    "to_status" "IpAddressStatus",
    "reason" TEXT,
    "performed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IpAssignmentHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OltDevice" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "pop_id" TEXT,
    "ip_address" TEXT,
    "model" TEXT,
    "vendor" TEXT DEFAULT 'GENERIC',
    "status" "OltStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OltDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PonPort" (
    "id" TEXT NOT NULL,
    "olt_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "port_index" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 64,
    "status" "PonPortStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PonPort_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiberSplitter" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "pop_id" TEXT,
    "pon_port_id" TEXT,
    "ratio" TEXT NOT NULL DEFAULT '1:8',
    "capacity" INTEGER NOT NULL DEFAULT 8,
    "location" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FiberSplitter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnuDevice" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "serial_number" TEXT NOT NULL,
    "mac_address" TEXT,
    "model" TEXT,
    "vendor" TEXT,
    "status" "OnuStatus" NOT NULL DEFAULT 'IN_STOCK',
    "olt_id" TEXT,
    "pon_port_id" TEXT,
    "splitter_id" TEXT,
    "splitter_port" INTEGER,
    "customer_id" TEXT,
    "customer_service_id" TEXT,
    "inventory_item_id" TEXT,
    "installed_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnuDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnuAssignmentHistory" (
    "id" TEXT NOT NULL,
    "onu_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "customer_service_id" TEXT,
    "olt_id" TEXT,
    "pon_port_id" TEXT,
    "action" "OnuAssignmentAction" NOT NULL,
    "from_status" "OnuStatus",
    "to_status" "OnuStatus",
    "reason" TEXT,
    "replaced_onu_id" TEXT,
    "performed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnuAssignmentHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IpPool_business_id_key" ON "IpPool"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "IpPool_name_key" ON "IpPool"("name");

-- CreateIndex
CREATE INDEX "IpPool_family_status_idx" ON "IpPool"("family", "status");

-- CreateIndex
CREATE INDEX "IpAddress_pool_id_status_idx" ON "IpAddress"("pool_id", "status");

-- CreateIndex
CREATE INDEX "IpAddress_customer_id_status_idx" ON "IpAddress"("customer_id", "status");

-- CreateIndex
CREATE INDEX "IpAddress_customer_service_id_status_idx" ON "IpAddress"("customer_service_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "IpAddress_pool_id_address_key" ON "IpAddress"("pool_id", "address");

-- CreateIndex
CREATE INDEX "IpAssignmentHistory_ip_address_id_created_at_idx" ON "IpAssignmentHistory"("ip_address_id", "created_at");

-- CreateIndex
CREATE INDEX "IpAssignmentHistory_pool_id_created_at_idx" ON "IpAssignmentHistory"("pool_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "OltDevice_business_id_key" ON "OltDevice"("business_id");

-- CreateIndex
CREATE INDEX "OltDevice_pop_id_status_idx" ON "OltDevice"("pop_id", "status");

-- CreateIndex
CREATE INDEX "PonPort_olt_id_status_idx" ON "PonPort"("olt_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PonPort_olt_id_port_index_key" ON "PonPort"("olt_id", "port_index");

-- CreateIndex
CREATE UNIQUE INDEX "FiberSplitter_business_id_key" ON "FiberSplitter"("business_id");

-- CreateIndex
CREATE INDEX "FiberSplitter_pon_port_id_idx" ON "FiberSplitter"("pon_port_id");

-- CreateIndex
CREATE INDEX "FiberSplitter_pop_id_idx" ON "FiberSplitter"("pop_id");

-- CreateIndex
CREATE UNIQUE INDEX "OnuDevice_business_id_key" ON "OnuDevice"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "OnuDevice_serial_number_key" ON "OnuDevice"("serial_number");

-- CreateIndex
CREATE INDEX "OnuDevice_serial_number_idx" ON "OnuDevice"("serial_number");

-- CreateIndex
CREATE INDEX "OnuDevice_customer_id_status_idx" ON "OnuDevice"("customer_id", "status");

-- CreateIndex
CREATE INDEX "OnuDevice_customer_service_id_status_idx" ON "OnuDevice"("customer_service_id", "status");

-- CreateIndex
CREATE INDEX "OnuDevice_olt_id_pon_port_id_status_idx" ON "OnuDevice"("olt_id", "pon_port_id", "status");

-- CreateIndex
CREATE INDEX "OnuAssignmentHistory_onu_id_created_at_idx" ON "OnuAssignmentHistory"("onu_id", "created_at");

-- CreateIndex
CREATE INDEX "OnuAssignmentHistory_customer_id_created_at_idx" ON "OnuAssignmentHistory"("customer_id", "created_at");

-- AddForeignKey
ALTER TABLE "IpAddress" ADD CONSTRAINT "IpAddress_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "IpPool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAddress" ADD CONSTRAINT "IpAddress_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAddress" ADD CONSTRAINT "IpAddress_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAssignmentHistory" ADD CONSTRAINT "IpAssignmentHistory_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "IpPool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAssignmentHistory" ADD CONSTRAINT "IpAssignmentHistory_ip_address_id_fkey" FOREIGN KEY ("ip_address_id") REFERENCES "IpAddress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OltDevice" ADD CONSTRAINT "OltDevice_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PonPort" ADD CONSTRAINT "PonPort_olt_id_fkey" FOREIGN KEY ("olt_id") REFERENCES "OltDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiberSplitter" ADD CONSTRAINT "FiberSplitter_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiberSplitter" ADD CONSTRAINT "FiberSplitter_pon_port_id_fkey" FOREIGN KEY ("pon_port_id") REFERENCES "PonPort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_olt_id_fkey" FOREIGN KEY ("olt_id") REFERENCES "OltDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_pon_port_id_fkey" FOREIGN KEY ("pon_port_id") REFERENCES "PonPort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_splitter_id_fkey" FOREIGN KEY ("splitter_id") REFERENCES "FiberSplitter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuDevice" ADD CONSTRAINT "OnuDevice_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OnuAssignmentHistory" ADD CONSTRAINT "OnuAssignmentHistory_onu_id_fkey" FOREIGN KEY ("onu_id") REFERENCES "OnuDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
