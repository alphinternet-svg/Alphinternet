import type { Request, Response, Router } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { RadiusService, RadiusServiceError } from "./radius.service.js";
import { createPrismaRadiusRepository } from "./radius.prisma-repository.js";
import { createMockRadiusRepository } from "./radius.mock-repository.js";
import type { RadiusDataSource } from "./radius.types.js";

function errorStatus(error: unknown): number {
  if (error instanceof z.ZodError) return 400;
  return error instanceof RadiusServiceError ? error.statusCode : 500;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

const accountingBatchSchema = z
  .object({
    records: z
      .array(
        z
          .object({
            businessId: z.string().trim().min(1).max(100).optional(),
            acctUniqueId: z.string().trim().min(1).max(255).optional(),
            sessionId: z.string().trim().min(1).max(255).optional(),
            radiusUserId: z.string().trim().min(1).max(100).optional(),
            radiusUserBusinessId: z.string().trim().min(1).max(100).optional(),
            nasDeviceId: z.string().trim().min(1).max(100).optional(),
            nasDeviceBusinessId: z.string().trim().min(1).max(100).optional(),
            recordType: z.enum(["START", "INTERIM_UPDATE", "STOP"]),
            startTime: z.string().datetime({ offset: true }).optional(),
            stopTime: z.string().datetime({ offset: true }).optional(),
            durationSeconds: z.number().int().nonnegative().optional(),
            bytesIn: z.number().finite().nonnegative().optional(),
            bytesOut: z.number().finite().nonnegative().optional(),
            framedIp: z.string().trim().min(1).max(100).optional(),
            terminateCause: z.string().trim().min(1).max(255).optional(),
            metadata: z.record(z.string(), z.unknown()).optional(),
          })
          .strict()
          .refine((record) => record.radiusUserId || record.radiusUserBusinessId, {
            message: "radiusUserId or radiusUserBusinessId is required.",
          }),
      )
      .min(1)
      .max(env.RADIUS_ACCOUNTING_BATCH_MAX),
  })
  .strict();

export function getRadiusRepository() {
  const dataSource: RadiusDataSource = env.RADIUS_DATA_SOURCE;
  if (dataSource === "mock") {
    return createMockRadiusRepository();
  }
  if (dataSource === "database") {
    return createPrismaRadiusRepository();
  }
  throw new Error(`Invalid RADIUS_DATA_SOURCE: ${dataSource}`);
}

export function getRadiusService() {
  const repository = getRadiusRepository();
  return new RadiusService(repository);
}

export async function createRadiusRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const radiusService = getRadiusService();

  router.get("/nas-command-logs", async (req: Request, res: Response) => {
    const parsed = z
      .object({
        status: z.enum(["PENDING", "ACKNOWLEDGED", "SIMULATED", "DEAD_LETTER"]).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(25),
      })
      .safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_nas_command_query", issues: parsed.error.issues });
      return;
    }
    try {
      const where = parsed.data.status ? { status: parsed.data.status } : {};
      const [data, total] = await Promise.all([
        prisma.nasCommandLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: parsed.data.limit,
        }),
        prisma.nasCommandLog.count({ where }),
      ]);
      res.json({ data, pagination: { limit: parsed.data.limit, total } });
    } catch (error) {
      const message = errorMessage(error);
      res.status(errorStatus(error)).json({ error: "nas_command_logs_failed", message });
    }
  });

  router.get("/profiles", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "name";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listProfiles({
        status: req.query.status as string,
        search: req.query.search as string,
        page,
        limit,
        sortBy: sortBy as "name" | "createdAt" | "status",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "profiles_list_failed", message });
    }
  });

  router.get("/profiles/:id", async (req: Request, res: Response) => {
    try {
      const profile = await radiusService.getProfile(String(req.params.id));
      res.json(profile);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "profile_fetch_failed", message });
    }
  });

  router.post("/profiles", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const profile = await radiusService.createProfile(req.body, actor);
      res.status(201).json(profile);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "profile_create_failed", message });
    }
  });

  router.put("/profiles/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const profile = await radiusService.updateProfile(String(req.params.id), req.body, actor);
      res.json(profile);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "profile_update_failed", message });
    }
  });

  router.delete("/profiles/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      await radiusService.deleteProfile(String(req.params.id), actor);
      res.status(204).send();
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "profile_delete_failed", message });
    }
  });

  router.get("/users", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "username";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listUsers({
        customer: req.query.customer as string,
        status: req.query.status as string,
        search: req.query.search as string,
        page,
        limit,
        sortBy: sortBy as "username" | "createdAt" | "lastAuthAt" | "status",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "users_list_failed", message });
    }
  });

  router.get("/users/:id", async (req: Request, res: Response) => {
    try {
      const user = await radiusService.getUser(String(req.params.id));
      res.json(user);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "user_fetch_failed", message });
    }
  });

  router.get("/users/username/:username", async (req: Request, res: Response) => {
    try {
      const user = await radiusService.getUserByUsername(String(req.params.username));
      if (!user) {
        res.status(404).json({ error: "user_not_found", message: "User not found" });
        return;
      }
      res.json(user);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "user_fetch_failed", message });
    }
  });

  router.post("/users", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const user = await radiusService.createUser(req.body, actor);
      res.status(201).json(user);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "user_create_failed", message });
    }
  });

  router.put("/users/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const user = await radiusService.updateUser(String(req.params.id), req.body, actor);
      res.json(user);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "user_update_failed", message });
    }
  });

  router.delete("/users/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      await radiusService.deleteUser(String(req.params.id), actor);
      res.status(204).send();
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "user_delete_failed", message });
    }
  });

  router.get("/nas-devices", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "name";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listNasDevices({
        status: req.query.status as string,
        vendor: req.query.vendor as string,
        search: req.query.search as string,
        page,
        limit,
        sortBy: sortBy as "name" | "identifier" | "createdAt" | "status",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "nas_devices_list_failed", message });
    }
  });

  router.get("/nas-devices/:id", async (req: Request, res: Response) => {
    try {
      const device = await radiusService.getNasDevice(String(req.params.id));
      res.json(device);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "nas_device_fetch_failed", message });
    }
  });

  router.post("/nas-devices", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const device = await radiusService.createNasDevice(req.body, actor);
      res.status(201).json(device);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "nas_device_create_failed", message });
    }
  });

  router.put("/nas-devices/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const device = await radiusService.updateNasDevice(String(req.params.id), req.body, actor);
      res.json(device);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "nas_device_update_failed", message });
    }
  });

  router.delete("/nas-devices/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      await radiusService.deleteNasDevice(String(req.params.id), actor);
      res.status(204).send();
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "nas_device_delete_failed", message });
    }
  });

  router.get("/entitlements", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "createdAt";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listEntitlements({
        customer: req.query.customer as string,
        subscription: req.query.subscription as string,
        radiusUser: req.query.radiusUser as string,
        state: req.query.state as string,
        page,
        limit,
        sortBy: sortBy as "createdAt" | "effectiveFrom" | "state",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "entitlements_list_failed", message });
    }
  });

  router.get("/entitlements/:id", async (req: Request, res: Response) => {
    try {
      const entitlement = await radiusService.getEntitlement(String(req.params.id));
      res.json(entitlement);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "entitlement_fetch_failed", message });
    }
  });

  router.post("/entitlements", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const entitlement = await radiusService.createEntitlement(req.body, actor);
      res.status(201).json(entitlement);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "entitlement_create_failed", message });
    }
  });

  router.put("/entitlements/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const entitlement = await radiusService.updateEntitlement(
        String(req.params.id),
        req.body,
        actor,
      );
      res.json(entitlement);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "entitlement_update_failed", message });
    }
  });

  router.delete("/entitlements/:id", async (req: Request, res: Response) => {
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      await radiusService.deleteEntitlement(String(req.params.id), actor);
      res.status(204).send();
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "entitlement_delete_failed", message });
    }
  });

  router.get("/sessions", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "startedAt";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listSessions({
        radiusUser: req.query.radiusUser as string,
        nasDevice: req.query.nasDevice as string,
        state: req.query.state as string,
        page,
        limit,
        sortBy: sortBy as "startedAt" | "duration" | "createdAt",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "sessions_list_failed", message });
    }
  });

  router.get("/sessions/:id", async (req: Request, res: Response) => {
    try {
      const session = await radiusService.getSession(String(req.params.id));
      res.json(session);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "session_fetch_failed", message });
    }
  });

  router.post("/sessions", async (req: Request, res: Response) => {
    try {
      const { sessionId, radiusUserId, nasDeviceId, framedIp } = req.body;
      const session = await radiusService.createSession(
        sessionId,
        radiusUserId,
        nasDeviceId,
        framedIp,
      );
      res.status(201).json(session);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "session_create_failed", message });
    }
  });

  router.put("/sessions/:id", async (req: Request, res: Response) => {
    try {
      const session = await radiusService.updateSession(String(req.params.id), req.body);
      res.json(session);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "session_update_failed", message });
    }
  });

  router.get("/accounting", async (req: Request, res: Response) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;
      const sortBy = (req.query.sortBy as string) || "startTime";
      const sortOrder = (req.query.sortOrder as "asc" | "desc") || "asc";

      const result = await radiusService.listAccountingRecords({
        radiusUser: req.query.radiusUser as string,
        nasDevice: req.query.nasDevice as string,
        recordType: req.query.recordType as string,
        page,
        limit,
        sortBy: sortBy as "startTime" | "duration" | "bytesIn" | "bytesOut" | "createdAt",
        sortOrder,
      });
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "accounting_records_list_failed", message });
    }
  });

  router.get("/accounting/:id", async (req: Request, res: Response) => {
    try {
      const record = await radiusService.getAccountingRecord(String(req.params.id));
      res.json(record);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "accounting_record_fetch_failed", message });
    }
  });

  router.post("/accounting", async (req: Request, res: Response) => {
    try {
      const record = await radiusService.createAccountingRecord(req.body);
      res.status(201).json(record);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "accounting_record_create_failed", message });
    }
  });

  router.post("/accounting/batch", async (req: Request, res: Response) => {
    const parsed = accountingBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_accounting_batch", issues: parsed.error.issues });
      return;
    }
    try {
      const result = await radiusService.createAccountingBatch(parsed.data.records);
      res.json({ data: result });
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "accounting_batch_create_failed", message });
    }
  });

  router.put("/accounting/:id", async (req: Request, res: Response) => {
    try {
      const record = await radiusService.updateAccountingRecord(String(req.params.id), req.body);
      res.json(record);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "accounting_record_update_failed", message });
    }
  });

  router.post("/authenticate", async (req: Request, res: Response) => {
    try {
      const result = await radiusService.authenticate(req.body);
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "authentication_failed", message });
    }
  });

  router.post("/authorize", async (req: Request, res: Response) => {
    try {
      const result = await radiusService.authorize(req.body);
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "authorization_failed", message });
    }
  });

  router.get("/integration/health", async (_req: Request, res: Response) => {
    try {
      const health = await radiusService.integrationHealth();
      res.json(health);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "integration_health_failed", message });
    }
  });

  router.post("/coa", async (req: Request, res: Response) => {
    try {
      const parsed = z
        .object({
          nasDeviceId: z.string().trim().min(1).max(100).optional(),
          nasIpAddress: z.string().trim().min(1).max(255).optional(),
          sessionId: z.string().trim().min(1).max(255).optional(),
          username: z.string().trim().min(1).max(255).optional(),
          framedIp: z.string().trim().min(1).max(100).optional(),
          rateLimit: z.string().trim().min(1).max(255).optional(),
        })
        .strict()
        .refine((value) => Boolean(value.nasDeviceId) !== Boolean(value.nasIpAddress));
      const input = parsed.parse(req.body);
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const result = await radiusService.sendCoa(input, actor);
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "coa_dispatch_failed", message });
    }
  });

  router.post("/disconnect", async (req: Request, res: Response) => {
    try {
      const parsed = z
        .object({
          nasDeviceId: z.string().trim().min(1).max(100).optional(),
          nasIpAddress: z.string().trim().min(1).max(255).optional(),
          sessionId: z.string().trim().min(1).max(255).optional(),
          username: z.string().trim().min(1).max(255).optional(),
          framedIp: z.string().trim().min(1).max(100).optional(),
        })
        .strict()
        .refine((value) => Boolean(value.nasDeviceId) !== Boolean(value.nasIpAddress));
      const input = parsed.parse(req.body);
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const result = await radiusService.sendDisconnect(input, actor);
      res.json(result);
    } catch (error) {
      const statusCode = errorStatus(error);
      const message = errorMessage(error);
      res.status(statusCode).json({ error: "disconnect_dispatch_failed", message });
    }
  });

  return router;
}

export const radiusRouter = await createRadiusRouter();
