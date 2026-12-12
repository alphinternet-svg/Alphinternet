import { AuditAction } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";
import { PaymentAllocationError } from "./billing.types.js";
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
import { getRadiusService } from "./radius.js";

const subscriptionTransitions: Record<string, readonly string[]> = {
  ACTIVE: ["PAUSED", "SUSPENDED", "CANCELLED", "EXPIRED"],
  PAUSED: ["ACTIVE", "SUSPENDED", "CANCELLED", "EXPIRED"],
  SUSPENDED: ["ACTIVE", "CANCELLED", "EXPIRED"],
  CANCELLED: [],
  EXPIRED: [],
};

const invoiceTransitions: Record<string, readonly string[]> = {
  DRAFT: ["DUE", "VOID"],
  DUE: ["REMINDER", "FAILED"],
  REMINDER: ["DUE", "GRACE_PERIOD", "FAILED"],
  GRACE_PERIOD: ["DUE", "SUSPENDED", "FAILED"],
  SUSPENDED: ["DUE", "FAILED"],
  FAILED: ["DUE"],
  PAID: [],
  VOID: [],
};

export class BillingServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "BillingServiceError";
  }
}

export class BillingService {
  constructor(private readonly repository: BillingRepository) {}

  private async writeAudit(
    actor: Pick<AuthenticatedEmployee, "employeeId" | "fullName"> | undefined,
    action: AuditAction,
    entityType: string,
    entityId: string,
    reason?: string,
  ): Promise<void> {
    if (!actor?.employeeId) {
      return;
    }
    await prisma.auditLog.create({
      data: {
        actor_id: actor.employeeId,
        actor_name: actor.fullName,
        action,
        module: "billing",
        entity_type: entityType,
        entity_id: entityId,
        reason,
      },
    });
  }

  listSubscriptions(query: SubscriptionListQuery) {
    return this.repository.listSubscriptions(query);
  }

  async getSubscription(id: string): Promise<SubscriptionView> {
    const subscription = await this.repository.getSubscription(id);
    if (!subscription) {
      throw new BillingServiceError("Subscription not found.", 404, "subscription_not_found");
    }
    return subscription;
  }

