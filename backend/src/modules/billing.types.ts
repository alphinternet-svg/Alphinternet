import type { CustomerType, InvoiceStatus, PaymentStatus } from "@prisma/client";
import type { TaxPricingMode } from "./tax-invoice.service.js";

export type BillingDataSource = "database" | "mock";

export class PaymentAllocationError extends Error {
  constructor() {
    super("Payment exceeds remaining invoice balance.");
    this.name = "PaymentAllocationError";
  }
}

export type SubscriptionStatus = "ACTIVE" | "PAUSED" | "SUSPENDED" | "CANCELLED" | "EXPIRED";

export type SubscriptionListQuery = {
  customer?: string;
  customerType?: CustomerType;
  status?: SubscriptionStatus | string;
  package?: string;
  startDate?: string;
  endDate?: string;
  billingCycle?: string;
  page: number;
  limit: number;
  sortBy?: "createdAt" | "startDate" | "packageName" | "customer";
  sortOrder?: "asc" | "desc";
};

export type SubscriptionInput = {
  customerId?: string;
  customerBusinessId?: string;
  websitePackageId?: string;
  packageName: string;
  billingCycle?: string;
  status?: SubscriptionStatus | string;
  startDate?: string;
  gracePeriodDays?: number;
};

export type SubscriptionUpdateInput = Partial<SubscriptionInput>;

export type InvoiceListQuery = {
  customer?: string;
  status?: InvoiceStatus | string;
  subscription?: string;
  service?: string;
  fiscalYear?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  overdue?: boolean;
  page: number;
  limit: number;
  sortBy?: "createdAt" | "dueDate" | "total" | "status";
  sortOrder?: "asc" | "desc";
};

export type InvoiceInput = {
  customerId?: string;
  customerBusinessId?: string;
  subscriptionId?: string;
  period?: string;
  amount: number;
  discount?: number;
  tax?: number;
  adjustment?: number;
  taxProfileId?: string;
  taxPricingMode?: TaxPricingMode;
  dueDate?: string;
  status?: InvoiceStatus | string;
  description?: string;
  lineItems?: Array<{ description: string; amount: number }>;
};

export type InvoiceUpdateInput = Partial<Omit<InvoiceInput, "taxProfileId" | "taxPricingMode">>;

export type PaymentListQuery = {
  customer?: string;
  invoice?: string;
  paymentMethod?: string;
  startDate?: string;
  endDate?: string;
  status?: PaymentStatus | string;
  page: number;
  limit: number;
  sortBy?: "createdAt" | "amount" | "paidAt";
  sortOrder?: "asc" | "desc";
};

export type PaymentInput = {
  customerId?: string;
  customerBusinessId?: string;
  invoiceId?: string;
  invoiceBusinessId?: string;
  amount: number;
  method?: string;
  reference?: string;
  status?: PaymentStatus | string;
  paidAt?: string;
  notes?: string;
};

export type CustomerBillingSummary = {
  customerId: string;
  customerBusinessId: string;
  customerType: CustomerType | null;
  serviceCount: number;
  subscriptionCount: number;
  invoiceCount: number;
  paymentCount: number;
  allocatedAmount: number;
  activeSubscriptions: number;
  currentPackage: string | null;
  latestInvoice: {
    id: string;
    businessId: string;
    amount: number;
    total: number;
    status: InvoiceStatus | string;
    dueDate: string | null;
  } | null;
  totalOutstanding: number;
  overdueAmount: number;
  latestPayment: {
    id: string;
    amount: number;
    status: PaymentStatus | string;
    paidAt: string | null;
  } | null;
  paymentHistorySummary: {
    totalPayments: number;
    totalCollected: number;
  };
  billingStatus: string;
};

export type SubscriptionView = {
  id: string;
  customerId: string;
  customerBusinessId: string | null;
  customerType: CustomerType | null;
  websitePackageId: string | null;
  packageName: string;
  billingCycle: string | null;
  status: string | null;
  startDate: string | null;
  expireDate: string | null;
  originalExpireDate: string | null;
  gracePeriodDays: number;
  createdAt: string;
  updatedAt: string;
  currentInvoice: {
    id: string;
    businessId: string;
    total: number;
    status: InvoiceStatus | string;
    dueDate: string | null;
  } | null;
};

