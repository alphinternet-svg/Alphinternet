# ISP Operations Platform Implementation Roadmap

## Objective

Deliver the requested ISP operations platform using the repository's existing Node.js/Express API, PostgreSQL/Prisma data layer, and React/TanStack frontend. Keep the existing application operational while closing the feature gaps described in the platform requirements.

The current working tree contains extensive uncommitted application work. Preserve it; do not reset, rebase, or overwrite unrelated user changes.

## Current baseline

- Employee login/session authentication and permission-based RBAC exist. Federated SSO (SAML/OIDC) and final role/department provisioning remain outstanding.
- Leads, lead conversion, customer records, packages, billing records, payment records, tickets, escalation history, field jobs, inventory, IPAM, RADIUS, provisioning tasks, incidents, OLT/ONU inventory, Zabbix monitoring, and customer portal foundations exist.
- The public connection form currently submits through the employee-protected leads API. A dedicated, safely validated public connection-request workflow is needed.
- The current Prisma schema has materially more than the proposed 27 entities; extend the existing domain rather than replacing it with a duplicate schema.
- Existing live integrations require environment configuration and reachable third-party equipment. Code-level tests cannot prove production connectivity.
- At baseline, attendance, leave, payroll, employee assets, reseller wallets/sub-clients, full grace-period date logic, scheduled billing enforcement, and measured optical-power monitoring were not established. Initial HRMS/reseller foundations and the subsequent payroll, expense, and custody workflows are documented below.

## Delivery phases

### Phase 0 — Baseline and delivery controls

- Preserve the current worktree and document the implementation order.
- Validate the Prisma schema, backend build/tests, and frontend build/lint to establish the actual baseline.
- Record environment-dependent checks separately from local automated checks.

**Exit criteria:** Baseline commands have known results; database migrations are additive and reproducible.

### Phase 1 — Identity, access, and HRMS

- Complete the dynamic RBAC permission catalogue and seed the nine requested role/department profiles. Keep permissions server-enforced; frontend visibility is not an authorization boundary.
- Add configurable SSO (OIDC or SAML) only after provider, callback, and account-linking behavior is defined; preserve password login for controlled bootstrap/recovery.
- Add attendance (GPS/mobile and office-IP evidence), leave requests/approvals, employee assets, and payroll calculation records.
- Store attendance source and location evidence with least privilege and retention controls. Payroll changes and approvals must be audited.
- Implement server-side authorization, validation, audit logs, migrations, tests, and admin screens for each workflow.

**Exit criteria:** Each permitted role can perform only its assigned operations; payroll totals and deductions are reproducible and audited.

### Phase 2 — CRM and connection onboarding

- Replace the public form's employee-protected lead submission with a dedicated public connection-request endpoint.
- Persist a connection request linked to its lead, selected package, requested address/date, POP, assigned technician, and workflow status.
- Implement reviewed status transitions, installation scheduling/completion, and transactional creation of customer/service records.
- Enqueue idempotent RADIUS/MikroTik provisioning after successful installation; expose task status and retry/error state instead of claiming provisioning succeeded before a device confirms it.

**Exit criteria:** Website request → lead → assignment → installation → customer/service → confirmed provisioning is traceable, repeat-safe, and tested.

### Phase 3 — Prepaid billing and reseller finance

- Add explicit service expiry/original-expiry and grace-period policy fields.
- Implement date-to-date billing from the original expiry date, including the requested rule that grace does not shift the renewal anchor.
- Add an idempotent scheduled worker for due invoices, suspension, grace, payment reconciliation, and reconnection. Make timezone and retry behavior explicit.
- Add reseller/sub-client relationships, wallet ledger transactions, and atomic balance updates; do not treat a mutable balance as the financial source of truth.

**Exit criteria:** Boundary dates, duplicate jobs, partial payment, grace, rollback, and retries have automated tests; wallet transactions balance.

### Phase 4 — Helpdesk, escalations, and inventory

- Complete support → POP/NOC → field technician → support verification → closure flows.
- Add explicit master/child incident/ticket relationships and controlled bulk updates for shared outages.
- Complete assignment history, SLA timers/escalation rules, customer confirmation, stock reservation/issue/return, and admin views.

**Exit criteria:** End-to-end ticket state and stock movement histories are auditable and covered by transition tests.

### Phase 5 — Network and NMS automation

- Define vendor/device integration boundaries and protect SNMP/RADIUS secrets.
- Implement polling/telemetry for ONU optical Rx/Tx and LOS where the device/vendor exposes those values.
- Apply configurable thresholds (including the requested -32 dBm threshold), deduplicate alerts, and link resulting incidents/tickets to affected POPs/customers.
- Complete controlled ONU authorization/release and provisioning reconciliation; require live device acknowledgements for success.

**Exit criteria:** Fixture tests cover thresholds, LOS, recovery, deduplication, and stale telemetry; live acceptance tests are run against authorized configured equipment.

