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
  if (env.NODE_ENV !== "staging") {
    throw new Error("First-admin bootstrap is restricted to NODE_ENV=staging.");
  }
  if (!stdin.isTTY) {
    throw new Error("Run this bootstrap command from an interactive terminal.");
  }

  const employeeCount = await prisma.employee.count();
  if (employeeCount !== 0) {
    throw new Error("First-admin bootstrap is allowed only when the employee table is empty.");
  }

  const confirmation = await readLine(
    'This grants global SYSTEM_ADMIN access in staging. Type "CREATE STAGING ADMIN" to continue: ',
  );
  if (confirmation !== "CREATE STAGING ADMIN") {
    throw new Error("First-admin bootstrap cancelled.");
  }

  const businessId = await readLine("Employee business ID: ");
  const fullName = await readLine("Full name: ");
  const email = await readLine("Work email: ");
  if (!businessId || !fullName || !email) {
    throw new Error("Business ID, full name, and work email are required.");
  }
  const password = await readPassword("New admin password (minimum 16 characters): ");
  const passwordConfirmation = await readPassword("Confirm password: ");
  if (password.length < 16 || Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("The password must contain at least 16 characters and at most 72 UTF-8 bytes.");
  }
  if (password !== passwordConfirmation) throw new Error("The passwords do not match.");
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);

  await prisma.$transaction(async (transaction) => {
    const currentEmployeeCount = await transaction.employee.count();
    if (currentEmployeeCount !== 0) {
      throw new Error("An employee was created during bootstrap; no changes were applied.");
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
        description: "Initial system administrator provisioned by the staging-only bootstrap command.",
        active: true,
        deletedAt: null,
      },
      create: {
        code: "SYSTEM_ADMIN",
        name: "System Administrator",
        scope: "GLOBAL",
        description: "Initial system administrator provisioned by the staging-only bootstrap command.",
      },
    });

    await transaction.rolePermission.deleteMany({ where: { role_id: role.id } });
    await transaction.rolePermission.createMany({
      data: permissionRows.map((permission) => ({
        role_id: role.id,
        permission_id: permission.id,
      })),
    });

    const employee = await transaction.employee.create({
      data: {
        business_id: businessId,
        full_name: fullName,
        email,
        password_hash: passwordHash,
        status: "ACTIVE",
        access_state: "ACTIVE",
        session_revoked: false,
        panel_access_revoked: false,
        vpn_access_revoked: false,
      },
    });
    await transaction.employeeRole.create({
      data: {
        employee_id: employee.id,
        role_id: role.id,
        assigned_by_id: employee.id,
        reason: "Initial staging system administrator bootstrap.",
      },
    });
    await transaction.auditLog.create({
      data: {
        actor_id: employee.id,
        actor_name: employee.full_name,
        action: AuditAction.RBAC_CHANGE,
        module: "auth",
        entity_type: "FIRST_ADMIN_BOOTSTRAPPED",
        entity_id: employee.business_id,
        reason: "Initial staging system administrator access provisioned.",
      },
    });
  });

  stdout.write(`Initial staging system administrator provisioned for ${businessId}.\n`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "First-admin bootstrap failed.");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