export type InvoiceItemView = {
  id: string;
  description: string;
  amount: number;
  taxableAmount: string;
  sdAmount: string;
  vatAmount: string;
  levyAmount: string;
  taxAmount: string;
  taxPricingMode: TaxPricingMode | null;
  taxSnapshot: Record<string, unknown> | null;
};

export type InvoiceCreditNoteView = {
  id: string;
  creditNoteNumber: string;
  fiscalYear: string;
  reason: string;
  adjustmentAmount: number;
  originalTaxInvoiceNumber: string;
  taxSnapshot: Record<string, unknown> | null;
  createdAt: string;
};

export type InvoicePaymentAllocationView = {
  id: string;
  paymentId: string;
  paymentBusinessId: string;
  amount: number;
  method: string | null;
  reference: string | null;
  gatewayProvider: string | null;
  gatewayTransactionId: string | null;
  gatewayVerifiedAt: string | null;
  paidAt: string | null;
};

export type InvoiceLifecycleEventView = {
  id: string;
  type: "STATUS" | "SUSPENSION" | "RECONNECTION";
  status: string | null;
  reason: string | null;
  createdAt: string;
};

export type InvoiceView = {
  id: string;
  businessId: string;
  customerId: string;
  customerBusinessId: string | null;
  customerName: string | null;
  pppoeUsername: string | null;
  subscriptionId: string | null;
  packageName: string | null;
  period: string | null;
  amount: number;
  discount: number;
  tax: number;
  adjustment: number;
  taxableAmount: string;
  sdAmount: string;
  vatAmount: string;
  levyAmount: string;
  taxAmount: string;
  total: number;
  paidAmount: number;
  creditedAmount: number;
  netPayable: number;
  dueAmount: number;
  dueDate: string | null;
  status: InvoiceStatus | string;
  effectiveStatus: string;
  gatewayTransactionId: string | null;
  taxProfileId: string | null;
  taxPricingMode: TaxPricingMode | null;
  fiscalYear: string | null;
  taxInvoiceNumber: string | null;
  taxIssuedAt: string | null;
  taxSnapshot: Record<string, unknown> | null;
  creditNotes: InvoiceCreditNoteView[];
  allocations: InvoicePaymentAllocationView[];
  lifecycleHistory: InvoiceLifecycleEventView[];
  createdAt: string;
  updatedAt: string;
  items: InvoiceItemView[];
};

export type PaymentView = {
  id: string;
  businessId: string;
  customerId: string;
  customerBusinessId: string | null;
  invoiceId: string | null;
  invoiceBusinessId: string | null;
  amount: number;
  method: string | null;
  reference: string | null;
  status: PaymentStatus | string;
  paidAt: string | null;
  createdAt: string;
  notes: string | null;
};

export interface BillingRepository {
  listSubscriptions(
    query: SubscriptionListQuery,
  ): Promise<{ data: SubscriptionView[]; total: number }>;
  getSubscription(id: string): Promise<SubscriptionView | null>;
  createSubscription(input: SubscriptionInput): Promise<SubscriptionView>;
  updateSubscription(id: string, input: SubscriptionUpdateInput): Promise<SubscriptionView | null>;
  listInvoices(query: InvoiceListQuery): Promise<{ data: InvoiceView[]; total: number }>;
  getInvoice(id: string): Promise<InvoiceView | null>;
  createInvoice(input: InvoiceInput): Promise<InvoiceView>;
  updateInvoice(id: string, input: InvoiceUpdateInput): Promise<InvoiceView | null>;
  listPayments(query: PaymentListQuery): Promise<{ data: PaymentView[]; total: number }>;
  getPayment(id: string): Promise<PaymentView | null>;
  createPayment(input: PaymentInput): Promise<PaymentView>;
  getCustomerBillingSummary(customerId: string): Promise<CustomerBillingSummary | null>;
}
