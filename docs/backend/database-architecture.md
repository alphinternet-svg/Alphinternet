# ALPHINTERNET PostgreSQL and Prisma Foundation

## Status and scope

This is the relational database foundation for the ALPHINTERNET ISP operations
platform. Customer CRM, leads, communication logs, tickets, employees, billing,
inventory, RADIUS, and other operational APIs use Prisma/PostgreSQL by default.
Several modules retain explicit in-memory mock adapters for development and
tests; production startup rejects mock data-source configuration.

Employee authentication uses database-backed credentials and server-side
sessions. Employee API access is enforced through the permission catalogue and
role/employee assignments. Customer portal authentication has a separate
session flow. Payment checkout uses payment intents and provider adapters for
bKash, Nagad, and SSLCommerz, with verified callbacks/webhooks and a
reconciliation workflow.

The frontend is integrated in selected areas: public content, connection
requests, customer portal, employee sign-in, and several employee workspaces
use backend APIs. Some admin dashboard charts, reports, analytics, and CMS
screens remain demo or local-mock workspaces; these are marked unavailable in
production rather than presented as live operational data.

The existing initial migration is applied to the local development database,
and the seeded demo data is available for backend integration tests.

## Technology and files

- Express + TypeScript backend: `backend/src`
- PostgreSQL datasource and Prisma models: `backend/prisma/schema.prisma`
- Prisma Client singleton: `backend/src/database/prisma.ts`
- Initial migration: `backend/prisma/migrations/20261004120000_init_alphinternet_core/migration.sql`
- Prisma migration provider lock: `backend/prisma/migrations/migration_lock.toml`
- Development/demo seed: `backend/prisma/seed.ts`
- Local environment template: `backend/.env.example`

Prisma and `@prisma/client` are version 5.22.0. The backend uses one reusable
`PrismaClient` instance; it is not created per request.

## Relational model groups

### Organization and employees

`User`, `Employee`, `Department`, `Team`, `Designation`, `Level`, `Role`,
`Permission`, `RolePermission`, `EmployeeRole`, `EmployeePermission`,
`PermissionDelegation`, and `EmployeeHistory` form the organizational model.
Employees relate to their department, team, designation, and level. Teams
belong to departments and can have an employee manager. Employee roles and
permissions use explicit join models; permission delegations and employee
history refer to employees through foreign keys.

Employee login, server-side sessions, role-based permissions, permission
delegation, and employee administration are implemented in the backend. The
frontend uses employee sign-in for the admin console; hiding navigation items
does not replace the server-side permission checks.

### Customer and CRM

`Customer`, `CustomerContact`, `CustomerAddress`, `CustomerService`,
`CustomerPackage`, and `CustomerStatusHistory` cover customer records,
services, contacts, and history. Customer types remain `HOME`, `SME`, and
`CORPORATE`; a corporate customer can have multiple contact rows.
`Lead`, `LeadAssignment`, `LeadStatusHistory`, `LeadFollowUp`, and
`CommunicationLog` support lead conversion references, employee assignments,
follow-ups, and communication history.

### Support and ticketing

`Ticket`, `TicketAssignment`, `TicketStatusHistory`, `TicketEscalation`,
`TicketMessage`, `TicketRemark`, `CustomerConfirmation`, and `SlaPolicy`
preserve the requested status flow:

`NEW` → `OPEN` → `DIAGNOSING` → `ASSIGNED` → `IN_PROGRESS` →
`WAITING_MATERIAL` → `RESOLVED` → `CUSTOMER_CONFIRMATION` → `CLOSED`

Ticket support is exposed at `/api/v1/tickets`. `TICKET_DATA_SOURCE` defaults
to `database`; setting it explicitly to `mock` selects the original in-memory
demo tickets. Database failures return an error and do not switch data sources.
The API supports paginated/filterable lists, detail/history, ticket creation
and updates, assignments, status changes, logical/physical escalations,
remarks, field jobs, material requests, customer confirmations, and soft
deactivation. Status and assignment changes append their corresponding history
records. A ticket waiting on material cannot return to work until at least one
linked request is marked `ISSUED`.

The additive `20261005035118_ticketing_support_workflow` migration adds ticket
lead linkage and the missing assignment, status, escalation, and customer
confirmation audit references. It leaves the original initialization migration
unchanged.

The enum also retains `REOPENED`, `ESCALATED`, `CANCELLED`, and `ON_HOLD`.
`SupportStage` distinguishes Home Support L1, Corporate/SME L1 System Engineer,
NOC L2, Core L3, POP Engineer, and Technician escalation/assignment stages.

