UPDATE "CustomerService" AS service
SET "original_expiry_at" = subscription."expire_date"::TIMESTAMP(3),
    "effective_cutoff_at" = (
        subscription."expire_date" + COALESCE(subscription."grace_period_days", 3)
    )::TIMESTAMP(3)
FROM "Subscription" AS subscription
WHERE service."subscription_id" = subscription."id"
  AND subscription."expire_date" IS NOT NULL;
