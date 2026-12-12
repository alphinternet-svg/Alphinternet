CREATE TABLE "DepartmentRoster" (
    "id" TEXT NOT NULL,
    "department_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "work_date" DATE NOT NULL,
    "shift_name" VARCHAR(80) NOT NULL,
    "start_time" VARCHAR(5),
    "end_time" VARCHAR(5),
    "notes" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DepartmentRoster_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DepartmentRoster_employee_id_work_date_key"
ON "DepartmentRoster"("employee_id", "work_date");

CREATE INDEX "DepartmentRoster_department_id_work_date_idx"
ON "DepartmentRoster"("department_id", "work_date");

ALTER TABLE "DepartmentRoster"
ADD CONSTRAINT "DepartmentRoster_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "Department"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DepartmentRoster"
ADD CONSTRAINT "DepartmentRoster_employee_id_fkey"
FOREIGN KEY ("employee_id") REFERENCES "Employee"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DepartmentRoster"
ADD CONSTRAINT "DepartmentRoster_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
