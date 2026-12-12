import { Prisma } from "@prisma/client";
import { ProvisioningService, ProvisioningServiceError } from "./provisioning.service.js";

import type {
  CustomerInput,
  CustomerListQuery,
  CustomerRepository,
  CustomerUpdateInput,
  CustomerView,
} from "./customer.types.js";

export class CustomerServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "CustomerServiceError";
  }
}

export class CustomerService {
  private readonly provisioning = new ProvisioningService();

  constructor(private readonly repository: CustomerRepository) {}

  list(query: CustomerListQuery) {
    return this.repository.list(query);
  }

  async get(identifier: string) {
    const customer = await this.repository.findByIdOrBusinessId(identifier);
    if (!customer) {
      throw new CustomerServiceError("Customer not found.", 404, "customer_not_found");
    }
    return customer;
  }

  async create(input: CustomerInput): Promise<CustomerView> {
    if (await this.repository.findByBusinessId(input.businessId)) {
      throw new CustomerServiceError(
        "A customer with this business ID already exists.",
        409,
        "duplicate_business_id",
      );
    }

    try {
      return await this.repository.create(input);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = error.meta?.target;
        const targetText = Array.isArray(target) ? target.join(" ") : String(target ?? "");
        const isBusinessIdConflict = targetText.includes("business_id");
        throw new CustomerServiceError(
          isBusinessIdConflict
            ? "A customer with this business ID already exists."
            : "Customer data conflicts with an existing record.",
          409,
          isBusinessIdConflict ? "duplicate_business_id" : "customer_conflict",
        );
      }
      throw error;
    }
  }

  async update(identifier: string, input: CustomerUpdateInput): Promise<CustomerView> {
    const customer = await this.repository.update(identifier, input);
    if (!customer) {
      throw new CustomerServiceError("Customer not found.", 404, "customer_not_found");
    }
    return customer;
  }

  async deactivate(identifier: string): Promise<CustomerView> {
    const customer = await this.repository.deactivate(identifier);
    if (!customer) {
      throw new CustomerServiceError("Customer not found.", 404, "customer_not_found");
    }
    return customer;
  }

  async changeServicePackage(
    customerIdentifier: string,
    customerServiceId: string,
    websitePackageId: string,
    idempotencyKey?: string,
    actor?: { employeeId: string; fullName: string },
  ) {
    const target = await this.repository.getServicePackageTarget(
      customerIdentifier,
      customerServiceId,
      websitePackageId,
    );
    if (!target) {
      throw new CustomerServiceError(
        "Customer service or active package not found.",
        404,
        "service_or_package_not_found",
      );
    }
    try {
      return await this.provisioning.changePackage({
        customerId: target.customerId,
        customerServiceId: target.customerServiceId,
        packageName: target.packageName,
        speed: target.speed,
        websitePackageId: target.websitePackageId,
        idempotencyKey,
        actor,
      });
    } catch (error) {
      if (error instanceof ProvisioningServiceError) {
        throw new CustomerServiceError(error.message, error.statusCode, error.code);
      }
      throw error;
    }
  }
}
