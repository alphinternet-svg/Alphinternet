ALTER TABLE "FieldExpenseRequisition" ADD COLUMN "idempotency_key" TEXT;
CREATE UNIQUE INDEX "FieldExpenseRequisition_idempotency_key_key"
  ON "FieldExpenseRequisition"("idempotency_key");