### Phase 6 — Cross-module UI, operations, and release

- Complete role-aware dashboards and workflows across admin, field operations, reseller, and customer portals.
- Add integration/deployment documentation, environment validation, migration/backup procedure, operational monitoring, and access review.
- Run backend tests/build, frontend tests/build/lint, migration checks, and authorized integration acceptance tests.

**Exit criteria:** All enabled modules are reachable through their intended UI, critical workflows pass end-to-end checks, and deployment prerequisites are documented.

## Working assumptions

- Continue with the existing Node.js/Express + Prisma + PostgreSQL and React/TanStack stack. Do not introduce Django or split the frontend into microfrontends as an unrelated rewrite; re-evaluate only if a concrete deployment/team constraint requires it.
- Treat SSO as an integration requiring the organization's identity-provider metadata and policy. Never invent provider credentials or silently accept unverified identity.
- Treat billing time boundaries as an explicit organization timezone setting, not the server's local timezone.
- External integrations are not considered live until configured and verified against authorized equipment.
- Deliver each phase as a small additive migration with server/API tests before moving to the next phase.

## Execution tracking

### Phase 0 results

- Prisma schema validation: passed.
- Backend TypeScript build: passed.
- Backend test suite: passed.
- Frontend production build: passed.
- Frontend lint: failed on existing lint findings across the currently uncommitted backend/frontend files. These findings predate this roadmap and will be addressed only when directly coupled to a feature being implemented; a full lint cleanup is not part of unrelated feature work.

The initial repository assessment and phased plan are complete. Execution proceeds in dependency order; deployment-only checks remain pending until credentials and target infrastructure are available.

### Phase 2 execution started

- Added a dedicated `ConnectionRequest` record linked to a lead, requested package, installation address/date, POP, technician, and resulting customer service.
- Added an origin-checked, IP-rate-limited public submission endpoint. The employee-protected leads write endpoint is no longer used by the public connection form.
- Added a staff request list and validated workflow transitions. Completion transactionally creates/links a customer profile and pending internet service and enqueues an idempotent provisioning task.
- Added an admin queue for reviewing requests, setting POP/technician/date assignments, and advancing the workflow.
- Applied the additive connection-request migration to the local `alphinternet` development database.
- Live PPPoE/MikroTik activation is not claimed complete: onboarding tasks remain blocked until a configured package-to-RADIUS username/profile mapping is supplied. The task worker is implemented, but actual service activation and device acknowledgement still require that mapping and reachable NAS equipment.
- The public endpoint's in-process limiter is a local safeguard; production deployment must also configure an edge/API-gateway rate limit suitable for multiple backend instances.

### Phase 1 execution started

- Added additive Prisma models and a migration for attendance, leave, payroll records, employee assets, reseller accounts, wallet ledger entries, and parent-client relationships. Applied the migration to the local `alphinternet` development database.
- Added protected HRMS API routes for check-in/check-out, attendance history, leave requests/decisions, payroll record generation/payment marking, and employee asset assignment/return.
- Office-IP check-in now requires a request IP within configured `ATTENDANCE_OFFICE_IP_CIDRS`; mobile check-in requires paired GPS coordinates. Attendance check-in/check-out transitions write audit records without copying GPS coordinates into the audit payload.
- Payroll generation now calculates sales commission from distinct leads marked WON in the configured payroll month and lateness deductions from attendance check-ins, using an audited configurable work start, grace period, commission rate, and per-late-day deduction. Payroll stores the counts and rate snapshots used for reproducibility; basic salary remains an explicit payroll input.
- Added protected reseller API routes for reseller accounts, sub-clients, wallet history, and credit/debit ledger transactions. Wallet updates use serializable database transactions, a non-negative balance check, and idempotency keys.
- Added server-side RBAC permission catalogue entries, payroll/leave/wallet audit records, and database-backed integration coverage for the core workflows.
- Added the idempotent `npm run rbac:seed-isp-roles` command to synchronize API permission definitions and nine staff role templates. It preserves extra grants and never assigns roles to employees. The Reseller and End User remain on the separate customer-portal identity model; their tenant-scoped permissions are not represented as employee roles.
- Added effective-dated employee basic salaries with append-only history, a dedicated compensation permission pair, salary audit records, and payroll calculation that uses the configured rate for the selected month. A legacy manual basic amount remains accepted only when no effective salary exists; configured salary always takes precedence. Existing payroll snapshots are not recalculated.
- Verification at this Phase 1 milestone: Prisma validation and all 23 migrations applied; backend build and full suite pass (176 tests); frontend production build and focused Prettier checks pass.
- Added role-aware HRMS and reseller admin screens for attendance, leave, payroll records, employee assets, reseller accounts, wallet entries, and sub-clients. Payroll/asset assignment forms currently require staff to enter the employee ID.
- Remaining in this phase: deployment-specific office CIDRs, broader attendance policy, employee-specific commission schemes, granular permissions for additional HR workflows, SSO federation, and reviewed production-role assignments. Grant `hrms.compensation.read` and `hrms.compensation.manage` only to authorized payroll staff. Role templates are global grant scopes; assign them only through an authorized access-review process.

