ALTER TABLE "Invoice"
ADD COLUMN "buyer_name" TEXT,
ADD COLUMN "buyer_tin" TEXT,
ADD COLUMN "buyer_bin" TEXT,
ADD COLUMN "buyer_address" TEXT,
ADD COLUMN "billing_period_snapshot" TEXT,
ADD COLUMN "service_snapshot" JSONB;

UPDATE "Invoice"
SET
  "buyer_name" = "tax_snapshot" #>> '{invoice,buyer,name}',
  "buyer_tin" = "tax_snapshot" #>> '{invoice,buyer,tin}',
  "buyer_bin" = "tax_snapshot" #>> '{invoice,buyer,bin}',
  "buyer_address" = "tax_snapshot" #>> '{invoice,buyer,address}',
  "billing_period_snapshot" = "tax_snapshot" #>> '{invoice,period}',
  "service_snapshot" = "tax_snapshot" #> '{invoice,service}'
WHERE "tax_issued_at" IS NOT NULL
  AND "tax_snapshot" IS NOT NULL;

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
      NEW."business_id" IS DISTINCT FROM OLD."business_id"
      OR NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
      OR NEW."subscription_id" IS DISTINCT FROM OLD."subscription_id"
      OR NEW."period" IS DISTINCT FROM OLD."period"
      OR NEW."amount" IS DISTINCT FROM OLD."amount"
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
      OR NEW."buyer_name" IS DISTINCT FROM OLD."buyer_name"
      OR NEW."buyer_tin" IS DISTINCT FROM OLD."buyer_tin"
      OR NEW."buyer_bin" IS DISTINCT FROM OLD."buyer_bin"
      OR NEW."buyer_address" IS DISTINCT FROM OLD."buyer_address"
      OR NEW."billing_period_snapshot" IS DISTINCT FROM OLD."billing_period_snapshot"
      OR NEW."service_snapshot" IS DISTINCT FROM OLD."service_snapshot"
    ) THEN
      RAISE EXCEPTION 'Issued tax invoice financial fields are immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
