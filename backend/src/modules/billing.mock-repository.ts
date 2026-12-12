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
import { addBillingMonths, billingCycleMonths } from "./billing-cycle.js";
import { PaymentAllocationError } from "./billing.types.js";

const makeId = (prefix: string): string =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const subscriptions: SubscriptionView[] = [];
const invoices: InvoiceView[] = [];
const payments: PaymentView[] = [];

function toMoney(value: number | string | null | undefined): number {
  return Number(Number(value ?? 0).toFixed(2));
}

function toDateString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

export class MockBillingRepository implements BillingRepository {
  async listSubscriptions(
    query: SubscriptionListQuery,
  ): Promise<{ data: SubscriptionView[]; total: number }> {
    let data = [...subscriptions];
    const startDate = query.startDate;
    const endDate = query.endDate;
    if (query.customer) {
      data = data.filter(
        (entry) =>
          entry.customerId === query.customer ||
          entry.customerBusinessId === query.customer ||
          entry.id === query.customer,
      );
    }
    if (query.customerType) {
      data = data.filter((entry) => entry.customerType === query.customerType);
    }
    if (query.status) {
      data = data.filter((entry) => String(entry.status) === String(query.status));
    }
    const packageFilter = query.package?.trim();
    if (packageFilter) {
      data = data.filter((entry) =>
        entry.packageName.toLowerCase().includes(packageFilter.toLowerCase()),
      );
    }
    if (query.billingCycle) {
      data = data.filter((entry) => entry.billingCycle === query.billingCycle);
    }
    if (startDate) {
      data = data.filter((entry) => !!entry.startDate && entry.startDate >= startDate);
    }
    if (endDate) {
      data = data.filter((entry) => !!entry.startDate && entry.startDate <= endDate);
    }
    return { data: data.slice(0, query.limit), total: data.length };
  }

  async getSubscription(id: string): Promise<SubscriptionView | null> {
    return subscriptions.find((entry) => entry.id === id) ?? null;
  }

  async createSubscription(input: SubscriptionInput): Promise<SubscriptionView> {
    const startDate = new Date(input.startDate ?? new Date());
    const cycle = input.billingCycle ?? "MONTHLY";
    const intervalMonths = billingCycleMonths(cycle);
    if (intervalMonths === null) throw new Error("Unsupported billing cycle.");
    const expiry = toDateString(addBillingMonths(startDate, intervalMonths));
    const record: SubscriptionView = {
      id: makeId("SUB"),
      customerId: input.customerId ?? "",
      customerBusinessId: input.customerBusinessId ?? null,
      customerType: null,
      websitePackageId: input.websitePackageId ?? null,
      packageName: input.packageName,
      billingCycle: cycle,
      status: input.status ?? "ACTIVE",
      startDate: toDateString(startDate),
      expireDate: expiry,
      originalExpireDate: expiry,
      gracePeriodDays: input.gracePeriodDays ?? 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentInvoice: null,
    };
    subscriptions.push(record);
    return record;
  }

  async updateSubscription(
    id: string,
    input: SubscriptionUpdateInput,
  ): Promise<SubscriptionView | null> {
    const index = subscriptions.findIndex((entry) => entry.id === id);
    if (index === -1) return null;
    const current = subscriptions[index];
    const updated: SubscriptionView = {
      ...current,
      ...(input.packageName ? { packageName: input.packageName } : {}),
      ...(input.billingCycle ? { billingCycle: input.billingCycle } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.startDate ? { startDate: toDateString(input.startDate) } : {}),
      ...(input.gracePeriodDays !== undefined ? { gracePeriodDays: input.gracePeriodDays } : {}),
      ...(input.websitePackageId ? { websitePackageId: input.websitePackageId } : {}),
      updatedAt: new Date().toISOString(),
    };
    subscriptions[index] = updated;
    return updated;
  }