### Phase 3 execution started

- Added subscription expiry/original-expiry dates and configurable grace days, plus an optional subscription link for customer services. New subscriptions initialize their first expiry from the start date and billing-cycle interval.
- Added date-to-date month arithmetic that preserves the original day through short months, full-payment renewal anchored on the original expiry, and boundary tests for grace-period transitions. Pending payments no longer settle invoices or create allocations.
- Added `npm run billing:enforce`, which uses the configured `BILLING_TIME_ZONE` (default `UTC`) to move due unpaid subscriptions/invoices into grace or suspension and invoke service lifecycle enforcement.
- Added subscription expiry and grace-day visibility to the billing workspace.
- Added an additive service lifecycle migration with `ServiceLifecycleStatus`, billing policies, expiry/cutoff/grace/suspension timestamps, event history, unique idempotency keys, and expiry indexes. Existing `PENDING` services migrate to `PENDING_ACTIVATION`; the existing subscription's current expiry seeds service expiry without losing cycle dates.
- Added `runScheduledLifecycleSweep` with active-to-grace and grace-to-suspended transitions, optimistic status/date guards, transaction-scoped PostgreSQL advisory locking for multi-instance coordination, audited lifecycle events, and idempotent PPPoE provisioning tasks. It suspends local RADIUS entitlement state and queues work; it does not call router APIs directly.
- Added paid-transaction-verified renewal processing. Grace renewals anchor at the existing service expiry; renewals received after cutoff from a suspended service anchor at payment time. Replayed payment events do not extend expiry again. Existing fully paid subscription-invoice renewals now update service lifecycle dates/events and queue reactivation tasks through the same status model.
- Added protected billing-policy list/create/update and service assignment APIs, manual lifecycle sweep, prepaid renewal, and per-service lifecycle history endpoints.
- The API process now runs the lifecycle sweep at `BILLING_LIFECYCLE_INTERVAL_MS` (default 60,000 ms); set it to `0` to disable the in-process hook. The database advisory lock prevents multiple API instances from applying the same sweep concurrently. The legacy invoice runner remains available for invoice/subscription state synchronization.
- Added `npm run provisioning:run` for queued task execution with atomic claims, expiring leases, exponential retry, failure/block states, and audited transitions. Service API actions now enqueue work instead of marking tasks complete before execution; the provisioning UI retries the same task rather than creating duplicate state mutations.
- Suspension checks that the target RADIUS entitlement is suspended and only completes after live NAS disconnect acknowledgements for active sessions. A simulated response is treated as a retryable failure. If no sessions exist, the suspended RADIUS authorization is verified and no disconnect is needed.
- Reactivation completes after active RADIUS user/entitlement state is verified; the NAS will reconnect on a later authentication, which is not represented as a live device acknowledgement. Activation is blocked until an active RADIUS user with a configured password hash and active profile is mapped. Package-change tasks now update `Mikrotik-Rate-Limit` reply attributes and dispatch RFC 5176 CoA (with PoD / `ACK_PENDING_RECONNECT` fallback).
- Deployments must schedule `npm run provisioning:run` regularly (for example, once per minute). If the API hook is disabled, schedule `npm run billing:enforce` for invoice/subscription updates and an invocation of the lifecycle sweep through the protected billing API. Live suspension acknowledgements still require `RADIUS_COA_DATA_SOURCE=live` and validated NAS credentials.
- Activation now fails transactionally unless that customer's RADIUS identity already has credentials and an active profile; a supplied subscription must also belong to the same customer. This prevents customer/service records from becoming active before AAA is usable.
- Database-backed RADIUS authentication rejects identities without a password hash, and the worker verifies active profiles and credentials before reporting activation ready.
- Regression verification for these safeguards: backend build and 43 focused provisioning/RADIUS tests pass; the frontend production build passes. No live NAS activation was performed.

### Phase 4 execution started

