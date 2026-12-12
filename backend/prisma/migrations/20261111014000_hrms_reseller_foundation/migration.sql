ALTER TYPE "CustomerType" ADD VALUE IF NOT EXISTS 'RESELLER';

CREATE TYPE "LeaveRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "WalletTransactionType" AS ENUM ('CREDIT', 'DEBIT');

ALTER TABLE "Customer" ADD COLUMN "parent_client_id" TEXT;
CREATE INDEX "Customer_parent_client_id_idx" ON "Customer"("parent_client_id");
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_parent_client_id_fkey"
    FOREIGN KEY ("parent_client_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Attendance" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "work_date" DATE NOT NULL,
    "check_in_at" TIMESTAMP(3),
    "check_out_at" TIMESTAMP(3),
    "source" TEXT NOT NULL,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "office_ip" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Attendance_employee_id_work_date_key" ON "Attendance"("employee_id", "work_date");
CREATE INDEX "Attendance_work_date_source_idx" ON "Attendance"("work_date", "source");
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "LeaveRequest" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "leave_type" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "reason" TEXT,
    "status" "LeaveRequestStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LeaveRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LeaveRequest_employee_id_status_start_date_idx" ON "LeaveRequest"("employee_id", "status", "start_date");
CREATE INDEX "LeaveRequest_status_start_date_idx" ON "LeaveRequest"("status", "start_date");
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_decided_by_id_fkey"
    FOREIGN KEY ("decided_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Payroll" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "basic" DECIMAL(12,2) NOT NULL,
    "commission" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "deductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net_payable" DECIMAL(12,2) NOT NULL,
    "generated_by" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Payroll_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Payroll_employee_id_month_key" ON "Payroll"("employee_id", "month");
CREATE INDEX "Payroll_month_idx" ON "Payroll"("month");
ALTER TABLE "Payroll" ADD CONSTRAINT "Payroll_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EmployeeAsset" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL,
    "serial_no" TEXT,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "returned_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmployeeAsset_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EmployeeAsset_serial_no_key" ON "EmployeeAsset"("serial_no");
CREATE INDEX "EmployeeAsset_employee_id_returned_at_idx" ON "EmployeeAsset"("employee_id", "returned_at");
ALTER TABLE "EmployeeAsset" ADD CONSTRAINT "EmployeeAsset_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ResellerAccount" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "allocated_bandwidth" TEXT,
    "wallet_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ResellerAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResellerAccount_business_id_key" ON "ResellerAccount"("business_id");
CREATE UNIQUE INDEX "ResellerAccount_customer_id_key" ON "ResellerAccount"("customer_id");
CREATE INDEX "ResellerAccount_active_idx" ON "ResellerAccount"("active");
ALTER TABLE "ResellerAccount" ADD CONSTRAINT "ResellerAccount_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "WalletTransaction" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "reseller_id" TEXT NOT NULL,
    "type" "WalletTransactionType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "reference" TEXT,
    "idempotency_key" TEXT,
    "remarks" TEXT,
    "performed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WalletTransaction_business_id_key" ON "WalletTransaction"("business_id");
CREATE UNIQUE INDEX "WalletTransaction_idempotency_key_key" ON "WalletTransaction"("idempotency_key");
CREATE INDEX "WalletTransaction_reseller_id_created_at_idx" ON "WalletTransaction"("reseller_id", "created_at");
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_reseller_id_fkey"
    FOREIGN KEY ("reseller_id") REFERENCES "ResellerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_performed_by_id_fkey"
    FOREIGN KEY ("performed_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
