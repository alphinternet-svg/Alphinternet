import type { Express } from "express";

import { auditRouter } from "./audit.js";
import { authRouter } from "./auth.js";
import { billingRouter } from "./billing.js";
import { customersRouter } from "./customers.js";
import { customerAuthRouter } from "./customer-auth.js";
import { customerPortalRouter } from "./customer-portal.js";
import { communicationLogsRouter } from "./communication-logs.js";
import { connectionRequestsRouter, publicConnectionRequestsRouter } from "./connection-requests.js";
import { employeesRouter } from "./employees.js";
import { employeeRostersRouter } from "./employee-rosters.js";
import { fieldJobsRouter } from "./field-jobs.js";
import { fiberPlantRouter } from "./fiber-plant.js";
import { ftthRouter } from "./ftth.js";
import { hrmsRouter, resellersRouter as legacyResellersRouter } from "./hrms-resellers.js";
import { incidentRouter } from "./incident.js";
import { inventoryRouter } from "./inventory.js";
import { ipamRouter } from "./ipam.js";
import { leadsRouter } from "./leads.js";
import { monitoringRouter } from "./monitoring.js";
import { paymentCheckoutRouter, paymentWebhooksRouter } from "./payment-webhooks.js";
import { provisioningRouter } from "./provisioning.js";
import { procurementRouter } from "./procurement.js";
import { radiusRouter } from "./radius.js";
import { taxInvoicePdfRouter } from "./tax-invoice-pdf.routes.js";
import { ticketsRouter } from "./tickets.js";
import { technicianAssetsRouter } from "./technician-assets.js";
import { resellerPortalRouter, resellersRouter as resellerWalletRouter } from "./resellers.js";
import { publicWebsiteRouter, websiteRouter } from "./website.js";
import { zabbixWebhookRouter } from "./zabbix-webhooks.js";
import { authorizeModule } from "../security/authorization.js";
import { networkAccess } from "../security/network-policy.js";

export const backendModules = {
  auth: "/api/v1/auth",
  employees: "/api/v1/employees",
  employeeRosters: "/api/v1/employee-rosters",
  customers: "/api/v1/customers",
  customerAuth: "/api/v1/customer-auth",
  customerPortal: "/api/v1/customer-portal",
  leads: "/api/v1/leads",
  connectionRequests: "/api/v1/connection-requests",
  communicationLogs: "/api/v1/communication-logs",
  tickets: "/api/v1/tickets",
  fieldJobs: "/api/v1/field-jobs",
  inventory: "/api/v1/inventory",
  billing: "/api/v1/billing",
  payments: "/api/v1/payments",
  paymentWebhooks: "/api/v1/webhooks/payments",
  zabbixWebhooks: "/api/v1/webhooks/zabbix",
  radius: "/api/v1/radius",
  website: "/api/v1/website",
  monitoring: "/api/v1/monitoring",
  audit: "/api/v1/audit-logs",
  ipam: "/api/v1/ipam",
  ftth: "/api/v1/ftth",
  provisioning: "/api/v1/provisioning",
  incidents: "/api/v1/incidents",
  hrms: "/api/v1/hrms",
  resellers: "/api/v1/resellers",
  technicians: "/api/v1/technicians",
};

export function registerModules(app: Express): void {
  app.use(backendModules.auth, networkAccess, authRouter);
  app.use(backendModules.customerAuth, customerAuthRouter);
  app.use(backendModules.customerPortal, customerPortalRouter);
  app.use("/api/v1/customers", networkAccess, authorizeModule("customers"), customersRouter);
  app.use(backendModules.leads, networkAccess, authorizeModule("leads"), leadsRouter);
  app.use(backendModules.connectionRequests, publicConnectionRequestsRouter);
  app.use(
    backendModules.connectionRequests,
    networkAccess,
    authorizeModule("connection_requests"),
    connectionRequestsRouter,
  );
  app.use(
    backendModules.communicationLogs,
    networkAccess,
    authorizeModule("communication_logs"),
    communicationLogsRouter,
  );
  app.use("/api/v1/employees", networkAccess, authorizeModule("employees"), employeesRouter);
  app.use(backendModules.employeeRosters, networkAccess, employeeRostersRouter);
  app.use("/api/v1/tickets", networkAccess, authorizeModule("tickets"), ticketsRouter);
  app.use(backendModules.fieldJobs, networkAccess, authorizeModule("field_jobs"), fieldJobsRouter);
  app.use("/api/v1/inventory/procurement", networkAccess, authorizeModule("inventory"), procurementRouter);
  app.use("/api/v1/inventory", networkAccess, authorizeModule("inventory"), inventoryRouter);
  app.use("/api/v1/billing", networkAccess, taxInvoicePdfRouter);
  app.use("/api/v1/billing", networkAccess, authorizeModule("billing"), billingRouter);
  app.use(backendModules.payments, networkAccess, paymentCheckoutRouter);
  app.use(backendModules.paymentWebhooks, paymentWebhooksRouter);
  app.use(backendModules.zabbixWebhooks, zabbixWebhookRouter);
  app.use("/api/v1/radius", networkAccess, authorizeModule("radius"), radiusRouter);
  app.use("/api/v1/website/public", publicWebsiteRouter);
  app.use("/api/v1/website", networkAccess, authorizeModule("website"), websiteRouter);
  app.use("/api/v1/monitoring", networkAccess, authorizeModule("monitoring"), monitoringRouter);
  app.use("/api/v1/audit-logs", networkAccess, authorizeModule("audit"), auditRouter);
  app.use(backendModules.ipam, networkAccess, authorizeModule("ipam"), ipamRouter);
  app.use(backendModules.ftth, networkAccess, authorizeModule("ftth"), ftthRouter);
  app.use(`${backendModules.ftth}/plant`, networkAccess, authorizeModule("ftth"), fiberPlantRouter);
  app.use(
    backendModules.provisioning,
    networkAccess,
    authorizeModule("provisioning"),
    provisioningRouter,
  );
  app.use(backendModules.incidents, networkAccess, authorizeModule("incidents"), incidentRouter);
  app.use(backendModules.hrms, networkAccess, authorizeModule("hrms"), hrmsRouter);
  app.use(`${backendModules.resellers}/portal`, networkAccess, resellerPortalRouter);
  app.use(
    backendModules.resellers,
    networkAccess,
    authorizeModule("resellers"),
    legacyResellersRouter,
    resellerWalletRouter,
  );
  app.use(
    backendModules.technicians,
    networkAccess,
    authorizeModule("technicians"),
    technicianAssetsRouter,
  );
}
