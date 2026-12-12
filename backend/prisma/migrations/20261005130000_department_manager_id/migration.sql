-- AlterTable
ALTER TABLE "Department"
ADD COLUMN IF NOT EXISTS "manager_id" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Department_manager_id_idx"
ON "Department"("manager_id");

-- AddForeignKey
ALTER TABLE "Department"
ADD CONSTRAINT "Department_manager_id_fkey"
FOREIGN KEY ("manager_id") REFERENCES "Employee"("id")
ON DELETE SET NULL ON UPDATE CASCADE;