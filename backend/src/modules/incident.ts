import type { Request, Response, Router } from "express";
import { z } from "zod";

import { requireEmployeePermission } from "../security/authorization.js";
import { IncidentService, IncidentServiceError } from "./incident.service.js";
import {
  linkChildTicketsToIncident,
  listMasterIncidents,
  NocServiceError,
  updateIncidentStatus,
} from "./noc.service.js";

const ticketLinksSchema = z
  .object({
    ticketIds: z.array(z.string().trim().min(1)).min(1).max(100),
  })
  .strict();

const incidentStatusSchema = z
  .object({
    status: z.enum(["OPEN", "INVESTIGATING", "IDENTIFIED", "MITIGATED"]),
  })
  .strict();

function errorStatus(error: unknown): number {
  return error instanceof IncidentServiceError || error instanceof NocServiceError
    ? error.statusCode
    : 500;
}

function errorCode(error: unknown): string {
  return error instanceof IncidentServiceError || error instanceof NocServiceError
    ? error.code
    : "incident_error";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown incident error";
}

export async function createIncidentRouter(): Promise<Router> {
  const express = await import("express");
  const router = express.default.Router();
  const service = new IncidentService();

  router.get("/", async (request: Request, response: Response) => {
    try {
      const result = await service.listIncidents({
        status: typeof request.query.status === "string" ? request.query.status : undefined,
        severity: typeof request.query.severity === "string" ? request.query.severity : undefined,
        popId: typeof request.query.popId === "string" ? request.query.popId : undefined,
        slaBreached:
          request.query.slaBreached !== undefined
            ? request.query.slaBreached === "true"
            : undefined,
        limit: request.query.limit ? Number(request.query.limit) : undefined,
        offset: request.query.offset ? Number(request.query.offset) : undefined,
      });
      response.json(result);
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/masters", async (_request: Request, response: Response) => {
    try {
      response.json({ data: await listMasterIncidents() });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/", async (request: Request, response: Response) => {
    if (request.body?.ticketId && !request.auth?.permissions.includes("tickets.update")) {
      response.status(403).json({
        error: "forbidden",
        message: "tickets.update is required to link an incident to a ticket.",
      });
      return;
    }
    try {
      const incident = await service.createIncident(request.body, request.auth);
      response.status(201).json({ data: incident });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.get("/:id", async (request: Request, response: Response) => {
    try {
      const incident = await service.getIncident(String(request.params.id));
      response.json({ data: incident });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post(
    "/:id/ticket-links",
    requireEmployeePermission("tickets.update"),
    async (request: Request, response: Response) => {
      const parsed = ticketLinksSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: "invalid_ticket_links",
          message: "ticketIds must contain between 1 and 100 ticket identifiers.",
          issues: parsed.error.issues,
        });
        return;
      }
      try {
        const result = await linkChildTicketsToIncident(
          String(request.params.id),
          parsed.data.ticketIds,
          request.auth,
        );
        response.json({ data: result });
      } catch (error) {
        response
          .status(errorStatus(error))
          .json({ error: errorCode(error), message: errorMessage(error) });
      }
    },
  );

  router.patch("/:id/status", async (request: Request, response: Response) => {
    const parsed = incidentStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: "invalid_incident_status",
        message: "Use an active NOC incident status. Customer closure requires Support verification.",
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const updated = await updateIncidentStatus(
        String(request.params.id),
        parsed.data.status,
        request.auth,
      );
      response.json({ data: updated });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/:id/children", async (request: Request, response: Response) => {
    const childIncidentId = request.body?.childIncidentId;
    if (typeof childIncidentId !== "string" || childIncidentId.trim().length === 0) {
      response.status(400).json({
        error: "invalid_child_incident",
        message: "childIncidentId is required.",
      });
      return;
    }
    try {
      const child = await service.linkChildIncident(
        String(request.params.id),
        childIncidentId.trim(),
        request.auth,
      );
      response.status(200).json({ data: child });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.delete("/:id/children/:childId", async (request: Request, response: Response) => {
    try {
      const child = await service.unlinkChildIncident(
        String(request.params.id),
        String(request.params.childId),
        request.auth,
      );
      response.json({ data: child });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/:id/acknowledge", async (request: Request, response: Response) => {
    try {
      const updated = await service.acknowledgeIncident({
        incidentId: String(request.params.id),
        actor: request.auth,
      });
      response.json({ data: updated });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  router.post("/:id/resolve", async (request: Request, response: Response) => {
    try {
      const incident = await service.getIncident(String(request.params.id));
      if (incident.ticket_id && !request.auth?.permissions.includes("tickets.update")) {
        response.status(403).json({
          error: "forbidden",
          message: "tickets.update is required to resolve an incident linked to a ticket.",
        });
        return;
      }
      const resolved = await service.resolveIncident({
        incidentId: String(request.params.id),
        rootCause: request.body?.rootCause,
        resolutionSummary: request.body?.resolutionSummary,
        actor: request.auth,
      });
      response.json({ data: resolved });
    } catch (error) {
      response
        .status(errorStatus(error))
        .json({ error: errorCode(error), message: errorMessage(error) });
    }
  });

  return router;
}

export const incidentRouter = await createIncidentRouter();
