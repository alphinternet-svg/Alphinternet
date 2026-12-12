-- CreateEnum
CREATE TYPE "OnuProvisioningState" AS ENUM ('UNREGISTERED', 'PROVISIONED', 'DEPROVISIONED', 'FAILED');

-- AlterTable
ALTER TABLE "OltDevice" ADD COLUMN "management_ip" TEXT,
ADD COLUMN "ssh_port" INTEGER DEFAULT 22,
ADD COLUMN "snmp_community" TEXT,
ADD COLUMN "credential_ref" TEXT,
ADD COLUMN "driver_mode" TEXT DEFAULT 'dry-run';

-- AlterTable
ALTER TABLE "OnuDevice" ADD COLUMN "pon_board" INTEGER DEFAULT 1,
ADD COLUMN "onu_index" INTEGER,
ADD COLUMN "line_profile" TEXT,
ADD COLUMN "service_profile" TEXT,
ADD COLUMN "vlan_id" INTEGER,
ADD COLUMN "provisioning_state" "OnuProvisioningState" NOT NULL DEFAULT 'UNREGISTERED';

-- CreateIndex
CREATE INDEX "OnuDevice_provisioning_state_idx" ON "OnuDevice"("provisioning_state");
