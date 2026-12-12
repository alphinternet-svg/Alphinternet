import type { Request, Response, Router } from "express";

import { ProvisioningService, ProvisioningServiceError } from "./provisioning.service.js";

function errorStatus(error: unknown): number {
  return error instanceof ProvisioningServiceError ? error.statusCode : 500;
}

function errorCode(error: unknown): string {
  return error instanceof ProvisioningServiceError ? error.code : "provisioning_error";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown provisioning error";
}

export async function createProvisioningRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const service = new ProvisioningService();

  router.post("/activate", async (request: Request, response: Response) => {
    try {
      const result = await service.activateService({
        customerServiceId: String(request.body?.customerServiceId),
        subscriptionId: request.body?.subscriptionId,
        radiusProfileId: request.body?.radiusProfileId,
        username: request.body?.username,
        pppoeUsername: request.body?.pppoeUsername,
        idempotencyKey: request.body?.idempotencyKey ?? (request.headers["x-idempotency-key"] as string),
        actor: request.auth,
      });
      response.status(200).json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/suspend", async (request: Request, response: Response) => {
    try {
      const result = await service.suspendService({
        customerId: String(request.body?.customerId),
        customerServiceId: request.body?.customerServiceId,
        reason: request.body?.reason,
        idempotencyKey: request.body?.idempotencyKey ?? (request.headers["x-idempotency-key"] as string),
        actor: request.auth,
      });
      response.status(200).json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/reactivate", async (request: Request, response: Response) => {
    try {
      const result = await service.reactivateService({
        customerId: String(request.body?.customerId),
        customerServiceId: request.body?.customerServiceId,
        reason: request.body?.reason,
        idempotencyKey: request.body?.idempotencyKey ?? (request.headers["x-idempotency-key"] as string),
        actor: request.auth,
      });
      response.status(200).json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/change-package", async (request: Request, response: Response) => {
    try {
      const result = await service.changePackage({
        customerServiceId: String(request.body?.customerServiceId),
        packageName: String(request.body?.packageName),
        speed: request.body?.speed,
        radiusProfileId: request.body?.radiusProfileId,
        idempotencyKey: request.body?.idempotencyKey ?? (request.headers["x-idempotency-key"] as string),
        actor: request.auth,
      });
      response.status(200).json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/inconsistencies", async (request: Request, response: Response) => {
    try {
      const issues = await service.detectInconsistencies(
        typeof request.query.customerId === "string" ? request.query.customerId : undefined,
      );
      response.status(200).json({ data: issues, total: issues.length });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/reconcile/:customerId", async (request: Request, response: Response) => {
    try {
      const result = await service.reconcileCustomer(String(request.params.customerId), request.auth);
      response.status(200).json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/tasks", async (request: Request, response: Response) => {
    try {
      const tasks = await service.listTasks({
        customerId: typeof request.query.customerId === "string" ? request.query.customerId : undefined,
        status: typeof request.query.status === "string" ? request.query.status : undefined,
        limit: request.query.limit ? Number(request.query.limit) : undefined,
      });
      response.status(200).json({ data: tasks });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/tasks/:id/retry", async (request: Request, response: Response) => {
    try {
      const actor = request.auth;
      const task = await service.retryTask(String(request.params.id), actor);
      response.status(200).json({ data: task });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  return router;
}

export const provisioningRouter = await createProvisioningRouter();
