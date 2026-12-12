CREATE TYPE "IpAddressFamily" AS ENUM ('IPV4', 'IPV6');
CREATE TYPE "PrefixAllocationRole" AS ENUM ('ROOT_RIR_BLOCK', 'POP_AGGREGATE', 'DYNAMIC_POOL', 'STATIC_SUBSCRIBER', 'PD_DELEGATION', 'INFRA_LOOPBACK');
CREATE TYPE "IpPrefixStatus" AS ENUM ('AVAILABLE', 'ALLOCATED', 'RESERVED', 'QUARANTINED');

ALTER TABLE "RadiusEntitlement"
  ADD COLUMN "delegated_ipv6_prefix" TEXT,
  ADD COLUMN "framed_ip_address" TEXT,
  ADD COLUMN "framed_ipv6_prefix" TEXT,
  ADD COLUMN "prefix_allocation_id" TEXT,
  ADD COLUMN "radius_pool_name" TEXT;

CREATE TABLE "IpPrefixBlock" (
  "id" TEXT NOT NULL,
  "business_id" TEXT NOT NULL,
  "parent_prefix_id" TEXT,
  "pop_id" TEXT,
  "customer_id" TEXT,
  "customer_service_id" TEXT,
  "family" "IpAddressFamily" NOT NULL,
  "cidr" TEXT NOT NULL,
  "prefix_length" INTEGER NOT NULL,
  "network_start_hex" CHAR(32) NOT NULL,
  "network_end_hex" CHAR(32) NOT NULL,
  "role" "PrefixAllocationRole" NOT NULL,
  "status" "IpPrefixStatus" NOT NULL DEFAULT 'AVAILABLE',
  "notes" TEXT,
  "quarantine_until" TIMESTAMP(3),
  "released_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "IpPrefixBlock_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IpPrefixBlock_business_id_key" ON "IpPrefixBlock"("business_id");
CREATE UNIQUE INDEX "IpPrefixBlock_cidr_key" ON "IpPrefixBlock"("cidr");
CREATE INDEX "IpPrefixBlock_family_network_start_hex_network_end_hex_idx" ON "IpPrefixBlock"("family", "network_start_hex", "network_end_hex");
CREATE INDEX "IpPrefixBlock_parent_prefix_id_status_idx" ON "IpPrefixBlock"("parent_prefix_id", "status");
CREATE INDEX "IpPrefixBlock_customer_service_id_idx" ON "IpPrefixBlock"("customer_service_id");
CREATE INDEX "IpPrefixBlock_role_status_idx" ON "IpPrefixBlock"("role", "status");
CREATE INDEX "IpPrefixBlock_quarantine_until_idx" ON "IpPrefixBlock"("quarantine_until");
CREATE INDEX "RadiusEntitlement_prefix_allocation_id_idx" ON "RadiusEntitlement"("prefix_allocation_id");

ALTER TABLE "IpPrefixBlock" ADD CONSTRAINT "IpPrefixBlock_parent_prefix_id_fkey" FOREIGN KEY ("parent_prefix_id") REFERENCES "IpPrefixBlock"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "IpPrefixBlock" ADD CONSTRAINT "IpPrefixBlock_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "IpPrefixBlock" ADD CONSTRAINT "IpPrefixBlock_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "IpPrefixBlock" ADD CONSTRAINT "IpPrefixBlock_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_prefix_allocation_id_fkey" FOREIGN KEY ("prefix_allocation_id") REFERENCES "IpPrefixBlock"("id") ON DELETE SET NULL ON UPDATE CASCADE;
