ALTER TABLE "TaxProfile"
ADD COLUMN "legal_name" TEXT,
ADD COLUMN "registered_address" TEXT,
ADD COLUMN "bin_number" TEXT;

ALTER TABLE "FiscalInvoiceSequence"
ADD COLUMN "credit_note_next_number" BIGINT NOT NULL DEFAULT 1;

CREATE TABLE "CreditNote" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "credit_note_number" TEXT NOT NULL,
    "fiscal_year" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "adjustment_amount" DECIMAL(18,2) NOT NULL,
    "original_tax_invoice_number" TEXT NOT NULL,
    "tax_snapshot" JSONB,
    "created_by_employee_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditNote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CreditNote_credit_note_number_key" ON "CreditNote"("credit_note_number");
CREATE INDEX "CreditNote_invoice_id_created_at_idx" ON "CreditNote"("invoice_id", "created_at");
CREATE INDEX "CreditNote_fiscal_year_credit_note_number_idx" ON "CreditNote"("fiscal_year", "credit_note_number");

ALTER TABLE "CreditNote"
ADD CONSTRAINT "CreditNote_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION prevent_credit_note_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Issued credit notes are immutable and cannot be updated or deleted.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER credit_note_no_update
BEFORE UPDATE ON "CreditNote"
FOR EACH ROW EXECUTE FUNCTION prevent_credit_note_mutation();

CREATE TRIGGER credit_note_no_delete
BEFORE DELETE ON "CreditNote"
FOR EACH ROW EXECUTE FUNCTION prevent_credit_note_mutation();
