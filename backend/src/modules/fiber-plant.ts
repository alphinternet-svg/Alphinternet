import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { prisma } from "../database/prisma.js";
import { asyncHandler } from "../http/async-handler.js";

const coordinateSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);
const routeFieldsSchema = z.object({
  code: z.string().trim().min(2).max(64),
  name: z.string().trim().min(2).max(160),
  sourcePopId: z.string().trim().min(1).optional().nullable(),
  destinationPopId: z.string().trim().min(1).optional().nullable(),
  geometry: z.object({
    type: z.literal("LineString"),
    coordinates: z.array(coordinateSchema).min(2).max(5000),
  }).strict(),
  lengthKm: z.number().finite().positive().max(100_000).optional().nullable(),
  fiberCount: z.number().int().min(1).max(1728).default(1),
  status: z.enum(["PLANNED", "ACTIVE", "DAMAGED", "RETIRED"]).default("PLANNED"),
  notes: z.string().trim().max(5000).optional().nullable(),
}).strict();

const routeInputSchema = routeFieldsSchema.refine((value) => !value.sourcePopId || value.sourcePopId !== value.destinationPopId, {
  message: "Source and destination POPs must be different.",
  path: ["destinationPopId"],
});

const routeUpdateSchema = routeFieldsSchema.partial().strict();
const router = Router();

async function resolvePopId(value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  const pop = await prisma.pop.findFirst({
    where: { OR: [{ id: value }, { business_id: value }] },
    select: { id: true },
  });
  return pop?.id ?? null;
}

router.get("/routes", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT r."id", r."business_id" AS "businessId", r."code", r."name",
      r."source_pop_id" AS "sourcePopId", source."name" AS "sourcePopName",
      r."destination_pop_id" AS "destinationPopId", destination."name" AS "destinationPopName",
      r."geometry", r."length_km" AS "lengthKm", r."fiber_count" AS "fiberCount",
      r."status", r."notes", r."created_at" AS "createdAt", r."updated_at" AS "updatedAt"
    FROM "FiberRoute" r
    LEFT JOIN "Pop" source ON source."id" = r."source_pop_id"
    LEFT JOIN "Pop" destination ON destination."id" = r."destination_pop_id"
    ORDER BY r."updated_at" DESC, r."name" ASC
  `;
  response.json({ data, total: data.length });
}));

router.get("/pops", asyncHandler(async (_request: Request, response: Response) => {
  const data = await prisma.pop.findMany({
    where: { status: { not: "RETIRED" } },
    orderBy: { name: "asc" },
    select: { id: true, business_id: true, name: true, area: true },
  });
  response.json({ data, total: data.length });
}));

router.post("/routes", asyncHandler(async (request: Request, response: Response) => {
  const parsed = routeInputSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "invalid_fiber_route", issues: parsed.error.issues });
    return;
  }
  const sourcePopId = await resolvePopId(parsed.data.sourcePopId);
  const destinationPopId = await resolvePopId(parsed.data.destinationPopId);
  if (parsed.data.sourcePopId && !sourcePopId || parsed.data.destinationPopId && !destinationPopId) {
    response.status(400).json({ error: "invalid_pop", message: "Select existing POP records for route endpoints." });
    return;
  }
  const now = new Date();
  const id = randomUUID();
  const businessId = `FBR-${randomUUID().slice(0, 8).toUpperCase()}`;
  const auth = request.auth;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO "FiberRoute" (
      "id", "business_id", "code", "name", "source_pop_id", "destination_pop_id",
      "geometry", "length_km", "fiber_count", "status", "notes", "created_by_id", "updated_by_id",
      "created_at", "updated_at"
    ) VALUES (
      ${id}, ${businessId}, ${parsed.data.code}, ${parsed.data.name}, ${sourcePopId}, ${destinationPopId},
      ${JSON.stringify(parsed.data.geometry)}::jsonb, ${parsed.data.lengthKm ?? null}, ${parsed.data.fiberCount},
      ${parsed.data.status}, ${parsed.data.notes ?? null}, ${auth?.employeeId ?? null}, ${auth?.employeeId ?? null},
      ${now}, ${now}
    ) RETURNING "id"
  `;
  response.status(201).json({ data: { id: rows[0]?.id, businessId }, message: "Fiber route created." });
}));

router.patch("/routes/:id", asyncHandler(async (request: Request, response: Response) => {
  const id = typeof request.params.id === "string" ? request.params.id : "";
  const parsed = routeUpdateSchema.safeParse(request.body);
  if (!id || !parsed.success || Object.keys(parsed.data).length === 0) {
    response.status(400).json({ error: "invalid_fiber_route_update", issues: parsed.success ? undefined : parsed.error.issues });
    return;
  }
  const current = await prisma.$queryRaw<Array<{ id: string; source_pop_id: string | null; destination_pop_id: string | null }>>`
    SELECT "id", "source_pop_id", "destination_pop_id" FROM "FiberRoute"
    WHERE "id" = ${id} OR "business_id" = ${id} LIMIT 1
  `;
  const route = current[0];
  if (!route) {
    response.status(404).json({ error: "fiber_route_not_found" });
    return;
  }
  const sourcePopId = parsed.data.sourcePopId === undefined ? route.source_pop_id : await resolvePopId(parsed.data.sourcePopId);
  const destinationPopId = parsed.data.destinationPopId === undefined ? route.destination_pop_id : await resolvePopId(parsed.data.destinationPopId);
  if ((parsed.data.sourcePopId && !sourcePopId) || (parsed.data.destinationPopId && !destinationPopId) || (sourcePopId && sourcePopId === destinationPopId)) {
    response.status(400).json({ error: "invalid_pop", message: "Choose different existing POPs for route endpoints." });
    return;
  }
  const now = new Date();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "FiberRoute" SET
      "code" = COALESCE(${parsed.data.code ?? null}, "code"),
      "name" = COALESCE(${parsed.data.name ?? null}, "name"),
      "source_pop_id" = ${sourcePopId},
      "destination_pop_id" = ${destinationPopId},
      "geometry" = COALESCE(${parsed.data.geometry ? JSON.stringify(parsed.data.geometry) : null}::jsonb, "geometry"),
      "length_km" = CASE WHEN ${parsed.data.lengthKm === undefined} THEN "length_km" ELSE ${parsed.data.lengthKm ?? null} END,
      "fiber_count" = COALESCE(${parsed.data.fiberCount ?? null}, "fiber_count"),
      "status" = COALESCE(${parsed.data.status ?? null}, "status"),
      "notes" = CASE WHEN ${parsed.data.notes === undefined} THEN "notes" ELSE ${parsed.data.notes ?? null} END,
      "updated_by_id" = ${request.auth?.employeeId ?? null}, "updated_at" = ${now}
    WHERE "id" = ${route.id} RETURNING "id"
  `;
  response.json({ data: rows[0], message: "Fiber route updated." });
}));

export const fiberPlantRouter = router;
