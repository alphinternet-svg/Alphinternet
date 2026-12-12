import { CustomerStatus, CustomerType } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { MockCustomerRepository } from "./customer.mock-repository.js";
import { PrismaCustomerRepository } from "./customer.prisma-repository.js";
import { CustomerService, CustomerServiceError } from "./customer.service.js";
import type { CustomerRepository } from "./customer.types.js";

const customerInputSchema = z
  .object({
    businessId: z.string().trim().min(3),
    customerType: z.nativeEnum(CustomerType),
    fullName: z.string().trim().min(2),
    email: z.string().trim().email(),
    mobile: z.string().trim().min(8),
    status: z.nativeEnum(CustomerStatus).default("PENDING"),
    packageName: z.string().trim().min(2),
    area: z.string().trim().min(2),
    contacts: z
      .array(
        z.object({
          name: z.string().trim().min(2),
          role: z.string().trim().optional(),
          email: z.string().trim().email().optional(),
          mobile: z.string().trim().min(8).optional(),
          isPrimary: z.boolean().optional(),
        }),
      )
      .optional(),
  })
  .strict();

const customerUpdateSchema = customerInputSchema
  .omit({ businessId: true, contacts: true, packageName: true })
  .partial()
  .strict();

const servicePackageUpdateSchema = z
  .object({
    websitePackageId: z.string().trim().min(1),
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const listQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  customerType: z.nativeEnum(CustomerType).optional(),
  status: z.nativeEnum(CustomerStatus).optional(),
  active: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(["createdAt", "businessId", "name"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

function sendError(res: Response, error: unknown): void {
  if (error instanceof CustomerServiceError) {
    res.status(error.statusCode).json({ error: error.code, message: error.message });
    return;
  }
  console.error("Customer API request failed.");
  res.status(500).json({
    error: "internal_server_error",
    message: "Unable to complete the customer request.",
  });
}

export function createCustomersRouter(repository: CustomerRepository): Router {
  const router = Router();
  const service = new CustomerService(repository);

  router.get("/", async (req: Request, res: Response) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_customer_query", issues: parsed.error.issues });
      return;
    }

    try {
      res.json(await service.list(parsed.data));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get("/:id", async (req: Request, res: Response) => {
    const identifier = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!identifier) {
      res.status(400).json({ error: "invalid_customer_id" });
      return;
    }

    try {
      res.json({ data: await service.get(identifier) });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/", async (req: Request, res: Response) => {
    const parsed = customerInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_customer", issues: parsed.error.issues });
      return;
    }

    try {
      const data = await service.create(parsed.data);
      res.status(201).json({
        data,
        message:
          env.CUSTOMER_DATA_SOURCE === "mock"
            ? "Customer created in mock state."
            : "Customer created successfully.",
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.patch("/:id", async (req: Request, res: Response) => {
    const identifier = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!identifier) {
      res.status(400).json({ error: "invalid_customer_id" });
      return;
    }

    const parsed = customerUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_customer_update", issues: parsed.error.issues });
      return;
    }

    try {
      const data = await service.update(identifier, parsed.data);
      res.json({
        data,
        message:
          env.CUSTOMER_DATA_SOURCE === "mock"
            ? "Customer updated in mock state."
            : "Customer updated successfully.",
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.patch("/:id/services/:serviceId/package", async (req: Request, res: Response) => {
    const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const serviceId = Array.isArray(req.params.serviceId)
      ? req.params.serviceId[0]
      : req.params.serviceId;
    if (!customerId || !serviceId) {
      res.status(400).json({ error: "invalid_customer_service" });
      return;
    }
    const parsed = servicePackageUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_service_package", issues: parsed.error.issues });
      return;
    }
    try {
      const actor = req.auth as { employeeId: string; fullName: string } | undefined;
      const data = await service.changeServicePackage(
        customerId,
        serviceId,
        parsed.data.websitePackageId,
        parsed.data.idempotencyKey ?? (req.headers["x-idempotency-key"] as string | undefined),
        actor,
      );
      res.json({ data });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.delete("/:id", async (req: Request, res: Response) => {
    const identifier = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!identifier) {
      res.status(400).json({ error: "invalid_customer_id" });
      return;
    }

    try {
      const data = await service.deactivate(identifier);
      res.json({
        data,
        message:
          env.CUSTOMER_DATA_SOURCE === "mock"
            ? "Customer deleted from mock state."
            : "Customer deactivated.",
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}

const customerRepository =
  env.CUSTOMER_DATA_SOURCE === "mock"
    ? new MockCustomerRepository()
    : new PrismaCustomerRepository();

export const customersRouter = createCustomersRouter(customerRepository);
