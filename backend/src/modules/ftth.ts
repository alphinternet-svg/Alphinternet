import type { Request, Response, Router } from "express";
import { z } from "zod";

import { FtthService, FtthServiceError } from "./ftth.service.js";
import { listOpticalTelemetry, NocServiceError } from "./noc.service.js";
import {
  createConfiguredOpticalTelemetryService,
  OpticalTelemetryServiceError,
} from "./optical-telemetry.service.js";

const opticalTelemetryQuerySchema = z
  .object({
    status: z
      .enum(["HEALTHY", "WARNING_HIGH_ATTENUATION", "CRITICAL_LOS", "DYING_GASP_POWER_OFF", "UNREACHABLE"])
      .optional(),
    oltId: z.string().trim().min(1).optional(),
    popId: z.string().trim().min(1).optional(),
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

const opticalPollSchema = z
  .object({ oltId: z.string().trim().min(1).optional() })
  .strict();

function errorStatus(error: unknown): number {
  return error instanceof FtthServiceError ||
    error instanceof OpticalTelemetryServiceError ||
    error instanceof NocServiceError
    ? error.statusCode
    : 500;
}

function errorCode(error: unknown): string {
  return error instanceof FtthServiceError ||
    error instanceof OpticalTelemetryServiceError ||
    error instanceof NocServiceError
    ? error.code
    : "ftth_operation_failed";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown FTTH error";
}

export async function createFtthRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const service = new FtthService();

  // OLTs
  router.get("/olts", async (_request: Request, response: Response) => {
    try {
      const olts = await service.listOlts();
      response.json({ data: olts });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/olts", async (request: Request, response: Response) => {
    try {
      const olt = await service.createOlt(request.body, request.auth?.employeeId);
      response.status(201).json({ data: olt });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/olts/:id", async (request: Request, response: Response) => {
    try {
      const olt = await service.getOlt(String(request.params.id));
      response.json({ data: olt });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.patch("/olts/:id", async (request: Request, response: Response) => {
    try {
      const updated = await service.updateOlt(
        String(request.params.id),
        request.body,
        request.auth?.employeeId,
      );
      response.json({ data: updated });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/olts/:id/pon-ports", async (request: Request, response: Response) => {
    try {
      const ports = await service.listPonPorts(String(request.params.id));
      response.json({ data: ports });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  // PON Ports
  router.post("/pon-ports", async (request: Request, response: Response) => {
    try {
      const port = await service.createPonPort(request.body);
      response.status(201).json({ data: port });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.patch("/pon-ports/:id", async (request: Request, response: Response) => {
    if (!Object.hasOwn(request.body ?? {}, "snmpIfIndex")) {
      response.status(400).json({
        error: "missing_parameter",
        message: "snmpIfIndex is required; use null to clear it.",
      });
      return;
    }
    try {
      const port = await service.updatePonPortSnmpIndex(
        String(request.params.id),
        request.body.snmpIfIndex,
      );
      response.json({ data: port });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  // Splitters
  router.get("/splitters", async (request: Request, response: Response) => {
    try {
      const splitters = await service.listSplitters({
        popId: typeof request.query.popId === "string" ? request.query.popId : undefined,
        ponPortId:
          typeof request.query.ponPortId === "string" ? request.query.ponPortId : undefined,
      });
      response.json({ data: splitters });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/splitters", async (request: Request, response: Response) => {
    try {
      const splitter = await service.createSplitter(request.body, request.auth?.employeeId);
      response.status(201).json({ data: splitter });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  // ONUs
  router.get("/onus", async (request: Request, response: Response) => {
    try {
      const onus = await service.listOnus({
        status: typeof request.query.status === "string" ? request.query.status : undefined,
        oltId: typeof request.query.oltId === "string" ? request.query.oltId : undefined,
        ponPortId:
          typeof request.query.ponPortId === "string" ? request.query.ponPortId : undefined,
        splitterId:
          typeof request.query.splitterId === "string" ? request.query.splitterId : undefined,
        customerId:
          typeof request.query.customerId === "string" ? request.query.customerId : undefined,
        search: typeof request.query.search === "string" ? request.query.search : undefined,
        limit: request.query.limit ? Number(request.query.limit) : undefined,
        offset: request.query.offset ? Number(request.query.offset) : undefined,
      });
      response.json(onus);
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/onus", async (request: Request, response: Response) => {
    try {
      const onu = await service.createOnu(request.body, request.auth?.employeeId);
      response.status(201).json({ data: onu });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/onus/:id", async (request: Request, response: Response) => {
    try {
      const onu = await service.getOnu(String(request.params.id));
      response.json({ data: onu });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.patch("/onus/:id", async (request: Request, response: Response) => {
    if (!Object.hasOwn(request.body ?? {}, "snmpIfIndex")) {
      response.status(400).json({
        error: "missing_parameter",
        message: "snmpIfIndex is required; use null to clear it.",
      });
      return;
    }
    try {
      const onu = await service.updateOnuSnmpIndex(
        String(request.params.id),
        request.body.snmpIfIndex,
      );
      response.json({ data: onu });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/onus/:id/telemetry", async (request: Request, response: Response) => {
    try {
      const service = await createConfiguredOpticalTelemetryService();
      response.json({ data: await service.getTelemetry(String(request.params.id)) });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/optical-telemetry", async (request: Request, response: Response) => {
    try {
      const query = opticalTelemetryQuerySchema.parse(request.query);
      response.json(await listOpticalTelemetry(query));
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({
          error: "invalid_optical_query",
          message: "The optical telemetry query is invalid.",
          issues: error.issues,
        });
        return;
      }
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/telemetry/poll", async (request: Request, response: Response) => {
    try {
      const parsed = opticalPollSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        response.status(400).json({
          error: "invalid_optical_poll",
          message: "oltId must be a non-empty identifier when provided.",
          issues: parsed.error.issues,
        });
        return;
      }
      const service = await createConfiguredOpticalTelemetryService();
      response.json({ data: await service.pollAll(parsed.data.oltId) });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/onus/:id/assign", async (request: Request, response: Response) => {
    try {
      const result = await service.assignOnu({
        onuId: String(request.params.id),
        customerId: String(request.body.customerId),
        customerServiceId:
          typeof request.body.customerServiceId === "string"
            ? request.body.customerServiceId
            : null,
        oltId: typeof request.body.oltId === "string" ? request.body.oltId : null,
        ponPortId: typeof request.body.ponPortId === "string" ? request.body.ponPortId : null,
        splitterId: typeof request.body.splitterId === "string" ? request.body.splitterId : null,
        splitterPort:
          typeof request.body.splitterPort === "number" ? request.body.splitterPort : null,
        ponBoard: typeof request.body.ponBoard === "number" ? request.body.ponBoard : null,
        onuIndex: typeof request.body.onuIndex === "number" ? request.body.onuIndex : null,
        snmpIfIndex: typeof request.body.snmpIfIndex === "number" ? request.body.snmpIfIndex : null,
        lineProfile: typeof request.body.lineProfile === "string" ? request.body.lineProfile : null,
        serviceProfile:
          typeof request.body.serviceProfile === "string" ? request.body.serviceProfile : null,
        vlanId: typeof request.body.vlanId === "number" ? request.body.vlanId : null,
        reason: typeof request.body.reason === "string" ? request.body.reason : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/onus/:id/replace", async (request: Request, response: Response) => {
    try {
      if (!request.body.replacementOnuId) {
        response.status(400).json({
          error: "missing_parameter",
          message: "replacementOnuId is required for equipment replacement.",
        });
        return;
      }
      const result = await service.replaceOnu({
        currentOnuId: String(request.params.id),
        replacementOnuId: String(request.body.replacementOnuId),
        reason: typeof request.body.reason === "string" ? request.body.reason : undefined,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/onus/:id/release", async (request: Request, response: Response) => {
    try {
      const result = await service.releaseOnu({
        onuId: String(request.params.id),
        reason: typeof request.body.reason === "string" ? request.body.reason : undefined,
        targetStatus: request.body.targetStatus,
        performedById: request.auth?.employeeId ?? null,
      });
      response.json({ data: result });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  return router;
}

export const ftthRouter = await createFtthRouter();
