import { pathToFileURL } from "node:url";

import { prisma } from "../src/database/prisma.js";
import { API_PERMISSION_CATALOG } from "../src/security/authorization.js";

const roleTemplates = [
  {
    code: "TOP_MANAGEMENT",
    name: "Top Management",
    description:
      "CEO, MD, and CFO read access to organizational reporting and operational summaries.",
    permissions: [
      "reports.read",
      "audit.read",
      "employees.read",
      "customers.read",
      "leads.read",
      "tickets.read",
      "billing.read",
      "inventory.read",
      "monitoring.read",
      "incident.read",
      "reseller.read",
      "reseller.wallet.read",
      "hrms.attendance.read",
      "hrms.attendance.manage",
      "hrms.leave.read",
      "hrms.leave.manage_all",
      "hrms.payroll.read",
      "hrms.payroll.manage",
      "hrms.expenses.read",
      "hrms.expenses.finance",
      "hrms.expenses.disburse",
      "hrms.expenses.manage_all",
      "technicians.materials.audit",
      "technicians.materials.manage",
      "technicians.materials.issue",
    ],
  },
  {
    code: "SALES_MANAGER",
    name: "Sales Manager",
    description: "Manage lead assignment and review sales pipeline activity.",
    permissions: [
      "leads.read",
      "leads.create",
      "leads.update",
      "leads.assign",
      "customers.read",
      "communication_logs.read",
      "communication_logs.create",
    ],
  },
  {
    code: "SALES_EXECUTIVE",
    name: "Sales Executive",
    description: "Create and update leads and record customer communications.",
    permissions: [
      "leads.read",
      "leads.create",
      "leads.update",
      "customers.read",
      "communication_logs.read",
      "communication_logs.create",
    ],
  },
  {
    code: "CRM_RETENTION_MANAGER",
    name: "CRM Retention Manager",
    description: "Review customer records, billing, and support tickets for retention workflows.",
    permissions: [
      "customers.read",
      "customers.update",
      "billing.read",
      "tickets.read",
      "leads.read",
    ],
  },
  {
    code: "FINANCE_BILLING_EXECUTIVE",
    name: "Finance & Billing Executive",
    description: "Review billing records, reseller wallets, payroll, and invoices.",
    permissions: [
      "billing.read",
      "billing.update",
      "customers.read",
      "reseller.read",
      "reseller.wallet.read",
      "reseller.manage",
      "reseller.wallet.manage",
      "hrms.payroll.read",
      "hrms.payroll.manage",
      "hrms.expenses.read",
      "hrms.expenses.finance",
      "hrms.expenses.disburse",
    ],
  },
  {
    code: "SUPPORT_ENGINEER",
    name: "Support Engineer",
    description: "Handle customer tickets, communications, and field-job handoffs.",
    permissions: [
      "tickets.read",
      "tickets.create",
      "tickets.update",
      "tickets.assign",
      "tickets.escalate",
      "tickets.close",
      "communication_logs.read",
      "communication_logs.create",
      "field_jobs.read",
      "field_jobs.create",
      "inventory.read",
      "inventory.create",
    ],
  },
  {
    code: "CORE_ENGINEER",
    name: "Core Engineer",
    description: "Operate core monitoring, incidents, FTTH inventory, and provisioning workflows.",
    permissions: [
      "monitoring.read",
      "monitoring.sync",
      "monitoring.manage",
      "incident.read",
      "incident.manage",
      "ftth.read",
      "ftth.manage",
      "tickets.read",
      "tickets.update",
      "tickets.escalate",
      "inventory.read",
      "inventory.create",
      "provisioning.read",
      "provisioning.manage",
    ],
  },
  {
    code: "POP_MANAGER",
    name: "PoP Manager",
    description: "Coordinate field jobs, POP inventory, and physical-network tickets.",
    permissions: [
      "field_jobs.read",
      "field_jobs.assign",
      "field_jobs.schedule",
      "field_jobs.dispatch",
      "field_jobs.update",
      "field_jobs.cancel",
      "inventory.read",
      "inventory.create",
      "inventory.issue",
      "inventory.return",
      "ftth.read",
      "ftth.assign",
      "tickets.read",
      "tickets.update",
      "tickets.escalate",
      "incident.read",
      "hrms.attendance.read",
      "hrms.leave.read",
      "hrms.leave.approve",
      "hrms.expenses.read",
      "hrms.expenses.approve",
      "technicians.materials.read",
      "technicians.materials.issue",
    ],
  },
  {
    code: "FIELD_TECHNICIAN",
    name: "Field Technician",
    description: "Complete assigned field jobs and manage issued equipment against tickets.",
    permissions: [
      "field_jobs.read",
      "field_jobs.update",
      "field_jobs.complete",
      "inventory.read",
      "inventory.create",
      "inventory.issue",
      "inventory.return",
      "ftth.read",
      "tickets.read",
      "tickets.update",
      "hrms.attendance.create",
      "hrms.leave.read",
      "hrms.leave.create",
      "hrms.expenses.read",
      "hrms.expenses.create",
      "technicians.materials.read",
      "technicians.materials.consume",
    ],
  },
  {
    code: "NOC_ENGINEER",
    name: "NOC Engineer",
    description: "Monitor network health and coordinate ticket material requirements.",
    permissions: [
      "monitoring.read",
      "monitoring.sync",
      "incident.read",
      "incident.manage",
      "ftth.read",
      "provisioning.read",
      "tickets.read",
      "tickets.update",
      "tickets.escalate",
      "field_jobs.read",
      "inventory.read",
      "inventory.create",
    ],
  },
  {
    code: "INVENTORY_MANAGER",
    name: "Inventory Manager",
    description: "Manage inventory and supervise material requests across field jobs.",
    permissions: [
      "tickets.read",
      "field_jobs.read",
      "field_jobs.manage_all",
      "inventory.read",
      "inventory.create",
      "inventory.update",
      "inventory.issue",
      "inventory.return",
      "inventory.transfer",
      "inventory.adjust",
      "inventory.manage",
      "technicians.materials.read",
      "technicians.materials.manage",
      "technicians.materials.audit",
    ],
  },
  {
    code: "ADMIN",
    name: "Admin",
    description: "Full administrative access to the ISP operations API.",
    permissions: [...API_PERMISSION_CATALOG],
  },
  {
    code: "SYSTEM_ADMIN",
    name: "System Administrator",
    description: "Full administrative access synchronized by the employee bootstrap and role seed.",
    permissions: [...API_PERMISSION_CATALOG],
  },
] as const;

