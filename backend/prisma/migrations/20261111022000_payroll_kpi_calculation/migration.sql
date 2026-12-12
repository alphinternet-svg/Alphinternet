CREATE TABLE "HrmsPayrollPolicy" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "work_start_time" TEXT NOT NULL DEFAULT '09:00',
    "late_grace_minutes" INTEGER NOT NULL DEFAULT 10,
    "late_deduction_per_day" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "commission_per_sale" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrmsPayrollPolicy_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Payroll"
ADD COLUMN "commission_sales_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "commission_rate" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN "late_days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "late_deduction_rate" DECIMAL(12,2) NOT NULL DEFAULT 0;