- Added a master/child incident relationship for shared fiber outages, with controlled one-level linking, safe unlinking, audit records, and child/master context in incident reads.
- Applied the additive incident hierarchy migration locally and tested repeat linking, invalid nesting/self-links, and unlink behavior.
- Added the admin incident view for browsing SLA context and linking/unlinking child incidents from a master outage.
- Added one-level master/child ticket linking for physical outage tickets, with self/nesting checks, audit records, API and admin workspace actions, and integration tests.
- Applied the additive ticket hierarchy migration locally. Backend build and ticket workflow integration tests pass.
- Added ticket response and resolution deadlines derived from the active priority-matched SLA policy, plus first customer-visible response tracking.
- Added scheduled SLA enforcement that records each response/resolution breach once, audits the event, and advances tickets through ordered, elapsed-time escalation tiers. Logical tickets default to NOC L2; physical tickets default to POP Engineer unless a support stage is explicitly configured. Missing/inactive targets leave the breach visible and report an unavailability count rather than pretending escalation succeeded.
- Added response/resolution due and breach indicators to the live ticket list. Added the `npm run tickets:sla:enforce` runner; deployments must schedule it regularly (recommended once per minute). Existing policies must have valid durations such as `15m` or `2h`; each tier has a non-decreasing delay and an active team target.
- Added protected SLA policy list/create/update endpoints and an admin panel to configure per-priority response/resolution targets and ordered escalation tiers. Tier configuration is audited and cannot be changed after its history has been used. Policy mutation requires the `tickets.sla.manage` permission.
- Customer confirmation remains required to close a resolved customer ticket; a confirmed response closes, and a negative/no response reopens it.
- Inventory reservation release now reopens an approved material request so it can be safely reserved again. Release refuses missing or inconsistent stock rows and rolls back instead of masking negative/inconsistent reserved counts. Ticket material requests now require positive integer quantities.
- Reservation records now retain release history instead of enforcing one lifetime reservation per request. Reservation uses a transactional status claim to prevent concurrent attempts from reserving the same request; insufficient stock rolls the claim back.
- Remaining work: validate tiered escalations against the organization’s operational routing and schedules.

### Provisioning worker execution

- Added the task lease/result fields with an additive migration and applied it locally.
- Added worker coverage for single-claim concurrency, retry timing, retry exhaustion, blocked tasks, successful NAS acknowledgement, and refusal to count simulated CoA as a device acknowledgement.
- Provisioning task states are `PENDING` → `PROCESSING` → `COMPLETED`, `RETRY`, `FAILED`, or `BLOCKED`. Tasks in `FAILED` or `BLOCKED` can be requeued by an authorized operator after correcting the underlying issue.
- Pending onboarding tasks remain blocked until a username/profile mapping exists. This worker does not invent PPPoE credentials or guarantee MikroTik reachability. Package changes persist RADIUS rate attributes first, then attempt live CoA when an accounting session exists.
- Latest backend verification after prepaid expiry/grace automation: Prisma validation passes, all 26 migrations are applied, the backend build passes, and the full suite passes (178 tests).

### Phase 1 — Production Network Hardware Integration

- Implemented MikroTik RFC 5176 CoA-Request (`Code 43`) beside existing Disconnect-Request (`Code 40`) in `MikrotikCoaClient`, including `User-Name`, optional `Framed-IP-Address` / `Acct-Session-Id`, and MikroTik VSA `Mikrotik-Rate-Limit` (Vendor ID `14988`, Vendor Type `8`), with MD5 Request/Response Authenticator verification, UDP retries, and CoA-ACK/NAK handling.
- Unblocked `CHANGE_PACKAGE` in the provisioning worker: persists rate-limit reply attributes on linked RADIUS profiles, dispatches CoA for active sessions, and falls back to Packet-of-Disconnect or `ACK_PENDING_RECONNECT` with structured audit metadata when CoA is rejected or no session exists.
- Added a pluggable OLT driver layer (`HuaweiGponAdapter`, `VsolBdcomGponAdapter`, `DryRunOltAdapter`) behind `HARDWARE_PROVISIONING_MODE=dry-run|live`. Live SSH execution never runs unless both the global env and device `driver_mode` request live mode; CI/local default remains dry-run with deterministic CLI transcripts.
- Extended `OltDevice` / `OnuDevice` with management credentials-by-reference, driver mode, PON board/index, line/service profiles, VLAN, and `OnuProvisioningState`. Assign/release ONU flows enqueue idempotent `PROVISION_ONU` / `DEPROVISION_ONU` tasks that the worker executes through the matching vendor driver.
- Added focused coverage in `mikrotik-coa.test.ts` (UDP mock NAS packet structure, VSA encoding, authenticator checks, CoA-NAK → PoD fallback, worker package-change) and `olt-provisioning.test.ts` (command generation, dry-run gating, invalid port/credential rejection, idempotent worker provisioning).
- Verification for this milestone: `prisma validate` passes, backend TypeScript build passes, and the full backend suite passes (190 tests) with `HARDWARE_PROVISIONING_MODE=dry-run` so CI never opens external device sockets.

### HRMS payroll, field expenses, and technician material custody

