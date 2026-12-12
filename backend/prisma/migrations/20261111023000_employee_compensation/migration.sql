CREATE TABLE "EmployeeCompensation" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "effective_from" DATE NOT NULL,
    "basic_salary" DECIMAL(12,2) NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmployeeCompensation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmployeeCompensation_employee_id_effective_from_key"
    ON "EmployeeCompensation"("employee_id", "effective_from");
CREATE INDEX "EmployeeCompensation_employee_id_effective_from_idx"
    ON "EmployeeCompensation"("employee_id", "effective_from");
ALTER TABLE "EmployeeCompensation" ADD CONSTRAINT "EmployeeCompensation_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;
