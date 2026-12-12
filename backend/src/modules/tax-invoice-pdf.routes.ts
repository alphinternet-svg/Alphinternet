import { Router, type NextFunction, type Request, type Response } from "express";

import { env } from "../config/env.js";
import { requestIsAllowedOrigin } from "../security/network-policy.js";
import { authenticateRequest, SESSION_COOKIE_NAME } from "./auth-session.js";
import {
  authenticateCustomerToken,
  CUSTOMER_SESSION_COOKIE_NAME,
} from "./customer-auth-session.js";
import { generateTaxInvoicePdf } from "./tax-invoice-pdf.service.js";
import { TaxInvoiceError } from "./tax-invoice.service.js";

function cookieValue(request: Request, name: string): string | undefined {
  const cookie = request.headers.cookie
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!cookie) return undefined;
  try {
    return decodeURIComponent(cookie.slice(name.length + 1));
  } catch {
    return undefined;
  }
}

export const taxInvoicePdfRouter = Router();

taxInvoicePdfRouter.get(
  "/invoices/:id/pdf",
  async (request: Request, response: Response, next: NextFunction) => {
    if (!requestIsAllowedOrigin(request)) {
      response.status(403).json({ error: "forbidden", message: "Request origin is not allowed." });
      return;
    }
    if (env.BILLING_DATA_SOURCE !== "database") {
      response.status(503).json({ error: "billing_database_required" });
      return;
    }
    const identifier = typeof request.params.id === "string" ? request.params.id : "";
    if (!identifier) {
      response.status(400).json({ error: "invalid_invoice_id" });
      return;
    }

    try {
      const employeeToken = cookieValue(request, SESSION_COOKIE_NAME);
      const customerToken = cookieValue(request, CUSTOMER_SESSION_COOKIE_NAME);
      const [employee, customer] = await Promise.all([
        employeeToken ? authenticateRequest(employeeToken) : null,
        customerToken ? authenticateCustomerToken(customerToken) : null,
      ]);
      const staffAuthorized = employee?.permissions.includes("billing.read") ?? false;
      if (!staffAuthorized && !customer) {
        response.status(employee ? 403 : 401).json({
          error: employee ? "forbidden" : "unauthorized",
          message: employee
            ? "Billing read permission is required."
            : "Authentication is required.",
        });
        return;
      }

      const pdf = await generateTaxInvoicePdf(identifier, staffAuthorized ? undefined : customer!.customerId);
      response.status(200);
      response.setHeader("Content-Type", "application/pdf");
      response.setHeader("Content-Disposition", `attachment; filename="${pdf.filename}"`);
      response.setHeader("Content-Length", pdf.buffer.length);
      response.setHeader("Cache-Control", "private, no-store");
      response.send(pdf.buffer);
    } catch (error) {
      if (error instanceof TaxInvoiceError) {
        response.status(error.statusCode).json({ error: error.code, message: error.message });
        return;
      }
      next(error);
    }
  },
);
