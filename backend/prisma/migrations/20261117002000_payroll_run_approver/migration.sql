ALTER TABLE "PayrollRun"
  ADD CONSTRAINT "PayrollRun_approved_by_id_fkey"
  FOREIGN KEY ("approved_by_id") REFERENCES "Employee"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