- Extended the existing attendance and leave tables rather than creating duplicate records. Attendance check-in/out is repeat-safe, stores optional GPS evidence, detects lateness, and prevents check-in on approved leave dates. Approving leave populates or updates overlapping attendance days as `ON_LEAVE`.
- Added payroll runs and idempotent monthly payroll slips on the existing payroll table. Runs snapshot effective base pay, approved sales commission, overtime, finance-approved unpaid field expenses, unpaid leave deductions, existing attendance deductions, and net payable. Payroll approval and payment are separate audited transitions; payment disburses included requisitions.
- Added field expense requisitions linked optionally to assigned tickets, with idempotent submission, department/team-scoped team-lead review, finance approval, and payroll-based disbursement.
- Added a technician material custody ledger integrated with inventory stock. Store issues atomically decrement unreserved stock; ticket consumption checks technician balances and optional serial custody; returns and damage are recorded as ledger movements; technicians can record `NO_MATERIALS_USED` against assigned tickets. Resolving a ticket with completed field jobs for linked technicians requires a material-use or no-material ledger entry, with ticket-row locks preventing races between resolution and recording.
- Added protected `/api/v1/hrms/*` and `/api/v1/technicians/:id/materials` endpoints and least-privilege RBAC permissions for staff, team managers, HR/finance, and material auditors.
- Reused the existing Employee, Technician, Ticket, Attendance, LeaveRequest, Payroll, InventoryItem, and InventoryStock models. New domain records and fields are managed by additive migrations; the Prisma `PayrollSlip` model maps to the existing `Payroll` table.
- Added database-backed integration coverage for attendance idempotency, leave-to-attendance propagation, expense approval and payroll calculation/disbursement, duplicate payroll generation, technician stock issuance/consumption, overdraw prevention, and no-material records.
- Verification for this milestone: Prisma validation passes, all 29 migrations are applied, the backend TypeScript build passes, and the complete backend test suite exits successfully.

### Multi-tier reseller hierarchy and transactional wallets

- Added the three reseller tiers, reseller status, self-referential parent/child hierarchy, optional PoP and linked reseller-customer profile, package-specific wholesale/retail rates, BDT wallets, optimistic wallet versions, immutable idempotency-keyed wallet entries, and reseller ownership fields/indexes on customers and services.
- Reused the existing `Customer`, `CustomerService`, `Pop`, `Employee`, and `WebsitePackage` models. The new reseller profile optionally links to a `Customer` so the existing customer-session system can safely identify a portal reseller; ordinary direct customers and the legacy `ResellerAccount`/wallet API remain supported.
- The legacy `WalletTransactionType` enum already means `CREDIT`/`DEBIT` and is used by existing APIs. The new tree uses a separate `ResellerWalletEntryType` enum rather than widening that legacy enum and accidentally changing old debit behavior.
- Added serialized, optimistic wallet updates and immutable before/after ledger entries for top-ups and parent-to-child transfers. Transfers require a direct parent/child relationship and commit both account movements in one transaction. Duplicate keys replay the stored result only when the operation parameters match.
- Added reseller package-rate setup, paid-payment-backed wallet top-ups, wallet statements, bounded hierarchy/customer views, reseller self-service for sub-reseller and sub-client management, and customer-session-authenticated portal routes that derive the reseller from its linked customer identity instead of trusting a submitted reseller ID.
- Added prepaid activation/renewal from wholesale rates with credit-limit enforcement, date-to-date expiry anchoring, grace cutoff updates, subscription synchronization, billing lifecycle event recording, and queued PPPoE activation/reactivation tasks. A shared billing advisory lock prevents races with the lifecycle sweep; wallet rows use deterministic locking and optimistic version checks to prevent concurrent overspend.
- Added focused integration coverage for top-up idempotency and ledger balances, parent-child transfer and insufficient funds, suspended-service renewal/reactivation task creation, concurrent wallet overspend, and reseller customer-portal isolation. The additive migration was generated against the current database, unrelated schema-drift index changes were excluded, and migration `20261124000000_reseller_wallet_hierarchy` is applied locally.
- Verification for this milestone: Prisma schema validation passes, all 30 migrations are applied, the backend TypeScript build passes, and the full backend suite passes (180 tests).

### Phase 2 production readiness — automated MFS payments and reactivation

