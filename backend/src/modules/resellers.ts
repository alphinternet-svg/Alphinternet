import { randomUUID } from "node:crypto";
import {
  AuditAction,
  CustomerStatus,
  CustomerType,
  Prisma,
  ResellerStatus,
  ResellerTier,
  ResellerWalletEntryType,
  ResellerWalletReferenceType,
  ServiceLifecycleStatus,
} from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { prisma } from "../database/prisma.js";
import { requireCustomerAuthentication } from "./customer-auth-session.js";
import {
  activateOrRenewSubClientService,
  creditResellerWallet,
  getResellerDescendantIds,
  ResellerWalletError,
  transferWalletBalance,
} from "./reseller-wallet.service.js";

class ResellerRequestError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ResellerRequestError";
  }
}

const idString = z.string().trim().min(1).max(100);
const amount = z
  .union([
    z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
    z
      .number()
      .finite()
      .positive()
      .transform((value) => value.toFixed(2)),
  ])
  .transform((value) => new Prisma.Decimal(value));
const positiveAmount = amount.refine(
  (value) => value.isPositive(),
  "Amount must be greater than zero.",
);

function actorId(request: Request): string {
  if (!request.auth) {
    throw new ResellerRequestError(401, "unauthorized", "Employee authentication is required.");
  }
  return request.auth.employeeId;
}

function requirePermission(request: Request, permission: string): void {
  if (!request.auth?.permissions.includes(permission)) {
    throw new ResellerRequestError(
      403,
      "forbidden",
      "You are not authorized for this reseller operation.",
    );
  }
}

function route(handler: (request: Request, response: Response) => Promise<void>) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      await handler(request, response);
    } catch (error) {
      if (error instanceof ResellerRequestError) {
        response.status(error.statusCode).json({ error: error.code, message: error.message });
      } else if (error instanceof ResellerWalletError) {
        response.status(error.statusCode).json({ error: error.code, message: error.message });
      } else {
        next(error);
      }
    }
  };
}

function getId(request: Request): string {
  const parsed = z.object({ id: idString }).safeParse(request.params);
  if (!parsed.success)
    throw new ResellerRequestError(400, "invalid_id", "A valid reseller ID is required.");
  return parsed.data.id;
}

const resellerInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    code: z
      .string()
      .trim()
      .min(2)
      .max(50)
      .regex(/^[A-Za-z0-9_-]+$/),
    tier: z.nativeEnum(ResellerTier),
    parentResellerId: idString.optional(),
    customerId: idString.optional(),
    assignedPopId: idString.optional(),
    contactPhone: z.string().trim().max(50).optional(),
    email: z.string().trim().email().max(254).optional(),
    commissionRate: z.number().finite().min(0).max(100).optional(),
    creditLimit: amount.optional(),
    status: z.nativeEnum(ResellerStatus).optional(),
  })
  .strict();

const resellerUpdateInput = resellerInput.partial().strict();

const rateInput = z
  .object({
    packageId: idString,
    wholesalePrice: positiveAmount,
    retailPrice: positiveAmount,
  })
  .strict()
  .refine((value) => value.retailPrice.greaterThanOrEqualTo(value.wholesalePrice), {
    message: "Retail price cannot be below wholesale price.",
  });

