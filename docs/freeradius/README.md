# FreeRADIUS direct SQL and AAA cache

The production authorization path lets FreeRADIUS read PostgreSQL views directly. A PPPoE authentication does not pass through the Express API. The Node.js RADIUS API uses a separate Redis-backed AAA cache for lifecycle operations and REST authentication/authorization.

## Database objects

Migration `20261128100000_freeradius_sql_views` creates:

- `radcheck`: `Crypt-Password` for authorized identities and `Auth-Type := Reject` for suspended, terminated, disabled, expired, unentitled, or otherwise unauthorized identities. An active identity without a password hash is also rejected by the direct SQL path.
- `radreply`: static IPv4, framed/delegated IPv6, pool, rate-limit, and session-timeout attributes.
- `radusergroup`: the active RADIUS profile name and priority.
- `radacct`: FreeRADIUS accounting rows with a unique `acctuniqueid`, username/NAS/start-time indexes, and a partial open-session index.
- `nas`: enabled, active NAS inventory synchronized from `NasDevice`.

Migration `20261128112000_freeradius_view_ids` adds generated `BIGINT` IDs to the authorization views for compatibility with standard `rlm_sql` queries.

Authorization is derived from the newest `RadiusEntitlement`, its customer service, subscription/package, RADIUS profile, and optional allocated prefix. Only `ACTIVE` and `GRACE_PERIOD` service/entitlement states authorize. Lifecycle, profile, effective-date, deletion, and prefix-state checks fail closed.

## Recommended NAS secret boundary

`NasDevice.shared_secret_hash` is a bcrypt audit hash, not a usable FreeRADIUS shared secret. The shared `nas` view therefore projects `secret` as `NULL`; it must never treat that hash as plaintext.

Use one of these deployment patterns:

1. Generate a tightly permissioned `clients.conf` from the organization's secret manager. Keep `read_clients = no` in `rlm_sql`; the SQL `nas` view remains inventory/reporting data.
2. Maintain a deployment-specific, access-controlled NAS relation containing retrievable shared secrets and point `rlm_sql` at it with `read_clients = yes`. Do not add plaintext secrets to the shared Prisma schema or migrations.

`NasDevice.secret_reference` stores the secret-manager reference. Rotate NAS secrets through that system and reload/restart FreeRADIUS clients as required by the installed version.

## Least-privilege database role

Create a dedicated FreeRADIUS PostgreSQL role. It needs:

- `SELECT` on `radcheck`, `radreply`, `radusergroup`, and, if used for client lookup, the secure NAS relation;
- `SELECT`, `INSERT`, and `UPDATE` on `radacct`;
- `USAGE`/`SELECT` on the `radacct_radacctid_seq` sequence;
- `CONNECT` on the application database.

It does not need access to `RadiusUser`, password hashes, customer tables, tax tables, or the Prisma migration role. Use TLS and a secret-managed database password.

## Primary/replica guidance

FreeRADIUS authorization must read the PostgreSQL primary, or a synchronous/verified zero-lag replica with an enforced lag bound. An asynchronous read replica can briefly retain `ACTIVE` state after suspension and is therefore unsafe for the fail-closed authorization views. The Node.js Redis invalidation path does not protect FreeRADIUS's direct SQL reads.

Accounting writes must target the primary. Read replicas are appropriate for reporting, `radacct` analytics, and capacity dashboards after their expected lag is accepted. Keep every FreeRADIUS instance pointed at the same authorization source of truth and include replica health/lag in deployment monitoring.

Example grants, adjusted for the actual role/database names:

```sql
GRANT CONNECT ON DATABASE alphinternet TO freeradius;
GRANT USAGE ON SCHEMA public TO freeradius;
GRANT SELECT ON radcheck, radreply, radusergroup, nas TO freeradius;
GRANT SELECT, INSERT, UPDATE ON radacct TO freeradius;
GRANT USAGE, SELECT ON SEQUENCE radacct_radacctid_seq TO freeradius;
```

## rlm_sql configuration

Start from the PostgreSQL SQL module shipped with the installed FreeRADIUS version. The accompanying `rlm-sql-postgresql.conf.example` maps the module to these views and supplies accounting queries for the `radacct` schema.

Important settings:

- `driver = "rlm_sql_postgresql"` and `dialect = "postgresql"`;
- `read_clients = no` when NAS clients are supplied by `clients.conf` or a secret manager;
- escaped `%{SQL-User-Name}` in authorization queries;
- `Acct-Unique-Session-Id` stored in `acctuniqueid` for idempotent accounting identity;
- `sql` listed in `authorize`, `accounting`, and any required session/accounting sections.

Do not enable both SQL client lookup and an independently generated `clients.conf` for the same NAS without a deliberate source-of-truth policy.

## Redis AAA hot cache

The Node.js cache stores `aaa:user:<username>` JSON profiles containing lifecycle status, password-hash reference/value, service/POP/profile identity, rate limit, static IPv4, framed/delegated IPv6, pool, and vendor attributes.

Configuration:

- `REDIS_URL`: Redis URL. Empty means deterministic in-memory fallback.
- `AAA_CACHE_TTL_SECONDS`: TTL, default 60 seconds.
- `AAA_CACHE_TIMEOUT_MS`: connection/command bound, default 150 ms.

Redis is authoritative when configured and reachable. Process memory is used only when Redis is unavailable, so a stale local profile cannot override a cross-instance Redis invalidation. Connections are lazy, offline queueing is disabled, and command failures fall back without failing an already-committed billing/provisioning transaction.

Cache refresh/invalidation runs after database commit for entitlement changes, profile/rate-limit changes, grace/suspension, verified payment fulfillment, prepaid renewal, provisioning transitions/reconciliation, package changes, and IP prefix delegation/release. Cache failure is best-effort; PostgreSQL remains the authorization source of truth and the TTL bounds staleness.

Protect Redis with authentication, TLS, network ACLs, and no unnecessary persistence. Cached values include password hashes and must be treated as credentials.

## Buffered accounting endpoint

`POST /api/v1/radius/accounting/batch` accepts up to `RADIUS_ACCOUNTING_BATCH_MAX` records (default 500). It sits behind the existing employee session/RBAC middleware and requires `radius.update`.

Records are inserted into `RadiusAccountingRecord`; repeated `acctUniqueId` values are skipped. START/INTERIM_UPDATE/STOP records also maintain `RadiusAccountSession`. This endpoint is a buffered ingestion path for application-side accounting data; it does not replace FreeRADIUS's direct writes to `radacct`.

## Local verification

With the database migrations applied and `RADIUS_DATA_SOURCE=database`:

```bash
npx prisma validate
npm run build
npx tsx --test --test-concurrency=1 tests/freeradius-and-tax-invoice.test.ts
```

The integration test covers direct SQL authorization/replies, NAS projection, accounting indexes/uniqueness, memory-cache fallback and warm reads, authenticated batch replay, tax calculations, and concurrent gapless tax invoice numbering. It does not start FreeRADIUS or contact a NAS.
