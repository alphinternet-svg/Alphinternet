ALTER TABLE "PaymentIntent"
ADD COLUMN "duration_months" INTEGER NOT NULL DEFAULT 1;

ALTER TYPE "PaymentIntentStatus" ADD VALUE IF NOT EXISTS 'NEEDS_RECONCILIATION';
ALTER TYPE "PaymentIntentStatus" ADD VALUE IF NOT EXISTS 'REFUND_PENDING';
ALTER TABLE "PaymentIntent"
ADD COLUMN "reconciliation_reason" TEXT,
ADD COLUMN "provider_checked_at" TIMESTAMP(3);

ALTER TABLE "Customer"
ADD COLUMN "tin_number" TEXT,
ADD COLUMN "bin_number" TEXT;

UPDATE "PaymentIntent" AS pi
SET "duration_months" = CASE upper(replace(replace(trim(s."billing_cycle"), '_', ' '), '-', ' '))
    WHEN 'MONTH' THEN 1
    WHEN 'MONTHLY' THEN 1
    WHEN '1M' THEN 1
    WHEN 'BIMONTHLY' THEN 2
    WHEN '2 MONTHS' THEN 2
    WHEN 'QUARTERLY' THEN 3
    WHEN '3 MONTHS' THEN 3
    WHEN '3M' THEN 3
    WHEN 'SEMIANNUAL' THEN 6
    WHEN '6 MONTHS' THEN 6
    WHEN '6M' THEN 6
    WHEN 'ANNUAL' THEN 12
    WHEN 'YEARLY' THEN 12
    WHEN '12 MONTHS' THEN 12
    WHEN '12M' THEN 12
    ELSE 1
  END
FROM "Subscription" AS s
WHERE pi."invoice_id" IN (
  SELECT i."id" FROM "Invoice" AS i WHERE i."subscription_id" = s."id"
);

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
    ) THEN
      RAISE EXCEPTION 'Issued tax invoice financial and identity fields are immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE UNIQUE INDEX "ResellerWalletTransaction_payment_reference_key"
ON "ResellerWalletTransaction" ("reference_id")
WHERE "reference_type" = 'PAYMENT' AND "reference_id" IS NOT NULL;

CREATE OR REPLACE FUNCTION prevent_payment_double_funding()
RETURNS TRIGGER AS $$
DECLARE
  payment_id TEXT;
BEGIN
  IF TG_TABLE_NAME = 'PaymentAllocation' THEN
    payment_id := NEW."payment_id";
  ELSIF NEW."reference_type" = 'PAYMENT' THEN
    payment_id := NEW."reference_id";
  ELSE
    RETURN NEW;
  END IF;

  PERFORM "id" FROM "Payment" WHERE "id" = payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A settled payment is required for payment funding';
  END IF;

  IF TG_TABLE_NAME = 'PaymentAllocation' THEN
    IF EXISTS (
      SELECT 1 FROM "ResellerWalletTransaction"
      WHERE "reference_type" = 'PAYMENT' AND "reference_id" = payment_id
    ) THEN
      RAISE EXCEPTION 'A payment funding a reseller wallet cannot be allocated to an invoice';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1 FROM "PaymentAllocation" WHERE "payment_id" = payment_id
    ) OR EXISTS (
      SELECT 1 FROM "PaymentIntent"
      WHERE "payment_id" = payment_id AND "invoice_id" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'A payment allocated to an invoice cannot fund a reseller wallet';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PaymentAllocation_prevent_wallet_reuse"
BEFORE INSERT OR UPDATE OF "payment_id" ON "PaymentAllocation"
FOR EACH ROW EXECUTE FUNCTION prevent_payment_double_funding();

CREATE TRIGGER "ResellerWalletTransaction_prevent_invoice_reuse"
BEFORE INSERT OR UPDATE OF "reference_type", "reference_id"
ON "ResellerWalletTransaction"
FOR EACH ROW EXECUTE FUNCTION prevent_payment_double_funding();

ALTER TABLE "InventoryStock"
ADD CONSTRAINT "InventoryStock_on_hand_reserved_nonnegative_check"
CHECK ("on_hand" >= 0 AND "reserved" >= 0 AND "reserved" <= "on_hand");

ALTER TABLE "ProvisioningTask"
ADD COLUMN "lease_token" UUID,
ADD COLUMN "lease_heartbeat_at" TIMESTAMP(3);
