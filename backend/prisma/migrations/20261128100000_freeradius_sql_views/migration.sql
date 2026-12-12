ALTER TABLE "NasDevice" ADD COLUMN "secret_reference" TEXT;
ALTER TABLE "RadiusAccountingRecord" ADD COLUMN "acct_unique_id" TEXT;
CREATE UNIQUE INDEX "RadiusAccountingRecord_acct_unique_id_key" ON "RadiusAccountingRecord"("acct_unique_id");

CREATE TABLE "radacct" (
  "radacctid" BIGSERIAL PRIMARY KEY,
  "acctsessionid" TEXT NOT NULL,
  "acctuniqueid" TEXT NOT NULL,
  "username" TEXT NOT NULL,
  "groupname" TEXT,
  "realm" TEXT,
  "nasipaddress" INET NOT NULL,
  "nasport" INTEGER,
  "nasporttype" TEXT,
  "acctstarttime" TIMESTAMP(3) WITHOUT TIME ZONE,
  "acctupdatetime" TIMESTAMP(3) WITHOUT TIME ZONE,
  "acctstoptime" TIMESTAMP(3) WITHOUT TIME ZONE,
  "acctinterval" BIGINT,
  "acctsessiontime" BIGINT,
  "acctauthentic" TEXT,
  "connectinfo_start" TEXT,
  "connectinfo_stop" TEXT,
  "bytesreceived" BIGINT,
  "bytessent" BIGINT,
  "calledstationid" TEXT,
  "callingstationid" TEXT,
  "terminatecause" TEXT,
  "service_type" TEXT,
  "framedprotocol" TEXT,
  "framedipaddress" INET,
  "framedipv6address" INET,
  "framedipv6prefix" INET,
  "framedinterfaceid" TEXT,
  "delegatedipv6prefix" INET
);

CREATE UNIQUE INDEX "radacct_acctuniqueid_idx" ON "radacct"("acctuniqueid");
CREATE INDEX "radacct_username_acctstarttime_idx" ON "radacct"("username", "acctstarttime");
CREATE INDEX "radacct_nasipaddress_acctstarttime_idx" ON "radacct"("nasipaddress", "acctstarttime");
CREATE INDEX "radacct_acctstoptime_idx" ON "radacct"("acctstoptime") WHERE "acctstoptime" IS NULL;
CREATE INDEX "radacct_callingstationid_idx" ON "radacct"("callingstationid", "acctstarttime");