const topupInput = z
  .object({
    amount: positiveAmount,
    idempotencyKey: z.string().trim().min(8).max(200),
    referenceType: z.enum(["PAYMENT", "ADMIN_ADJUSTMENT"]),
    referenceId: idString,
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();

const transferInput = z
  .object({
    toResellerId: idString,
    amount: positiveAmount,
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

const serviceInput = z
  .object({
    packageId: idString,
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

const newSubClientInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(["HOME", "SME", "CORPORATE"]),
    companyName: z.string().trim().max(200).optional(),
    mobile: z.string().trim().max(50).optional(),
    email: z.string().trim().email().max(254).optional(),
    serviceType: z.string().trim().min(1).max(100).default("INTERNET"),
  })
  .strict();

const newSubResellerInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    code: z
      .string()
      .trim()
      .min(2)
      .max(50)
      .regex(/^[A-Za-z0-9_-]+$/),
    contactPhone: z.string().trim().max(50).optional(),
    email: z.string().trim().email().max(254).optional(),
    commissionRate: z.number().finite().min(0).max(100).default(0),
  })
  .strict();

const subClientUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    companyName: z.string().trim().max(200).optional(),
    mobile: z.string().trim().max(50).optional(),
    email: z.string().trim().email().max(254).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field is required.");

async function assertResellerCustomer(customerId: string | undefined): Promise<void> {
  if (!customerId) return;
  const customer = await prisma.customer.findFirst({
    where: {
      id: customerId,
      type: CustomerType.RESELLER,
      status: CustomerStatus.ACTIVE,
      deletedAt: null,
    },
    select: { id: true },
  });
  if (!customer) {
    throw new ResellerRequestError(
      400,
      "invalid_reseller_customer",
      "A reseller profile must be linked to an active reseller customer record.",
    );
  }
}

async function validateParentTier(
  parentResellerId: string | undefined,
  tier: ResellerTier,
): Promise<void> {
  if (!parentResellerId) {
    if (tier !== ResellerTier.MASTER_DISTRIBUTOR) {
      throw new ResellerRequestError(
        400,
        "invalid_reseller_tier",
        "A top-level reseller must be a master distributor.",
      );
    }
    return;
  }
  const parent = await prisma.reseller.findUnique({
    where: { id: parentResellerId },
    select: { id: true, tier: true, status: true },
  });
  if (!parent)
    throw new ResellerRequestError(
      404,
      "parent_reseller_not_found",
      "Parent reseller was not found.",
    );
  if (parent.status !== ResellerStatus.ACTIVE) {
    throw new ResellerRequestError(
      409,
      "parent_reseller_inactive",
      "A child must be linked to an active parent.",
    );
  }
  const expectedTier =
    parent.tier === ResellerTier.MASTER_DISTRIBUTOR
      ? ResellerTier.ZONAL_RESELLER
      : parent.tier === ResellerTier.ZONAL_RESELLER
        ? ResellerTier.SUB_RESELLER
        : null;
  if (tier !== expectedTier) {
    throw new ResellerRequestError(
      400,
      "invalid_reseller_tier",
      "Child reseller tier does not match the parent tier.",
    );
  }
}

async function resellerForPortalCustomer(request: Request) {
  const customerAuth = request.customerAuth;
  if (!customerAuth) {
    throw new ResellerRequestError(401, "unauthorized", "Customer authentication is required.");
  }
  const reseller = await prisma.reseller.findUnique({
    where: { customer_id: customerAuth.customerId },
    include: { wallet: true },
  });
  if (!reseller || reseller.status !== ResellerStatus.ACTIVE) {
    throw new ResellerRequestError(
      403,
      "reseller_portal_unavailable",
      "This customer account is not linked to an active reseller.",
    );
  }
  return reseller;
}

export const resellersRouter = Router();

resellersRouter.get(
  "/",
  route(async (request, response) => {
    requirePermission(request, "reseller.read");
    const data = await prisma.reseller.findMany({
      include: {
        parent_reseller: { select: { id: true, name: true, code: true } },
        assigned_pop: { select: { id: true, name: true } },
        customer: { select: { id: true, business_id: true, name: true } },
        wallet: {
          select: { currency: true, available_balance: true, locked_balance: true, version: true },
        },
      },
      orderBy: [{ tier: "asc" }, { name: "asc" }],
      take: 500,
    });
    const canReadWallet = request.auth?.permissions.includes("reseller.wallet.read") ?? false;
    response.json({
      data: data.map((reseller) => ({
        ...reseller,
        wallet: canReadWallet ? reseller.wallet : null,
      })),
    });
  }),
);

resellersRouter.post(
  "/",
  route(async (request, response) => {
    requirePermission(request, "reseller.manage");
    const parsed = resellerInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_reseller", issues: parsed.error.issues });
      return;
    }
    const input = parsed.data;
    await validateParentTier(input.parentResellerId, input.tier);
    await assertResellerCustomer(input.customerId);
    const created = await prisma.$transaction(async (transaction) => {
      const reseller = await transaction.reseller.create({
        data: {
          business_id: `RES-${randomUUID()}`,
          name: input.name,
          code: input.code,
          tier: input.tier,
          parent_reseller_id: input.parentResellerId,
          customer_id: input.customerId,
          assigned_pop_id: input.assignedPopId,
          contact_phone: input.contactPhone,
          email: input.email,
          commission_rate: input.commissionRate,
          credit_limit: input.creditLimit,
          status: input.status,
        },
      });
      await transaction.resellerWallet.create({ data: { reseller_id: reseller.id } });
      await transaction.auditLog.create({
        data: {
          actor_id: actorId(request),
          action: AuditAction.CREATE,
          module: "resellers",
          entity_type: "RESELLER_CREATED",
          entity_id: reseller.id,
          new_value: { tier: reseller.tier, parentResellerId: reseller.parent_reseller_id },
        },
      });
      return reseller;
    });
    response.status(201).json({ data: created });
  }),
);

resellersRouter.get(
  "/:id",
  route(async (request, response) => {
    requirePermission(request, "reseller.read");
    const data = await prisma.reseller.findUnique({
      where: { id: getId(request) },
      include: {
        parent_reseller: { select: { id: true, name: true, code: true } },
        child_resellers: { select: { id: true, name: true, code: true, tier: true, status: true } },
        assigned_pop: { select: { id: true, name: true } },
        customer: { select: { id: true, business_id: true, name: true } },
        wallet: {
          select: { currency: true, available_balance: true, locked_balance: true, version: true },
        },
      },
    });
    if (!data) throw new ResellerRequestError(404, "reseller_not_found", "Reseller was not found.");
    const canReadWallet = request.auth?.permissions.includes("reseller.wallet.read") ?? false;
    response.json({ data: { ...data, wallet: canReadWallet ? data.wallet : null } });
  }),
);

resellersRouter.patch(
  "/:id",
  route(async (request, response) => {
    requirePermission(request, "reseller.manage");
    const parsed = resellerUpdateInput.safeParse(request.body);
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      response.status(400).json({
        error: "invalid_reseller_update",
        issues: parsed.success ? undefined : parsed.error.issues,
      });
      return;
    }
    const current = await prisma.reseller.findUnique({ where: { id: getId(request) } });
    if (!current)
      throw new ResellerRequestError(404, "reseller_not_found", "Reseller was not found.");
    const input = parsed.data;
    if (input.parentResellerId !== undefined || input.tier !== undefined) {
      await validateParentTier(
        input.parentResellerId ?? current.parent_reseller_id ?? undefined,
        input.tier ?? current.tier,
      );
    }
    if (input.parentResellerId === current.id) {
      throw new ResellerRequestError(400, "reseller_cycle", "A reseller cannot be its own parent.");
    }
    if (input.parentResellerId) {
      const descendants = await getResellerDescendantIds(current.id);
      if (descendants.includes(input.parentResellerId)) {
        throw new ResellerRequestError(
          400,
          "reseller_cycle",
          "A reseller cannot be moved under its own descendant.",
        );
      }
    }
    await assertResellerCustomer(input.customerId);
    const childRows = await prisma.reseller.findMany({
      where: { parent_reseller_id: current.id },
      select: { tier: true },
    });
    const expectedChildTier =
      (input.tier ?? current.tier) === ResellerTier.MASTER_DISTRIBUTOR
        ? ResellerTier.ZONAL_RESELLER
        : (input.tier ?? current.tier) === ResellerTier.ZONAL_RESELLER
          ? ResellerTier.SUB_RESELLER
          : null;
    if (childRows.some(({ tier }) => tier !== expectedChildTier)) {
      throw new ResellerRequestError(
        409,
        "reseller_children_require_restructure",
        "Restructure child tiers before changing this reseller's tier.",
      );
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.reseller.update({
        where: { id: current.id },
        data: {
          name: input.name,
          code: input.code,
          tier: input.tier,
          ...(input.parentResellerId !== undefined
            ? { parent_reseller_id: input.parentResellerId }
            : {}),
          ...(input.customerId !== undefined ? { customer_id: input.customerId } : {}),
          ...(input.assignedPopId !== undefined ? { assigned_pop_id: input.assignedPopId } : {}),
          ...(input.contactPhone !== undefined ? { contact_phone: input.contactPhone } : {}),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.commissionRate !== undefined ? { commission_rate: input.commissionRate } : {}),
          ...(input.creditLimit !== undefined ? { credit_limit: input.creditLimit } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_id: actorId(request),
          action: AuditAction.UPDATE,
          module: "resellers",
          entity_type: "RESELLER_UPDATED",
          entity_id: result.id,
          old_value: { status: current.status, tier: current.tier },
          new_value: { status: result.status, tier: result.tier },
        },
      });
      return result;
    });
    response.json({ data: updated });
  }),
);

