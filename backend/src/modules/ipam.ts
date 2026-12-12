import type { Request, Response, Router } from "express";

import { IpamService, IpamServiceError } from "./ipam.service.js";

function errorStatus(error: unknown): number {
  return error instanceof IpamServiceError ? error.statusCode : 500;
}

function errorCode(error: unknown): string {
  return error instanceof IpamServiceError ? error.code : "ipam_operation_failed";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown IPAM error";
}

export async function createIpamRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const service = new IpamService();

  router.get("/pools", async (_request: Request, response: Response) => {
    try {
      const pools = await service.listPools();
      response.json({ data: pools });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/pools", async (request: Request, response: Response) => {
    try {
      const pool = await service.createPool({
        name: String(request.body?.name ?? ""),
        family: request.body?.family,
        cidr: String(request.body?.cidr ?? ""),
        description:
          typeof request.body?.description === "string" ? request.body.description : null,
        allocationStrategy: request.body?.allocationStrategy,
        status: typeof request.body?.status === "string" ? request.body.status : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.status(201).json({ data: pool });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/pools/:id", async (request: Request, response: Response) => {
    try {
      const pool = await service.getPool(String(request.params.id));
      response.json({ data: pool });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/pools/:id/utilization", async (request: Request, response: Response) => {
    try {
      const stats = await service.getPoolUtilization(String(request.params.id));
      response.json({ data: stats });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/pools/:id/addresses", async (request: Request, response: Response) => {
    try {
      const limit = Number(request.query.limit ?? 100);
      const offset = Number(request.query.offset ?? 0);
      const status = request.query.status as any;
      const result = await service.listAddresses(String(request.params.id), status, limit, offset);
      response.json(result);
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/pools/:id/allocate", async (request: Request, response: Response) => {
    try {
      const allocation = await service.allocateAddress({
        poolId: String(request.params.id),
        customerId: typeof request.body?.customerId === "string" ? request.body.customerId : null,
        customerServiceId:
          typeof request.body?.customerServiceId === "string"
            ? request.body.customerServiceId
            : null,
        address: typeof request.body?.address === "string" ? request.body.address : undefined,
        reason: typeof request.body?.reason === "string" ? request.body.reason : undefined,
        reservedUntil:
          typeof request.body?.reservedUntil === "string"
            ? new Date(request.body.reservedUntil)
            : null,
        status: request.body?.status,
        performedById: request.auth?.employeeId ?? null,
      });
      response.status(201).json({ data: allocation });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/pools/:id/reserve", async (request: Request, response: Response) => {
    try {
      const reservedUntil = request.body?.reservedUntil
        ? new Date(request.body.reservedUntil)
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      const reservation = await service.reserveAddress({
        poolId: String(request.params.id),
        address: typeof request.body?.address === "string" ? request.body.address : undefined,
        customerId: typeof request.body?.customerId === "string" ? request.body.customerId : null,
        customerServiceId:
          typeof request.body?.customerServiceId === "string"
            ? request.body.customerServiceId
            : null,
        reservedUntil,
        reason: typeof request.body?.reason === "string" ? request.body.reason : "Reserved via API",
        performedById: request.auth?.employeeId ?? null,
      });
      response.status(201).json({ data: reservation });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/addresses/:id/reassign", async (request: Request, response: Response) => {
    try {
      if (!request.body?.newCustomerId) {
        response.status(400).json({
          error: "missing_parameter",
          message: "newCustomerId is required for reassignment.",
        });
        return;
      }
      const reassigned = await service.reassignAddress({
        addressId: String(request.params.id),
        newCustomerId: String(request.body.newCustomerId),
        newCustomerServiceId:
          typeof request.body?.newCustomerServiceId === "string"
            ? request.body.newCustomerServiceId
            : null,
        reason: typeof request.body?.reason === "string" ? request.body.reason : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: reassigned });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/addresses/:id/release", async (request: Request, response: Response) => {
    try {
      const released = await service.releaseAddress({
        addressId: String(request.params.id),
        reason: typeof request.body?.reason === "string" ? request.body.reason : undefined,
        customerId: typeof request.body?.customerId === "string" ? request.body.customerId : null,
        customerServiceId:
          typeof request.body?.customerServiceId === "string"
            ? request.body.customerServiceId
            : null,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: released });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/assignments", async (request: Request, response: Response) => {
    try {
      const items = await service.getAssignments({
        poolId: typeof request.query.poolId === "string" ? request.query.poolId : undefined,
        customerId:
          typeof request.query.customerId === "string" ? request.query.customerId : undefined,
        ipAddressId:
          typeof request.query.ipAddressId === "string" ? request.query.ipAddressId : undefined,
        limit: request.query.limit ? Number(request.query.limit) : 200,
        offset: request.query.offset ? Number(request.query.offset) : 0,
      });
      response.json({ data: items });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/prefixes", async (request: Request, response: Response) => {
    try {
      const page = Number(request.query.page ?? 1);
      const limit = Number(request.query.limit ?? 50);
      const result = await service.listPrefixes({
        family: request.query.family as any,
        role: request.query.role as any,
        status: request.query.status as any,
        parentPrefixId:
          typeof request.query.parentPrefixId === "string"
            ? request.query.parentPrefixId
            : undefined,
        customerServiceId:
          typeof request.query.customerServiceId === "string"
            ? request.query.customerServiceId
            : undefined,
        page: Number.isFinite(page) ? page : 1,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      response.json(result);
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/prefixes", async (request: Request, response: Response) => {
    try {
      const prefix = await service.createRootOrChildPrefix({
        parentPrefixId:
          typeof request.body?.parentPrefixId === "string"
            ? request.body.parentPrefixId
            : undefined,
        cidr: String(request.body?.cidr ?? ""),
        family: request.body?.family,
        role: request.body?.role,
        popId: typeof request.body?.popId === "string" ? request.body.popId : undefined,
        notes: typeof request.body?.notes === "string" ? request.body.notes : undefined,
        status: request.body?.status,
        performedById: request.auth?.employeeId ?? null,
      });
      response.status(201).json({ data: prefix });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/prefixes/:id", async (request: Request, response: Response) => {
    try {
      const prefix = await service.getPrefix(String(request.params.id));
      response.json({ data: prefix });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.get("/prefixes/:id/utilization", async (request: Request, response: Response) => {
    try {
      const utilization = await service.getPrefixUtilizationSummary(String(request.params.id));
      response.json({ data: utilization });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/prefixes/:id/delegate", async (request: Request, response: Response) => {
    try {
      const prefix = await service.delegateSubscriberPrefix({
        parentPrefixId: String(request.params.id),
        targetPrefixLength: Number(request.body?.targetPrefixLength),
        customerId:
          typeof request.body?.customerId === "string" ? request.body.customerId : undefined,
        customerServiceId:
          typeof request.body?.customerServiceId === "string"
            ? request.body.customerServiceId
            : undefined,
        role: request.body?.role,
        notes: typeof request.body?.notes === "string" ? request.body.notes : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.status(201).json({ data: prefix });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  router.post("/prefixes/:id/release", async (request: Request, response: Response) => {
    try {
      const prefix = await service.releasePrefixAllocation(String(request.params.id), {
        reason: typeof request.body?.reason === "string" ? request.body.reason : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: prefix });
    } catch (error) {
      response.status(errorStatus(error)).json({
        error: errorCode(error),
        message: errorMessage(error),
      });
    }
  });

  return router;
}

export const ipamRouter = await createIpamRouter();
