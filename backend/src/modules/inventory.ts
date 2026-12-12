import type { Request, Response, Router } from "express";

import { env } from "../config/env.js";
import { InventoryService, type InventoryActor } from "./inventory.service.js";
import { createPrismaInventoryRepository } from "./inventory.prisma-repository.js";
import { createMockInventoryRepository } from "./inventory.mock-repository.js";
import {
  InventoryRepositoryError,
  InventoryServiceError,
  type InventoryDataSource,
} from "./inventory.types.js";

function errorStatus(error: unknown): number {
  if (error instanceof InventoryServiceError || error instanceof InventoryRepositoryError) {
    return error.statusCode;
  }
  return 500;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function errorCode(error: unknown): string {
  if (error instanceof InventoryServiceError || error instanceof InventoryRepositoryError) {
    return error.code;
  }
  return "inventory_error";
}

function actorOf(req: Request): InventoryActor | undefined {
  const auth = req.auth as { employeeId: string; fullName: string } | undefined;
  if (!auth?.employeeId) return undefined;
  return { actorType: "EMPLOYEE", employeeId: auth.employeeId, fullName: auth.fullName };
}

function intParam(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function boolParam(value: unknown): boolean {
  return value === "true" || value === "1";
}

export function getInventoryRepository() {
  const dataSource: InventoryDataSource = env.INVENTORY_DATA_SOURCE;
  if (dataSource === "mock") {
    return createMockInventoryRepository();
  }
  if (dataSource === "database") {
    return createPrismaInventoryRepository();
  }
  throw new Error(`Invalid INVENTORY_DATA_SOURCE: ${dataSource}`);
}

export function getInventoryService(): InventoryService {
  return new InventoryService(getInventoryRepository());
}

export async function createInventoryRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const inventoryService = getInventoryService();

  const handle =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response): void => {
      fn(req, res).catch((error: unknown) => {
        res.status(errorStatus(error)).json({
          error: errorCode(error),
          message: errorMessage(error),
        });
      });
    };

  // --- Summary & low stock ---
  router.get(
    "/summary",
    handle(async (_req, res) => {
      res.json(await inventoryService.summary());
    }),
  );

  router.get(
    "/low-stock",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 100);
      res.json(await inventoryService.listStock({ lowStockOnly: true, page, limit }));
    }),
  );

  // --- Materials ---
  router.get(
    "/materials",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 20);
      res.json(
        await inventoryService.listMaterials({
          search: req.query.search as string | undefined,
          category: req.query.category as string | undefined,
          status: req.query.status as string | undefined,
          page,
          limit,
        }),
      );
    }),
  );

  router.get(
    "/materials/:id",
    handle(async (req, res) => {
      res.json(await inventoryService.getMaterial(String(req.params.id)));
    }),
  );

  router.post(
    "/materials",
    handle(async (req, res) => {
      const material = await inventoryService.createMaterial(req.body, actorOf(req));
      res.status(201).json(material);
    }),
  );

  router.put(
    "/materials/:id",
    handle(async (req, res) => {
      res.json(
        await inventoryService.updateMaterial(String(req.params.id), req.body, actorOf(req)),
      );
    }),
  );

  router.get(
    "/categories",
    handle(async (_req, res) => {
      res.json({ data: await inventoryService.listCategories() });
    }),
  );

  // --- Locations ---
  router.get(
    "/locations",
    handle(async (_req, res) => {
      res.json({ data: await inventoryService.listLocations() });
    }),
  );

  router.post(
    "/locations",
    handle(async (req, res) => {
      res.status(201).json(await inventoryService.createLocation(req.body, actorOf(req)));
    }),
  );

  // --- Stock balances & movements ---
  router.get(
    "/stock",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 50);
      res.json(
        await inventoryService.listStock({
          location: req.query.location as string | undefined,
          item: req.query.item as string | undefined,
          lowStockOnly: boolParam(req.query.lowStockOnly),
          page,
          limit,
        }),
      );
    }),
  );

  router.get(
    "/movements",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 50);
      res.json(
        await inventoryService.listMovements({
          item: req.query.item as string | undefined,
          location: req.query.location as string | undefined,
          type: req.query.type as string | undefined,
          page,
          limit,
        }),
      );
    }),
  );

  router.get(
    "/transfers",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 50);
      res.json(await inventoryService.listTransfers(page, limit));
    }),
  );

  router.post(
    "/stock/receive",
    handle(async (req, res) => {
      res.status(201).json(await inventoryService.receiveStock(req.body, actorOf(req)));
    }),
  );

  router.post(
    "/stock/adjust",
    handle(async (req, res) => {
      res.json(await inventoryService.adjustStock(req.body, actorOf(req)));
    }),
  );

  router.post(
    "/stock/transfer",
    handle(async (req, res) => {
      res.status(201).json(await inventoryService.transferStock(req.body, actorOf(req)));
    }),
  );

  // --- Material requests ---
  router.get(
    "/requests",
    handle(async (req, res) => {
      const page = intParam(req.query.page, 1);
      const limit = intParam(req.query.limit, 20);
      res.json(
        await inventoryService.listRequests({
          status: req.query.status as string | undefined,
          ticket: req.query.ticket as string | undefined,
          location: req.query.location as string | undefined,
          page,
          limit,
        }),
      );
    }),
  );

  router.get(
    "/requests/:id",
    handle(async (req, res) => {
      res.json(await inventoryService.getRequest(String(req.params.id)));
    }),
  );

  router.post(
    "/requests",
    handle(async (req, res) => {
      res.status(201).json(
        await inventoryService.createRequest(
          req.body,
          actorOf(req),
          req.auth?.permissions.includes("field_jobs.manage_all") ?? false,
        ),
      );
    }),
  );

  router.post(
    "/requests/:id/approve",
    handle(async (req, res) => {
      res.json(await inventoryService.approveRequest(String(req.params.id), actorOf(req)));
    }),
  );

  router.post(
    "/requests/:id/reject",
    handle(async (req, res) => {
      res.json(
        await inventoryService.rejectRequest(
          String(req.params.id),
          req.body?.reason as string | undefined,
          actorOf(req),
        ),
      );
    }),
  );

  router.post(
    "/requests/:id/cancel",
    handle(async (req, res) => {
      res.json(
        await inventoryService.cancelRequest(
          String(req.params.id),
          req.body?.reason as string | undefined,
          actorOf(req),
        ),
      );
    }),
  );

  router.post(
    "/requests/:id/reserve",
    handle(async (req, res) => {
      res
        .status(201)
        .json(await inventoryService.reserveRequest(String(req.params.id), actorOf(req)));
    }),
  );

  router.post(
    "/requests/:id/issue",
    handle(async (req, res) => {
      res.json(
        await inventoryService.issueRequest(String(req.params.id), req.body ?? {}, actorOf(req)),
      );
    }),
  );

  router.post(
    "/requests/:id/consume",
    handle(async (req, res) => {
      res.json(await inventoryService.consumeRequest(String(req.params.id), actorOf(req)));
    }),
  );

  router.post(
    "/requests/:id/return",
    handle(async (req, res) => {
      res.json(
        await inventoryService.returnRequest(
          String(req.params.id),
          req.body?.notes as string | undefined,
          actorOf(req),
        ),
      );
    }),
  );

  // --- Reservations ---
  router.post(
    "/reservations/:id/release",
    handle(async (req, res) => {
      res.json(await inventoryService.releaseReservation(String(req.params.id), actorOf(req)));
    }),
  );

  return router;
}

export const inventoryRouter = await createInventoryRouter();
