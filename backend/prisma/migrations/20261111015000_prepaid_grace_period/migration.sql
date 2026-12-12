ALTER TABLE "Subscription"
    ADD COLUMN "expire_date" DATE,
    ADD COLUMN "original_expire_date" DATE,
    ADD COLUMN "grace_period_days" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "CustomerService" ADD COLUMN "subscription_id" TEXT;
CREATE INDEX "CustomerService_subscription_id_idx" ON "CustomerService"("subscription_id");
ALTER TABLE "CustomerService" ADD CONSTRAINT "CustomerService_subscription_id_fkey"
    FOREIGN KEY ("subscription_id") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