- Added the `PaymentIntent` ledger with provider/status enums, Decimal BDT amounts, unique gateway transaction/payment references, unique idempotency keys, raw webhook payloads, verification timestamps, renewal duration, redirect state, and query indexes. Applied `20261124020000_payment_gateway_intents` and the additive `20261124030000_nagad_checkout_challenge` migration without replacing existing billing or provisioning models.
- Added configurable bKash Tokenized Checkout v2, Nagad, and SSLCommerz adapters with bounded HTTP requests and explicit mock/sandbox/live modes. Local tests use loopback HTTP servers; no test contacts an external payment provider.
- bKash checkout uses grant-token/create/execute/query APIs. Notifications must be AWS SNS SignatureVersion 1 envelopes verified with RSA-SHA1, a pinned TopicArn, a fresh timestamp, and an AWS-hosted signing certificate. SNS subscription confirmations are acknowledged only after signature validation, and MessageId replay caching occurs only after signature verification. Every payment notification is correlated to its intent and confirmed through server-side `queryPayment` with exact payment ID, transaction ID, completed status, amount, currency, and merchant invoice checks.
- Nagad checkout uses RSA PKCS#1 v1.5 encryption and RSA/SHA256 signatures over the exact compact JSON bytes, Asia/Dhaka timestamps, and a persisted server challenge. The signed initialize response is decrypted and verified before use. Inbound notifications are treated only as triggers for mandatory server-side payment verification; the adapter requires matching merchant, order, payment reference, exact amount, success status, and issuer payment reference. Nagad does not publish a signed webhook scheme, so production deployments must enforce provider source CIDRs and edge rate limits rather than inventing a signature.
- SSLCommerz checkout creates a gateway session and public IPN. IPN verification rebuilds the documented sorted MD5 hash with `store_passwd=md5(store_password)`, then requires the mandatory Order Validation API response to be `VALID` or `VALIDATED` and match `val_id`, `tran_id`, store ID, exact amount, and currency.
- Added authenticated `POST /api/v1/payments/checkout/initiate` for scoped customer sessions and employees with `billing.update`, plus public `POST /api/v1/webhooks/payments/{bkash|nagad|sslcommerz}` routes. Checkout requests enforce allowed origins, idempotency keys, and rate limits. Webhooks bypass staff/session authentication but enforce optional provider CIDR allowlists and per-provider/IP rate limits.
- Added `fulfillVerifiedGatewayPayment(...)` with intent/invoice row locks and strict terminal replay checks. One Prisma transaction creates the official payment and allocation, settles the invoice, records reconnection/lifecycle history, runs `BillingGraceService.processPrepaidRenewal(...)`, verifies the intent, and queues one `REACTIVATE_PPPOE_USER` task. Currency, underpayment, overpayment, changed-balance, and identifier-ownership failures cannot reactivate a suspended service.
- Added immediate post-commit provisioning wake-up with prioritized task IDs and coalescing. The focused test completes the queued reactivation in under one second; the periodic worker remains a 30-second fallback by default. This proves local RADIUS/task execution timing, not a live MikroTik reconnection acknowledgement.
- Added database-backed tests for all three providers covering settlement, service reactivation, expiry renewal, one payment/allocation/lifecycle event/task, duplicate replay, worker wake-up, tampered bKash SNS messages, invalid SSLCommerz validation, forged Nagad notices, underpayments, customer/staff authorization, SNS confirmation, local sandbox HTTP calls, Nagad forged initialize signatures, and immediate provisioning.
- Production prerequisites: configure real provider credentials/RSA keys, public callback and webhook URLs, `BKASH_SNS_TOPIC_ARN`, official webhook CIDRs, trusted reverse-proxy CIDRs, and `PAYMENT_GATEWAY_MODE=live`. Complete the bKash SNS subscription confirmation and validate Nagad's merchant keys/challenge flow with the provider. Never enable mock gateways in production.
- Operational caveats: in-process rate limits, SNS MessageId caching, and local worker wake-ups are per instance; multi-instance deployments need edge/shared controls and a regularly scheduled `npm run provisioning:run`. Rejected, underpaid, or overpaid gateway transactions require manual provider reconciliation. Live gateway acceptance and actual NAS reconnection remain deployment checks requiring authorized credentials and reachable equipment.
- Verification for this milestone: Prisma schema validation passes, all 33 migrations are applied and the database is up to date, the backend TypeScript build passes, and the complete backend suite passes (202 tests), including 12 payment-gateway tests. No live payment provider or NAS was contacted.

### Phase 3 production readiness — scalable IPAM and IPv6 prefix delegation