  async listInvoices(query: InvoiceListQuery): Promise<{ data: InvoiceView[]; total: number }> {
    let data = [...invoices];
    const startDate = query.startDate;
    const endDate = query.endDate;
    if (query.customer) {
      data = data.filter(
        (entry) =>
          entry.customerId === query.customer || entry.customerBusinessId === query.customer,
      );
    }
    if (query.subscription) {
      data = data.filter((entry) => entry.subscriptionId === query.subscription);
    }
    if (query.status) {
      data = data.filter((entry) => String(entry.status) === String(query.status));
    }
    if (query.fiscalYear) {
      data = data.filter((entry) => entry.fiscalYear === query.fiscalYear);
    }
    if (query.search) {
      const search = query.search.toLowerCase();
      data = data.filter(
        (entry) =>
          entry.businessId.toLowerCase().includes(search) ||
          (entry.taxInvoiceNumber ?? "").toLowerCase().includes(search) ||
          (entry.customerName ?? "").toLowerCase().includes(search) ||
          (entry.pppoeUsername ?? "").toLowerCase().includes(search) ||
          (entry.packageName ?? "").toLowerCase().includes(search),
      );
    }
    if (startDate) {
      data = data.filter((entry) => !!entry.createdAt && entry.createdAt >= startDate);
    }
    if (endDate) {
      data = data.filter((entry) => !!entry.createdAt && entry.createdAt <= endDate);
    }
    if (query.overdue) {
      data = data.filter(
        (entry) => entry.dueAmount > 0 && entry.dueDate && entry.dueDate < new Date().toISOString(),
      );
    }
    return { data: data.slice(0, query.limit), total: data.length };
  }

  async getInvoice(id: string): Promise<InvoiceView | null> {
    return (
      invoices.find(
        (entry) =>
          entry.id === id || entry.businessId === id || entry.taxInvoiceNumber === id,
      ) ?? null
    );
  }