  async createSubscription(
    input: SubscriptionInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<SubscriptionView> {
    if (!input.customerId && !input.customerBusinessId) {
      throw new BillingServiceError(
        "customerId or customerBusinessId is required.",
        400,
        "invalid_customer",
      );
    }
    if (!input.packageName || input.packageName.trim().length < 2) {
      throw new BillingServiceError("packageName is required.", 400, "invalid_package");
    }
    const subscription = await this.repository.createSubscription(input);
    await this.writeAudit(
      actor,
      AuditAction.CREATE,
      "Subscription",
      subscription.id,
      "subscription created",
    );
    return subscription;
  }

  async updateSubscription(
    id: string,
    input: SubscriptionUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<SubscriptionView> {
    if (input.status) {
      const current = await this.getSubscription(id);
      if (
        current.status !== input.status &&
        !subscriptionTransitions[current.status ?? ""]?.includes(input.status)
      ) {
        throw new BillingServiceError(
          `Subscription cannot transition from ${current.status ?? "UNKNOWN"} to ${input.status}.`,
          400,
          "invalid_subscription_transition",
        );
      }
    }
    const subscription = await this.repository.updateSubscription(id, input);
    if (!subscription) {
      throw new BillingServiceError("Subscription not found.", 404, "subscription_not_found");
    }
    await this.writeAudit(
      actor,
      input.status ? AuditAction.STATUS_CHANGE : AuditAction.UPDATE,
      "Subscription",
      subscription.id,
      "subscription updated",
    );
    return subscription;
  }

  listInvoices(query: InvoiceListQuery) {
    return this.repository.listInvoices(query);
  }

  async getInvoice(id: string): Promise<InvoiceView> {
    const invoice = await this.repository.getInvoice(id);
    if (!invoice) {
      throw new BillingServiceError("Invoice not found.", 404, "invoice_not_found");
    }
    return invoice;
  }

  async createInvoice(
    input: InvoiceInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<InvoiceView> {
    if (!input.customerId && !input.customerBusinessId) {
      throw new BillingServiceError(
        "customerId or customerBusinessId is required.",
        400,
        "invalid_customer",
      );
    }
    if (input.amount == null || Number(input.amount) <= 0) {
      throw new BillingServiceError(
        "Invoice amount must be greater than zero.",
        400,
        "invalid_invoice_amount",
      );
    }
    if (input.status && input.status !== "DUE") {
      throw new BillingServiceError(
        "Invoices must be created in DUE status.",
        400,
        "invalid_invoice_status",
      );
    }
    if (
      (input.taxProfileId && input.tax !== undefined) ||
      (!input.taxProfileId && input.taxPricingMode)
    ) {
      throw new BillingServiceError(
        "Tax profile pricing cannot be combined with a legacy tax amount.",
        400,
        "invalid_tax_input",
      );
    }
    if (input.taxProfileId && env.BILLING_DATA_SOURCE !== "database") {
      throw new BillingServiceError(
        "Tax invoice issuance requires database mode.",
        503,
        "billing_database_required",
      );
    }
    const invoice = await this.repository.createInvoice(input);
    await this.writeAudit(actor, AuditAction.CREATE, "Invoice", invoice.id, "invoice created");
    return invoice;
  }

  async updateInvoice(
    id: string,
    input: InvoiceUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<InvoiceView> {
    const hasContentChanges = Object.entries(input).some(
      ([key, value]) => key !== "status" && value !== undefined,
    );
    if (hasContentChanges) {
      const current = await this.getInvoice(id);
      if (
        current.status !== "DRAFT" ||
        current.taxIssuedAt !== null ||
        current.effectiveStatus === "CREDITED"
      ) {
        throw new BillingServiceError(
          "Only an unissued draft invoice can be edited.",
          409,
          "invoice_not_draft",
        );
      }
    }
    if (input.status) {
      const current = await this.getInvoice(id);
      if (
        current.status !== input.status &&
        !invoiceTransitions[current.status]?.includes(input.status)
      ) {
        throw new BillingServiceError(
          `Invoice cannot transition from ${current.status} to ${input.status}.`,
          400,
          "invalid_invoice_transition",
        );
      }
    }
    const invoice = await this.repository.updateInvoice(id, input);
    if (!invoice) {
      throw new BillingServiceError("Invoice not found.", 404, "invoice_not_found");
    }
    await this.writeAudit(
      actor,
      input.status ? AuditAction.STATUS_CHANGE : AuditAction.UPDATE,
      "Invoice",
      invoice.id,
      "invoice updated",
    );

    if (input.status && invoice.subscriptionId) {
      try {
        const radiusService = getRadiusService();
        await radiusService.updateEntitlementFromBilling(
          invoice.subscriptionId,
          input.status,
          actor,
        );
      } catch (error) {
        console.error("Failed to update RADIUS entitlement from billing:", error);
      }
    }

    return invoice;
  }

  listPayments(query: PaymentListQuery) {
    return this.repository.listPayments(query);
  }

  async getPayment(id: string): Promise<PaymentView> {
    const payment = await this.repository.getPayment(id);
    if (!payment) {
      throw new BillingServiceError("Payment not found.", 404, "payment_not_found");
    }
    return payment;
  }

  async createPayment(
    input: PaymentInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ): Promise<PaymentView> {
    if (!input.customerId && !input.customerBusinessId) {
      throw new BillingServiceError(
        "customerId or customerBusinessId is required.",
        400,
        "invalid_customer",
      );
    }
    if (input.amount == null || Number(input.amount) <= 0) {
      throw new BillingServiceError(
        "Payment amount must be greater than zero.",
        400,
        "invalid_payment_amount",
      );
    }
    const previousInvoice =
      input.invoiceId || input.invoiceBusinessId
        ? await this.repository.getInvoice(input.invoiceId ?? input.invoiceBusinessId ?? "")
        : null;
    let payment: PaymentView;
    try {
      payment = await this.repository.createPayment(input);
    } catch (error) {
      if (error instanceof PaymentAllocationError) {
        throw new BillingServiceError(error.message, 400, "payment_exceeds_invoice_balance");
      }
      throw error;
    }
    await this.writeAudit(actor, AuditAction.PAYMENT, "Payment", payment.id, "payment created");
    if (payment.invoiceId) {
      const allocation = await prisma.paymentAllocation.findFirst({
        where: { payment_id: payment.id, invoice_id: payment.invoiceId },
        select: { id: true },
      });
      if (allocation) {
        await this.writeAudit(
          actor,
          AuditAction.PAYMENT,
          "PaymentAllocation",
          allocation.id,
          "payment allocation created",
        );
      }
    }
    if (previousInvoice && payment.invoiceId) {
      const updatedInvoice = await this.repository.getInvoice(previousInvoice.id);
      if (updatedInvoice && updatedInvoice.status !== previousInvoice.status) {
        await this.writeAudit(
          actor,
          AuditAction.STATUS_CHANGE,
          "Invoice",
          updatedInvoice.id,
          `invoice status changed from ${previousInvoice.status} to ${updatedInvoice.status} by payment`,
        );
      }
    }
    return payment;
  }

  async getCustomerBillingSummary(customerId: string): Promise<CustomerBillingSummary> {
    const summary = await this.repository.getCustomerBillingSummary(customerId);
    if (!summary) {
      throw new BillingServiceError(
        "Customer billing summary not found.",
        404,
        "customer_billing_summary_not_found",
      );
    }
    return summary;
  }
}