export async function seedIspRoleTemplates(): Promise<void> {
  const catalog = new Set<string>(API_PERMISSION_CATALOG);
  const templatePermissions = [...new Set(roleTemplates.flatMap((role) => role.permissions))];
  const missing = templatePermissions.filter((permission) => !catalog.has(permission));
  if (missing.length) {
    throw new Error(`Role templates reference unknown API permissions: ${missing.join(", ")}`);
  }

  await prisma.$transaction(async (transaction) => {
    const permissions = new Map<string, string>();
    for (const name of API_PERMISSION_CATALOG) {
      const [module, action] = name.split(".");
      const permission = await transaction.permission.upsert({
        where: { name },
        update: { active: true, deletedAt: null },
        create: {
          name,
          module,
          action,
          description: `API permission ${name}.`,
        },
        select: { id: true },
      });
      permissions.set(name, permission.id);
    }

    for (const template of roleTemplates) {
      const roleByCode = await transaction.role.findUnique({
        where: { code: template.code },
        select: { id: true },
      });
      const roleByName = await transaction.role.findUnique({
        where: { name: template.name },
        select: { id: true },
      });
      if (roleByCode && roleByName && roleByCode.id !== roleByName.id) {
        throw new Error(
          `Role template ${template.code} conflicts with the existing role named ${template.name}.`,
        );
      }
      const existing = roleByCode ?? roleByName;
      const role = existing
        ? await transaction.role.update({
            where: { id: existing.id },
            data: {
              code: template.code,
              name: template.name,
              scope: "GLOBAL",
              description: template.description,
              active: true,
              deletedAt: null,
            },
            select: { id: true },
          })
        : await transaction.role.create({
            data: {
              code: template.code,
              name: template.name,
              scope: "GLOBAL",
              description: template.description,
            },
            select: { id: true },
          });

      for (const name of template.permissions) {
        const permissionId = permissions.get(name);
        if (!permissionId) throw new Error(`Permission ${name} was not synchronized.`);
        await transaction.rolePermission.upsert({
          where: { role_id_permission_id: { role_id: role.id, permission_id: permissionId } },
          update: {},
          create: { role_id: role.id, permission_id: permissionId },
        });
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await seedIspRoleTemplates();
    console.info(`Synchronized ${roleTemplates.length} ISP employee role templates.`);
  } finally {
    await prisma.$disconnect();
  }
}