resellersRouter.get(
  "/:id/rates",
  route(async (request, response) => {
    requirePermission(request, "reseller.read");
    const resellerId = getId(request);
    const data = await prisma.resellerPackageRate.findMany({
      where: { reseller_id: resellerId },
      include: { package: { select: { id: true, name: true, price: true, active: true } } },
      orderBy: { package: { name: "asc" } },
    });
    response.json({ data });
  }),
);

resellersRouter.put(
  "/:id/rates",
  route(async (request, response) => {
    requirePermission(request, "reseller.manage");
    const parsed = rateInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_reseller_rate", issues: parsed.error.issues });
      return;
    }
    const resellerId = getId(request);
    const [reseller, packageRecord] = await Promise.all([
      prisma.reseller.findUnique({ where: { id: resellerId }, select: { id: true } }),
      prisma.websitePackage.findUnique({
        where: { id: parsed.data.packageId },
        select: { id: true, active: true },
      }),
    ]);
    if (!reseller)
      throw new ResellerRequestError(404, "reseller_not_found", "Reseller was not found.");
    if (!packageRecord?.active)
      throw new ResellerRequestError(404, "package_not_found", "Active package was not found.");
    const data = await prisma.$transaction(async (transaction) => {
      const rate = await transaction.resellerPackageRate.upsert({
        where: {
          reseller_id_package_id: {
            reseller_id: resellerId,
            package_id: parsed.data.packageId,
          },
        },
        create: {
          reseller_id: resellerId,
          package_id: parsed.data.packageId,
          wholesale_price: parsed.data.wholesalePrice,
          retail_price: parsed.data.retailPrice,
        },
        update: {
          wholesale_price: parsed.data.wholesalePrice,
          retail_price: parsed.data.retailPrice,
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_id: actorId(request),
          action: AuditAction.UPDATE,
          module: "resellers",
          entity_type: "RESELLER_PACKAGE_RATE_UPDATED",
          entity_id: rate.id,
          new_value: {
            resellerId,
            packageId: parsed.data.packageId,
            wholesalePrice: parsed.data.wholesalePrice.toFixed(2),
            retailPrice: parsed.data.retailPrice.toFixed(2),
          },
        },
      });
      return rate;
    });
    response.json({ data });
  }),
);

