DROP VIEW "radusergroup";
DROP VIEW "radreply";
DROP VIEW "radcheck";

CREATE VIEW "radcheck" AS
SELECT
  row_number() OVER ()::BIGINT AS "id",
  checks.*
FROM (
  SELECT "username", 'Auth-Type' AS "attribute", ':=' AS "op", 'Reject' AS "value"
  FROM "radius_aaa_policy"
  WHERE "authorized" = FALSE
  UNION ALL
  SELECT "username", 'Crypt-Password' AS "attribute", ':=' AS "op", "password_hash" AS "value"
  FROM "radius_aaa_policy"
  WHERE "authorized" = TRUE AND "password_hash" IS NOT NULL
  UNION ALL
  SELECT "username", 'Auth-Type' AS "attribute", ':=' AS "op", 'Reject' AS "value"
  FROM "radius_aaa_policy"
  WHERE "authorized" = TRUE AND "password_hash" IS NULL
) checks;

CREATE VIEW "radreply" AS
SELECT
  row_number() OVER ()::BIGINT AS "id",
  replies.*
FROM (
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
  WHERE "authorized" = TRUE AND "session_timeout" IS NOT NULL
) replies;

CREATE VIEW "radusergroup" AS
SELECT
  row_number() OVER ()::BIGINT AS "id",
  groups.*
FROM (
  SELECT "username", "profile_name" AS "groupname", 1 AS "priority"
  FROM "radius_aaa_policy"
  WHERE "authorized" = TRUE AND "profile_name" IS NOT NULL
) groups;
