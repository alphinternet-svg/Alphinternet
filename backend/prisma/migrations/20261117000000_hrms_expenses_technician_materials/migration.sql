CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'ON_LEAVE', 'FIELD_DUTY');
ALTER TYPE "LeaveRequestStatus" RENAME TO "LeaveStatus";
CREATE TYPE "LeaveType" AS ENUM ('CASUAL', 'SICK', 'EARNED', 'UNPAID');
CREATE TYPE "PayrollCycleStatus" AS ENUM ('DRAFT', 'GENERATED', 'APPROVED', 'PAID');
CREATE TYPE "RequisitionStatus" AS ENUM ('SUBMITTED', 'TEAM_LEAD_APPROVED', 'FINANCE_APPROVED', 'DISBURSED', 'REJECTED');
CREATE TYPE "FieldExpenseCategory" AS ENUM ('TRANSPORT', 'FOOD', 'EMERGENCY_PARTS', 'OTHER');
CREATE TYPE "AssetCustodyStatus" AS ENUM ('ISSUED', 'CONSUMED', 'RETURNED', 'DAMAGED');
CREATE TYPE "TechnicianMaterialTransactionType" AS ENUM ('ISSUED_FROM_STORE', 'CONSUMED_ON_TICKET', 'RETURNED_TO_STORE', 'DAMAGED');

ALTER TABLE "Attendance"
  ADD COLUMN "check_in_geo" JSONB,
  ADD COLUMN "status" "AttendanceStatus" NOT NULL DEFAULT 'PRESENT';

ALTER TABLE "LeaveRequest" DROP CONSTRAINT "LeaveRequest_decided_by_id_fkey";
ALTER TABLE "LeaveRequest" RENAME COLUMN "decided_by_id" TO "reviewed_by_id";
ALTER TABLE "LeaveRequest" RENAME COLUMN "decided_at" TO "reviewed_at";
ALTER TABLE "LeaveRequest" ADD COLUMN "days_count" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "LeaveRequest"
  ALTER COLUMN "leave_type" TYPE "LeaveType"
  USING (
    CASE UPPER("leave_type")
      WHEN 'CASUAL' THEN 'CASUAL'
      WHEN 'SICK' THEN 'SICK'
      WHEN 'UNPAID' THEN 'UNPAID'
      WHEN 'EARNED' THEN 'EARNED'
      WHEN 'ANNUAL' THEN 'EARNED'
      ELSE UPPER("leave_type")
    END
  )::"LeaveType";
ALTER TABLE "LeaveRequest"
  ADD CONSTRAINT "LeaveRequest_reviewed_by_id_fkey"
  FOREIGN KEY ("reviewed_by_id") REFERENCES "Employee"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Payroll"
  ADD COLUMN "allowances" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "idempotency_key" TEXT,
  ADD COLUMN "overtime_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "payroll_run_id" TEXT,
  ADD COLUMN "reimbursement_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "status" "PayrollCycleStatus" NOT NULL DEFAULT 'GENERATED',
  ADD COLUMN "unpaid_leave_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "unpaid_leave_deduction" DECIMAL(12,2) NOT NULL DEFAULT 0;
UPDATE "Payroll"
SET "idempotency_key" = 'legacy:' || "employee_id" || ':' || "month" || ':' || "id";
ALTER TABLE "Payroll" ALTER COLUMN "idempotency_key" SET NOT NULL;

