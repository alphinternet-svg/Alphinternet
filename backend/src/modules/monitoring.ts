import { AuditAction } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { MockZabbixClient } from "../integrations/zabbix/zabbix.mock.js";
import { ZabbixClient } from "../integrations/zabbix/zabbix.client.js";
import {
  MonitoringServiceError,
  ZabbixMonitoringService,
} from "../integrations/zabbix/zabbix.service.js";
import { requireEmployeePermission } from "../security/authorization.js";
import {
  getNocOverviewMetrics,
  listZabbixAlerts,
  NocServiceError,
} from "./noc.service.js";
import { securityAudit } from "./auth-session.js";

const alertFeedSchema = z
  .object({
    severity: z.enum(["DISASTER", "HIGH", "AVERAGE", "WARNING", "INFO"]).optional(),
    state: z.enum(["PROBLEM", "RESOLVED"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const createMapSchema = z
  .object({
    popId: z.string().trim().min(1),
  })
  .strict();

function sendMonitoringError(response: Response, error: unknown): void {
  if (error instanceof NocServiceError) {
    response.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  if (error instanceof z.ZodError) {
    response.status(400).json({
      error: "invalid_monitoring_query",
      message: "The monitoring query is invalid.",
      issues: error.issues,
    });
    return;
  }
  if (error instanceof MonitoringServiceError) {
    const safeMessages: Record<string, string> = {
      monitoring_host_not_found: "Zabbix host was not found.",
      monitoring_pop_not_found: "POP was not found.",
      monitoring_zabbix_not_configured: "Zabbix monitoring is not configured.",
    };
    response.status(error.statusCode).json({
      error: error.code,
      message: safeMessages[error.code] ?? "Monitoring backend is unavailable.",
    });
    return;
  }
  response.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the monitoring request.",
  });
}

async function auditMonitoringMutation(
  request: Request,
  response: Response,
  input: {
    entityType: string;
    entityId?: string;
    outcome: "SUCCESS" | "FAILURE";
    reason: string;
    details?: Record<string, string | number | boolean | null>;
  },
): Promise<boolean> {
  try {
    await securityAudit(request, {
      actorId: request.auth?.employeeId,
      action: AuditAction.UPDATE,
      entityType: input.entityType,
      entityId: input.entityId,
      reason: input.reason,
      newValue: {
        outcome: input.outcome,
        ...input.details,
      },
    });
    return true;
  } catch (error) {
    const diagnostic = error instanceof Error ? error.name : "unknown_error";
    console.error("Monitoring audit record could not be persisted.", { diagnostic });
    response.status(500).json({
      error: "monitoring_audit_failed",
      message: "Unable to record the monitoring operation.",
    });
    return false;
  }
}

export function createMonitoringRouter(service: ZabbixMonitoringService): Router {
  const router = Router();

  router.get("/health", async (_request: Request, response: Response) => {
    try {
      response.json({ data: await service.health() });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get(
    "/noc/overview",
    requireEmployeePermission("incident.read"),
    requireEmployeePermission("ftth.read"),
    async (_request: Request, response: Response) => {
      try {
        response.json({ data: await getNocOverviewMetrics() });
      } catch (error) {
        sendMonitoringError(response, error);
      }
    },
  );

  router.get("/alerts", async (request: Request, response: Response) => {
    try {
      const query = alertFeedSchema.parse(request.query);
      response.json({ data: await listZabbixAlerts(query) });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get("/hosts", async (_request: Request, response: Response) => {
    try {
      response.json({ data: await service.listHosts() });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get("/hosts/:id", async (request: Request, response: Response) => {
    try {
      const hosts = await service.listHosts();
      const hostId = z.string().safeParse(request.params.id);
      if (!hostId.success) {
        response
          .status(400)
          .json({ error: "invalid_monitoring_host_id", message: "Host ID is invalid." });
        return;
      }
      const host = hosts.find(
        (entry) => entry.zabbixHostId === hostId.data || entry.id === hostId.data,
      );
      if (!host) {
        response
          .status(404)
          .json({ error: "monitoring_host_not_found", message: "Monitoring host not found." });
        return;
      }
      response.json({ data: host });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get("/problems", async (_request: Request, response: Response) => {
    try {
      response.json({ data: await service.listProblems() });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get("/events", async (_request: Request, response: Response) => {
    try {
      response.json({ data: await service.listEvents() });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.get("/pops/:popId", async (request: Request, response: Response) => {
    try {
      const parsedPopId = z.string().safeParse(request.params.popId);
      if (!parsedPopId.success) {
        response
          .status(400)
          .json({ error: "invalid_monitoring_pop_id", message: "POP ID is invalid." });
        return;
      }
      const popId = parsedPopId.data;
      const hosts = await service.listHosts();
      const problems = await service.listProblems();
      const events = await service.listEvents();
      const matchingHosts = hosts.filter((host) => host.popId === popId);
      const matchingProblems = problems.filter((problem) => problem.popId === popId);
      const matchingEvents = events.filter((event) => event.popId === popId);
      response.json({
        data: {
          popId,
          hosts: matchingHosts,
          problems: matchingProblems,
          events: matchingEvents,
        },
      });
    } catch (error) {
      sendMonitoringError(response, error);
    }
  });

  router.post("/sync", async (request: Request, response: Response) => {
    try {
      const summary = await service.sync();
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "MonitoringSync",
          outcome: "SUCCESS",
          reason: "Monitoring synchronization completed.",
          details: summary,
        }))
      )
        return;
      response.status(202).json({ data: summary, message: "Monitoring sync completed." });
    } catch (error) {
      const code = error instanceof MonitoringServiceError ? error.code : "monitoring_sync_failed";
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "MonitoringSync",
          outcome: "FAILURE",
          reason: "Monitoring synchronization failed.",
          details: { errorCode: code },
        }))
      )
        return;
      sendMonitoringError(response, error);
    }
  });

  router.post("/hosts/:id/map-pop", async (request: Request, response: Response) => {
    const hostId = z.string().safeParse(request.params.id);
    if (!hostId.success) {
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "ZabbixHostMapping",
          outcome: "FAILURE",
          reason: "POP mapping request has an invalid host identifier.",
          details: { errorCode: "invalid_monitoring_host_id" },
        }))
      )
        return;
      response
        .status(400)
        .json({ error: "invalid_monitoring_host_id", message: "Host ID is invalid." });
      return;
    }
    const parsed = createMapSchema.safeParse(request.body);
    if (!parsed.success) {
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "ZabbixHostMapping",
          entityId: hostId.data,
          outcome: "FAILURE",
          reason: "POP mapping request failed validation.",
          details: { errorCode: "invalid_monitoring_mapping" },
        }))
      )
        return;
      response.status(400).json({
        error: "invalid_monitoring_mapping",
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const result = await service.mapPop(hostId.data, parsed.data.popId);
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "ZabbixHostMapping",
          entityId: result.id,
          outcome: "SUCCESS",
          reason: "Zabbix host POP mapping updated.",
          details: { hostId: result.zabbixHostId, popId: result.popId },
        }))
      )
        return;
      response.status(200).json({ data: result, message: "POP mapping updated." });
    } catch (error) {
      const code =
        error instanceof MonitoringServiceError ? error.code : "monitoring_mapping_failed";
      if (
        !(await auditMonitoringMutation(request, response, {
          entityType: "ZabbixHostMapping",
          entityId: hostId.data,
          outcome: "FAILURE",
          reason: "Zabbix host POP mapping failed.",
          details: { errorCode: code },
        }))
      )
        return;
      sendMonitoringError(response, error);
    }
  });

  return router;
}

const zabbixClient =
  env.ZABBIX_DATA_SOURCE === "mock"
    ? new MockZabbixClient()
    : env.ZABBIX_URL
      ? new ZabbixClient(
          env.ZABBIX_URL,
          env.ZABBIX_API_TOKEN,
          env.ZABBIX_API_USERNAME,
          env.ZABBIX_API_PASSWORD,
          env.ZABBIX_VERIFY_TLS,
        )
      : undefined;

export const monitoringRouter = createMonitoringRouter(
  new ZabbixMonitoringService(env.ZABBIX_DATA_SOURCE, zabbixClient),
);