### POP, field operations, and inventory

`Pop`, `Technician`, `FieldJob`, and `FieldVisit` represent POP and field
work, with relations to employees, customers, tickets, and technicians.
`InventoryItem`, `StockLocation`, `InventoryTransaction`, and
`MaterialRequest` link issued/requested stock to items, locations, tickets,
field jobs, and responsible employees.

Inventory transactions and operational history are append-oriented and do
not have soft-delete fields.

### Billing

Subscription, Invoice, InvoiceItem, Payment, PaymentAllocation, BillingCycle,
InvoiceStatusHistory, SuspensionEvent, and ReconnectionEvent connect bills and
payments to customers, subscriptions, and invoice allocations. Payment
allocations allow payments to be assigned across invoices. PaymentIntent
records gateway checkout state, provider references, idempotency, verification,
and reconciliation state. Provider adapters implement bKash, Nagad, and
SSLCommerz flows; production safeguards require live payment configuration.

### Website CMS and audit

`WebsitePackage`, `Campaign`, `Offer`, `WebsiteCampaign`, `WebsiteOffer`,
`CoverageArea`, `WebsiteBanner`, `Testimonial`, `Faq`, `Announcement`, and
`WebsiteSetting` support the website content domains. Campaign/offer date,
active, and status fields support future filtering; they do not currently
drive the public website.

`AuditLog` stores an optional employee actor, action, module/entity identity,
JSON old/new values, IP address, user agent, reason, and creation timestamp.
Audit records have no soft-delete field.

## IDs, constraints, and timestamps

Every model uses an internal UUID primary key (`String @id @default(uuid())`).
Operational entities additionally have unique human-readable `business_id`
values, including customers (`ALP-...`), leads (`LEAD-...`), employees
(`EMP-...`), tickets (`TKT-...`), invoices (`INV-...`), material requests
(`MR-...`), and field jobs (`JOB-...`). The UUID is the internal relational
key; `business_id` is the stable display/reference identifier. They are not
interchangeable.

Prisma exposes `createdAt`, `updatedAt`, and `deletedAt`; `@map` retains the
existing PostgreSQL `created_at`, `updated_at`, and `deleted_at` column names.
Mutable records use `@updatedAt`; historical/ledger rows preserve their
creation time without update or delete.
Employees, customers, tickets, leads, field jobs, and inventory items support
soft deletion where appropriate. Invoices, payments, transactions, and audit
records are retained as operational history.

Foreign-key relations are used for the customer, employee, team, ticket,
field-job, POP, inventory, invoice, package, and audit relationships. Unique
constraints cover business IDs, user identifiers, role/permission joins, and
stock identifiers. Indexes cover common status/date filters and foreign keys.

## Migrations and seed

The initial SQL migration is generated from the Prisma schema with
`prisma migrate diff --from-empty ... --script`; `prisma db push` was not used.
The migration directory has a PostgreSQL provider lock file.

The development/demo seed is configured with `npm run db:seed`. It is
idempotent for seeded unique records and uses fictional `example.com` contacts.
It includes one department, team, designation, level, employee, role and three
permissions; HOME, SME, and CORPORATE customers; a lead, ticket, POP, stock
location/item, material request, invoice, and active campaign.

## Environment and secrets

Copy `backend/.env.example` to the local `backend/.env` and supply a private
development database URL locally. `.env` files are ignored by Git; the example
contains placeholders only. Do not commit database credentials.

## Validation evidence

- `npx prisma validate`: PASS.
- `npx prisma generate`: PASS.
- `npx prisma migrate status`: PASS; the existing migration is current.
- `npx prisma migrate deploy`: PASS; the existing initial migration was applied.
- Seed execution: PASS on repeated runs without duplicate demo business IDs.

## Customer CRM API data source

The customer module supports both persistence modes.
CUSTOMER_DATA_SOURCE=database (the default) selects the Prisma repository;
CUSTOMER_DATA_SOURCE=mock selects the original in-memory demo repository.
Production startup requires database mode for every configurable operational
data source. Tests can still inject mock repositories directly.

Customer routes delegate to a shared service and repository interface. The
database repository supports paginated/filterable/searchable reads by internal
UUID or business ID, detail reads with selected contacts, services, packages,
subscriptions, recent communication logs, and tickets, plus create/update.
Business IDs are immutable on update and duplicate IDs return HTTP 409.
Customer deletion keeps the route contract but performs soft deactivation in
database mode (`INACTIVE` plus `deletedAt`); the mock mode retains its previous
in-memory removal behavior.

