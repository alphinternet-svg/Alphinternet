import {
  AuditAction,
  PaymentGatewayProvider,
  PaymentIntentStatus,
  Prisma,
  TicketStatus,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { PrismaBillingRepository } from "./billing.prisma-repository.js";
import { BillingService, BillingServiceError } from "./billing.service.js";
import type { AuthenticatedCustomer } from "./customer-auth-session.js";
import { requireCustomerAuthentication } from "./customer-auth-session.js";

const ticketInputSchema = z
  .object({
    subject: z.string().trim().min(3).max(200),
    message: z.string().trim().min(10).max(5000),
  })
  .strict();
const customerMessageSchema = z.object({ message: z.string().trim().min(1).max(5000) }).strict();
const customerServiceChangeSchema = z.object({
  packageId: z.string().uuid(),
  note: z.string().trim().max(2000).optional(),
}).strict();
const usageRangeSchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
}).strict();
const confirmationSchema = z
  .object({
    outcome: z.enum(["CONFIRMED", "NOT_CONFIRMED"]),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
const invoiceListQuerySchema = z
  .object({
    status: z
      .enum([
        "DUE",
        "REMINDER",
        "GRACE_PERIOD",
        "SUSPENDED",
        "PAID",
        "FAILED",
        "UNPAID",
        "OVERDUE",
        "CREDITED",
      ])
      .optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export class CustomerPortalError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "CustomerPortalError";
  }
}

const billingService = new BillingService(new PrismaBillingRepository());

const customerServiceSelect = {
  id: true,
  service_type: true,
  package_name: true,
  status: true,
  start_date: true,
  end_date: true,
  original_expiry_at: true,
  effective_cutoff_at: true,
  grace_granted_at: true,
  suspended_at: true,
  subscription: {
    select: {
      package_name: true,
      billing_cycle: true,
      status: true,
      start_date: true,
      expire_date: true,
      original_expire_date: true,
      website_package: { select: { speed: true } },
    },
  },
  prefix_blocks: {
    where: { status: { in: ["ALLOCATED", "RESERVED"] } },
    orderBy: [{ family: "asc" }, { createdAt: "desc" }],
    take: 20,
    select: { family: true, cidr: true, role: true, status: true },
  },
  ip_addresses: {
    where: { status: { in: ["ASSIGNED", "RESERVED"] } },
    orderBy: { updatedAt: "desc" },
    take: 20,
    select: { address: true, family: true, status: true },
  },
  radius_entitlements: {
    orderBy: { updatedAt: "desc" },
    take: 1,
    select: {
      state: true,
      effective_from: true,
      effective_until: true,
      framed_ip_address: true,
      framed_ipv6_prefix: true,
      delegated_ipv6_prefix: true,
      radius_pool_name: true,
      radius_user: {
        select: {
          username: true,
          status: true,
          last_auth_at: true,
          sessions: {
            where: { stopped_at: null },
            orderBy: { started_at: "desc" },
            take: 1,
            select: {
              state: true,
              framed_ip: true,
              started_at: true,
              nas_device: { select: { name: true, identifier: true } },
            },
          },
        },
      },
    },
  },
  onus: {
    orderBy: { updatedAt: "desc" },
    take: 1,
    select: {
      serial_number: true,
      status: true,
      provisioning_state: true,
      optical_status: true,
      last_rx_dbm: true,
      last_tx_dbm: true,
      last_polled_at: true,
    },
  },
} satisfies Prisma.CustomerServiceSelect;

type CustomerServiceRecord = Prisma.CustomerServiceGetPayload<{
  select: typeof customerServiceSelect;
}>;
type CustomerInvoiceRecord = NonNullable<Awaited<ReturnType<typeof billingService.getInvoice>>>;

function serializeDate(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function serializeCustomerService(
  service: CustomerServiceRecord,
  fallbackSpeed: string | null = null,
) {
  const entitlement = service.radius_entitlements[0] ?? null;
  const activeSession = entitlement?.radius_user?.sessions[0] ?? null;
  const onu = service.onus[0] ?? null;
  const ipv4Addresses = uniqueStrings([
    ...service.ip_addresses
      .filter((address) => address.family === "IPV4")
      .map((address) => address.address),
    entitlement?.framed_ip_address,
    activeSession?.framed_ip,
  ]);
  const ipv6Prefixes = uniqueStrings([
    ...service.prefix_blocks
      .filter((prefix) => prefix.family === "IPV6")
      .map((prefix) => prefix.cidr),
    entitlement?.framed_ipv6_prefix,
    entitlement?.delegated_ipv6_prefix,
  ]);
  const ipv4Prefixes = service.prefix_blocks
    .filter((prefix) => prefix.family === "IPV4")
    .map((prefix) => prefix.cidr);
  const serviceStatus = service.status;
  const entitlementState = entitlement?.state ?? null;
  const connectionStatus =
    serviceStatus === "SUSPENDED" || entitlementState === "SUSPENDED"
      ? "OFFLINE"
      : activeSession && ["STARTED", "ACTIVE"].includes(activeSession.state.toUpperCase())
        ? "ONLINE"
        : "UNKNOWN";

  return {
    id: service.id,
    type: service.service_type,
    packageName: service.package_name ?? service.subscription?.package_name ?? null,
    speed: service.subscription?.website_package?.speed ?? fallbackSpeed,
    billingCycle: service.subscription?.billing_cycle ?? null,
    status: serviceStatus,
    startDate: serializeDate(service.start_date),
    endDate: serializeDate(service.end_date),
    expiresAt: serializeDate(
      service.subscription?.expire_date ?? service.end_date ?? entitlement?.effective_until ?? null,
    ),
    originalExpiryAt: serializeDate(service.original_expiry_at),
    graceEndsAt: serializeDate(service.effective_cutoff_at),
    graceGrantedAt: serializeDate(service.grace_granted_at),
    suspendedAt: serializeDate(service.suspended_at),
    pppoeUsername: entitlement?.radius_user?.username ?? null,
    radiusUserStatus: entitlement?.radius_user?.status ?? null,
    lastAuthenticatedAt: serializeDate(entitlement?.radius_user?.last_auth_at ?? null),
    ipv4Addresses,
    ipv4Prefixes,
    ipv6Prefixes,
    radiusPoolName: entitlement?.radius_pool_name ?? null,
    entitlement: entitlement
      ? {
          state: entitlement.state,
          effectiveFrom: serializeDate(entitlement.effective_from),
          effectiveUntil: serializeDate(entitlement.effective_until),
          framedIpAddress: entitlement.framed_ip_address,
          framedIpv6Prefix: entitlement.framed_ipv6_prefix,
          delegatedIpv6Prefix: entitlement.delegated_ipv6_prefix,
        }
      : null,
    connection: {
      status: connectionStatus,
      sessionState: activeSession?.state ?? null,
      framedIp: activeSession?.framed_ip ?? null,
      startedAt: serializeDate(activeSession?.started_at ?? null),
      nasName: activeSession?.nas_device?.name ?? null,
      nasIdentifier: activeSession?.nas_device?.identifier ?? null,
    },
    onu: onu
      ? {
          serialNumber: onu.serial_number,
          status: onu.status,
          provisioningState: onu.provisioning_state,
          opticalStatus: onu.optical_status,
          lastRxDbm: onu.last_rx_dbm,
          lastTxDbm: onu.last_tx_dbm,
          lastPolledAt: serializeDate(onu.last_polled_at),
        }
      : null,
  };
}

function serializeCustomerInvoice(invoice: CustomerInvoiceRecord) {
  return {
    id: invoice.id,
    number: invoice.businessId,
    taxInvoiceNumber: invoice.taxInvoiceNumber,
    period: invoice.period,
    packageName: invoice.packageName,
    pppoeUsername: invoice.pppoeUsername,
    amount: invoice.amount,
    discount: invoice.discount,
    adjustment: invoice.adjustment,
    taxableAmount: invoice.taxableAmount,
    sdAmount: invoice.sdAmount,
    vatAmount: invoice.vatAmount,
    levyAmount: invoice.levyAmount,
    taxAmount: invoice.taxAmount,
    total: invoice.total,
    paidAmount: invoice.paidAmount,
    creditedAmount: invoice.creditedAmount,
    netPayable: invoice.netPayable,
    dueAmount: invoice.dueAmount,
    dueDate: invoice.dueDate,
    status: invoice.status,
    effectiveStatus: invoice.effectiveStatus,
    gatewayTransactionId: invoice.gatewayTransactionId,
    createdAt: invoice.createdAt,
    items: invoice.items,
    allocations: invoice.allocations.map((allocation) => ({
      id: allocation.id,
      paymentBusinessId: allocation.paymentBusinessId,
      amount: allocation.amount,
      method: allocation.method,
      gatewayProvider: allocation.gatewayProvider,
      gatewayTransactionId: allocation.gatewayTransactionId,
      gatewayVerifiedAt: allocation.gatewayVerifiedAt,
      paidAt: allocation.paidAt,
    })),
  };
}

function serializePendingPaymentIntent(
  intent: {
    id: string;
    business_id: string;
    invoice_id: string | null;
    customer_service_id: string;
    provider: PaymentGatewayProvider;
    status: PaymentIntentStatus;
    amount: Prisma.Decimal;
    currency: string;
    createdAt: Date;
    updatedAt: Date;
  } | null,
) {
  if (!intent) return null;
  return {
    id: intent.id,
    businessId: intent.business_id,
    invoiceId: intent.invoice_id,
    customerServiceId: intent.customer_service_id,
    provider: intent.provider,
    status: intent.status,
    amount: Number(intent.amount),
    currency: intent.currency,
    createdAt: intent.createdAt.toISOString(),
    updatedAt: intent.updatedAt.toISOString(),
  };
}

export type CustomerPortalDataSources = {
  customer: "database" | "mock";
  billing: "database" | "mock";
  tickets: "database" | "mock";
};

export function assertCustomerPortalDatabaseSources(sources: CustomerPortalDataSources): void {
  if (
    sources.customer !== "database" ||
    sources.billing !== "database" ||
    sources.tickets !== "database"
  ) {
    throw new CustomerPortalError(
      "Customer self-service requires database-backed customer, billing, and ticket modules.",
      503,
      "customer_portal_database_required",
    );
  }
}

function requireDatabaseMode(): void {
  assertCustomerPortalDatabaseSources({
    customer: env.CUSTOMER_DATA_SOURCE,
    billing: env.BILLING_DATA_SOURCE,
    tickets: env.TICKET_DATA_SOURCE,
  });
}

function customerAudit(
  customer: AuthenticatedCustomer,
  action: AuditAction,
  entityType: string,
  entityId: string,
  request: Request,
) {
  return {
    actor_name: customer.customerBusinessId,
    action,
    module: "customer_portal",
    entity_type: entityType,
    entity_id: entityId,
    ip_address: request.ip,
    user_agent: request.get("user-agent")?.slice(0, 1000),
  };
}

export class CustomerPortalService {
  async dashboard(customer: AuthenticatedCustomer) {
    requireDatabaseMode();
    const record = await prisma.customer.findFirst({
      where: { id: customer.customerId, deletedAt: null },
      select: {
        id: true,
        business_id: true,
        name: true,
        type: true,
        email: true,
        mobile: true,
        status: true,
        addresses: {
          where: { deletedAt: null, is_primary: true },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            address_line_1: true,
            address_line_2: true,
            city: true,
            area: true,
            district: true,
            division: true,
            postal_code: true,
          },
        },
      },
    });
    if (!record) {
      throw new CustomerPortalError("Customer record not found.", 404, "customer_not_found");
    }

    const [
      services,
      subscriptions,
      customerPackages,
      invoicePage,
      paymentPage,
      billing,
      tickets,
      pendingPaymentIntent,
    ] = await Promise.all([
      prisma.customerService.findMany({
        where: { customer_id: record.id, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: customerServiceSelect,
      }),
      prisma.subscription.findMany({
        where: { customer_id: record.id },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          package_name: true,
          billing_cycle: true,
          status: true,
          start_date: true,
          createdAt: true,
        },
      }),
      prisma.customerPackage.findMany({
        where: { customer_id: record.id, active: true, deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: {
          package_name: true,
          speed: true,
          website_package: { select: { speed: true } },
        },
      }),
      billingService.listInvoices({
        customer: record.id,
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      }),
      billingService.listPayments({
        customer: record.id,
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      }),
      billingService.getCustomerBillingSummary(record.id),
      prisma.ticket.findMany({
        where: { customer_id: record.id, deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: {
          id: true,
          business_id: true,
          category: true,
          issue_type: true,
          issue: true,
          priority: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          messages: {
            where: { is_customer_visible: true },
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              body: true,
              createdAt: true,
              sender: { select: { full_name: true } },
            },
          },
          confirmations: {
            where: { customer_id: record.id },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { outcome: true, note: true, confirmed_at: true },
          },
        },
      }),
      prisma.paymentIntent.findFirst({
        where: {
          customer_id: record.id,
          status: { in: ["INITIATED", "PENDING_GATEWAY"] },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          business_id: true,
          invoice_id: true,
          customer_service_id: true,
          provider: true,
          status: true,
          amount: true,
          currency: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);

    const packageSpeeds = new Map(
      customerPackages.map((customerPackage) => [
        customerPackage.package_name,
        customerPackage.website_package?.speed ?? customerPackage.speed,
      ]),
    );
    const defaultPackageSpeed =
      customerPackages[0]?.website_package?.speed ?? customerPackages[0]?.speed ?? null;
    const serializedServices = services.map((serviceRecord) =>
      serializeCustomerService(
        serviceRecord,
        packageSpeeds.get(serviceRecord.package_name ?? "") ?? defaultPackageSpeed,
      ),
    );

    const paymentIds = paymentPage.data.map(({ id }) => id);
    const allocations = paymentIds.length
      ? await prisma.paymentAllocation.findMany({
          where: {
            payment_id: { in: paymentIds },
            invoice: { customer_id: record.id },
          },
          select: {
            payment_id: true,
            amount: true,
            invoice: { select: { business_id: true } },
          },
        })
      : [];
    const allocationsByPayment = new Map<string, Array<{ invoice: string; amount: number }>>();
    for (const allocation of allocations) {
      const rows = allocationsByPayment.get(allocation.payment_id) ?? [];
      rows.push({
        invoice: allocation.invoice.business_id,
        amount: Number(allocation.amount),
      });
      allocationsByPayment.set(allocation.payment_id, rows);
    }

    return {
      customer: {
        id: record.business_id,
        name: record.name,
        type: record.type,
        email: record.email,
        mobile: record.mobile,
        status: record.status,
        address: record.addresses[0] ?? null,
      },
      primaryServiceId: serializedServices[0]?.id ?? null,
      services: serializedServices,
      pendingPaymentIntent: serializePendingPaymentIntent(pendingPaymentIntent),
      subscriptions: subscriptions.map((subscription) => ({
        id: subscription.id,
        packageName: subscription.package_name,
        billingCycle: subscription.billing_cycle,
        status: subscription.status,
        startDate: subscription.start_date,
        createdAt: subscription.createdAt,
      })),
      billing: {
        totalOutstanding: billing.totalOutstanding,
        overdueAmount: billing.overdueAmount,
        status: billing.billingStatus,
      },
      invoices: invoicePage.data.map((invoice) => ({
        id: invoice.id,
        number: invoice.businessId,
        period: invoice.period,
        packageName: invoice.packageName,
        amount: invoice.amount,
        discount: invoice.discount,
        total: invoice.total,
        paidAmount: invoice.paidAmount,
        creditedAmount: invoice.creditedAmount,
        dueAmount: invoice.dueAmount,
        dueDate: invoice.dueDate,
        status: invoice.status,
        effectiveStatus: invoice.effectiveStatus,
        taxInvoiceNumber: invoice.taxInvoiceNumber,
        createdAt: invoice.createdAt,
        items: invoice.items,
      })),
      payments: paymentPage.data.map((payment) => ({
        id: payment.id,
        number: payment.businessId,
        invoiceNumber: payment.invoiceBusinessId,
        amount: payment.amount,
        method: payment.method,
        status: payment.status,
        paidAt: payment.paidAt,
        createdAt: payment.createdAt,
        allocations: allocationsByPayment.get(payment.id) ?? [],
      })),
      tickets: tickets.map((ticket) => ({
        id: ticket.id,
        number: ticket.business_id,
        subject: ticket.issue ?? ticket.category ?? "Support request",
        category: ticket.category,
        issueType: ticket.issue_type,
        priority: ticket.priority,
        status: ticket.status,
        createdAt: ticket.createdAt,
        updatedAt: ticket.updatedAt,
        messages: ticket.messages.map((message) => ({
          id: message.id,
          body: message.body,
          createdAt: message.createdAt,
          sender: message.sender?.full_name ?? "You",
        })),
        latestConfirmation: ticket.confirmations[0]
          ? {
              outcome: ticket.confirmations[0].outcome,
              note: ticket.confirmations[0].note,
              confirmedAt: ticket.confirmations[0].confirmed_at,
            }
          : null,
      })),
      connectionMonitoring: (() => {
        const primaryService = serializedServices[0];
        if (!primaryService) {
          return {
            status: "UNAVAILABLE",
            message: "No active customer service is linked to this account.",
          };
        }
        if (
          primaryService.status === "SUSPENDED" ||
          primaryService.entitlement?.state === "SUSPENDED"
        ) {
          return {
            status: "SUSPENDED",
            message:
              "The service is suspended. Complete a verified payment to request reactivation.",
          };
        }
        if (primaryService.status === "GRACE_PERIOD") {
          return {
            status: "GRACE_PERIOD",
            message:
              "The service is in its grace period. Renew before the cutoff to avoid suspension.",
          };
        }
        if (primaryService.connection.status === "ONLINE") {
          return {
            status: "ONLINE",
            message: "An active RADIUS accounting session is recorded for this service.",
          };
        }
        return {
          status: primaryService.status,
          message: "No live RADIUS session is currently recorded for this service.",
        };
      })(),
    };
  }

  async invoice(customer: AuthenticatedCustomer, identifier: string) {
    requireDatabaseMode();
    let invoice: Awaited<ReturnType<typeof billingService.getInvoice>>;
    try {
      invoice = await billingService.getInvoice(identifier);
    } catch (error) {
      if (error instanceof BillingServiceError && error.statusCode === 404) {
        throw new CustomerPortalError("Invoice not found.", 404, "invoice_not_found");
      }
      throw error;
    }
    if (invoice.customerId !== customer.customerId) {
      throw new CustomerPortalError("Invoice not found.", 404, "invoice_not_found");
    }
    return {
      id: invoice.id,
      number: invoice.businessId,
      period: invoice.period,
      packageName: invoice.packageName,
      amount: invoice.amount,
      discount: invoice.discount,
      tax: invoice.tax,
      adjustment: invoice.adjustment,
      total: invoice.total,
      paidAmount: invoice.paidAmount,
      creditedAmount: invoice.creditedAmount,
      dueAmount: invoice.dueAmount,
      dueDate: invoice.dueDate,
      status: invoice.status,
      effectiveStatus: invoice.effectiveStatus,
      taxInvoiceNumber: invoice.taxInvoiceNumber,
      createdAt: invoice.createdAt,
      items: invoice.items,
    };
  }

  async listInvoices(
    customer: AuthenticatedCustomer,
    query: { status?: string; page: number; limit: number },
  ) {
    requireDatabaseMode();
    const result = await billingService.listInvoices({
      customer: customer.customerId,
      ...(query.status ? { status: query.status } : {}),
      page: query.page,
      limit: query.limit,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    return {
      data: result.data.map(serializeCustomerInvoice),
      total: result.total,
    };
  }

  async paymentIntent(customer: AuthenticatedCustomer, identifier: string) {
    requireDatabaseMode();
    const intent = await prisma.paymentIntent.findFirst({
      where: {
        customer_id: customer.customerId,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: {
        id: true,
        business_id: true,
        customer_service_id: true,
        invoice_id: true,
        provider: true,
        status: true,
        amount: true,
        currency: true,
        gateway_transaction_id: true,
        verified_at: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!intent) {
      throw new CustomerPortalError("Payment intent not found.", 404, "payment_intent_not_found");
    }

    const [ownedService, invoice] = await Promise.all([
      this.service(customer, intent.customer_service_id),
      intent.invoice_id
        ? billingService.getInvoice(intent.invoice_id).catch((error: unknown) => {
            if (error instanceof BillingServiceError && error.statusCode === 404) return null;
            throw error;
          })
        : Promise.resolve(null),
    ]);
    if (invoice && invoice.customerId !== customer.customerId) {
      throw new CustomerPortalError("Payment intent not found.", 404, "payment_intent_not_found");
    }
    const serializedInvoice = invoice ? serializeCustomerInvoice(invoice) : null;
    return {
      id: intent.id,
      businessId: intent.business_id,
      invoiceId: intent.invoice_id,
      customerServiceId: intent.customer_service_id,
      provider: intent.provider,
      status: intent.status,
      amount: Number(intent.amount),
      currency: intent.currency,
      gatewayTransactionId: intent.gateway_transaction_id,
      verifiedAt: serializeDate(intent.verified_at),
      createdAt: intent.createdAt.toISOString(),
      updatedAt: intent.updatedAt.toISOString(),
      invoice: serializedInvoice,
      service: ownedService,
      steps: {
        gatewayVerified: intent.status === "VERIFIED" && Boolean(intent.gateway_transaction_id),
        invoicePaid: Boolean(
          serializedInvoice &&
          (serializedInvoice.effectiveStatus === "PAID" || serializedInvoice.dueAmount === 0),
        ),
        pppoEReactivated:
          ownedService.status === "ACTIVE" &&
          ownedService.entitlement?.state.toUpperCase() === "ACTIVE",
      },
    };
  }

  async payment(customer: AuthenticatedCustomer, identifier: string) {
    requireDatabaseMode();
    let payment: Awaited<ReturnType<typeof billingService.getPayment>>;
    try {
      payment = await billingService.getPayment(identifier);
    } catch (error) {
      if (error instanceof BillingServiceError && error.statusCode === 404) {
        throw new CustomerPortalError("Payment not found.", 404, "payment_not_found");
      }
      throw error;
    }
    if (payment.customerId !== customer.customerId) {
      throw new CustomerPortalError("Payment not found.", 404, "payment_not_found");
    }
    const allocations = await prisma.paymentAllocation.findMany({
      where: { payment_id: payment.id, invoice: { customer_id: customer.customerId } },
      select: { amount: true, invoice: { select: { business_id: true } } },
    });
    return {
      id: payment.id,
      number: payment.businessId,
      invoiceNumber: payment.invoiceBusinessId,
      amount: payment.amount,
      method: payment.method,
      status: payment.status,
      paidAt: payment.paidAt,
      createdAt: payment.createdAt,
      allocations: allocations.map((allocation) => ({
        invoice: allocation.invoice.business_id,
        amount: Number(allocation.amount),
      })),
    };
  }

  async service(customer: AuthenticatedCustomer, identifier: string) {
    requireDatabaseMode();
    const service = await prisma.customerService.findFirst({
      where: {
        id: identifier,
        customer_id: customer.customerId,
        deletedAt: null,
      },
      select: customerServiceSelect,
    });
    if (!service) {
      throw new CustomerPortalError("Service not found.", 404, "service_not_found");
    }
    const customerPackage = service.package_name
      ? await prisma.customerPackage.findFirst({
          where: {
            customer_id: customer.customerId,
            package_name: service.package_name,
            active: true,
            deletedAt: null,
          },
          orderBy: { updatedAt: "desc" },
          select: { speed: true, website_package: { select: { speed: true } } },
        })
      : null;
    return serializeCustomerService(
      service,
      customerPackage?.website_package?.speed ?? customerPackage?.speed ?? null,
    );
  }

  async usage(customer: AuthenticatedCustomer, from?: Date, to?: Date) {
    requireDatabaseMode();
    const end = to ?? new Date();
    const start = from ?? new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    if (start > end || end.getTime() - start.getTime() > 93 * 24 * 60 * 60 * 1000) {
      throw new CustomerPortalError(
        "Choose a valid usage period of 93 days or less.",
        400,
        "invalid_usage_range",
      );
    }
    const where = {
      radius_user: { is: { customer_id: customer.customerId } },
      start_time: { gte: start, lte: end },
      OR: [{ bytes_in: { not: null } }, { bytes_out: { not: null } }],
    };
    const records = await prisma.radiusAccountingRecord.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20_000,
      select: {
        id: true,
        session_id: true,
        acct_unique_id: true,
        radius_user_id: true,
        start_time: true,
        bytes_in: true,
        bytes_out: true,
      },
    });
    const latestBySession = new Map<string, (typeof records)[number]>();
    for (const record of records) {
      const key = `${record.radius_user_id}:${record.session_id ?? record.acct_unique_id ?? record.id}`;
      if (!latestBySession.has(key)) latestBySession.set(key, record);
    }
    let bytesIn = 0n;
    let bytesOut = 0n;
    const daily = new Map<string, { bytesIn: bigint; bytesOut: bigint }>();
    for (const record of latestBySession.values()) {
      bytesIn += record.bytes_in ?? 0n;
      bytesOut += record.bytes_out ?? 0n;
      const day = (record.start_time ?? start).toISOString().slice(0, 10);
      const total = daily.get(day) ?? { bytesIn: 0n, bytesOut: 0n };
      total.bytesIn += record.bytes_in ?? 0n;
      total.bytesOut += record.bytes_out ?? 0n;
      daily.set(day, total);
    }
    return {
      from: start.toISOString(),
      to: end.toISOString(),
      source: "radius_accounting",
      recordCount: latestBySession.size,
      sourceRecordCount: records.length,
      dailyTruncated: records.length === 20_000,
      bytesIn: bytesIn.toString(),
      bytesOut: bytesOut.toString(),
      totalBytes: (bytesIn + bytesOut).toString(),
      daily: [...daily.entries()].map(([date, usage]) => ({
        date,
        bytesIn: usage.bytesIn.toString(),
        bytesOut: usage.bytesOut.toString(),
        totalBytes: (usage.bytesIn + usage.bytesOut).toString(),
      })),
    };
  }

  async activeOutages(customer: AuthenticatedCustomer) {
    requireDatabaseMode();
    const services = await prisma.customerService.findMany({
      where: { customer_id: customer.customerId, deletedAt: null },
      select: { onus: { select: { olt: { select: { pop_id: true } } } } },
    });
    const popIds = [...new Set(services.flatMap((service) =>
      service.onus.flatMap((onu) => onu.olt?.pop_id ? [onu.olt.pop_id] : []),
    ))];
    if (popIds.length === 0) return { data: [], total: 0, source: "incidents_by_service_pop" };
    const incidents = await prisma.incident.findMany({
      where: { pop_id: { in: popIds }, status: { notIn: ["RESOLVED", "CLOSED"] } },
      orderBy: { started_at: "desc" },
      take: 50,
      select: {
        id: true,
        business_id: true,
        title: true,
        severity: true,
        status: true,
        started_at: true,
        restored_at: true,
        pop: { select: { name: true, area: true } },
      },
    });
    return {
      data: incidents.map((incident) => ({
        id: incident.id,
        number: incident.business_id,
        title: incident.title,
        severity: incident.severity,
        status: incident.status,
        startedAt: incident.started_at.toISOString(),
        restoredAt: serializeDate(incident.restored_at),
        pop: incident.pop?.name ?? null,
        area: incident.pop?.area ?? null,
      })),
      total: incidents.length,
      source: "incidents_by_service_pop",
    };
  }

  async requestServiceChange(
    customer: AuthenticatedCustomer,
    request: Request,
    serviceId: string,
    packageId: string,
    note?: string,
  ) {
    requireDatabaseMode();
    const [service, requestedPackage] = await Promise.all([
      prisma.customerService.findFirst({
        where: { id: serviceId, customer_id: customer.customerId, deletedAt: null },
        select: { id: true, package_name: true, service_type: true },
      }),
      prisma.websitePackage.findFirst({
        where: { id: packageId, active: true },
        select: { id: true, name: true },
      }),
    ]);
    if (!service) throw new CustomerPortalError("Service not found.", 404, "service_not_found");
    if (!requestedPackage) {
      throw new CustomerPortalError("Package not found.", 404, "package_not_found");
    }
    return prisma.$transaction(async (transaction) => {
      const ticket = await transaction.ticket.create({
        data: {
          business_id: `TKT-CHANGE-${randomUUID()}`,
          customer_id: customer.customerId,
          customer_name: customer.customerName,
          type: (await transaction.customer.findUniqueOrThrow({
            where: { id: customer.customerId }, select: { type: true },
          })).type,
          category: "SERVICE_CHANGE_REQUEST",
          issue_type: "OTHER",
          issue: `Package change: ${service.package_name ?? "current package"} → ${requestedPackage.name}`,
          priority: "LOW",
          status: TicketStatus.NEW,
          status_history: { create: { status: TicketStatus.NEW, note: "Customer requested a service package change." } },
          messages: {
            create: {
              body: [
                `Service: ${service.id} (${service.service_type})`,
                `Current package: ${service.package_name ?? "not recorded"}`,
                `Requested package: ${requestedPackage.name} (${requestedPackage.id})`,
                ...(note ? [`Customer note: ${note}`] : []),
              ].join("\n"),
              is_customer_visible: true,
            },
          },
        },
        select: { id: true, business_id: true },
      });
      await transaction.auditLog.create({
        data: customerAudit(customer, AuditAction.CREATE, "CUSTOMER_SERVICE_CHANGE_REQUEST", ticket.id, request),
      });
      return { id: ticket.id, businessId: ticket.business_id, status: "NEW" };
    });
  }

  async ticket(customer: AuthenticatedCustomer, identifier: string) {
    requireDatabaseMode();
    const ticket = await prisma.ticket.findFirst({
      where: {
        customer_id: customer.customerId,
        deletedAt: null,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: {
        id: true,
        business_id: true,
        category: true,
        issue_type: true,
        issue: true,
        priority: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        messages: {
          where: { is_customer_visible: true },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            body: true,
            createdAt: true,
            sender: { select: { full_name: true } },
          },
        },
        confirmations: {
          where: { customer_id: customer.customerId },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { outcome: true, note: true, confirmed_at: true },
        },
      },
    });
    if (!ticket) {
      throw new CustomerPortalError("Ticket not found.", 404, "ticket_not_found");
    }
    return {
      id: ticket.id,
      number: ticket.business_id,
      subject: ticket.issue ?? ticket.category ?? "Support request",
      category: ticket.category,
      issueType: ticket.issue_type,
      priority: ticket.priority,
      status: ticket.status,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      messages: ticket.messages.map((message) => ({
        id: message.id,
        body: message.body,
        createdAt: message.createdAt,
        sender: message.sender?.full_name ?? "You",
      })),
      latestConfirmation: ticket.confirmations[0]
        ? {
            outcome: ticket.confirmations[0].outcome,
            note: ticket.confirmations[0].note,
            confirmedAt: ticket.confirmations[0].confirmed_at,
          }
        : null,
    };
  }

  async createTicket(
    customer: AuthenticatedCustomer,
    request: Request,
    input: z.infer<typeof ticketInputSchema>,
  ) {
    requireDatabaseMode();
    const result = await prisma.$transaction(async (transaction) => {
      const ticket = await transaction.ticket.create({
        data: {
          business_id: `TKT-CUST-${randomUUID()}`,
          customer_id: customer.customerId,
          customer_name: customer.customerName,
          type: (
            await transaction.customer.findUniqueOrThrow({
              where: { id: customer.customerId },
              select: { type: true },
            })
          ).type,
          category: "CUSTOMER_SUPPORT",
          issue_type: "OTHER",
          issue: input.subject,
          priority: "MEDIUM",
          status: TicketStatus.NEW,
          status_history: {
            create: {
              status: TicketStatus.NEW,
              note: "Customer support request submitted.",
            },
          },
          messages: {
            create: {
              body: input.message,
              is_customer_visible: true,
            },
          },
        },
        select: { id: true, business_id: true },
      });
      await transaction.auditLog.create({
        data: customerAudit(
          customer,
          AuditAction.CREATE,
          "CUSTOMER_SUPPORT_TICKET_CREATED",
          ticket.id,
          request,
        ),
      });
      return ticket;
    });
    return result;
  }

  async addTicketMessage(
    customer: AuthenticatedCustomer,
    request: Request,
    identifier: string,
    message: string,
  ) {
    requireDatabaseMode();
    const ticket = await prisma.ticket.findFirst({
      where: {
        customer_id: customer.customerId,
        deletedAt: null,
        OR: [{ id: identifier }, { business_id: identifier }],
      },
      select: { id: true, status: true },
    });
    if (!ticket) {
      throw new CustomerPortalError("Ticket not found.", 404, "ticket_not_found");
    }
    if (ticket.status === TicketStatus.CLOSED || ticket.status === TicketStatus.CANCELLED) {
      throw new CustomerPortalError(
        "This ticket is closed. Create a new support request to continue.",
        409,
        "ticket_closed",
      );
    }

    return prisma.$transaction(async (transaction) => {
      const created = await transaction.ticketMessage.create({
        data: {
          ticket_id: ticket.id,
          body: message,
          is_customer_visible: true,
        },
        select: { id: true, body: true, createdAt: true },
      });
      await transaction.ticket.update({
        where: { id: ticket.id },
        data: { updatedAt: new Date() },
      });
      await transaction.auditLog.create({
        data: customerAudit(
          customer,
          AuditAction.CREATE,
          "CUSTOMER_SUPPORT_TICKET_MESSAGE",
          created.id,
          request,
        ),
      });
      return created;
    });
  }

  async confirmTicket(
    customer: AuthenticatedCustomer,
    request: Request,
    identifier: string,
    outcome: "CONFIRMED" | "NOT_CONFIRMED",
    note?: string,
  ) {
    requireDatabaseMode();
    return prisma.$transaction(async (transaction) => {
      const ticket = await transaction.ticket.findFirst({
        where: {
          customer_id: customer.customerId,
          deletedAt: null,
          OR: [{ id: identifier }, { business_id: identifier }],
        },
        select: { id: true, status: true },
      });
      if (!ticket) {
        throw new CustomerPortalError("Ticket not found.", 404, "ticket_not_found");
      }
      if (ticket.status !== TicketStatus.CUSTOMER_CONFIRMATION) {
        throw new CustomerPortalError(
          "This ticket is not awaiting customer confirmation.",
          409,
          "ticket_not_awaiting_confirmation",
        );
      }
      const nextStatus = outcome === "CONFIRMED" ? TicketStatus.CLOSED : TicketStatus.REOPENED;
      const changed = await transaction.ticket.updateMany({
        where: {
          id: ticket.id,
          customer_id: customer.customerId,
          status: TicketStatus.CUSTOMER_CONFIRMATION,
        },
        data: { status: nextStatus },
      });
      if (changed.count !== 1) {
        throw new CustomerPortalError(
          "This ticket is no longer awaiting customer confirmation.",
          409,
          "ticket_not_awaiting_confirmation",
        );
      }
      await transaction.customerConfirmation.create({
        data: {
          ticket_id: ticket.id,
          customer_id: customer.customerId,
          outcome,
          confirmed: outcome === "CONFIRMED",
          confirmed_at: new Date(),
          note,
        },
      });
      await transaction.ticketStatusHistory.create({
        data: {
          ticket_id: ticket.id,
          old_status: TicketStatus.CUSTOMER_CONFIRMATION,
          status: nextStatus,
          note: `Customer confirmation: ${outcome}.`,
        },
      });
      await transaction.auditLog.create({
        data: customerAudit(
          customer,
          AuditAction.STATUS_CHANGE,
          "CUSTOMER_TICKET_RESOLUTION_CONFIRMATION",
          ticket.id,
          request,
        ),
      });
      return { ticketId: ticket.id, status: nextStatus, outcome };
    });
  }
}

const service = new CustomerPortalService();
const router = Router();

function authenticatedCustomer(request: Request, response: Response) {
  const customer = request.customerAuth;
  if (!customer) {
    response.status(401).json({
      error: "unauthorized",
      message: "A valid customer session is required.",
    });
    return null;
  }
  return customer;
}

function routeError(response: Response, error: unknown): void {
  if (error instanceof CustomerPortalError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Customer portal request failed.");
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the customer portal request.",
  });
}

router.use(requireCustomerAuthentication);

router.get("/", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  if (!customer) return;
  try {
    response.json({ data: await service.dashboard(customer) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/invoices", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  if (!customer) return;
  const parsed = invoiceListQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    response.status(400).json({
      error: "invalid_invoice_query",
      message: "Provide a valid invoice status, page, and limit.",
      issues: parsed.error.issues,
    });
    return;
  }
  try {
    const result = await service.listInvoices(customer, parsed.data);
    response.json({ data: result.data, total: result.total });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/payment-intents/:intentId", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.intentId === "string" ? request.params.intentId : "";
  if (!customer) return;
  if (!identifier) {
    response.status(400).json({ error: "invalid_payment_intent_id" });
    return;
  }
  try {
    response.json({ data: await service.paymentIntent(customer, identifier) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/usage", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const parsed = usageRangeSchema.safeParse(request.query);
  if (!customer) return;
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_usage_range", issues: parsed.error.issues });
    return;
  }
  try {
    response.json({ data: await service.usage(customer, parsed.data.from, parsed.data.to) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/outages", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  if (!customer) return;
  try {
    response.json(await service.activeOutages(customer));
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/invoices/:invoiceId", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.invoiceId === "string" ? request.params.invoiceId : "";
  if (!customer) return;
  if (!identifier) {
    response.status(400).json({ error: "invalid_invoice_id" });
    return;
  }
  try {
    response.json({ data: await service.invoice(customer, identifier) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/payments/:paymentId", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.paymentId === "string" ? request.params.paymentId : "";
  if (!customer) return;
  if (!identifier) {
    response.status(400).json({ error: "invalid_payment_id" });
    return;
  }
  try {
    response.json({ data: await service.payment(customer, identifier) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/services/:serviceId", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.serviceId === "string" ? request.params.serviceId : "";
  if (!customer) return;
  if (!identifier) {
    response.status(400).json({ error: "invalid_service_id" });
    return;
  }
  try {
    response.json({ data: await service.service(customer, identifier) });
  } catch (error) {
    routeError(response, error);
  }
});

router.post("/services/:serviceId/change-requests", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const serviceId = typeof request.params.serviceId === "string" ? request.params.serviceId : "";
  const parsed = customerServiceChangeSchema.safeParse(request.body);
  if (!customer) return;
  if (!serviceId || !parsed.success) {
    response.status(400).json({ error: "invalid_service_change_request", issues: parsed.success ? undefined : parsed.error.issues });
    return;
  }
  try {
    response.status(201).json({ data: await service.requestServiceChange(
      customer,
      request,
      serviceId,
      parsed.data.packageId,
      parsed.data.note,
    ) });
  } catch (error) {
    routeError(response, error);
  }
});

router.get("/tickets/:ticketId", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.ticketId === "string" ? request.params.ticketId : "";
  if (!customer) return;
  if (!identifier) {
    response.status(400).json({ error: "invalid_ticket_id" });
    return;
  }
  try {
    response.json({ data: await service.ticket(customer, identifier) });
  } catch (error) {
    routeError(response, error);
  }
});

router.post("/tickets", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const parsed = ticketInputSchema.safeParse(request.body);
  if (!customer) return;
  if (!parsed.success) {
    response.status(400).json({
      error: "invalid_customer_ticket",
      message: "Provide a subject and support message.",
    });
    return;
  }
  try {
    response.status(201).json({ data: await service.createTicket(customer, request, parsed.data) });
  } catch (error) {
    routeError(response, error);
  }
});

router.post("/tickets/:ticketId/messages", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.ticketId === "string" ? request.params.ticketId : "";
  const parsed = customerMessageSchema.safeParse(request.body);
  if (!customer) return;
  if (!identifier || !parsed.success) {
    response.status(400).json({ error: "invalid_customer_ticket_message" });
    return;
  }
  try {
    response.status(201).json({
      data: await service.addTicketMessage(customer, request, identifier, parsed.data.message),
    });
  } catch (error) {
    routeError(response, error);
  }
});

router.post("/tickets/:ticketId/confirmations", async (request: Request, response: Response) => {
  const customer = authenticatedCustomer(request, response);
  const identifier = typeof request.params.ticketId === "string" ? request.params.ticketId : "";
  const parsed = confirmationSchema.safeParse(request.body);
  if (!customer) return;
  if (!identifier || !parsed.success) {
    response.status(400).json({ error: "invalid_customer_confirmation" });
    return;
  }
  try {
    response.json({
      data: await service.confirmTicket(
        customer,
        request,
        identifier,
        parsed.data.outcome,
        parsed.data.note,
      ),
    });
  } catch (error) {
    routeError(response, error);
  }
});

export const customerPortalRouter = router;