CREATE TABLE "PayrollRun" (
  "id" TEXT NOT NULL,
  "cycle_month" TEXT NOT NULL,
  "status" "PayrollCycleStatus" NOT NULL DEFAULT 'DRAFT',
  "idempotency_key" TEXT NOT NULL,
  "generated_by_id" TEXT,
  "approved_by_id" TEXT,
  "approved_at" TIMESTAMP(3),
  "paid_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayrollRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FieldExpenseRequisition" (
  "id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "ticket_id" TEXT,
  "category" "FieldExpenseCategory" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "description" TEXT NOT NULL,
  "receipt_url" TEXT,
  "status" "RequisitionStatus" NOT NULL DEFAULT 'SUBMITTED',
  "team_lead_approved_by_id" TEXT,
  "finance_approved_by_id" TEXT,
  "approved_by_id" TEXT,
  "disbursed_by_id" TEXT,
  "payroll_id" TEXT,
  "disbursed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FieldExpenseRequisition_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TechnicianMaterialLedger" (
  "id" TEXT NOT NULL,
  "technician_id" TEXT NOT NULL,
  "ticket_id" TEXT,
  "inventory_item_id" TEXT,
  "stock_location_id" TEXT,
  "item_code" TEXT NOT NULL,
  "item_name" TEXT NOT NULL,
  "unit" TEXT NOT NULL,
  "quantity" DECIMAL(12,3) NOT NULL,
  "serial_number" TEXT,
  "transaction_type" "TechnicianMaterialTransactionType" NOT NULL,
  "custody_status" "AssetCustodyStatus" NOT NULL,
  "recorded_by_id" TEXT,
  "idempotency_key" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TechnicianMaterialLedger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PayrollRun_cycle_month_key" ON "PayrollRun"("cycle_month");
CREATE UNIQUE INDEX "PayrollRun_idempotency_key_key" ON "PayrollRun"("idempotency_key");
CREATE INDEX "PayrollRun_status_cycle_month_idx" ON "PayrollRun"("status", "cycle_month");
CREATE INDEX "FieldExpenseRequisition_employee_id_status_created_at_idx" ON "FieldExpenseRequisition"("employee_id", "status", "created_at");
CREATE INDEX "FieldExpenseRequisition_ticket_id_idx" ON "FieldExpenseRequisition"("ticket_id");
CREATE INDEX "FieldExpenseRequisition_status_created_at_idx" ON "FieldExpenseRequisition"("status", "created_at");
CREATE INDEX "FieldExpenseRequisition_payroll_id_idx" ON "FieldExpenseRequisition"("payroll_id");
CREATE UNIQUE INDEX "TechnicianMaterialLedger_idempotency_key_key" ON "TechnicianMaterialLedger"("idempotency_key");
CREATE INDEX "TechnicianMaterialLedger_technician_id_item_code_created_at_idx" ON "TechnicianMaterialLedger"("technician_id", "item_code", "created_at");
CREATE INDEX "TechnicianMaterialLedger_ticket_id_created_at_idx" ON "TechnicianMaterialLedger"("ticket_id", "created_at");
CREATE INDEX "TechnicianMaterialLedger_inventory_item_id_idx" ON "TechnicianMaterialLedger"("inventory_item_id");
CREATE INDEX "TechnicianMaterialLedger_serial_number_idx" ON "TechnicianMaterialLedger"("serial_number");
CREATE UNIQUE INDEX "Payroll_idempotency_key_key" ON "Payroll"("idempotency_key");
CREATE INDEX "Payroll_payroll_run_id_idx" ON "Payroll"("payroll_run_id");

ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_payroll_run_id_fkey"
  FOREIGN KEY ("payroll_run_id") REFERENCES "PayrollRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_generated_by_id_fkey"
  FOREIGN KEY ("generated_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_ticket_id_fkey"
  FOREIGN KEY ("ticket_id") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_team_lead_approved_by_id_fkey"
  FOREIGN KEY ("team_lead_approved_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_finance_approved_by_id_fkey"
  FOREIGN KEY ("finance_approved_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_approved_by_id_fkey"
  FOREIGN KEY ("approved_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_disbursed_by_id_fkey"
  FOREIGN KEY ("disbursed_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldExpenseRequisition" ADD CONSTRAINT "FieldExpenseRequisition_payroll_id_fkey"
  FOREIGN KEY ("payroll_id") REFERENCES "Payroll"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TechnicianMaterialLedger" ADD CONSTRAINT "TechnicianMaterialLedger_technician_id_fkey"
  FOREIGN KEY ("technician_id") REFERENCES "Technician"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TechnicianMaterialLedger" ADD CONSTRAINT "TechnicianMaterialLedger_ticket_id_fkey"
  FOREIGN KEY ("ticket_id") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TechnicianMaterialLedger" ADD CONSTRAINT "TechnicianMaterialLedger_inventory_item_id_fkey"
  FOREIGN KEY ("inventory_item_id") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TechnicianMaterialLedger" ADD CONSTRAINT "TechnicianMaterialLedger_stock_location_id_fkey"
  FOREIGN KEY ("stock_location_id") REFERENCES "StockLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TechnicianMaterialLedger" ADD CONSTRAINT "TechnicianMaterialLedger_recorded_by_id_fkey"
  FOREIGN KEY ("recorded_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
