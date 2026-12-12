import { TechnicianMaterialTransactionType } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { authenticatedEmployee } from "../security/authorization.js";
import { prisma } from "../database/prisma.js";
import {
  consumeTechnicianMaterial,
  issueTechnicianMaterial,
  recordNoMaterialsUsed,
  returnOrDamageTechnicianMaterial,
  TechnicianAssetsError,
  technicianMaterialSummary,
} from "./technician-assets.service.js";

export const technicianAssetsRouter = Router();

function route(handler: (request: Request, response: Response) => Promise<void>) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      await handler(request, response);
    } catch (error) {
      next(error);
    }
  };
}

function id(request: Request): string {
  const parsed = z.object({ id: z.string().trim().min(1).max(100) }).safeParse(request.params);
  if (!parsed.success) throw new TechnicianAssetsError("A valid technician ID is required.", 400, "invalid_technician_id");
  return parsed.data.id;
}

async function authorizeTechnician(request: Request, technicianId: string): Promise<{
  employeeId: string | null;
  actorId: string;
  isOwner: boolean;
}> {
  const actor = authenticatedEmployee(request);
  const technician = await prisma.technician.findUnique({
    where: { id: technicianId },
    select: { id: true, employee_id: true },
  });
  if (!technician) {
    throw new TechnicianAssetsError("Technician was not found.", 404, "technician_not_found");
  }
  const isOwner = technician.employee_id === actor.employeeId;
  const canManage =
    actor.permissions.includes("technicians.materials.manage") ||
    actor.permissions.includes("technicians.materials.audit");
  if (!isOwner && !canManage) {
    throw new TechnicianAssetsError("You may only access your own technician materials.", 403, "technician_out_of_scope");
  }
  return { employeeId: technician.employee_id, actorId: actor.employeeId, isOwner };
}

function requirePermission(request: Request, permission: string): void {
  if (!authenticatedEmployee(request).permissions.includes(permission)) {
    throw new TechnicianAssetsError("You are not authorized to perform this action.", 403, "forbidden");
  }
}

