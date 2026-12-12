import bcrypt from "bcryptjs";
import { AuditAction } from "@prisma/client";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { StringDecoder } from "node:string_decoder";

import { env } from "../src/config/env.js";
import { prisma } from "../src/database/prisma.js";
import { API_PERMISSION_CATALOG } from "../src/security/authorization.js";

async function readLine(prompt: string): Promise<string> {
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    return (await terminal.question(prompt)).trim();
  } finally {
    terminal.close();
  }
}

async function readPassword(prompt: string): Promise<string> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error("Run this bootstrap command from an interactive terminal.");
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  const decoder = new StringDecoder("utf8");
  return new Promise((resolve, reject) => {
    let password = "";
    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(false);
      stdout.write("\n");
    };
    const onData = (chunk: Buffer) => {
      for (const character of decoder.write(chunk)) {
        if (character === "\u0003") {
          cleanup();
          reject(new Error("Password entry cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          resolve(password);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          password = password.slice(0, -1);
          stdout.write("\b \b");
          continue;
        }
        if ((character.codePointAt(0) ?? 0) >= 32 && character !== "\u007f") {
          password += character;
          stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const businessId = await readLine("Active employee business ID: ");
  if (!businessId) throw new Error("An employee business ID is required.");
  const password = await readPassword("New admin password (minimum 12 characters): ");
  const confirmation = await readPassword("Confirm password: ");
  if (password.length < 12 || Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("The password must contain at least 12 characters and at most 72 UTF-8 bytes.");
  }
  if (password !== confirmation) throw new Error("The passwords do not match.");
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  let provisionedBusinessId = businessId;

  await prisma.$transaction(async (transaction) => {
    const employee = await transaction.employee.findFirst({
      where: { business_id: businessId, deletedAt: null },
      select: {
        id: true,
        business_id: true,
        full_name: true,
        status: true,
        access_state: true,
        session_revoked: true,
        panel_access_revoked: true,
        vpn_access_revoked: true,
        terminated_at: true,
        user: { select: { is_active: true, deletedAt: true } },
      },
    });
    if (
      !employee ||
      employee.status !== "ACTIVE" ||
      employee.access_state !== "ACTIVE" ||
      employee.session_revoked ||
      employee.panel_access_revoked ||
      employee.vpn_access_revoked ||
      employee.terminated_at ||
      employee.user?.is_active === false ||
      employee.user?.deletedAt
    ) {
      throw new Error("The requested employee does not have an active, eligible account.");
    }

    const permissionRows = await Promise.all(
      API_PERMISSION_CATALOG.map((name) => {
        const [module, action] = name.split(".");
        return transaction.permission.upsert({
          where: { name },
          update: { active: true, deletedAt: null },
          create: {
            name,
            module,
            action,
            description: `Employee API permission: ${name}`,
          },
        });
      }),
    );
    const role = await transaction.role.upsert({
      where: { code: "SYSTEM_ADMIN" },
      update: {
        name: "System Administrator",
        scope: "GLOBAL",
        description: "Provisioned through the explicit employee admin bootstrap command.",
        active: true,
        deletedAt: null,
      },
      create: {
        code: "SYSTEM_ADMIN",
        name: "System Administrator",
        scope: "GLOBAL",
        description: "Provisioned through the explicit employee admin bootstrap command.",
      },
    });

    await transaction.rolePermission.deleteMany({ where: { role_id: role.id } });
    await transaction.rolePermission.createMany({
      data: permissionRows.map((permission) => ({
        role_id: role.id,
        permission_id: permission.id,
      })),
    });
    await transaction.employee.update({
      where: { id: employee.id },
      data: { password_hash: passwordHash },
    });
    await transaction.employeeRole.upsert({
      where: { employee_id_role_id: { employee_id: employee.id, role_id: role.id } },
      update: { active: true, revoked_at: null, assigned_by_id: employee.id },
      create: {
        employee_id: employee.id,
        role_id: role.id,
        assigned_by_id: employee.id,
        reason: "Initial employee admin bootstrap.",
      },
    });
    await transaction.employeeSession.updateMany({
      where: { employee_id: employee.id, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    await transaction.auditLog.create({
      data: {
        actor_id: employee.id,
        actor_name: employee.full_name,
        action: AuditAction.RBAC_CHANGE,
        module: "auth",
        entity_type: "EMPLOYEE_ADMIN_BOOTSTRAPPED",
        entity_id: employee.business_id,
        reason: "Initial system administrator access provisioned.",
      },
    });
    provisionedBusinessId = employee.business_id;
  });
  stdout.write(`System administrator access provisioned for ${provisionedBusinessId}.\n`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Employee admin bootstrap failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