resellersRouter.get(
  "/:id/wallet",
  route(async (request, response) => {
    requirePermission(request, "reseller.wallet.read");
    const resellerId = getId(request);
    const wallet = await prisma.resellerWallet.findUnique({
      where: { reseller_id: resellerId },
    });
    if (!wallet)
      throw new ResellerRequestError(404, "wallet_not_found", "Reseller wallet was not found.");
    response.json({ data: wallet });
  }),
);

resellersRouter.get(
  "/:id/wallet/transactions",
  route(async (request, response) => {
    requirePermission(request, "reseller.wallet.read");
    const resellerId = getId(request);
    const data = await prisma.resellerWalletTransaction.findMany({
      where: { reseller_id: resellerId },
      orderBy: { created_at: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

resellersRouter.post(
  "/:id/wallet/topups",
  route(async (request, response) => {
    requirePermission(request, "reseller.wallet.manage");
    const parsed = topupInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_wallet_topup", issues: parsed.error.issues });
      return;
    }
    const input = parsed.data;
    const result = await creditResellerWallet({
      resellerId: getId(request),
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      transactionType: ResellerWalletEntryType.TOPUP_CREDIT,
      referenceType:
        input.referenceType === "PAYMENT"
          ? ResellerWalletReferenceType.PAYMENT
          : ResellerWalletReferenceType.ADMIN_ADJUSTMENT,
      referenceId: input.referenceId,
      notes: input.notes,
      createdById: actorId(request),
      createdByName: request.auth?.fullName,
    });
    response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
  }),
);

resellersRouter.get(
  "/:id/sub-resellers",
  route(async (request, response) => {
    requirePermission(request, "reseller.read");
    const data = await prisma.reseller.findMany({
      where: { parent_reseller_id: getId(request) },
      include: { wallet: { select: { available_balance: true, currency: true } } },
      orderBy: { name: "asc" },
    });
    const canReadWallet = request.auth?.permissions.includes("reseller.wallet.read") ?? false;
    response.json({
      data: data.map((reseller) => ({
        ...reseller,
        wallet: canReadWallet ? reseller.wallet : null,
      })),
    });
  }),
);

resellersRouter.get(
  "/:id/sub-clients",
  route(async (request, response) => {
    requirePermission(request, "reseller.read");
    const resellerIds = await getResellerDescendantIds(getId(request));
    const data = await prisma.customer.findMany({
      where: { reseller_id: { in: resellerIds }, deletedAt: null },
      include: {
        services: {
          where: { reseller_id: { in: resellerIds }, deletedAt: null },
          include: {
            radius_entitlements: {
              orderBy: { updatedAt: "desc" },
              take: 1,
              select: { radius_user: { select: { username: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

resellersRouter.post(
  "/:id/transfers",
  route(async (request, response) => {
    requirePermission(request, "reseller.wallet.manage");
    const parsed = transferInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_wallet_transfer", issues: parsed.error.issues });
      return;
    }
    const result = await transferWalletBalance({
      fromResellerId: getId(request),
      toResellerId: parsed.data.toResellerId,
      amount: parsed.data.amount,
      idempotencyKey: parsed.data.idempotencyKey,
      createdById: actorId(request),
    });
    response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
  }),
);

resellersRouter.post(
  "/:id/sub-clients/:customerId/services/:serviceId/renew",
  route(async (request, response) => {
    requirePermission(request, "reseller.manage");
    const params = z
      .object({ id: idString, customerId: idString, serviceId: idString })
      .safeParse(request.params);
    const parsed = serviceInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      response.status(400).json({ error: "invalid_sub_client_renewal" });
      return;
    }
    const result = await activateOrRenewSubClientService({
      resellerId: params.data.id,
      customerId: params.data.customerId,
      serviceId: params.data.serviceId,
      ...parsed.data,
      createdById: actorId(request),
      createdByName: request.auth?.fullName,
    });
    response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
  }),
);

export const resellerPortalRouter = Router();
resellerPortalRouter.use(requireCustomerAuthentication);

resellerPortalRouter.get(
  "/",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    response.json({
      data: {
        id: reseller.id,
        business_id: reseller.business_id,
        name: reseller.name,
        code: reseller.code,
        tier: reseller.tier,
        status: reseller.status,
        wallet: reseller.wallet,
      },
    });
  }),
);

resellerPortalRouter.get(
  "/sub-resellers",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const data = await prisma.reseller.findMany({
      where: { parent_reseller_id: reseller.id },
      include: { wallet: { select: { currency: true, available_balance: true } } },
      orderBy: { name: "asc" },
    });
    response.json({ data });
  }),
);

resellerPortalRouter.patch(
  "/sub-resellers/:id",
  route(async (request, response) => {
    const parent = await resellerForPortalCustomer(request);
    const params = z.object({ id: idString }).safeParse(request.params);
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(200).optional(),
        contactPhone: z.string().trim().max(50).optional(),
        email: z.string().trim().email().max(254).optional(),
        commissionRate: z.number().finite().min(0).max(100).optional(),
        status: z.nativeEnum(ResellerStatus).optional(),
      })
      .strict()
      .safeParse(request.body);
    if (!params.success || !parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      response.status(400).json({ error: "invalid_sub_reseller_update" });
      return;
    }
    const child = await prisma.reseller.findFirst({
      where: { id: params.data.id, parent_reseller_id: parent.id },
      select: { id: true },
    });
    if (!child) {
      throw new ResellerRequestError(404, "sub_reseller_not_found", "Sub-reseller was not found.");
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.reseller.update({
        where: { id: child.id },
        data: {
          name: parsed.data.name,
          contact_phone: parsed.data.contactPhone,
          email: parsed.data.email,
          commission_rate: parsed.data.commissionRate,
          status: parsed.data.status,
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_name: request.customerAuth?.customerName,
          action: AuditAction.UPDATE,
          module: "resellers",
          entity_type: "RESELLER_CHILD_UPDATED",
          entity_id: result.id,
          old_value: { parentResellerId: parent.id },
          new_value: { status: result.status, commissionRate: result.commission_rate.toFixed(4) },
        },
      });
      return result;
    });
    response.json({ data: updated });
  }),
);

resellerPortalRouter.post(
  "/sub-resellers",
  route(async (request, response) => {
    const parent = await resellerForPortalCustomer(request);
    const parsed = newSubResellerInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_sub_reseller", issues: parsed.error.issues });
      return;
    }
    const tier =
      parent.tier === ResellerTier.MASTER_DISTRIBUTOR
        ? ResellerTier.ZONAL_RESELLER
        : parent.tier === ResellerTier.ZONAL_RESELLER
          ? ResellerTier.SUB_RESELLER
          : null;
    if (!tier) {
      throw new ResellerRequestError(
        409,
        "reseller_tier_limit",
        "Sub-resellers cannot create additional reseller tiers.",
      );
    }
    const created = await prisma.$transaction(async (transaction) => {
      const child = await transaction.reseller.create({
        data: {
          business_id: `RES-${randomUUID()}`,
          name: parsed.data.name,
          code: parsed.data.code,
          tier,
          parent_reseller_id: parent.id,
          assigned_pop_id: parent.assigned_pop_id,
          contact_phone: parsed.data.contactPhone,
          email: parsed.data.email,
          commission_rate: parsed.data.commissionRate,
        },
      });
      await transaction.resellerWallet.create({ data: { reseller_id: child.id } });
      await transaction.auditLog.create({
        data: {
          actor_name: request.customerAuth?.customerName,
          action: AuditAction.CREATE,
          module: "resellers",
          entity_type: "RESELLER_CHILD_CREATED",
          entity_id: child.id,
          new_value: { parentResellerId: parent.id, tier },
        },
      });
      return child;
    });
    response.status(201).json({ data: created });
  }),
);

resellerPortalRouter.get(
  "/sub-clients",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const resellerIds = await getResellerDescendantIds(reseller.id);
    const data = await prisma.customer.findMany({
      where: { reseller_id: { in: resellerIds }, deletedAt: null },
      include: {
        services: { where: { reseller_id: { in: resellerIds }, deletedAt: null } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

resellerPortalRouter.patch(
  "/sub-clients/:customerId",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const params = z.object({ customerId: idString }).safeParse(request.params);
    const parsed = subClientUpdateInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      response.status(400).json({ error: "invalid_sub_client_update" });
      return;
    }
    const customer = await prisma.customer.findFirst({
      where: {
        id: params.data.customerId,
        reseller_id: { in: await getResellerDescendantIds(reseller.id) },
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!customer) {
      throw new ResellerRequestError(404, "sub_client_not_found", "Sub-client was not found.");
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const result = await transaction.customer.update({
        where: { id: customer.id },
        data: {
          name: parsed.data.name,
          company_name: parsed.data.companyName,
          mobile: parsed.data.mobile,
          email: parsed.data.email,
        },
        select: {
          id: true,
          business_id: true,
          name: true,
          company_name: true,
          mobile: true,
          email: true,
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_name: request.customerAuth?.customerName,
          action: AuditAction.UPDATE,
          module: "resellers",
          entity_type: "RESELLER_SUBCLIENT_UPDATED",
          entity_id: result.id,
          new_value: { name: result.name },
        },
      });
      return result;
    });
    response.json({ data: updated });
  }),
);

resellerPortalRouter.post(
  "/sub-clients",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const parsed = newSubClientInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_sub_client", issues: parsed.error.issues });
      return;
    }
    const data = await prisma.$transaction(async (transaction) => {
      const customer = await transaction.customer.create({
        data: {
          business_id: `CUS-${randomUUID()}`,
          type: parsed.data.type,
          status: CustomerStatus.ACTIVE,
          name: parsed.data.name,
          company_name: parsed.data.companyName,
          mobile: parsed.data.mobile,
          email: parsed.data.email,
          parent_client_id: reseller.customer_id,
          reseller_id: reseller.id,
        },
      });
      const service = await transaction.customerService.create({
        data: {
          customer_id: customer.id,
          reseller_id: reseller.id,
          service_type: parsed.data.serviceType,
          status: ServiceLifecycleStatus.PENDING_ACTIVATION,
        },
      });
      await transaction.auditLog.create({
        data: {
          actor_name: request.customerAuth?.customerName,
          action: AuditAction.CREATE,
          module: "resellers",
          entity_type: "RESELLER_SUBCLIENT_CREATED",
          entity_id: customer.id,
          new_value: { resellerId: reseller.id, serviceId: service.id },
        },
      });
      return { customer, service };
    });
    response.status(201).json({ data });
  }),
);

resellerPortalRouter.get(
  "/wallet",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const transactions = await prisma.resellerWalletTransaction.findMany({
      where: { reseller_id: reseller.id },
      orderBy: { created_at: "desc" },
      take: 200,
    });
    response.json({ data: { wallet: reseller.wallet, transactions } });
  }),
);

resellerPortalRouter.post(
  "/transfers",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const parsed = transferInput.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "invalid_wallet_transfer", issues: parsed.error.issues });
      return;
    }
    const result = await transferWalletBalance({
      fromResellerId: reseller.id,
      toResellerId: parsed.data.toResellerId,
      amount: parsed.data.amount,
      idempotencyKey: parsed.data.idempotencyKey,
      createdByName: request.customerAuth?.customerName,
    });
    response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
  }),
);

resellerPortalRouter.post(
  "/sub-clients/:customerId/services/:serviceId/activate",
  route(async (request, response) => {
    const reseller = await resellerForPortalCustomer(request);
    const params = z
      .object({ customerId: idString, serviceId: idString })
      .safeParse(request.params);
    const parsed = serviceInput.safeParse(request.body);
    if (!params.success || !parsed.success) {
      response.status(400).json({ error: "invalid_sub_client_activation" });
      return;
    }
    const customer = await prisma.customer.findFirst({
      where: {
        id: params.data.customerId,
        reseller_id: { in: await getResellerDescendantIds(reseller.id) },
        deletedAt: null,
      },
      select: { id: true, reseller_id: true },
    });
    if (!customer?.reseller_id) {
      throw new ResellerRequestError(404, "sub_client_not_found", "Sub-client was not found.");
    }
    const result = await activateOrRenewSubClientService({
      resellerId: customer.reseller_id,
      customerId: customer.id,
      serviceId: params.data.serviceId,
      ...parsed.data,
      createdByName: request.customerAuth?.customerName,
    });
    response.status(result.alreadyProcessed ? 200 : 201).json({ data: result });
  }),
);
