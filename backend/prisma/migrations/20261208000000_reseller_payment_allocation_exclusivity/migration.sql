CREATE UNIQUE INDEX "ResellerWalletTransaction_payment_reference_key"
ON "ResellerWalletTransaction" ("reference_id")
WHERE "reference_type" = 'PAYMENT' AND "reference_id" IS NOT NULL;
