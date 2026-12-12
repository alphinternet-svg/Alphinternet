import { randomUUID } from "node:crypto";
import {
  BillingEventType,
  Prisma,
  InvoiceStatus,
  PaymentStatus,
  ServiceLifecycleStatus,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";
import { addBillingMonths, billingCycleMonths, nextAnchoredExpiry } from "./billing-cycle.js";
import { tryAcquireBillingLifecycleLock } from "./billing-grace.service.js";
import { calculateInvoiceBalance } from "./invoice-balance.js";
import { PaymentAllocationError } from "./billing.types.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";
import type {
  BillingRepository,
  CustomerBillingSummary,
  InvoiceInput,
  InvoiceListQuery,
  InvoiceUpdateInput,
  InvoiceView,
  PaymentInput,
  PaymentListQuery,
  PaymentView,
  SubscriptionInput,
  SubscriptionListQuery,
  SubscriptionUpdateInput,
  SubscriptionView,
} from "./billing.types.js";
import {
  issueTaxInvoice,
  parseTaxPricingMode,
  recalculateDraftInvoice,
  runSerializableTaxTransaction,
  TaxInvoiceError,
  type TaxPricingMode,
} from "./tax-invoice.service.js";

async function assertSubscriptionCustomer(
  transaction: Prisma.TransactionClient,
  subscriptionId: string,
  customerId: string,
): Promise<void> {
  const subscription = await transaction.subscription.findUnique({
    where: { id: subscriptionId },
    select: { customer_id: true },
  });
  if (!subscription || subscription.customer_id !== customerId) {
    throw new TaxInvoiceError(
      "The subscription does not belong to the selected customer.",
      400,
      "invalid_subscription",
    );
  }
}

function decimalToNumber(value: Prisma.Decimal | string | number | null | undefined): number {
  if (value == null) return 0;
  if (typeof value === "string" || typeof value === "number") {
    return Number(Number(value).toFixed(2));
  }
  return Number(value.toFixed(2));
}

function decimalToString(value: Prisma.Decimal | string | number | null | undefined): string {
  return new Prisma.Decimal(value ?? 0).toFixed(2);
}

function serializeJsonObject(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const invoiceDetailInclude = {
  customer: {
    include: {
      addresses: {
        where: { deletedAt: null },
        orderBy: [{ is_primary: "desc" }, { createdAt: "desc" }],
        take: 5,
      },
      radius_users: {
        where: { deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 10,
        select: { username: true },
      },
    },
  },
  subscription: {
    include: {
      radius_entitlements: {
        orderBy: { updatedAt: "desc" },
        take: 10,
        include: { radius_user: { select: { username: true } } },
      },
    },
  },
  items: { orderBy: { createdAt: "asc" } },
  payment_allocations: {
    orderBy: { createdAt: "asc" },
    include: {
      payment: {
        include: {
          payment_intent: {
            select: {
              provider: true,
              gateway_transaction_id: true,
              verified_at: true,
              status: true,
            },
          },
        },
      },
    },
  },
  credit_notes: { orderBy: { created_at: "asc" } },
  status_history: { orderBy: { createdAt: "asc" } },
  suspension_events: { orderBy: { createdAt: "asc" } },
  reconnection_events: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.InvoiceInclude;

type InvoiceRecord = Prisma.InvoiceGetPayload<{ include: typeof invoiceDetailInclude }>;

function serializeInvoiceItem(item: InvoiceRecord["items"][number]): InvoiceView["items"][number] {
  return {
    id: item.id,
    description: item.description,
    amount: decimalToNumber(item.amount),
    taxableAmount: decimalToString(item.taxable_amount),
    sdAmount: decimalToString(item.sd_amount),
    vatAmount: decimalToString(item.vat_amount),
    levyAmount: decimalToString(item.levy_amount),
    taxAmount: decimalToString(item.tax_amount),
    taxPricingMode: item.tax_pricing_mode as TaxPricingMode | null,
    taxSnapshot: serializeJsonObject(item.tax_snapshot),
  };
}

function serializeInvoice(record: InvoiceRecord): InvoiceView {
  const allocations = record.payment_allocations.map((allocation) => ({
    id: allocation.id,
    paymentId: allocation.payment_id,
    paymentBusinessId: allocation.payment.business_id,
    amount: decimalToNumber(allocation.amount),
    method: allocation.payment.method,
    reference: allocation.payment.reference,
    gatewayProvider: allocation.payment.payment_intent?.provider ?? null,
    gatewayTransactionId: allocation.payment.payment_intent?.gateway_transaction_id ?? null,
    gatewayVerifiedAt: serializeDate(allocation.payment.payment_intent?.verified_at),
    paidAt: serializeDate(allocation.payment.paid_at),
  }));
  const creditNotes = record.credit_notes.map((note) => ({
    id: note.id,
    creditNoteNumber: note.credit_note_number,
    fiscalYear: note.fiscal_year,
    reason: note.reason,
    adjustmentAmount: decimalToNumber(note.adjustment_amount),
    originalTaxInvoiceNumber: note.original_tax_invoice_number,
    taxSnapshot: serializeJsonObject(note.tax_snapshot),
    createdAt: note.created_at.toISOString(),
  }));
  const paidAmount = record.payment_allocations.reduce(
    (sum, allocation) => sum.plus(allocation.amount),
    new Prisma.Decimal(0),
  );
  const creditedAmount = record.credit_notes.reduce(
    (sum, note) => sum.plus(note.adjustment_amount),
    new Prisma.Decimal(0),
  );
  const balance = calculateInvoiceBalance({
    total: record.total,
    paidAmount,
    creditedAmount,
  });
  const lifecycleHistory = [
    ...record.status_history.map((entry) => ({
      id: entry.id,
      type: "STATUS" as const,
      status: entry.status as string,
      reason: entry.reason,
      createdAt: entry.createdAt.toISOString(),
    })),
    ...record.suspension_events.map((entry) => ({
      id: entry.id,
      type: "SUSPENSION" as const,
      status: null,
      reason: entry.reason,
      createdAt: entry.createdAt.toISOString(),
    })),
    ...record.reconnection_events.map((entry) => ({
      id: entry.id,
      type: "RECONNECTION" as const,
      status: null,
      reason: entry.reason,
      createdAt: entry.createdAt.toISOString(),
    })),
  ].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const gatewayTransactionId =
    allocations.find((allocation) => allocation.gatewayTransactionId)?.gatewayTransactionId ?? null;
  const pppoeUsername =
    record.subscription?.radius_entitlements.find((entry) => entry.radius_user?.username)
      ?.radius_user?.username ??
    record.customer.radius_users[0]?.username ??
    null;
  const effectiveStatus =
    record.status === InvoiceStatus.DRAFT || record.status === InvoiceStatus.VOID
      ? record.status
      : creditedAmount.gt(0)
        ? "CREDITED"
        : balance.dueAmount.eq(0)
          ? "PAID"
          : record.due_date && new Date(record.due_date).getTime() < Date.now()
            ? "OVERDUE"
            : record.status === InvoiceStatus.GRACE_PERIOD
              ? "GRACE_PERIOD"
              : "UNPAID";

  return {
    id: record.id,
    businessId: record.business_id,
    customerId: record.customer_id,
    customerBusinessId: record.customer.business_id,
    customerName: record.customer.name,
    pppoeUsername,
    subscriptionId: record.subscription_id,
    packageName: record.subscription?.package_name ?? record.customer.package_name,
    period: record.period,
    amount: decimalToNumber(record.amount),
    discount: decimalToNumber(record.discount ?? 0),
    tax: decimalToNumber(record.tax_amount),
    adjustment: decimalToNumber(record.adjustment),
    taxableAmount: decimalToString(record.taxable_amount),
    sdAmount: decimalToString(record.sd_amount),
    vatAmount: decimalToString(record.vat_amount),
    levyAmount: decimalToString(record.levy_amount),
    taxAmount: decimalToString(record.tax_amount),
    total: decimalToNumber(record.total),
    paidAmount: decimalToNumber(balance.paidAmount),
    creditedAmount: decimalToNumber(balance.creditedAmount),
    netPayable: decimalToNumber(balance.netPayable),
    dueAmount: decimalToNumber(balance.dueAmount),
    dueDate: serializeDate(record.due_date),
    status: record.status,
    effectiveStatus,
    gatewayTransactionId,
    taxProfileId: record.tax_profile_id,
    taxPricingMode: record.tax_pricing_mode as TaxPricingMode | null,
    fiscalYear: record.fiscal_year,
    taxInvoiceNumber: record.tax_invoice_number,
    taxIssuedAt: serializeDate(record.tax_issued_at),
    taxSnapshot: serializeJsonObject(record.tax_snapshot),
    creditNotes,
    allocations,
    lifecycleHistory,
    createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
    updatedAt: serializeDate(record.updatedAt) ?? new Date(0).toISOString(),
    items: record.items.map(serializeInvoiceItem),
  };
}

function serializeDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

export class PrismaBillingRepository implements BillingRepository {
  async listSubscriptions(
    query: SubscriptionListQuery,
  ): Promise<{ data: SubscriptionView[]; total: number }> {
    const where: Prisma.SubscriptionWhereInput = {};
    const customerFilter: Prisma.CustomerWhereInput = {};
    if (query.customer) {
      customerFilter.OR = [{ id: query.customer }, { business_id: query.customer }];
    }
    if (query.customerType) {
      customerFilter.type = query.customerType;
    }
    if (Object.keys(customerFilter).length > 0) {
      where.customer = customerFilter;
    }
    if (query.status) {
      where.status = String(query.status);
    }
    if (query.package) {
      where.package_name = { contains: query.package, mode: "insensitive" };
    }
    if (query.billingCycle) {
      where.billing_cycle = query.billingCycle;
    }
    if (query.startDate || query.endDate) {
      where.start_date = {};
      if (query.startDate) {
        where.start_date.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.start_date.lte = new Date(query.endDate);
      }
    }

    const sortDirection = query.sortOrder === "desc" ? "desc" : "asc";
    const [records, total] = await Promise.all([
      prisma.subscription.findMany({
        where,
        include: {
          customer: true,
          website_package: true,
          invoices: { orderBy: { createdAt: "desc" }, take: 1 },
        },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy:
          query.sortBy === "startDate"
            ? { start_date: sortDirection }
            : query.sortBy === "packageName"
              ? { package_name: sortDirection }
              : query.sortBy === "customer"
                ? { customer: { name: sortDirection } }
                : { createdAt: sortDirection },
      }),
      prisma.subscription.count({ where }),
    ]);

    const data = records.map((record) => {
      const currentInvoice = record.invoices[0]
        ? {
            id: record.invoices[0].id,
            businessId: record.invoices[0].business_id,
            total: decimalToNumber(record.invoices[0].total),
            status: record.invoices[0].status,
            dueDate: serializeDate(record.invoices[0].due_date),
          }
        : null;
      return {
        id: record.id,
        customerId: record.customer_id,
        customerBusinessId: record.customer.business_id,
        customerType: record.customer.type,
        websitePackageId: record.website_package_id,
        packageName: record.package_name,
        billingCycle: record.billing_cycle,
        status: record.status ?? null,
        startDate: serializeDate(record.start_date),
        expireDate: serializeDate(record.expire_date),
        originalExpireDate: serializeDate(record.original_expire_date),
        gracePeriodDays: record.grace_period_days,
        createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
        updatedAt: serializeDate(record.updatedAt) ?? new Date(0).toISOString(),
        currentInvoice,
      };
    });
    return { data, total };
  }

  async getSubscription(id: string): Promise<SubscriptionView | null> {
    const record = await prisma.subscription.findUnique({
      where: { id },
      include: {
        customer: true,
        website_package: true,
        invoices: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    if (!record) return null;
    const currentInvoice = record.invoices[0]
      ? {
          id: record.invoices[0].id,
          businessId: record.invoices[0].business_id,
          total: decimalToNumber(record.invoices[0].total),
          status: record.invoices[0].status,
          dueDate: serializeDate(record.invoices[0].due_date),
        }
      : null;
    return {
      id: record.id,
      customerId: record.customer_id,
      customerBusinessId: record.customer.business_id,
      customerType: record.customer.type,
      websitePackageId: record.website_package_id,
      packageName: record.package_name,
      billingCycle: record.billing_cycle,
      status: record.status ?? null,
      startDate: serializeDate(record.start_date),
      expireDate: serializeDate(record.expire_date),
      originalExpireDate: serializeDate(record.original_expire_date),
      gracePeriodDays: record.grace_period_days,
      createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
      updatedAt: serializeDate(record.updatedAt) ?? new Date(0).toISOString(),
      currentInvoice,
    };
  }

  async createSubscription(input: SubscriptionInput): Promise<SubscriptionView> {
    const customer = input.customerId
      ? await prisma.customer.findUnique({ where: { id: input.customerId } })
      : await prisma.customer.findUnique({
          where: { business_id: input.customerBusinessId ?? "" },
        });
    if (!customer) {
      throw new Error("Customer not found");
    }
    const billingCycle = input.billingCycle ?? "MONTHLY";
    const intervalMonths = billingCycleMonths(billingCycle);
    if (intervalMonths === null) throw new Error("Unsupported billing cycle.");
    const startDate = input.startDate ? new Date(input.startDate) : new Date();
    const expireDate = addBillingMonths(startDate, intervalMonths);
    const record = await prisma.subscription.create({
      data: {
        customer_id: customer.id,
        website_package_id: input.websitePackageId ?? undefined,
        package_name: input.packageName,
        billing_cycle: billingCycle,
        status: input.status ?? "ACTIVE",
        start_date: startDate,
        expire_date: expireDate,
        original_expire_date: expireDate,
        grace_period_days: input.gracePeriodDays ?? 0,
      },
      include: { customer: true, website_package: true },
    });
    return {
      id: record.id,
      customerId: record.customer_id,
      customerBusinessId: record.customer.business_id,
      customerType: record.customer.type,
      websitePackageId: record.website_package_id,
      packageName: record.package_name,
      billingCycle: record.billing_cycle,
      status: record.status ?? null,
      startDate: serializeDate(record.start_date),
      expireDate: serializeDate(record.expire_date),
      originalExpireDate: serializeDate(record.original_expire_date),
      gracePeriodDays: record.grace_period_days,
      createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
      updatedAt: serializeDate(record.updatedAt) ?? new Date(0).toISOString(),
      currentInvoice: null,
    };
  }

  async updateSubscription(
    id: string,
    input: SubscriptionUpdateInput,
  ): Promise<SubscriptionView | null> {
    const existing = await prisma.subscription.findUnique({ where: { id } });
    if (!existing) return null;
    const record = await prisma.subscription.update({
      where: { id },
      data: {
        package_name: input.packageName ?? undefined,
        billing_cycle: input.billingCycle ?? undefined,
        status: input.status ?? undefined,
        start_date: input.startDate ? new Date(input.startDate) : undefined,
        grace_period_days: input.gracePeriodDays,
        website_package_id: input.websitePackageId ?? undefined,
      },
      include: {
        customer: true,
        website_package: true,
        invoices: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    const updated = await this.getSubscription(record.id);
    await radiusAaaCache.refreshForCustomer(record.customer_id).catch(() => undefined);
    return updated;
  }

  async listInvoices(query: InvoiceListQuery): Promise<{ data: InvoiceView[]; total: number }> {
    const where: Prisma.InvoiceWhereInput = {};
    if (query.customer) {
      where.customer = { OR: [{ id: query.customer }, { business_id: query.customer }] };
    }
    if (query.subscription) {
      where.subscription = { id: query.subscription };
    }
    if (
      query.status &&
      query.status !== "OVERDUE" &&
      query.status !== "CREDITED" &&
      query.status !== "UNPAID"
    ) {
      where.status = query.status as Prisma.EnumInvoiceStatusFilter;
    }
    if (query.status === "CREDITED") {
      where.credit_notes = { some: {} };
    }
    if (query.fiscalYear) {
      where.fiscal_year = query.fiscalYear;
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      const contains = { contains: search, mode: "insensitive" as const };
      where.OR = [
        { tax_invoice_number: contains },
        { business_id: contains },
        { customer: { name: contains } },
        { customer: { business_id: contains } },
        { customer: { mobile: contains } },
        {
          subscription: {
            radius_entitlements: { some: { radius_user: { username: contains } } },
          },
        },
      ];
    }
    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) {
        where.createdAt.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.createdAt.lte = new Date(query.endDate);
      }
    }
    if (query.status === "UNPAID") {
      const unpaid = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT i."id"
        FROM "Invoice" i
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(pa."amount"), 0) AS paid
          FROM "PaymentAllocation" pa
          WHERE pa."invoice_id" = i."id"
        ) paid ON TRUE
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(cn."adjustment_amount"), 0) AS credited
          FROM "CreditNote" cn
          WHERE cn."invoice_id" = i."id"
        ) credited ON TRUE
        WHERE i."status" NOT IN ('DRAFT', 'VOID')
          AND i."total" - paid.paid - credited.credited > 0
          AND (i."due_date" IS NULL OR i."due_date" >= NOW())
          AND i."status" <> 'GRACE_PERIOD'
      `);
      if (unpaid.length === 0) return { data: [], total: 0 };
      where.id = { in: unpaid.map(({ id }) => id) };
    }
    if (query.overdue || query.status === "OVERDUE") {
      const overdue = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT i."id"
        FROM "Invoice" i
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(pa."amount"), 0) AS paid
          FROM "PaymentAllocation" pa
          WHERE pa."invoice_id" = i."id"
        ) paid ON TRUE
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(cn."adjustment_amount"), 0) AS credited
          FROM "CreditNote" cn
          WHERE cn."invoice_id" = i."id"
        ) credited ON TRUE
        WHERE i."status" NOT IN ('DRAFT', 'VOID')
          AND i."due_date" < NOW()
          AND i."total" - paid.paid - credited.credited > 0
      `);
      if (overdue.length === 0) return { data: [], total: 0 };
      where.id = { in: overdue.map(({ id }) => id) };
    }

    const [records, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        include: invoiceDetailInclude,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy:
          query.sortBy === "dueDate"
            ? { due_date: query.sortOrder === "desc" ? "desc" : "asc" }
            : query.sortBy === "total"
              ? { total: query.sortOrder === "desc" ? "desc" : "asc" }
              : query.sortBy === "status"
                ? { status: query.sortOrder === "desc" ? "desc" : "asc" }
                : { createdAt: query.sortOrder === "desc" ? "desc" : "asc" },
      }),
      prisma.invoice.count({ where }),
    ]);

    return { data: records.map(serializeInvoice), total };
  }

  async getInvoice(id: string): Promise<InvoiceView | null> {
    const record = await prisma.invoice.findFirst({
      where: { OR: [{ id }, { business_id: id }] },
      include: invoiceDetailInclude,
    });
    return record ? serializeInvoice(record) : null;
  }

  async createInvoice(input: InvoiceInput): Promise<InvoiceView> {
    const customer = input.customerId
      ? await prisma.customer.findUnique({ where: { id: input.customerId } })
      : await prisma.customer.findUnique({
          where: { business_id: input.customerBusinessId ?? "" },
        });
    if (!customer) {
      throw new Error("Customer not found");
    }
    const taxProfileId = input.taxProfileId?.trim() || null;
    if ((taxProfileId && input.tax !== undefined) || (!taxProfileId && input.taxPricingMode)) {
      throw new TaxInvoiceError(
        "Tax profile pricing cannot be combined with a legacy tax amount.",
        400,
        "invalid_tax_input",
      );
    }
    const pricingMode = taxProfileId ? parseTaxPricingMode(input.taxPricingMode) : null;
    const amount = new Prisma.Decimal(String(input.amount ?? 0));
    const discount = new Prisma.Decimal(String(input.discount ?? 0));
    const tax = new Prisma.Decimal(String(input.tax ?? 0));
    const adjustment = new Prisma.Decimal(String(input.adjustment ?? 0));
    const total = amount.minus(discount).plus(tax).plus(adjustment);
    const create = async (tx: Prisma.TransactionClient) => {
      if (input.subscriptionId) {
        await assertSubscriptionCustomer(tx, input.subscriptionId, customer.id);
      }
      const invoice = await tx.invoice.create({
        data: {
          business_id: `INV-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          customer: { connect: { id: customer.id } },
          ...(input.subscriptionId
            ? { subscription: { connect: { id: input.subscriptionId } } }
            : {}),
          period: input.period ?? null,
          amount,
          discount,
          adjustment,
          taxable_amount: taxProfileId ? 0 : amount.minus(discount),
          tax_amount: taxProfileId ? 0 : tax,
          total,
          due_date: input.dueDate
            ? new Date(input.dueDate)
            : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          status: (input.status as InvoiceStatus) ?? InvoiceStatus.DUE,
          ...(taxProfileId
            ? {
                tax_profile: { connect: { id: taxProfileId } },
                tax_pricing_mode: pricingMode ?? undefined,
              }
            : {}),
          items: {
            create: (input.lineItems?.length
              ? input.lineItems
              : [{ description: input.description ?? "Recurring service", amount: input.amount }]
            ).map((item) => ({
              description: item.description,
              amount: new Prisma.Decimal(String(item.amount)),
              taxable_amount: taxProfileId ? 0 : amount.minus(discount),
              tax_amount: taxProfileId ? 0 : tax,
            })),
          },
        },
        include: { customer: true, subscription: true, items: true },
      });
      await tx.invoiceStatusHistory.create({
        data: {
          invoice_id: invoice.id,
          status: invoice.status,
          reason: "Invoice created",
        },
      });
      if (invoice.status === InvoiceStatus.DRAFT) {
        await recalculateDraftInvoice(tx, invoice.id, {
          amount,
          discount,
          tax,
          adjustment,
          ...(input.lineItems
            ? {
                lineItems: input.lineItems.map((item) => ({
                  description: item.description,
                  amount: new Prisma.Decimal(String(item.amount)),
                })),
              }
            : {}),
        });
        return invoice;
      }
      return taxProfileId
        ? issueTaxInvoice(tx, invoice.id, { taxProfileId, pricingMode: pricingMode ?? undefined })
        : invoice;
    };
    const record = taxProfileId
      ? await runSerializableTaxTransaction(create)
      : await prisma.$transaction(create);
    const created = await this.getInvoice(record.id);
    if (!created) throw new Error("Created invoice could not be loaded.");
    return created;
  }

  async updateInvoice(id: string, input: InvoiceUpdateInput): Promise<InvoiceView | null> {
    const next = await prisma.$transaction(async (tx) => {
      const found = await tx.invoice.findFirst({
        where: { OR: [{ id }, { business_id: id }] },
        select: { id: true },
      });
      if (!found) return null;
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "Invoice" WHERE "id" = ${found.id} FOR UPDATE
      `);
      const existing = await tx.invoice.findUniqueOrThrow({ where: { id: found.id } });
      const hasFinancialChanges =
        input.amount !== undefined ||
        input.discount !== undefined ||
        input.tax !== undefined ||
        input.adjustment !== undefined ||
        input.lineItems !== undefined;
      const hasContentChanges =
        hasFinancialChanges ||
        input.period !== undefined ||
        input.dueDate !== undefined ||
        input.subscriptionId !== undefined ||
        input.description !== undefined;
      if (hasContentChanges) {
        const creditNote = await tx.creditNote.findFirst({
          where: { invoice_id: existing.id },
          select: { id: true },
        });
        if (
          existing.status !== InvoiceStatus.DRAFT ||
          existing.tax_issued_at ||
          existing.tax_invoice_number ||
          creditNote
        ) {
          throw new TaxInvoiceError(
            "Only an unissued draft invoice can be edited.",
            409,
            "invoice_not_draft",
          );
        }
      }
      if (existing.tax_issued_at && hasFinancialChanges) {
        throw new TaxInvoiceError(
          "Issued tax invoice financial fields cannot be changed.",
          409,
          "issued_tax_invoice_immutable",
        );
      }
      if (input.subscriptionId) {
        await assertSubscriptionCustomer(tx, input.subscriptionId, existing.customer_id);
      }
      if (input.description !== undefined && input.lineItems === undefined) {
        const items = await tx.invoiceItem.findMany({
          where: { invoice_id: existing.id },
          select: { id: true },
          take: 2,
        });
        if (items.length !== 1 || !items[0]) {
          throw new TaxInvoiceError(
            "Use lineItems to edit descriptions on a multi-item invoice.",
            400,
            "draft_invoice_line_edit_required",
          );
        }
        await tx.invoiceItem.update({
          where: { id: items[0].id },
          data: { description: input.description },
        });
      }
      const updateData: Prisma.InvoiceUpdateInput = {};
      if (input.period !== undefined) updateData.period = input.period;
      if (input.status) updateData.status = input.status as InvoiceStatus;
      if (input.dueDate) updateData.due_date = new Date(input.dueDate);
      if (input.subscriptionId) {
        updateData.subscription = { connect: { id: input.subscriptionId } };
      }
      const invoice = await tx.invoice.update({
        where: { id: existing.id },
        data: updateData,
        include: { customer: true, subscription: true, items: true },
      });
      if (hasFinancialChanges) {
        await recalculateDraftInvoice(tx, invoice.id, {
          ...(input.amount !== undefined ? { amount: new Prisma.Decimal(input.amount) } : {}),
          ...(input.discount !== undefined ? { discount: new Prisma.Decimal(input.discount) } : {}),
          ...(input.tax !== undefined ? { tax: new Prisma.Decimal(input.tax) } : {}),
          ...(input.adjustment !== undefined
            ? { adjustment: new Prisma.Decimal(input.adjustment) }
            : {}),
          ...(input.lineItems
            ? {
                lineItems: input.lineItems.map((item) => ({
                  description: item.description,
                  amount: new Prisma.Decimal(String(item.amount)),
                })),
              }
            : {}),
        });
      }
      if (invoice.status !== existing.status) {
        await tx.invoiceStatusHistory.create({
          data: {
            invoice_id: invoice.id,
            status: invoice.status,
            reason: `Invoice status changed from ${existing.status} to ${invoice.status}`,
          },
        });
        if (invoice.status === InvoiceStatus.SUSPENDED) {
          await tx.suspensionEvent.create({
            data: { invoice_id: invoice.id, reason: "Invoice entered suspended status" },
          });
        } else if (existing.status === InvoiceStatus.SUSPENDED) {
          await tx.reconnectionEvent.create({
            data: { invoice_id: invoice.id, reason: `Invoice restored to ${invoice.status}` },
          });
        }
      }
      return { id: invoice.id };
    });
    if (!next) return null;
    const updated = await this.getInvoice(next.id);
    return updated;
  }

  async listPayments(query: PaymentListQuery): Promise<{ data: PaymentView[]; total: number }> {
    const where: Prisma.PaymentWhereInput = {};
    if (query.customer) {
      where.customer = { OR: [{ id: query.customer }, { business_id: query.customer }] };
    }
    if (query.invoice) {
      where.invoice = { OR: [{ id: query.invoice }, { business_id: query.invoice }] };
    }
    if (query.paymentMethod) {
      where.method = query.paymentMethod;
    }
    if (query.status) {
      where.status = query.status as PaymentStatus;
    }
    if (query.startDate || query.endDate) {
      where.createdAt = {};
      if (query.startDate) {
        where.createdAt.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.createdAt.lte = new Date(query.endDate);
      }
    }

    const [records, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: { customer: true, invoice: true },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy:
          query.sortBy === "amount"
            ? { amount: query.sortOrder === "desc" ? "desc" : "asc" }
            : query.sortBy === "paidAt"
              ? { paid_at: query.sortOrder === "desc" ? "desc" : "asc" }
              : { createdAt: query.sortOrder === "desc" ? "desc" : "asc" },
      }),
      prisma.payment.count({ where }),
    ]);

    return {
      total,
      data: records.map((record) => ({
        id: record.id,
        businessId: record.business_id,
        customerId: record.customer_id,
        customerBusinessId: record.customer.business_id,
        invoiceId: record.invoice_id,
        invoiceBusinessId: record.invoice?.business_id ?? null,
        amount: decimalToNumber(record.amount),
        method: record.method,
        reference: record.reference,
        status: record.status,
        paidAt: serializeDate(record.paid_at),
        createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
        notes: record.reference ?? null,
      })),
    };
  }

  async getPayment(id: string): Promise<PaymentView | null> {
    const record = await prisma.payment.findFirst({
      where: { OR: [{ id }, { business_id: id }] },
      include: { customer: true, invoice: true },
    });
    if (!record) return null;
    return {
      id: record.id,
      businessId: record.business_id,
      customerId: record.customer_id,
      customerBusinessId: record.customer.business_id,
      invoiceId: record.invoice_id,
      invoiceBusinessId: record.invoice?.business_id ?? null,
      amount: decimalToNumber(record.amount),
      method: record.method,
      reference: record.reference,
      status: record.status,
      paidAt: serializeDate(record.paid_at),
      createdAt: serializeDate(record.createdAt) ?? new Date(0).toISOString(),
      notes: record.reference ?? null,
    };
  }

  async createPayment(input: PaymentInput): Promise<PaymentView> {
    const customer = input.customerId
      ? await prisma.customer.findUnique({ where: { id: input.customerId } })
      : await prisma.customer.findUnique({
          where: { business_id: input.customerBusinessId ?? "" },
        });
    if (!customer) {
      throw new Error("Customer not found");
    }

    let invoice: {
      id: string;
      total: Prisma.Decimal;
      customer_id: string;
      due_date: Date | null;
      status: InvoiceStatus;
      subscription_id: string | null;
    } | null = null;
    if (input.invoiceId) {
      invoice = await prisma.invoice.findUnique({ where: { id: input.invoiceId } });
    } else if (input.invoiceBusinessId) {
      invoice = await prisma.invoice.findUnique({
        where: { business_id: input.invoiceBusinessId },
      });
    }
    if ((input.invoiceId || input.invoiceBusinessId) && !invoice) {
      throw new Error("Invoice not found");
    }
    if (invoice && invoice.customer_id !== customer.id) {
      throw new Error("Payment invoice does not belong to the selected customer.");
    }
    if (
      invoice &&
      (invoice.status === InvoiceStatus.DRAFT || invoice.status === InvoiceStatus.VOID)
    ) {
      throw new TaxInvoiceError(
        "Draft or void invoices cannot receive payments.",
        409,
        "invoice_not_payable",
      );
    }

    const amount = new Prisma.Decimal(input.amount ?? 0);
    const reference =
      input.reference ?? `PAY-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const duplicate = await prisma.payment.findFirst({ where: { reference } });
    if (duplicate) {
      throw new Error("Payment reference already exists.");
    }

    const payment = await prisma.$transaction(async (tx) => {
      if (invoice) {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "Invoice" WHERE "id" = ${invoice.id} FOR UPDATE
        `);
        if (locked.length !== 1) throw new Error("Payment invoice not found.");
      }
      const created = await tx.payment.create({
        data: {
          business_id: `PAY-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          invoice_id: invoice?.id ?? null,
          customer_id: customer.id,
          amount,
          method: input.method ?? "CASH",
          reference,
          status: (input.status as PaymentStatus) ?? PaymentStatus.PAID,
          paid_at: input.paidAt ? new Date(input.paidAt) : new Date(),
        },
        include: { customer: true, invoice: true },
      });

      if (invoice) {
        const currentInvoice = await tx.invoice.findUnique({
          where: { id: invoice.id },
          select: { total: true, status: true },
        });
        if (!currentInvoice) {
          throw new Error("Payment invoice not found.");
        }
        let targetStatus = currentInvoice.status;
        if (created.status === PaymentStatus.PAID) {
          const [existingAllocations, creditNotes] = await Promise.all([
            tx.paymentAllocation.aggregate({
              _sum: { amount: true },
              where: { invoice_id: invoice.id },
            }),
            tx.creditNote.aggregate({
              _sum: { adjustment_amount: true },
              where: { invoice_id: invoice.id },
            }),
          ]);
          const paidBefore = existingAllocations._sum.amount ?? new Prisma.Decimal(0);
          const creditedAmount = creditNotes._sum.adjustment_amount ?? new Prisma.Decimal(0);
          const balance = calculateInvoiceBalance({
            total: currentInvoice.total,
            paidAmount: paidBefore,
            creditedAmount,
          });
          if (amount.gt(balance.dueAmount)) {
            throw new PaymentAllocationError();
          }
          await tx.paymentAllocation.create({
            data: {
              payment_id: created.id,
              invoice_id: invoice.id,
              amount,
              note: `Applied payment ${created.business_id}`,
            },
          });
          const balanceAfterPayment = calculateInvoiceBalance({
            total: currentInvoice.total,
            paidAmount: paidBefore.plus(amount),
            creditedAmount,
          });
          targetStatus = balanceAfterPayment.dueAmount.eq(0)
            ? InvoiceStatus.PAID
            : currentInvoice.status;
        }
        if (targetStatus !== currentInvoice.status) {
          await tx.invoice.update({
            where: { id: invoice.id },
            data: { status: targetStatus },
          });
          await tx.invoiceStatusHistory.create({
            data: {
              invoice_id: invoice.id,
              status: targetStatus,
              reason: `Invoice status changed from ${currentInvoice.status} to ${targetStatus} by payment`,
            },
          });
          if (currentInvoice.status === InvoiceStatus.SUSPENDED) {
            await tx.reconnectionEvent.create({
              data: {
                invoice_id: invoice.id,
                reason: "Suspended invoice paid and service restored",
              },
            });
          }
        }

        if (
          targetStatus === InvoiceStatus.PAID &&
          currentInvoice.status !== InvoiceStatus.PAID &&
          invoice.subscription_id
        ) {
          if (!(await tryAcquireBillingLifecycleLock(tx))) {
            throw new Error("Billing lifecycle is processing; retry the payment request.");
          }
          const subscription = await tx.subscription.findUnique({
            where: { id: invoice.subscription_id },
          });
          if (subscription?.expire_date) {
            const cycleMonths = billingCycleMonths(subscription.billing_cycle ?? "MONTHLY");
            if (cycleMonths !== null) {
              const originalExpiry = subscription.original_expire_date ?? subscription.expire_date;
              const paidAt = created.paid_at ?? new Date();
              const customerServices = await tx.customerService.findMany({
                where: { subscription_id: subscription.id, deletedAt: null },
                include: {
                  billing_policy: { select: { grace_period_days: true } },
                },
              });
              const expiryAfterSuspension = customerServices.some(
                (customerService) =>
                  customerService.status === ServiceLifecycleStatus.SUSPENDED &&
                  (customerService.effective_cutoff_at
                    ? customerService.effective_cutoff_at <= paidAt
                    : subscription.expire_date !== null && subscription.expire_date <= paidAt),
              );
              const expiry = expiryAfterSuspension
                ? addBillingMonths(paidAt, cycleMonths)
                : nextAnchoredExpiry(originalExpiry, cycleMonths, paidAt);
              await tx.subscription.update({
                where: { id: subscription.id },
                data: {
                  expire_date: expiry,
                  status: "ACTIVE",
                  ...(expiryAfterSuspension ? { original_expire_date: expiry } : {}),
                },
              });
              for (const customerService of customerServices) {
                const graceDays =
                  customerService.billing_policy?.grace_period_days ??
                  subscription.grace_period_days ??
                  3;
                await tx.customerService.update({
                  where: { id: customerService.id },
                  data: {
                    status: ServiceLifecycleStatus.ACTIVE,
                    original_expiry_at: expiry,
                    effective_cutoff_at: new Date(
                      expiry.getTime() + graceDays * 24 * 60 * 60 * 1000,
                    ),
                    grace_granted_at: null,
                    suspended_at: null,
                    last_billed_cycle_key: created.id,
                  },
                });
                const wasSuspended = customerService.status === ServiceLifecycleStatus.SUSPENDED;
                const renewalKey = `renewal:${customerService.id}:${created.id}`;
                await tx.billingLifecycleEvent.createMany({
                  data: [
                    {
                      service_id: customerService.id,
                      event_type:
                        wasSuspended && expiryAfterSuspension
                          ? BillingEventType.PAYMENT_REACTIVATED
                          : BillingEventType.CYCLE_EVALUATED,
                      idempotency_key: renewalKey,
                      occurred_at: paidAt,
                      metadata: {
                        paymentTransactionId: created.id,
                        nextExpiryAt: expiry.toISOString(),
                        renewedAfterSuspension: wasSuspended && expiryAfterSuspension,
                      },
                    },
                  ],
                  skipDuplicates: true,
                });

                if (wasSuspended) {
                  await tx.radiusEntitlement.updateMany({
                    where: { customer_service_id: customerService.id },
                    data: {
                      state: "ACTIVE",
                      effective_until: expiry,
                      reason: "Subscription renewed by paid invoice",
                    },
                  });
                  const entitlements = await tx.radiusEntitlement.findMany({
                    where: { customer_service_id: customerService.id },
                    select: { radius_user_id: true },
                  });
                  const radiusUserIds = [
                    ...new Set(entitlements.flatMap(({ radius_user_id }) => radius_user_id ?? [])),
                  ];
                  if (radiusUserIds.length > 0) {
                    await tx.radiusUser.updateMany({
                      where: { id: { in: radiusUserIds } },
                      data: { status: "ACTIVE" },
                    });
                  }
                  const idempotencyKey = `renewal-reactivate:${customerService.id}:${created.id}`;
                  const taskExists = await tx.provisioningTask.findUnique({
                    where: { idempotency_key: idempotencyKey },
                    select: { id: true },
                  });
                  if (!taskExists) {
                    await tx.provisioningTask.create({
                      data: {
                        business_id: `BILL-${randomUUID()}`,
                        customer_id: subscription.customer_id,
                        customer_service_id: customerService.id,
                        action: "REACTIVATE_PPPOE_USER",
                        status: "PENDING",
                        idempotency_key: idempotencyKey,
                        payload: { reason: "Paid invoice renewed prepaid service" },
                      },
                    });
                  }
                }
              }
              await tx.radiusEntitlement.updateMany({
                where: { subscription_id: subscription.id },
                data: {
                  state: "ACTIVE",
                  effective_until: expiry,
                  reason: "Subscription renewed by paid invoice",
                },
              });
              if (subscription.status === "SUSPENDED" && customerServices.length === 0) {
                const idempotencyKey = `billing-reconnection:${created.id}`;
                const taskExists = await tx.provisioningTask.findUnique({
                  where: { idempotency_key: idempotencyKey },
                  select: { id: true },
                });
                if (!taskExists) {
                  await tx.provisioningTask.create({
                    data: {
                      business_id: `BILL-${randomUUID()}`,
                      customer_id: subscription.customer_id,
                      action: "REACTIVATE",
                      status: "PENDING",
                      idempotency_key: idempotencyKey,
                      payload: {
                        reason: "Paid invoice renewed prepaid subscription",
                        subscriptionId: subscription.id,
                      },
                    },
                  });
                }
              }
            }
          }
        }
      }

      return created;
    });

    if (payment.invoice_id) {
      await radiusAaaCache.refreshForCustomer(customer.id).catch(() => undefined);
    }

    return {
      id: payment.id,
      businessId: payment.business_id,
      customerId: payment.customer_id,
      customerBusinessId: payment.customer.business_id,
      invoiceId: payment.invoice_id,
      invoiceBusinessId: payment.invoice?.business_id ?? null,
      amount: decimalToNumber(payment.amount),
      method: payment.method,
      reference: payment.reference,
      status: payment.status,
      paidAt: serializeDate(payment.paid_at),
      createdAt: serializeDate(payment.createdAt) ?? new Date(0).toISOString(),
      notes: payment.reference ?? null,
    };
  }

  async getCustomerBillingSummary(customerId: string): Promise<CustomerBillingSummary | null> {
    const customer = await prisma.customer.findFirst({
      where: { OR: [{ id: customerId }, { business_id: customerId }] },
      include: {
        subscriptions: { orderBy: { createdAt: "desc" } },
        invoices: { orderBy: { createdAt: "desc" }, take: 1 },
        payments: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    if (!customer) return null;

    const [invoices, paymentCount, paymentAggregate, serviceCount] = await Promise.all([
      prisma.invoice.findMany({
        where: { customer_id: customer.id },
        include: {
          payment_allocations: { select: { amount: true } },
          credit_notes: { select: { adjustment_amount: true } },
        },
      }),
      prisma.payment.count({ where: { customer_id: customer.id } }),
      prisma.payment.aggregate({
        where: { customer_id: customer.id },
        _sum: { amount: true },
      }),
      prisma.customerService.count({
        where: { customer_id: customer.id, deletedAt: null },
      }),
    ]);
    const outstandingFor = (invoice: (typeof invoices)[number]): number => {
      const allocated = invoice.payment_allocations.reduce(
        (amount, allocation) => amount.plus(allocation.amount),
        new Prisma.Decimal(0),
      );
      const credited = invoice.credit_notes.reduce(
        (amount, note) => amount.plus(note.adjustment_amount),
        new Prisma.Decimal(0),
      );
      return decimalToNumber(
        calculateInvoiceBalance({
          total: invoice.total,
          paidAmount: allocated,
          creditedAmount: credited,
        }).dueAmount,
      );
    };
    const totalOutstanding = invoices.reduce((sum, invoice) => sum + outstandingFor(invoice), 0);
    const overdueAmount = invoices
      .filter((invoice) => invoice.due_date && new Date(invoice.due_date).getTime() < Date.now())
      .reduce((sum, invoice) => sum + outstandingFor(invoice), 0);
    const allocatedAmount = invoices.reduce(
      (sum, invoice) =>
        sum +
        invoice.payment_allocations.reduce(
          (amount, allocation) => amount + decimalToNumber(allocation.amount),
          0,
        ),
      0,
    );

    return {
      customerId: customer.id,
      customerBusinessId: customer.business_id,
      customerType: customer.type,
      serviceCount,
      subscriptionCount: customer.subscriptions.length,
      invoiceCount: invoices.length,
      paymentCount,
      allocatedAmount: Number(allocatedAmount.toFixed(2)),
      activeSubscriptions: customer.subscriptions.filter(
        (subscription) => subscription.status === "ACTIVE",
      ).length,
      currentPackage: customer.subscriptions[0]?.package_name ?? customer.package_name ?? null,
      latestInvoice: customer.invoices[0]
        ? {
            id: customer.invoices[0].id,
            businessId: customer.invoices[0].business_id,
            amount: decimalToNumber(customer.invoices[0].amount),
            total: decimalToNumber(customer.invoices[0].total),
            status: customer.invoices[0].status,
            dueDate: serializeDate(customer.invoices[0].due_date),
          }
        : null,
      totalOutstanding: Number(totalOutstanding.toFixed(2)),
      overdueAmount: Number(overdueAmount.toFixed(2)),
      latestPayment: customer.payments[0]
        ? {
            id: customer.payments[0].id,
            amount: decimalToNumber(customer.payments[0].amount),
            status: customer.payments[0].status,
            paidAt: serializeDate(customer.payments[0].paid_at),
          }
        : null,
      paymentHistorySummary: {
        totalPayments: paymentCount,
        totalCollected: decimalToNumber(paymentAggregate._sum.amount),
      },
      billingStatus: totalOutstanding > 0 ? (overdueAmount > 0 ? "OVERDUE" : "PENDING") : "PAID",
    };
  }
}
