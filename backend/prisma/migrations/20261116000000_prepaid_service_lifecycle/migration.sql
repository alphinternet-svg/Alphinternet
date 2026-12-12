BEGIN;

CREATE TYPE "ServiceLifecycleStatus" AS ENUM (
    'PENDING_ACTIVATION',
    'ACTIVE',
    'GRACE_PERIOD',
    'SUSPENDED',
    'TERMINATED'
);
CREATE TYPE "BillingEventType" AS ENUM (
    'CYCLE_EVALUATED',
    'GRACE_ENTERED',
    'AUTO_SUSPENDED',
    'PAYMENT_REACTIVATED',
    'MANUAL_EXTENSION'
);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "CustomerService"
        WHERE "status" IS NOT NULL
          AND "status" NOT IN (
              'PENDING', 'PENDING_ACTIVATION', 'ACTIVE', 'GRACE_PERIOD',
              'SUSPENDED', 'TERMINATED', 'INACTIVE', 'EXPIRED', 'CANCELLED'
          )
    ) THEN
        RAISE EXCEPTION 'CustomerService contains an unsupported status; resolve values before applying lifecycle migration.';
    END IF;
END
$$;

ALTER TABLE "CustomerService"
    ADD COLUMN "billing_policy_id" TEXT,
    ADD COLUMN "original_expiry_at" TIMESTAMP(3),
    ADD COLUMN "effective_cutoff_at" TIMESTAMP(3),
    ADD COLUMN "grace_granted_at" TIMESTAMP(3),
    ADD COLUMN "suspended_at" TIMESTAMP(3),
    ADD COLUMN "last_billed_cycle_key" TEXT;

UPDATE "CustomerService" AS service
SET "original_expiry_at" = COALESCE(subscription."original_expire_date", subscription."expire_date")::TIMESTAMP(3),
    "effective_cutoff_at" = (
        COALESCE(subscription."original_expire_date", subscription."expire_date")
        + COALESCE(subscription."grace_period_days", 3)
    )::TIMESTAMP(3)
FROM "Subscription" AS subscription
WHERE service."subscription_id" = subscription."id"
  AND COALESCE(subscription."original_expire_date", subscription."expire_date") IS NOT NULL;

ALTER TABLE "CustomerService"
    ALTER COLUMN "status" TYPE "ServiceLifecycleStatus"
    USING (
        CASE
            WHEN "status" = 'PENDING' THEN 'PENDING_ACTIVATION'
            WHEN "status" IN ('INACTIVE', 'EXPIRED', 'CANCELLED') THEN 'TERMINATED'
            ELSE "status"
        END
    )::"ServiceLifecycleStatus";

CREATE TABLE "BillingPolicy" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "grace_period_days" INTEGER NOT NULL DEFAULT 3,
    "auto_suspend_enabled" BOOLEAN NOT NULL DEFAULT true,
    "reminder_days_before" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BillingPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BillingLifecycleEvent" (
    "id" TEXT NOT NULL,
    "service_id" TEXT NOT NULL,
    "event_type" "BillingEventType" NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,
    CONSTRAINT "BillingLifecycleEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BillingPolicy_business_id_key" ON "BillingPolicy"("business_id");
CREATE UNIQUE INDEX "BillingLifecycleEvent_idempotency_key_key"
    ON "BillingLifecycleEvent"("idempotency_key");
CREATE INDEX "BillingLifecycleEvent_service_id_occurred_at_idx"
    ON "BillingLifecycleEvent"("service_id", "occurred_at");
CREATE INDEX "BillingLifecycleEvent_event_type_occurred_at_idx"
    ON "BillingLifecycleEvent"("event_type", "occurred_at");
CREATE INDEX "CustomerService_status_effective_cutoff_at_idx"
    ON "CustomerService"("status", "effective_cutoff_at");
CREATE INDEX "CustomerService_status_original_expiry_at_idx"
    ON "CustomerService"("status", "original_expiry_at");

ALTER TABLE "CustomerService"
    ADD CONSTRAINT "CustomerService_billing_policy_id_fkey"
        FOREIGN KEY ("billing_policy_id") REFERENCES "BillingPolicy"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "BillingLifecycleEvent"
    ADD CONSTRAINT "BillingLifecycleEvent_service_id_fkey"
        FOREIGN KEY ("service_id") REFERENCES "CustomerService"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
