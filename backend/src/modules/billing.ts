import { AuditAction } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { MockBillingRepository } from "./billing.mock-repository.js";
import { PrismaBillingRepository } from "./billing.prisma-repository.js";
import {
  BillingLifecycleError,
  processPrepaidRenewal,
  runScheduledLifecycleSweep,
} from "./billing-grace.service.js";
import { BillingService, BillingServiceError } from "./billing.service.js";
import {
  createTaxProfile,
  issueCreditNoteWithRetry,
  listFiscalSequences,
  listTaxProfiles,
  TaxInvoiceError,
} from "./tax-invoice.service.js";
import { billingCycleMonths } from "./billing-cycle.js";
import type { BillingRepository } from "./billing.types.js";

const listQuerySchema = z.object({
  customer: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  package: z.string().trim().min(1).optional(),
  billingCycle: z.string().trim().min(1).optional(),
  startDate: z.string().trim().min(1).optional(),
  endDate: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(["createdAt", "startDate", "packageName", "customer"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const invoiceListQuerySchema = z.object({
  customer: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  subscription: z.string().trim().min(1).optional(),
  fiscalYear: z.string().trim().min(1).optional(),
  search: z.string().trim().min(1).optional(),
  startDate: z.string().trim().min(1).optional(),
  endDate: z.string().trim().min(1).optional(),
  overdue: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(["createdAt", "dueDate", "total", "status"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const paymentListQuerySchema = z.object({
  customer: z.string().trim().min(1).optional(),
  invoice: z.string().trim().min(1).optional(),
  paymentMethod: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  startDate: z.string().trim().min(1).optional(),
  endDate: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(["createdAt", "amount", "paidAt"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

const subscriptionCreateSchema = z
  .object({
    customerId: z.string().trim().min(1).optional(),
    customerBusinessId: z.string().trim().min(1).optional(),
    websitePackageId: z.string().trim().min(1).optional(),
    packageName: z.string().trim().min(2),
    billingCycle: z
      .string()
      .trim()
      .min(1)
      .refine((value) => billingCycleMonths(value) !== null, "Unsupported billing cycle.")
      .optional(),
    status: z.string().trim().min(1).optional(),
    startDate: z.string().trim().min(1).optional(),
    gracePeriodDays: z.coerce.number().int().min(0).max(30).optional(),
  })
  .strict();

const subscriptionUpdateSchema = subscriptionCreateSchema.partial().strict();

const invoiceCreateSchema = z
  .object({
    customerId: z.string().trim().min(1).optional(),
    customerBusinessId: z.string().trim().min(1).optional(),
    subscriptionId: z.string().trim().min(1).optional(),
    period: z.string().trim().min(1).optional(),
    amount: z.coerce.number().finite().min(0),
    discount: z.coerce.number().finite().min(0).optional(),
    tax: z.coerce.number().finite().min(0).optional(),
    adjustment: z.coerce.number().finite().min(0).optional(),
    taxProfileId: z.string().trim().min(1).optional(),
    taxPricingMode: z.enum(["TAX_EXCLUSIVE", "TAX_INCLUSIVE"]).optional(),
    dueDate: z.string().trim().min(1).optional(),
    status: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    lineItems: z
      .array(
        z
          .object({
            description: z.string().trim().min(1),
            amount: z.coerce.number().finite().min(0),
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  .strict();

const invoiceUpdateSchema = invoiceCreateSchema
  .omit({ taxProfileId: true, taxPricingMode: true })
  .partial()
  .strict();

const taxProfileSchema = z
  .object({
    businessId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(2).max(200),
    legalName: z.string().trim().min(2).max(300),
    registeredAddress: z.string().trim().min(5).max(1000),
    binNumber: z.string().trim().min(3).max(100),
    vatRate: z.coerce.number().finite().min(0).max(100),
    sdRate: z.coerce.number().finite().min(0).max(100),
    levyRate: z.coerce.number().finite().min(0).max(100).default(0),
    vatOnSd: z.boolean().default(true),
    invoicePrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{2,20}$/)
      .default("TAX"),
    active: z.boolean().default(true),
  })
  .strict();

const creditNoteSchema = z
  .object({
    reason: z.string().trim().min(5).max(1000),
    adjustmentAmount: z.coerce.number().finite().positive(),
  })
  .strict();

const paymentCreateSchema = z
  .object({
    customerId: z.string().trim().min(1).optional(),
    customerBusinessId: z.string().trim().min(1).optional(),
    invoiceId: z.string().trim().min(1).optional(),
    invoiceBusinessId: z.string().trim().min(1).optional(),
    amount: z.coerce.number().finite().min(0),
    method: z.string().trim().min(1).optional(),
    reference: z.string().trim().min(1).optional(),
    status: z.string().trim().min(1).optional(),
    paidAt: z.string().trim().min(1).optional(),
    notes: z.string().trim().min(1).optional(),
  })
  .strict();

const billingPolicyFields = z
  .object({
    businessId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(2).max(200),
    gracePeriodDays: z.number().int().min(0).max(30).default(3),
    autoSuspendEnabled: z.boolean().default(true),
    reminderDaysBefore: z.array(z.number().int().min(0).max(365)).max(30).default([]),
  })
  .strict();

const billingPolicySchema = billingPolicyFields.refine(
  (value) => new Set(value.reminderDaysBefore).size === value.reminderDaysBefore.length,
  {
    path: ["reminderDaysBefore"],
    message: "Reminder days must be unique.",
  },
);

const billingPolicyUpdateSchema = billingPolicyFields
  .omit({ businessId: true })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one policy field is required.")
  .refine(
    (value) =>
      value.reminderDaysBefore === undefined ||
      new Set(value.reminderDaysBefore).size === value.reminderDaysBefore.length,
    {
      path: ["reminderDaysBefore"],
      message: "Reminder days must be unique.",
    },
  );

const prepaidRenewalSchema = z
  .object({
    paymentTransactionId: z.string().trim().min(1).max(100),
    durationDays: z.number().int().min(1).max(3660),
    paidAt: z.string().datetime({ offset: true }),
  })
  .strict();

const billingPolicyAssignmentSchema = z
  .object({ billingPolicyId: z.string().trim().min(1).max(100).nullable() })
  .strict();

function identifierFrom(request: Request): string | null {
  const value = request.params.id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof BillingLifecycleError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof BillingServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof TaxInvoiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Billing API request failed.");
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the billing request.",
  });
}

export function createBillingRouter(repository: BillingRepository): Router {
  const router = Router();
  const service = new BillingService(repository);

  router.get("/policies", async (_request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    try {
      const data = await prisma.billingPolicy.findMany({
        include: { _count: { select: { services: true } } },
        orderBy: [{ name: "asc" }, { business_id: "asc" }],
        take: 500,
      });
      response.json({ data });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/policies", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const parsed = billingPolicySchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_billing_policy", issues: parsed.error.issues });
      return;
    }
    try {
      const policy = await prisma.$transaction(async (transaction) => {
        const created = await transaction.billingPolicy.create({
          data: {
            business_id: parsed.data.businessId,
            name: parsed.data.name,
            grace_period_days: parsed.data.gracePeriodDays,
            auto_suspend_enabled: parsed.data.autoSuspendEnabled,
            reminder_days_before: parsed.data.reminderDaysBefore,
          },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: request.auth?.employeeId,
            action: AuditAction.CREATE,
            module: "billing",
            entity_type: "BILLING_POLICY",
            entity_id: created.id,
            new_value: parsed.data,
          },
        });
        return created;
      });
      response.status(201).json({ data: policy });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "P2002") {
        response.status(409).json({ error: "billing_policy_exists" });
        return;
      }
      sendError(response, error);
    }
  });

  router.patch("/policies/:id", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const id = identifierFrom(request);
    if (!id) {
      response.status(400).json({ error: "invalid_billing_policy_id" });
      return;
    }
    const parsed = billingPolicyUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_billing_policy_update", issues: parsed.error.issues });
      return;
    }
    try {
      const policy = await prisma.$transaction(async (transaction) => {
        const previous = await transaction.billingPolicy.findUnique({ where: { id } });
        if (!previous) return null;
        const updated = await transaction.billingPolicy.update({
          where: { id },
          data: {
            name: parsed.data.name,
            grace_period_days: parsed.data.gracePeriodDays,
            auto_suspend_enabled: parsed.data.autoSuspendEnabled,
            reminder_days_before: parsed.data.reminderDaysBefore,
          },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: request.auth?.employeeId,
            action: AuditAction.UPDATE,
            module: "billing",
            entity_type: "BILLING_POLICY",
            entity_id: id,
            old_value: {
              name: previous.name,
              gracePeriodDays: previous.grace_period_days,
              autoSuspendEnabled: previous.auto_suspend_enabled,
              reminderDaysBefore: previous.reminder_days_before,
            },
            new_value: parsed.data,
          },
        });
        return updated;
      });
      if (!policy) {
        response.status(404).json({ error: "billing_policy_not_found" });
        return;
      }
      response.json({ data: policy });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch("/services/:id/billing-policy", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const id = identifierFrom(request);
    if (!id) {
      response.status(400).json({ error: "invalid_service_id" });
      return;
    }
    const parsed = billingPolicyAssignmentSchema.safeParse(request.body);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_billing_policy_assignment", issues: parsed.error.issues });
      return;
    }
    try {
      const updated = await prisma.$transaction(async (transaction) => {
        if (parsed.data.billingPolicyId) {
          const policy = await transaction.billingPolicy.findUnique({
            where: { id: parsed.data.billingPolicyId },
            select: { id: true },
          });
          if (!policy) return null;
        }
        const current = await transaction.customerService.findUnique({
          where: { id },
          select: { id: true, billing_policy_id: true },
        });
        if (!current) return null;
        const result = await transaction.customerService.update({
          where: { id },
          data: { billing_policy_id: parsed.data.billingPolicyId },
        });
        await transaction.auditLog.create({
          data: {
            actor_id: request.auth?.employeeId,
            action: AuditAction.UPDATE,
            module: "billing",
            entity_type: "CUSTOMER_SERVICE_BILLING_POLICY",
            entity_id: id,
            old_value: { billingPolicyId: current.billing_policy_id },
            new_value: { billingPolicyId: result.billing_policy_id },
          },
        });
        return result;
      });
      if (!updated) {
        response.status(404).json({ error: "service_or_billing_policy_not_found" });
        return;
      }
      response.json({ data: updated });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/lifecycle/sweep", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    try {
      response.json({ data: await runScheduledLifecycleSweep() });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/services/:id/renewals", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const serviceId = identifierFrom(request);
    if (!serviceId) {
      response.status(400).json({ error: "invalid_service_id" });
      return;
    }
    const parsed = prepaidRenewalSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_prepaid_renewal", issues: parsed.error.issues });
      return;
    }
    try {
      const result = await processPrepaidRenewal({
        serviceId,
        paymentTransactionId: parsed.data.paymentTransactionId,
        durationDays: parsed.data.durationDays,
        paidAt: new Date(parsed.data.paidAt),
      });
      response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/services/:id/lifecycle-events", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const id = identifierFrom(request);
    if (!id) {
      response.status(400).json({ error: "invalid_service_id" });
      return;
    }
    const parsed = z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .default(100)
      .safeParse(request.query.limit);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_event_limit" });
      return;
    }
    try {
      const data = await prisma.billingLifecycleEvent.findMany({
        where: { service_id: id },
        orderBy: [{ occurred_at: "desc" }, { id: "desc" }],
        take: parsed.data,
      });
      response.json({ data });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/tax-profiles", async (_request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    try {
      response.json({ data: await listTaxProfiles() });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/tax-profiles", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const parsed = taxProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_tax_profile", issues: parsed.error.issues });
      return;
    }
    try {
      const profile = await createTaxProfile(parsed.data, request.auth?.employeeId);
      response.status(201).json({ data: profile });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "P2002") {
        response.status(409).json({ error: "tax_profile_exists" });
        return;
      }
      sendError(response, error);
    }
  });

  router.get("/fiscal-sequences", async (_request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    try {
      response.json({ data: await listFiscalSequences() });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/invoices/:id/credit-note", async (request: Request, response: Response) => {
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_invoice_id" });
      return;
    }
    const parsed = creditNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_credit_note", issues: parsed.error.issues });
      return;
    }
    try {
      const invoice = await prisma.invoice.findFirst({
        where: {
          OR: [{ id: identifier }, { business_id: identifier }, { tax_invoice_number: identifier }],
        },
        select: { id: true },
      });
      if (!invoice) {
        response.status(404).json({ error: "invoice_not_found" });
        return;
      }
      const creditNote = await issueCreditNoteWithRetry(invoice.id, {
        reason: parsed.data.reason,
        adjustmentAmount: parsed.data.adjustmentAmount,
        actorEmployeeId: request.auth?.employeeId,
      });
      response.status(201).json({
        data: {
          id: creditNote.id,
          creditNoteNumber: creditNote.credit_note_number,
          fiscalYear: creditNote.fiscal_year,
          reason: creditNote.reason,
          adjustmentAmount: Number(creditNote.adjustment_amount),
          originalTaxInvoiceNumber: creditNote.original_tax_invoice_number,
          taxSnapshot: creditNote.tax_snapshot,
          createdAt: creditNote.created_at.toISOString(),
        },
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/subscriptions", async (request: Request, response: Response) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_subscription_query", issues: parsed.error.issues });
      return;
    }
    try {
      response.json(await service.listSubscriptions(parsed.data));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/subscriptions/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_subscription_id" });
      return;
    }
    try {
      response.json({ data: await service.getSubscription(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/subscriptions", async (request: Request, response: Response) => {
    const parsed = subscriptionCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_subscription", issues: parsed.error.issues });
      return;
    }
    try {
      response.status(201).json({
        data: await service.createSubscription(parsed.data, request.auth ?? undefined),
        message:
          env.BILLING_DATA_SOURCE === "mock"
            ? "Subscription created in mock state."
            : "Subscription created successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch("/subscriptions/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_subscription_id" });
      return;
    }
    const parsed = subscriptionUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      response
        .status(400)
        .json({ error: "invalid_subscription_update", issues: parsed.error.issues });
      return;
    }
    try {
      response.json({
        data: await service.updateSubscription(identifier, parsed.data, request.auth ?? undefined),
        message:
          env.BILLING_DATA_SOURCE === "mock"
            ? "Subscription updated in mock state."
            : "Subscription updated successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/invoices", async (request: Request, response: Response) => {
    const parsed = invoiceListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_invoice_query", issues: parsed.error.issues });
      return;
    }
    try {
      response.json(await service.listInvoices(parsed.data));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/invoices/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_invoice_id" });
      return;
    }
    try {
      response.json({ data: await service.getInvoice(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/invoices", async (request: Request, response: Response) => {
    const parsed = invoiceCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_invoice", issues: parsed.error.issues });
      return;
    }
    try {
      response.status(201).json({
        data: await service.createInvoice(parsed.data, request.auth ?? undefined),
        message:
          env.BILLING_DATA_SOURCE === "mock"
            ? "Invoice created in mock state."
            : "Invoice created successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.patch("/invoices/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_invoice_id" });
      return;
    }
    const parsed = invoiceUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_invoice_update", issues: parsed.error.issues });
      return;
    }
    try {
      response.json({
        data: await service.updateInvoice(identifier, parsed.data, request.auth ?? undefined),
        message:
          env.BILLING_DATA_SOURCE === "mock"
            ? "Invoice updated in mock state."
            : "Invoice updated successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/payments", async (request: Request, response: Response) => {
    const parsed = paymentListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payment_query", issues: parsed.error.issues });
      return;
    }
    try {
      response.json(await service.listPayments(parsed.data));
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/payments/:id", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_payment_id" });
      return;
    }
    try {
      response.json({ data: await service.getPayment(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.post("/payments", async (request: Request, response: Response) => {
    const parsed = paymentCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_payment", issues: parsed.error.issues });
      return;
    }
    try {
      response.status(201).json({
        data: await service.createPayment(parsed.data, request.auth ?? undefined),
        message:
          env.BILLING_DATA_SOURCE === "mock"
            ? "Payment recorded in mock state."
            : "Payment recorded successfully.",
      });
    } catch (error) {
      sendError(response, error);
    }
  });

  router.get("/customers/:id/billing-summary", async (request: Request, response: Response) => {
    const identifier = identifierFrom(request);
    if (!identifier) {
      response.status(400).json({ error: "invalid_customer_id" });
      return;
    }
    try {
      response.json({ data: await service.getCustomerBillingSummary(identifier) });
    } catch (error) {
      sendError(response, error);
    }
  });

  return router;
}

const billingRepository =
  env.BILLING_DATA_SOURCE === "mock" ? new MockBillingRepository() : new PrismaBillingRepository();

export const billingRouter = createBillingRouter(billingRepository);