  async createInvoice(input: InvoiceInput): Promise<InvoiceView> {
    const amount = toMoney(input.amount);
    const discount = toMoney(input.discount);
    const tax = toMoney(input.tax);
    const adjustment = toMoney(input.adjustment);
    const total = Number((amount - discount + tax + adjustment).toFixed(2));
    const record: InvoiceView = {
      id: makeId("INV"),
      businessId: makeId("INV"),
      customerId: input.customerId ?? "",
      customerBusinessId: input.customerBusinessId ?? null,
      customerName: null,
      pppoeUsername: null,
      subscriptionId: input.subscriptionId ?? null,
      packageName: input.period ?? null,
      period: input.period ?? null,
      amount,
      discount,
      tax,
      adjustment,
      taxableAmount: (amount - discount).toFixed(2),
      sdAmount: "0.00",
      vatAmount: "0.00",
      levyAmount: "0.00",
      taxAmount: tax.toFixed(2),
      total,
      paidAmount: 0,
      creditedAmount: 0,
      netPayable: total,
      dueAmount: total,
      dueDate: toDateString(input.dueDate ?? new Date()),
      status: (input.status as string) ?? "DUE",
      effectiveStatus: "UNPAID",
      gatewayTransactionId: null,
      taxProfileId: input.taxProfileId ?? null,
      taxPricingMode: input.taxPricingMode ?? null,
      fiscalYear: null,
      taxInvoiceNumber: null,
      taxIssuedAt: null,
      taxSnapshot: null,
      creditNotes: [],
      allocations: [],
      lifecycleHistory: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: makeId("ITM"),
          description: input.description ?? "Service billing",
          amount,
          taxableAmount: (amount - discount).toFixed(2),
          sdAmount: "0.00",
          vatAmount: "0.00",
          levyAmount: "0.00",
          taxAmount: tax.toFixed(2),
          taxPricingMode: null,
          taxSnapshot: null,
        },
      ],
    };
    invoices.push(record);
    return record;
  }

  async updateInvoice(id: string, input: InvoiceUpdateInput): Promise<InvoiceView | null> {
    const index = invoices.findIndex((entry) => entry.id === id || entry.businessId === id);
    if (index === -1) return null;
    const current = invoices[index];
    const next: InvoiceView = {
      ...current,
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.period ? { period: input.period } : {}),
      ...(input.amount !== undefined ? { amount: toMoney(input.amount) } : {}),
      ...(input.discount !== undefined ? { discount: toMoney(input.discount) } : {}),
      ...(input.tax !== undefined ? { tax: toMoney(input.tax) } : {}),
      ...(input.adjustment !== undefined ? { adjustment: toMoney(input.adjustment) } : {}),
      ...(input.dueDate ? { dueDate: toDateString(input.dueDate) } : {}),
      ...(input.status ? { status: input.status } : {}),
      updatedAt: new Date().toISOString(),
    };
    const totalBase = next.amount - next.discount + next.tax + next.adjustment;
    next.total = Number(totalBase.toFixed(2));
    next.netPayable = Number(Math.max(0, next.total - next.creditedAmount).toFixed(2));
    next.dueAmount = Number(Math.max(0, next.netPayable - next.paidAmount).toFixed(2));
    next.effectiveStatus =
      next.creditedAmount > 0
        ? "CREDITED"
        : next.dueAmount <= 0
          ? "PAID"
          : next.dueDate && next.dueDate < new Date().toISOString()
            ? "OVERDUE"
            : next.status === "GRACE_PERIOD"
              ? "GRACE_PERIOD"
              : "UNPAID";
    invoices[index] = next;
    return next;
  }

  async listPayments(query: PaymentListQuery): Promise<{ data: PaymentView[]; total: number }> {
    let data = [...payments];
    const startDate = query.startDate;
    const endDate = query.endDate;
    if (query.customer) {
      data = data.filter(
        (entry) =>
          entry.customerId === query.customer || entry.customerBusinessId === query.customer,
      );
    }
    if (query.invoice) {
      data = data.filter(
        (entry) => entry.invoiceId === query.invoice || entry.invoiceBusinessId === query.invoice,
      );
    }
    if (query.paymentMethod) {
      data = data.filter((entry) => entry.method === query.paymentMethod);
    }
    if (query.status) {
      data = data.filter((entry) => String(entry.status) === String(query.status));
    }
    if (startDate) {
      data = data.filter((entry) => !!entry.createdAt && entry.createdAt >= startDate);
    }
    if (endDate) {
      data = data.filter((entry) => !!entry.createdAt && entry.createdAt <= endDate);
    }
    return { data: data.slice(0, query.limit), total: data.length };
  }

  async getPayment(id: string): Promise<PaymentView | null> {
    return payments.find((entry) => entry.id === id || entry.businessId === id) ?? null;
  }

  async createPayment(input: PaymentInput): Promise<PaymentView> {
    const invoice = input.invoiceId
      ? invoices.find((entry) => entry.id === input.invoiceId)
      : input.invoiceBusinessId
        ? invoices.find((entry) => entry.businessId === input.invoiceBusinessId)
        : null;
    if ((input.invoiceId || input.invoiceBusinessId) && !invoice) {
      throw new Error("Invoice not found");
    }
    if (invoice && invoice.customerId !== (input.customerId ?? "") && invoice.customerBusinessId !== input.customerBusinessId) {
      throw new Error("Payment invoice does not belong to the selected customer.");
    }
    const record: PaymentView = {
      id: makeId("PAY"),
      businessId: makeId("PAY"),
      customerId: input.customerId ?? invoice?.customerId ?? "",
      customerBusinessId: input.customerBusinessId ?? invoice?.customerBusinessId ?? null,
      invoiceId: invoice?.id ?? null,
      invoiceBusinessId: invoice?.businessId ?? input.invoiceBusinessId ?? null,
      amount: toMoney(input.amount),
      method: input.method ?? null,
      reference: input.reference ?? null,
      status: (input.status as string) ?? "PAID",
      paidAt: toDateString(input.paidAt ?? new Date()),
      createdAt: new Date().toISOString(),
      notes: input.notes ?? null,
    };
    if (invoice && record.status === "PAID") {
      if (record.amount > invoice.dueAmount) throw new PaymentAllocationError();
      invoice.paidAmount = toMoney(invoice.paidAmount + record.amount);
      invoice.dueAmount = Number(
        Math.max(0, invoice.netPayable - invoice.paidAmount).toFixed(2),
      );
      invoice.allocations.push({
        id: makeId("ALC"),
        paymentId: record.id,
        paymentBusinessId: record.businessId,
        amount: record.amount,
        method: record.method,
        reference: record.reference,
        gatewayProvider: null,
        gatewayTransactionId: null,
        gatewayVerifiedAt: null,
        paidAt: record.paidAt,
      });
      if (invoice.dueAmount === 0 && invoice.status !== "PAID") {
        const previousStatus = invoice.status;
        invoice.status = "PAID";
        invoice.lifecycleHistory.push({
          id: makeId("HIS"),
          type: "STATUS",
          status: "PAID",
          reason: `Invoice status changed from ${previousStatus} to PAID by payment`,
          createdAt: new Date().toISOString(),
        });
      }
      invoice.effectiveStatus =
        invoice.creditedAmount > 0
          ? "CREDITED"
          : invoice.dueAmount <= 0
            ? "PAID"
            : invoice.dueDate && invoice.dueDate < new Date().toISOString()
              ? "OVERDUE"
              : invoice.status === "GRACE_PERIOD"
                ? "GRACE_PERIOD"
                : "UNPAID";
      invoice.updatedAt = new Date().toISOString();
    }
    payments.push(record);
    return record;
  }

  async getCustomerBillingSummary(customerId: string): Promise<CustomerBillingSummary | null> {
    const customerSubscriptions = subscriptions.filter(
      (subscription) =>
        subscription.customerId === customerId || subscription.customerBusinessId === customerId,
    );
    const customerInvoices = invoices.filter(
      (invoice) => invoice.customerId === customerId || invoice.customerBusinessId === customerId,
    );
    const customerPayments = payments.filter(
      (payment) => payment.customerId === customerId || payment.customerBusinessId === customerId,
    );
    const latestInvoice =
      [...customerInvoices].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )[0] ?? null;
    const latestPayment =
      [...customerPayments].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )[0] ?? null;
    const totalOutstanding = customerInvoices.reduce((sum, invoice) => sum + invoice.dueAmount, 0);
    const overdueAmount = customerInvoices
      .filter(
        (invoice) =>
          invoice.dueAmount > 0 && invoice.dueDate && invoice.dueDate < new Date().toISOString(),
      )
      .reduce((sum, invoice) => sum + invoice.dueAmount, 0);

    return {
      customerId,
      customerBusinessId: customerId,
      customerType: null,
      serviceCount: 0,
      subscriptionCount: customerSubscriptions.length,
      invoiceCount: customerInvoices.length,
      paymentCount: customerPayments.length,
      allocatedAmount: customerPayments
        .filter((payment) => payment.invoiceId !== null)
        .reduce((sum, payment) => sum + payment.amount, 0),
      activeSubscriptions: customerSubscriptions.filter(
        (subscription) => subscription.status === "ACTIVE",
      ).length,
      currentPackage: customerSubscriptions[0]?.packageName ?? null,
      latestInvoice: latestInvoice
        ? {
            id: latestInvoice.id,
            businessId: latestInvoice.businessId,
            amount: latestInvoice.amount,
            total: latestInvoice.total,
            status: latestInvoice.status,
            dueDate: latestInvoice.dueDate,
          }
        : null,
      totalOutstanding,
      overdueAmount,
      latestPayment: latestPayment
        ? {
            id: latestPayment.id,
            amount: latestPayment.amount,
            status: latestPayment.status,
            paidAt: latestPayment.paidAt,
          }
        : null,
      paymentHistorySummary: {
        totalPayments: customerPayments.length,
        totalCollected: customerPayments.reduce((sum, payment) => sum + payment.amount, 0),
      },
      billingStatus: totalOutstanding > 0 ? "PENDING" : "PAID",
    };
  }
}
