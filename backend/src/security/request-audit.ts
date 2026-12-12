import { AuditAction } from "@prisma/client";
import type { Request } from "express";
import type { Prisma } from "@prisma/client";

import { prisma } from "../database/prisma.js";

export async function writeRequestAudit(
  request: Request,
  input: {
    action: AuditAction;
    module: string;
    entityType: string;
    entityId?: string;
    newValue?: Prisma.InputJsonValue;
  },
): Promise<void> {
  const actor = request.auth;
  if (!actor) {
    throw new Error("Cannot audit a mutation without an authenticated actor.");
  }
  await prisma.auditLog.create({
    data: {
      actor_id: actor.employeeId,
      actor_name: actor.fullName,
      action: input.action,
      module: input.module,
      entity_type: input.entityType,
      entity_id: input.entityId,
      ip_address: request.ip,
      user_agent: request.get("user-agent")?.slice(0, 1000),
      new_value: input.newValue,
    },
  });
}