The existing response envelope remains `{ data, total }` for lists and
`{ data }` for detail. The customer view fields from the mock API are retained;
detail responses add the relational collections listed above. Automated
customer service integration tests run with `cd backend && npm test` and use
the local PostgreSQL database, so they require the existing migration.

## Marketing and Lead API data source

The lead module uses its own `LEAD_DATA_SOURCE` setting, defaulting to
`database`; setting it to `mock` explicitly selects the in-memory lead dataset.
Database errors do not silently fall back to mock data. `GET /api/v1/leads`
supports search, pagination, status, customer type, source, assignment, date,
and sorting filters. Detail reads include selected employee assignments,
follow-ups, communication history, status history, and a linked customer.
Create, update, assignment, validated status transitions, and transactional
conversion are exposed under `/api/v1/leads`.

Lead conversion reuses a non-deleted customer with matching contact details
and type or creates a customer with the lead's contact data. The current Lead
schema has no package field, so package selections are not persisted by the
database-backed lead API or transferred during conversion.

## Communication Log API data source

Communication history is served at `/api/v1/communication-logs` using the
route/service/repository pattern. `COMMUNICATION_LOG_DATA_SOURCE=database` is
the default Prisma/PostgreSQL source; setting it to `mock` explicitly selects
the existing in-memory demo communication records. This switch is independent
of both the Customer and Lead data-source settings. PostgreSQL failures are
reported as sanitized API errors and never switch to mock data.

List and detail responses preserve the existing mock-facing fields where the
schema supports them and include selected Customer, Lead, Employee, and Ticket
details. Lists support pagination, search, related-record/type/direction/result
filters, date range, and sorting. Create validates referenced records and
requires a customer, lead, or ticket relationship. When a communication is
linked to a Lead and includes a follow-up date, its `LeadFollowUp` is created
in the same database transaction. The schema has no per-communication
follow-up or attempt field; `attempt` is returned as `null`, and follow-up
dates are represented by the related Lead's latest follow-up.

When a Lead converts to a Customer, its communication logs retain their
`lead_id` and also acquire the resulting `customer_id` when that field was
previously empty. Customer CRM history can therefore retrieve those same log
records without duplicating them. The Ticket relation is read/filterable, but
Ticketing behavior is unchanged. The database schema and migrations remain
unchanged for this integration.

The backend test command (`cd backend && npm test`) covers the Customer, Lead,
and Communication Log modules against the migrated local development
database, as well as explicit mock repository behavior.

## Fiber plant and purchasing

`FiberRoute` records GeoJSON LineString geometry, POP endpoints, fiber count, route length, and operational status. The secured `/api/v1/ftth/plant` API supports route creation, status and geometry updates, and POP selection. The admin screen currently renders a schematic route trace. Customer outage matching uses the installed ONU's OLT POP and active incident records; it cannot identify customers on fiber segments that have not yet been mapped to a POP.

`Supplier`, `PurchaseOrder`, and `PurchaseOrderLine` add supplier records and a draft → submitted → approved → partial/full receipt lifecycle. Approval and receipt require `inventory.manage`; order creation and submission follow normal inventory permissions. Receipt updates inventory stock rows, aggregate quantities, movement history, and the purchase line in one transaction. Every ordered item must have a stock location before receipt. Apply migration `20261211001000_fiber_plant_procurement` before using these routes.

## Customer self-service operations

The customer portal exposes usage totals and daily RADIUS accounting detail for a bounded date range, POP-matched active incident notices, and package-change requests. Package changes enter the support ticket queue as `SERVICE_CHANGE_REQUEST`; they do not directly change a subscription or provision network service. Usage counts the latest cumulative counters once per RADIUS session started in the selected range, which avoids summing repeated interim snapshots. The query is capped at 20,000 source records and reports when the cap may make the result incomplete; daily groups are by session start date, not exact per-day byte deltas. Outage notices depend on an installed ONU, its OLT-to-POP link, and an incident associated with that POP. SMS/email outage delivery and route-segment impact analysis require additional provider and fiber plant integrations.

## Production admin coverage

The NOC dashboard, website campaigns/offers, and operational snapshot use live APIs. The snapshot shows current authorized record counts rather than historic trends. Other admin workspaces without a production API remain labeled as unavailable in production; development-only mock charts and lists are labeled as demo data.
