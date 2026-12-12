CREATE TABLE "TaxProfile" (
  "id" TEXT NOT NULL,
  "business_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "vat_rate" DECIMAL(9,6) NOT NULL DEFAULT 0,
  "sd_rate" DECIMAL(9,6) NOT NULL DEFAULT 0,
  "levy_rate" DECIMAL(9,6) NOT NULL DEFAULT 0,
  "vat_on_sd" BOOLEAN NOT NULL DEFAULT true,
  "invoice_prefix" TEXT NOT NULL DEFAULT 'TAX',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TaxProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FiscalInvoiceSequence" (
  "id" TEXT NOT NULL,
  "tax_profile_id" TEXT NOT NULL,
  "fiscal_year" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "next_number" BIGINT NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FiscalInvoiceSequence_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Invoice"
  ADD COLUMN "adjustment" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "taxable_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "sd_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "vat_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "levy_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "tax_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "tax_profile_id" TEXT,
  ADD COLUMN "tax_pricing_mode" TEXT,
  ADD COLUMN "fiscal_year" TEXT,
  ADD COLUMN "tax_invoice_number" TEXT,
  ADD COLUMN "tax_snapshot" JSONB,
  ADD COLUMN "tax_issued_at" TIMESTAMP(3);

ALTER TABLE "InvoiceItem"
  ADD COLUMN "taxable_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "sd_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "vat_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "levy_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "tax_amount" DECIMAL(65,30) NOT NULL DEFAULT 0,
  ADD COLUMN "tax_pricing_mode" TEXT,
  ADD COLUMN "tax_snapshot" JSONB;

CREATE UNIQUE INDEX "TaxProfile_business_id_key" ON "TaxProfile"("business_id");
CREATE INDEX "TaxProfile_active_name_idx" ON "TaxProfile"("active", "name");
CREATE UNIQUE INDEX "FiscalInvoiceSequence_tax_profile_id_fiscal_year_key" ON "FiscalInvoiceSequence"("tax_profile_id", "fiscal_year");
CREATE UNIQUE INDEX "Invoice_tax_invoice_number_key" ON "Invoice"("tax_invoice_number");
CREATE INDEX "Invoice_tax_profile_id_fiscal_year_idx" ON "Invoice"("tax_profile_id", "fiscal_year");
CREATE INDEX "InvoiceItem_invoice_id_idx" ON "InvoiceItem"("invoice_id");

ALTER TABLE "FiscalInvoiceSequence"
  ADD CONSTRAINT "FiscalInvoiceSequence_tax_profile_id_fkey"
  FOREIGN KEY ("tax_profile_id") REFERENCES "TaxProfile"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Invoice"
  ADD CONSTRAINT "Invoice_tax_profile_id_fkey"
  FOREIGN KEY ("tax_profile_id") REFERENCES "TaxProfile"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION prevent_issued_tax_invoice_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."tax_issued_at" IS NOT NULL OR OLD."tax_invoice_number" IS NOT NULL THEN
      RAISE EXCEPTION 'Issued tax invoices cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."tax_issued_at" IS NOT NULL OR OLD."tax_invoice_number" IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND (
      NEW."amount" IS DISTINCT FROM OLD."amount"
      OR NEW."discount" IS DISTINCT FROM OLD."discount"
      OR NEW."adjustment" IS DISTINCT FROM OLD."adjustment"
      OR NEW."taxable_amount" IS DISTINCT FROM OLD."taxable_amount"
      OR NEW."sd_amount" IS DISTINCT FROM OLD."sd_amount"
      OR NEW."vat_amount" IS DISTINCT FROM OLD."vat_amount"
      OR NEW."levy_amount" IS DISTINCT FROM OLD."levy_amount"
      OR NEW."tax_amount" IS DISTINCT FROM OLD."tax_amount"
      OR NEW."total" IS DISTINCT FROM OLD."total"
      OR NEW."tax_profile_id" IS DISTINCT FROM OLD."tax_profile_id"
      OR NEW."tax_pricing_mode" IS DISTINCT FROM OLD."tax_pricing_mode"
      OR NEW."fiscal_year" IS DISTINCT FROM OLD."fiscal_year"
      OR NEW."tax_invoice_number" IS DISTINCT FROM OLD."tax_invoice_number"
      OR NEW."tax_snapshot" IS DISTINCT FROM OLD."tax_snapshot"
      OR NEW."tax_issued_at" IS DISTINCT FROM OLD."tax_issued_at"
    ) THEN
      RAISE EXCEPTION 'Issued tax invoice financial fields are immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Invoice_issued_tax_immutable"
BEFORE UPDATE OR DELETE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION prevent_issued_tax_invoice_mutation();

CREATE OR REPLACE FUNCTION prevent_issued_tax_invoice_item_mutation()
RETURNS TRIGGER AS $$
DECLARE
  issued BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT EXISTS (
      SELECT 1 FROM "Invoice"
      WHERE "id" = NEW."invoice_id"
        AND ("tax_issued_at" IS NOT NULL OR "tax_invoice_number" IS NOT NULL)
    ) INTO issued;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM "Invoice"
      WHERE "id" = OLD."invoice_id"
        AND ("tax_issued_at" IS NOT NULL OR "tax_invoice_number" IS NOT NULL)
    ) INTO issued;
  END IF;

  IF issued THEN
    RAISE EXCEPTION 'Issued tax invoice line items are immutable';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "InvoiceItem_issued_tax_immutable"
BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceItem"
FOR EACH ROW EXECUTE FUNCTION prevent_issued_tax_invoice_item_mutation();
