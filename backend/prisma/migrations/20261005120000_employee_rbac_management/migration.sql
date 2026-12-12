ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'RBAC_CHANGE';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EMPLOYEE_PROMOTION';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EMPLOYEE_TRANSFER';

-- AlterTable
ALTER TABLE "Department"
ADD COLUMN "code" TEXT;

-- AlterTable
ALTER TABLE "Team"
ADD COLUMN "code" TEXT;

-- AlterTable
ALTER TABLE "Role"
ADD COLUMN "code" TEXT;

-- AlterTable
ALTER TABLE "Permission"
ADD COLUMN "module" TEXT,
ADD COLUMN "action" TEXT;

-- AlterTable
ALTER TABLE "Employee"
ADD COLUMN "external_access_allowed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "vpn_required" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "EmployeeRole"
ADD COLUMN "assigned_by_id" TEXT,
ADD COLUMN "reason" TEXT,
ADD COLUMN "revoked_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "EmployeePermission"
ADD COLUMN "revoked_at" TIMESTAMP(3),
ADD COLUMN "reason" TEXT;

-- AlterTable
ALTER TABLE "PermissionDelegation"
ADD COLUMN "department_id" TEXT,
ADD COLUMN "team_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Department_code_key"
ON "Department"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key"
ON "Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Team_code_key"
ON "Team"("code");

-- CreateTable
CREATE TABLE "EmployeeRoleHistory" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "actor_id" TEXT,
    "old_roles" JSONB NOT NULL,
    "new_roles" JSONB NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeRoleHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeePromotion" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "previous_designation_id" TEXT,
    "new_designation_id" TEXT,
    "previous_level_id" TEXT,
    "new_level_id" TEXT,
    "previous_team_id" TEXT,
    "new_team_id" TEXT,
    "previous_department_id" TEXT,
    "new_department_id" TEXT,
    "previous_role_ids" JSONB NOT NULL,
    "new_role_ids" JSONB NOT NULL,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "approved_by_id" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeePromotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeTransfer" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "previous_department_id" TEXT,
    "new_department_id" TEXT,
    "previous_team_id" TEXT,
    "new_team_id" TEXT,
    "previous_designation_id" TEXT,
    "new_designation_id" TEXT,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "approved_by_id" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmployeeRole_assigned_by_id_idx"
ON "EmployeeRole"("assigned_by_id");

-- CreateIndex
CREATE INDEX "EmployeeRoleHistory_employee_id_created_at_idx"
ON "EmployeeRoleHistory"("employee_id", "created_at");

-- CreateIndex
CREATE INDEX "EmployeeRoleHistory_actor_id_idx"
ON "EmployeeRoleHistory"("actor_id");

-- CreateIndex
CREATE INDEX "PermissionDelegation_department_id_idx"
ON "PermissionDelegation"("department_id");

-- CreateIndex
CREATE INDEX "PermissionDelegation_team_id_idx"
ON "PermissionDelegation"("team_id");

-- CreateIndex
CREATE INDEX "EmployeePromotion_employee_id_effective_at_idx"
ON "EmployeePromotion"("employee_id", "effective_at");

-- CreateIndex
CREATE INDEX "EmployeeTransfer_employee_id_effective_at_idx"
ON "EmployeeTransfer"("employee_id", "effective_at");

-- AddForeignKey
ALTER TABLE "EmployeeRole"
ADD CONSTRAINT "EmployeeRole_assigned_by_id_fkey"
FOREIGN KEY ("assigned_by_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PermissionDelegation"
ADD CONSTRAINT "PermissionDelegation_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "Department"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PermissionDelegation"
ADD CONSTRAINT "PermissionDelegation_team_id_fkey"
FOREIGN KEY ("team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeRoleHistory"
ADD CONSTRAINT "EmployeeRoleHistory_employee_id_fkey"
FOREIGN KEY ("employee_id") REFERENCES "Employee"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeRoleHistory"
ADD CONSTRAINT "EmployeeRoleHistory_actor_id_fkey"
FOREIGN KEY ("actor_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_employee_id_fkey"
FOREIGN KEY ("employee_id") REFERENCES "Employee"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_previous_designation_id_fkey"
FOREIGN KEY ("previous_designation_id") REFERENCES "Designation"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_new_designation_id_fkey"
FOREIGN KEY ("new_designation_id") REFERENCES "Designation"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_previous_level_id_fkey"
FOREIGN KEY ("previous_level_id") REFERENCES "Level"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_new_level_id_fkey"
FOREIGN KEY ("new_level_id") REFERENCES "Level"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_previous_team_id_fkey"
FOREIGN KEY ("previous_team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_new_team_id_fkey"
FOREIGN KEY ("new_team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_previous_department_id_fkey"
FOREIGN KEY ("previous_department_id") REFERENCES "Department"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_new_department_id_fkey"
FOREIGN KEY ("new_department_id") REFERENCES "Department"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_approved_by_id_fkey"
FOREIGN KEY ("approved_by_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeePromotion"
ADD CONSTRAINT "EmployeePromotion_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_employee_id_fkey"
FOREIGN KEY ("employee_id") REFERENCES "Employee"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_previous_department_id_fkey"
FOREIGN KEY ("previous_department_id") REFERENCES "Department"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_new_department_id_fkey"
FOREIGN KEY ("new_department_id") REFERENCES "Department"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_previous_team_id_fkey"
FOREIGN KEY ("previous_team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_new_team_id_fkey"
FOREIGN KEY ("new_team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_previous_designation_id_fkey"
FOREIGN KEY ("previous_designation_id") REFERENCES "Designation"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_new_designation_id_fkey"
FOREIGN KEY ("new_designation_id") REFERENCES "Designation"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_approved_by_id_fkey"
FOREIGN KEY ("approved_by_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeTransfer"
ADD CONSTRAINT "EmployeeTransfer_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