CREATE OR REPLACE VIEW "radius_aaa_policy" AS
WITH ranked_entitlements AS (
  SELECT
    entitlement.*,
    row_number() OVER (
      PARTITION BY entitlement."radius_user_id"
      ORDER BY entitlement."created_at" DESC, entitlement."id" DESC
    ) AS entitlement_rank
  FROM "RadiusEntitlement" entitlement
  WHERE entitlement."radius_user_id" IS NOT NULL
), resolved AS (
  SELECT
    radius_user."id" AS radius_user_id,
    radius_user."username",
    radius_user."password_hash",
    entitlement."id" AS entitlement_id,
    entitlement."framed_ip_address",
    entitlement."framed_ipv6_prefix",
    entitlement."delegated_ipv6_prefix",
    entitlement."radius_pool_name",
    entitlement."effective_from",
    entitlement."effective_until",
    customer_service."id" AS customer_service_id,
    customer_service."status" AS service_status,
    subscription."id" AS subscription_id,
    subscription."status" AS subscription_status,
    subscription."website_package_id",
    customer_service."package_name" AS service_package_name,
    radius_profile."id" AS radius_profile_id,
    radius_profile."name" AS profile_name,
    radius_profile."bandwidth_profile",
    radius_profile."session_timeout",
    radius_profile."ip_pool" AS profile_pool,
    radius_profile."vendor_attributes",
    radius_profile."status" AS profile_status,
    prefix_allocation."id" AS prefix_allocation_id,
    prefix_allocation."pop_id",
    prefix_allocation."status" AS prefix_status,
    prefix_allocation."customer_service_id" AS prefix_service_id,
    website_package."speed" AS package_speed,
    (
      radius_user."deleted_at" IS NULL
      AND radius_user."status" = 'ACTIVE'
      AND entitlement."id" IS NOT NULL
      AND entitlement."state" IN ('ACTIVE', 'GRACE_PERIOD')
      AND (entitlement."effective_from" IS NULL OR entitlement."effective_from" <= CURRENT_TIMESTAMP)
      AND (entitlement."effective_until" IS NULL OR entitlement."effective_until" > CURRENT_TIMESTAMP)
      AND customer_service."id" IS NOT NULL
      AND customer_service."deleted_at" IS NULL
      AND customer_service."status" IN ('ACTIVE', 'GRACE_PERIOD')
      AND (
        subscription."id" IS NULL
        OR subscription."status" IN ('ACTIVE', 'GRACE_PERIOD')
      )
      AND (radius_profile."id" IS NULL OR radius_profile."status" = 'ACTIVE')
      AND (
        prefix_allocation."id" IS NULL
        OR (
          prefix_allocation."status" = 'ALLOCATED'
          AND prefix_allocation."customer_service_id" = customer_service."id"
        )
      )
      AND radius_user."password_hash" IS NOT NULL
    ) AS authorized
  FROM "RadiusUser" radius_user
  LEFT JOIN ranked_entitlements entitlement
    ON entitlement."radius_user_id" = radius_user."id"
    AND entitlement."entitlement_rank" = 1
  LEFT JOIN LATERAL (
    SELECT service.*
    FROM "CustomerService" service
    WHERE service."id" = entitlement."customer_service_id"
      OR (
        entitlement."customer_service_id" IS NULL
        AND entitlement."subscription_id" IS NOT NULL
        AND service."subscription_id" = entitlement."subscription_id"
      )
    ORDER BY
      CASE WHEN service."id" = entitlement."customer_service_id" THEN 0 ELSE 1 END,
      service."created_at" DESC,
      service."id" DESC
    LIMIT 1
  ) customer_service ON TRUE
  LEFT JOIN "Subscription" subscription
    ON subscription."id" = customer_service."subscription_id"
  LEFT JOIN "WebsitePackage" website_package
    ON website_package."id" = subscription."website_package_id"
  LEFT JOIN "RadiusProfile" radius_profile
    ON radius_profile."id" = COALESCE(
      entitlement."radius_profile_id",
      radius_user."radius_profile_id"
    )
  LEFT JOIN "IpPrefixBlock" prefix_allocation
    ON prefix_allocation."id" = entitlement."prefix_allocation_id"
  WHERE radius_user."deleted_at" IS NULL
)
SELECT
  resolved.*,
  COALESCE(
    resolved."bandwidth_profile",
    resolved."vendor_attributes" ->> 'Mikrotik-Rate-Limit',
    resolved."package_speed",
    resolved."service_package_name",
    (
      SELECT customer_package."speed"
      FROM "CustomerPackage" customer_package
      JOIN "CustomerService" package_service
        ON package_service."customer_id" = customer_package."customer_id"
      WHERE package_service."id" = resolved."customer_service_id"
        AND customer_package."active" = TRUE
        AND customer_package."deleted_at" IS NULL
      ORDER BY customer_package."updated_at" DESC, customer_package."id" DESC
      LIMIT 1
    )
  ) AS rate_limit,
  COALESCE(resolved."radius_pool_name", resolved."profile_pool") AS pool_name
FROM resolved;

CREATE OR REPLACE VIEW "radcheck" AS
SELECT "username", 'Auth-Type' AS "attribute", ':=' AS "op", 'Reject' AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = FALSE
UNION ALL
SELECT "username", 'Crypt-Password' AS "attribute", ':=' AS "op", "password_hash" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE
  AND "password_hash" IS NOT NULL
UNION ALL
SELECT "username", 'Auth-Type' AS "attribute", ':=' AS "op", 'Reject' AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE
  AND "password_hash" IS NULL;

CREATE OR REPLACE VIEW "radreply" AS
SELECT "username", 'Framed-IP-Address' AS "attribute", ':=' AS "op", "framed_ip_address" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "framed_ip_address" IS NOT NULL
UNION ALL
SELECT "username", 'Framed-IPv6-Prefix' AS "attribute", ':=' AS "op", "framed_ipv6_prefix" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "framed_ipv6_prefix" IS NOT NULL
UNION ALL
SELECT "username", 'Delegated-IPv6-Prefix' AS "attribute", ':=' AS "op", "delegated_ipv6_prefix" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "delegated_ipv6_prefix" IS NOT NULL
UNION ALL
SELECT "username", 'Pool-Name' AS "attribute", ':=' AS "op", "pool_name" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "pool_name" IS NOT NULL
UNION ALL
SELECT "username", 'Mikrotik-Rate-Limit' AS "attribute", ':=' AS "op", "rate_limit" AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "rate_limit" IS NOT NULL
UNION ALL
SELECT "username", 'Session-Timeout' AS "attribute", ':=' AS "op", "session_timeout"::TEXT AS "value"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "session_timeout" IS NOT NULL;

CREATE OR REPLACE VIEW "radusergroup" AS
SELECT "username", "profile_name" AS "groupname", 1 AS "priority"
FROM "radius_aaa_policy"
WHERE "authorized" = TRUE AND "profile_name" IS NOT NULL;

CREATE OR REPLACE VIEW "nas" AS
SELECT
  "identifier" AS "nasname",
  "name" AS "shortname",
  lower("vendor") AS "type",
  0 AS "ports",
  NULL::TEXT AS "secret",
  NULL::TEXT AS "server",
  NULL::TEXT AS "community",
  "name" AS "description"
FROM "NasDevice"
WHERE "enabled" = TRUE AND "status" = 'ACTIVE';