const issueSchema = z
  .object({
    inventoryItemId: z.string().trim().min(1).max(100),
    stockLocationId: z.string().trim().min(1).max(100),
    quantity: z.number().int().positive().max(100_000),
    serialNumber: z.string().trim().min(1).max(200).optional(),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

const usageSchema = z
  .object({
    ticketId: z.string().trim().min(1).max(100),
    idempotencyKey: z.string().trim().min(8).max(200),
    noMaterialsUsed: z.boolean().optional(),
    inventoryItemId: z.string().trim().min(1).max(100).optional(),
    quantity: z.union([z.number().positive(), z.string().regex(/^\d+(\.\d{1,3})?$/)]).optional(),
    serialNumber: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.noMaterialsUsed === true
        ? value.inventoryItemId === undefined && value.quantity === undefined
        : value.inventoryItemId !== undefined && value.quantity !== undefined,
    "Provide either noMaterialsUsed or one item and quantity.",
  );

const custodySchema = z
  .object({
    action: z.enum(["RETURN", "DAMAGE"]),
    inventoryItemId: z.string().trim().min(1).max(100),
    quantity: z.number().int().positive().max(100_000),
    serialNumber: z.string().trim().min(1).max(200).optional(),
    stockLocationId: z.string().trim().min(1).max(100).optional(),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict()
  .refine((value) => value.action !== "RETURN" || value.stockLocationId !== undefined, {
    message: "A return stock location is required.",
  });

technicianAssetsRouter.get(
  "/:id/materials",
  route(async (request, response) => {
    const technicianId = id(request);
    await authorizeTechnician(request, technicianId);
    const [balance, recent] = await Promise.all([
      technicianMaterialSummary(technicianId),
      prisma.technicianMaterialLedger.findMany({
        where: { technician_id: technicianId },
        orderBy: { created_at: "desc" },
        take: 100,
      }),
    ]);
    response.json({ data: { balance, recent } });
  }),
);

technicianAssetsRouter.get(
  "/:id/materials/ledger",
  route(async (request, response) => {
    const technicianId = id(request);
    const access = await authorizeTechnician(request, technicianId);
    if (!access.isOwner) requirePermission(request, "technicians.materials.audit");
    const parsed = z
      .object({ ticketId: z.string().trim().min(1).max(100).optional() })
      .safeParse(request.query);
    if (!parsed.success) {
      throw new TechnicianAssetsError("Invalid material ledger query.", 400, "invalid_ledger_query");
    }
    const data = await prisma.technicianMaterialLedger.findMany({
      where: { technician_id: technicianId, ticket_id: parsed.data.ticketId },
      include: {
        ticket: { select: { id: true, business_id: true, status: true } },
        inventory_item: { select: { id: true, name: true, sku: true } },
        recorded_by: { select: { id: true, full_name: true } },
      },
      orderBy: { created_at: "desc" },
      take: 500,
    });
    response.json({ data });
  }),
);

technicianAssetsRouter.post(
  "/:id/materials/issue",
  route(async (request, response) => {
    const parsed = issueSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new TechnicianAssetsError("Invalid material issue request.", 400, "invalid_material_issue");
    }
    const technicianId = id(request);
    await authorizeTechnician(request, technicianId);
    requirePermission(request, "technicians.materials.issue");
    const data = await issueTechnicianMaterial({
      ...parsed.data,
      technicianId,
      recordedById: authenticatedEmployee(request).employeeId,
    });
    response.status(201).json({ data });
  }),
);

technicianAssetsRouter.post(
  "/:id/materials/consumption",
  route(async (request, response) => {
    const parsed = usageSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new TechnicianAssetsError("Invalid ticket material record.", 400, "invalid_material_usage");
    }
    const technicianId = id(request);
    const access = await authorizeTechnician(request, technicianId);
    if (!access.employeeId) {
      throw new TechnicianAssetsError("This technician has no linked employee account.", 409, "technician_employee_missing");
    }
    if (parsed.data.noMaterialsUsed) {
      const result = await recordNoMaterialsUsed({
        technicianId,
        employeeId: access.employeeId,
        ticketId: parsed.data.ticketId,
        recordedById: access.actorId,
        idempotencyKey: parsed.data.idempotencyKey,
      });
      response.status(result.alreadyRecorded ? 200 : 201).json({ data: result });
      return;
    }
    if (parsed.data.inventoryItemId === undefined || parsed.data.quantity === undefined) {
      throw new TechnicianAssetsError(
        "An inventory item and positive quantity are required.",
        400,
        "invalid_material_usage",
      );
    }
    const data = await consumeTechnicianMaterial({
      technicianId,
      employeeId: access.employeeId,
      ticketId: parsed.data.ticketId,
      inventoryItemId: parsed.data.inventoryItemId,
      quantity: parsed.data.quantity,
      serialNumber: parsed.data.serialNumber,
      recordedById: access.actorId,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    response.status(201).json({ data });
  }),
);

technicianAssetsRouter.post(
  "/:id/materials/custody",
  route(async (request, response) => {
    const parsed = custodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new TechnicianAssetsError("Invalid material custody request.", 400, "invalid_material_custody");
    }
    const technicianId = id(request);
    await authorizeTechnician(request, technicianId);
    requirePermission(request, "technicians.materials.issue");
    const data = await returnOrDamageTechnicianMaterial({
      technicianId,
      inventoryItemId: parsed.data.inventoryItemId,
      quantity: parsed.data.quantity,
      serialNumber: parsed.data.serialNumber,
      stockLocationId: parsed.data.stockLocationId,
      transactionType:
        parsed.data.action === "RETURN"
          ? TechnicianMaterialTransactionType.RETURNED_TO_STORE
          : TechnicianMaterialTransactionType.DAMAGED,
      recordedById: authenticatedEmployee(request).employeeId,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    response.status(201).json({ data });
  }),
);

technicianAssetsRouter.use(
  (error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof TechnicianAssetsError) {
      response.status(error.statusCode).json({ error: error.code, message: error.message });
      return;
    }
    console.error("Technician material request failed", error);
    response.status(500).json({ error: "technician_material_error", message: "Unable to process technician materials." });
  },
);