- Removed the 4,096-host pre-generation ceiling and `ensurePoolAddressIndex`. Creating a pool or subnet now stores only its canonical CIDR and creates zero host rows; `IpAddress` remains the sparse record for an explicitly allocated or reserved static host. Dynamic PPPoE/DHCP capacity is calculated from CIDR arithmetic and RADIUS pool names instead of materialized host rows.
- Added dependency-free `backend/src/modules/ipam-cidr.ts` with JavaScript `bigint` arithmetic for the complete IPv4 and IPv6 ranges. It normalizes IPv4 and compressed IPv6, handles embedded IPv4, validates prefix bounds, distinguishes containment from sibling overlap, and scans sorted child/host intervals for aligned gaps without enumerating addresses.
- Added `IpAddressFamily`, `PrefixAllocationRole`, `IpPrefixStatus`, and the self-referencing `IpPrefixBlock` model with optional PoP/customer/service links, unique canonical CIDRs, fixed-width hexadecimal network bounds, quarantine/release timestamps, and range/parent/role indexes. Additive migration `20261127000000_ip_prefix_delegation_tree` is applied locally without replacing existing pool, address, assignment-history, or RADIUS models.
- Added root/child creation for IPv4 `/16`–`/24` and IPv6 `/32`–`/48`, strict parent containment, same-family overlap rejection, PoP binding, and transaction-scoped PostgreSQL advisory locks. Subscriber delegation serializes on the parent prefix so concurrent `/56` or `/64` requests allocate distinct aligned blocks.
- Added prefix release quarantine with configurable `IPAM_PREFIX_QUARANTINE_HOURS` (default 72). Release refuses prefixes that still have children, clears subscriber/RADIUS bindings, records audit history, and permits exact-CIDR reuse only after the cooldown expires.
- Added BigInt utilization summaries backed by a descendant query and leaf-prefix capacity math. Large capacities and slot counts are serialized as decimal strings, with IPv6 `/64` and IPv4 `/32` slot reporting, so `/32`, `/48`, and larger blocks do not lose numeric precision or require host iteration.
- Bound subscriber delegations to non-terminated RADIUS entitlements using `Framed-IP-Address`, `Framed-IPv6-Prefix`, `Delegated-IPv6-Prefix`, and the nearest dynamic-pool name. Database and mock RADIUS repositories return the same reply-attribute shape; release clears those bindings.
- Added protected `/api/v1/ipam/prefixes` list/create/detail/utilization endpoints and `/prefixes/:id/delegate` and `/prefixes/:id/release` mutations. Delegation and release require `ipam.allocate`; malformed explicit host addresses, invalid prefix filters, and invalid pagination return controlled client errors.
- Added CIDR unit tests and PostgreSQL prefix-tree integration tests covering large-block creation without host rows, root-size and overlap rules, eight concurrent distinct `/64` delegations, exact utilization, RADIUS binding, quarantine/reuse, REST behavior, and sparse legacy host allocation.
- Production prerequisites: load only organization-owned or authorized address space, configure RADIUS/NAS support for delegated IPv6 attributes and pool names, and validate routing/filtering against authorized equipment. No live NAS or external network device was contacted during verification.
- Verification for this milestone: Prisma schema validation passes, all 34 migrations are applied and the database is up to date, the backend TypeScript build passes, focused Prettier checks pass, and the complete backend suite passes (213 tests). Existing onboarding, billing-grace, HRMS, reseller-wallet, provisioning, payment-webhook, and working-tree changes remain preserved.

### Phase 4 production readiness — SNMP optical telemetry and Zabbix incident automation

- Added `OpticalTelemetryReading` and `NetworkAlertEvent`, optical signal/source/severity/state enums, cached ONU Rx/Tx/status/poll timestamps, optional OLT `snmp_profile`, and nullable PON/ONU SNMP if-indexes. Additive migrations `20261127010000_optical_telemetry_network_alerts` and `20261128000000_olt_snmp_indexes` are applied locally without replacing existing FTTH, ticket, incident, payment, IPAM, HRMS, or reseller models.
- Added a local SNMP v2c BER/UDP client with request-ID validation, signed integer decoding, bounded timeout/retries, literal-IP targets, UDP source-address validation, and optional missing-object handling. The live module is dynamically imported only for exact `TELEMETRY_MODE=live`; live collection additionally requires each OLT's `driver_mode=live`. Mock mode is the default and never opens an SNMP socket.
- Added Huawei MA5608T/MA5800 GPON, ZTE C300/C320 GPON, BDCOM GPON/EPON, VSOL V1600G GPON, and VSOL V1600D EPON OID profiles. Huawei historical last-down/dying-gasp fields are not treated as current alarms. Unverified ZTE power scaling and VSOL V1600D units fail closed until validated `OPTICAL_PROFILE_OVERRIDES` conversion values are configured; unknown vendors/models, missing required if-indexes, missing Rx/Tx readings, and unsupported state values also fail closed.
- Added deterministic mock readings and the optical state machine: Rx at or below -32 dBm or LOS is `CRITICAL_LOS`, dying gasp takes precedence as `DYING_GASP_POWER_OFF`, attenuation through -27 dBm is `WARNING_HIGH_ATTENUATION`, and recovery requires Rx greater than -26 dBm. Attenuation creates deduplicated HIGH NOC maintenance tickets; physical LOS creates CRITICAL POP-engineer tickets; dying gasp creates NOC power tickets without falsely dispatching a fiber crew. Recovery appends timeline notes but never auto-closes tickets.
- Added protected `GET /api/v1/ftth/onus/:id/telemetry` and `POST /api/v1/ftth/telemetry/poll`, plus SNMP if-index update endpoints and create/assign wiring. `npm run telemetry:poll` and the optional `OPTICAL_POLL_INTERVAL_MS` server hook use a global `pg_try_advisory_xact_lock`; per-ONU persistence locks prevent concurrent duplicate processing.
- Added public, authenticated `POST /api/v1/webhooks/zabbix` with Bearer or HMAC-SHA256 verification over the raw body, constant-time comparison, optional `ZABBIX_WEBHOOK_IP_CIDRS`, and per-IP rate limiting. Events deduplicate strictly by `external_event_id`; same-ID PROBLEM repeats do not create new work, while PROBLEM → RESOLVED updates the existing lifecycle.
- HIGH/DISASTER problems resolve exact host identity before IP fallback, reuse/create a CRITICAL NOC master incident and SLA-backed investigation ticket, and link affected open customer tickets as children without altering their status. Resolution records `MITIGATED` or `RESOLVED_PENDING_VERIFICATION`, restoration time, and ticket timeline notes while preserving manual Support/customer verification before closure.
- Production prerequisites: set a non-default `ZABBIX_WEBHOOK_SECRET`, configure Zabbix source CIDRs and edge/shared rate limits, set each live OLT's management IP/community/profile/driver mode, populate the required PON/ONU if-indexes, validate firmware-specific OID/conversion overrides, and authorize UDP/161 access. Schedule `npm run telemetry:poll` when the in-process interval is disabled. No live OLT or external NMS was contacted during verification.
- Verification for this milestone: Prisma schema validation passes, all 36 migrations are applied and the database is up to date, the backend TypeScript build passes, focused Prettier checks pass, the seven optical/Zabbix integration tests pass, and the complete backend suite passes (220 tests). Existing onboarding, billing-grace, HRMS, reseller-wallet, hardware provisioning, payment webhooks, IPAM prefix-tree, and working-tree changes remain preserved.

### Phase 5 production readiness — direct SQL AAA and regulatory tax invoices

- Added FreeRADIUS-compatible PostgreSQL `radcheck`, `radreply`, `radusergroup`, and `nas` views plus a physical `radacct` table. Authorization is derived from current RADIUS entitlement, customer-service, subscription/package/profile, and prefix-allocation state; suspended, terminated, expired, inactive, and missing-password identities fail closed, while `ACTIVE` and `GRACE_PERIOD` identities receive rate, IPv4, IPv6, pool, and session attributes. Accounting includes unique `acctuniqueid` enforcement and reconnect-storm lookup indexes.
- Added `RadiusAaaCacheService` with lazy `ioredis` connections, bounded commands, no offline queue, and a TTL-backed in-memory fallback when Redis is unset or unavailable. Redis is authoritative when reachable so one instance cannot serve stale local authorization after another instance invalidates it. Warm-cache tests keep median reads below 5 ms.
- Added post-commit cache refresh/invalidation for service and entitlement lifecycle changes, package/profile changes, prefix delegation/release, subscription updates, verified/manual payments, and provisioning transitions. Customer refresh includes identities linked through the user, entitlement, service, or subscription relationship; cache failures do not roll back an already-committed billing or provisioning operation.
- Added authenticated, RBAC-protected `POST /api/v1/radius/accounting/batch` for bounded START/Interim-Update/Stop batches. `acct_unique_id` deduplication makes retries idempotent while session state and accounting history remain consistent.
- Added `TaxProfile`, `FiscalInvoiceSequence`, invoice/line-item tax amounts, pricing mode, fiscal year, tax invoice number, issuance timestamp, and immutable tax snapshots. Calculations use Prisma Decimal arithmetic with explicit `ROUND_HALF_UP`, VAT on base plus SD when configured, levy, and tax-inclusive reverse calculation with residual reconciliation.
- Tax invoice issuance uses serializable transactions, invoice/sequence row locks, transaction-backed BigInt counters, and bounded serialization/deadlock retries. Concurrent issuance produces gapless consecutive numbers, replay returns the existing number without consuming another, and database triggers prevent deletion or financial/line-item mutation after issuance.
- Added `docs/freeradius/` deployment references for direct SQL, least-privilege database access, Redis configuration, and NAS secret-manager boundaries. The `nas` view intentionally does not project bcrypt shared-secret hashes as plaintext FreeRADIUS secrets; deployments must supply NAS secrets through a secured FreeRADIUS configuration or secret-manager integration.
- Production prerequisites: FreeRADIUS SQL authorization must query the primary database or a verified zero-lag replica, because asynchronous replica lag can expose suspended services. Configure a highly available Redis endpoint and monitor cache freshness; the in-memory fallback is for local resilience, not cross-instance consistency. Validate SQL grants, NAS secret delivery, IPv6/pool attributes, and batch ingestion against authorized equipment before enabling mass reconnects.
- Verification for this milestone: Prisma schema validation passes, all 39 migrations are applied and the database is up to date, the backend TypeScript build passes, focused Prettier checks pass, all seven FreeRADIUS/tax integration tests pass, and the complete backend suite passes (227 tests). Existing onboarding, billing-grace, HRMS, reseller-wallet, hardware provisioning, payment webhooks, IPAM prefix-tree, optical telemetry, and working-tree changes remain preserved. No live FreeRADIUS daemon, Redis service, NAS, or external network device was contacted during verification.
