import { AuditAction } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";
import { radiusAaaCache } from "./radius-aaa-cache.service.js";

export class ProvisioningServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "provisioning_error",
  ) {
    super(message);
    this.name = "ProvisioningServiceError";
  }
}

export type ActivateServiceInput = {
  customerServiceId: string;
  subscriptionId?: string | null;
  radiusProfileId?: string | null;
  username?: string | null;
  pppoeUsername?: string | null;
  idempotencyKey?: string | null;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

export function deterministicPppoeUsername(customerId: string, customerServiceId: string): string {
  return `pppoe-${customerId}-${customerServiceId}`;
}

export type SuspendServiceInput = {
  customerId: string;
  customerServiceId?: string | null;
  reason?: string;
  idempotencyKey?: string | null;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

export type ReactivateServiceInput = {
  customerId: string;
  customerServiceId?: string | null;
  reason?: string;
  idempotencyKey?: string | null;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

export type ChangePackageInput = {
  customerId?: string;
  customerServiceId: string;
  packageName: string;
  speed?: string | null;
  websitePackageId?: string | null;
  radiusProfileId?: string | null;
  idempotencyKey?: string | null;
  actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">;
};

export type ServiceInconsistency = {
  customerId: string;
  customerName: string;
  issue: string;
  details: Record<string, unknown>;
};

export class ProvisioningService {
  private async checkIdempotency(
    key: string | null | undefined,
    expected: {
      action: string;
      customerId?: string;
      customerServiceId?: string | null;
      packageName?: string;
    },
  ) {
    if (!key) return null;
    const existing = await prisma.provisioningTask.findUnique({
      where: { idempotency_key: key },
    });
    if (
      existing &&
      (existing.action !== expected.action ||
        (expected.customerId !== undefined && existing.customer_id !== expected.customerId) ||
        (expected.customerServiceId !== undefined &&
          existing.customer_service_id !== expected.customerServiceId) ||
        (expected.packageName !== undefined &&
          (!existing.payload ||
            typeof existing.payload !== "object" ||
            Array.isArray(existing.payload) ||
            existing.payload["newPackage"] !== expected.packageName)))
    ) {
      throw new ProvisioningServiceError(
        "Idempotency key was already used for a different provisioning request.",
        409,
        "idempotency_key_conflict",
      );
    }
    return existing;
  }

  async activateService(input: ActivateServiceInput) {
    const explicitUsername = input.pppoeUsername?.trim() || input.username?.trim() || null;
    if (
      input.pppoeUsername?.trim() &&
      input.username?.trim() &&
      input.pppoeUsername.trim() !== input.username.trim()
    ) {
      throw new ProvisioningServiceError(
        "pppoeUsername and username must identify the same RADIUS account.",
        400,
        "radius_username_conflict",
      );
    }
    const existingTask = await this.checkIdempotency(input.idempotencyKey, {
      action: "ACTIVATE",
      customerServiceId: input.customerServiceId,
    });
    if (existingTask) {
      return { task: existingTask, alreadyProcessed: true };
    }

    const service = await prisma.customerService.findUnique({
      where: { id: input.customerServiceId },
      include: {
        customer: true,
      },
    });

    if (!service) {
      throw new ProvisioningServiceError("Customer service not found.", 404, "service_not_found");
    }
    if (service.deletedAt || service.status === "TERMINATED") {
      throw new ProvisioningServiceError(
        "Terminated or deleted customer services cannot be activated.",
        409,
        "service_activation_denied",
      );
    }

    const taskId = `PRV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const username =
      explicitUsername ?? deterministicPppoeUsername(service.customer_id, service.id);
    const subscriptionId = input.subscriptionId ?? service.subscription_id;

    const result = await prisma.$transaction(async (tx) => {
      const lockedService = await tx.$queryRaw<
        Array<{ id: string; deleted_at: Date | null; status: string }>
      >`SELECT "id", "deleted_at", "status" FROM "CustomerService" WHERE "id" = ${service.id} FOR UPDATE`;
      if (
        lockedService.length !== 1 ||
        lockedService[0].deleted_at !== null ||
        lockedService[0].status !== "PENDING_ACTIVATION"
      ) {
        throw new ProvisioningServiceError(
          "Only a live pending service can be activated.",
          409,
          "service_activation_denied",
        );
      }
      const radiusUser = await tx.radiusUser.findFirst({
        where: {
          customer_id: service.customer_id,
          deletedAt: null,
          username,
        },
      });
      if (!radiusUser || !radiusUser.password_hash) {
        throw new ProvisioningServiceError(
          explicitUsername
            ? "The supplied RADIUS username is not configured for this customer."
            : "Create the service-scoped RADIUS identity with credentials before activating this service.",
          409,
          explicitUsername ? "radius_user_mismatch" : "radius_user_not_configured",
        );
      }
      const competingEntitlement = await tx.radiusEntitlement.findFirst({
        where: {
          radius_user_id: radiusUser.id,
          customer_service_id: { not: service.id },
          state: { not: "TERMINATED" },
        },
        select: { id: true },
      });
      if (competingEntitlement) {
        throw new ProvisioningServiceError(
          "This RADIUS identity is already bound to another customer service.",
          409,
          "radius_user_already_bound",
        );
      }

      const profileId = input.radiusProfileId ?? radiusUser.radius_profile_id;
      if (!profileId) {
        throw new ProvisioningServiceError(
          "Assign an active RADIUS profile before activating this service.",
          409,
          "radius_profile_required",
        );
      }
      const profile = await tx.radiusProfile.findFirst({
        where: { id: profileId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!profile) {
        throw new ProvisioningServiceError(
          "The assigned RADIUS profile does not exist or is inactive.",
          409,
          "radius_profile_unavailable",
        );
      }

      if (subscriptionId) {
        const subscription = await tx.subscription.findFirst({
          where: {
            id: subscriptionId,
            customer_id: service.customer_id,
            ...(service.subscription_id ? { id: service.subscription_id } : {}),
          },
          select: { id: true },
        });
        if (!subscription) {
          throw new ProvisioningServiceError(
            "Subscription not found for this customer service.",
            404,
            "subscription_not_found",
          );
        }
      }

      // 1. Activate CustomerService
      const updatedService = await tx.customerService.update({
        where: { id: service.id },
        data: {
          status: "ACTIVE",
          start_date: service.start_date ?? new Date(),
          ...(!service.subscription_id && subscriptionId
            ? { subscription_id: subscriptionId }
            : {}),
        },
      });

      // 2. Activate Customer
      await tx.customer.update({
        where: { id: service.customer_id },
        data: {
          status: "ACTIVE",
          billing_status: "CURRENT",
        },
      });

      // 3. Activate associated Subscriptions
      if (subscriptionId) {
        await tx.subscription.update({
          where: { id: subscriptionId },
          data: { status: "ACTIVE", start_date: new Date() },
        });
      }

      // 4. Activate the configured RADIUS identity.
      await tx.radiusUser.update({
        where: { id: radiusUser.id },
        data: { status: "ACTIVE", radius_profile_id: profileId },
      });

      // 5. Activate or create RadiusEntitlement
      const entitlement = await tx.radiusEntitlement.findFirst({
        where: { customer_service_id: service.id },
      });
      if (entitlement && entitlement.radius_user_id !== radiusUser.id) {
        throw new ProvisioningServiceError(
          "This customer service is already bound to a different RADIUS identity.",
          409,
          "service_radius_user_mismatch",
        );
      }

      if (entitlement) {
        await tx.radiusEntitlement.update({
          where: { id: entitlement.id },
          data: {
            state: "ACTIVE",
            customer_id: service.customer_id,
            customer_service_id: service.id,
            subscription_id: subscriptionId,
            radius_user_id: radiusUser.id,
            radius_profile_id: profileId,
            effective_from: new Date(),
            reason: "Service activated",
          },
        });
      } else {
        await tx.radiusEntitlement.create({
          data: {
            business_id: `ENT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
            customer_id: service.customer_id,
            customer_service_id: service.id,
            subscription_id: subscriptionId,
            radius_user_id: radiusUser.id,
            radius_profile_id: profileId,
            state: "ACTIVE",
            reason: "Service activated",
            effective_from: new Date(),
          },
        });
      }

      // 6. Queue external provisioning only after local RADIUS state is ready.
      const task = await tx.provisioningTask.create({
        data: {
          business_id: taskId,
          customer_id: service.customer_id,
          customer_service_id: service.id,
          action: "ACTIVATE",
          status: "PENDING",
          idempotency_key: input.idempotencyKey ?? null,
          payload: {
            serviceId: service.id,
            subscriptionId,
            username,
            profileId,
          },
        },
      });

      // 7. Audit log
      if (input.actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: input.actor.employeeId,
            actor_name: input.actor.fullName,
            action: AuditAction.STATUS_CHANGE,
            module: "provisioning",
            entity_type: "SERVICE_ACTIVATION",
            entity_id: service.id,
            new_value: { status: "ACTIVE", customerId: service.customer_id },
            reason: "Activated customer service and AAA entitlement",
          },
        });
      }

      return { task, service: updatedService };
    });

    await radiusAaaCache.refreshForService(service.id).catch(() => undefined);
    return result;
  }

  async suspendService(input: SuspendServiceInput) {
    const existingTask = await this.checkIdempotency(input.idempotencyKey, {
      action: "SUSPEND",
      customerId: input.customerId,
      customerServiceId: input.customerServiceId ?? null,
    });
    if (existingTask) {
      return {
        customerId: input.customerId,
        status: "SUSPENDED",
        task: existingTask,
        alreadyProcessed: true,
      };
    }
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
      include: {
        services: true,
        subscriptions: true,
        radius_users: true,
        radius_entitlements: true,
      },
    });

    if (!customer) {
      throw new ProvisioningServiceError("Customer not found.", 404, "customer_not_found");
    }
    if (
      input.customerServiceId &&
      !customer.services.some((service) => service.id === input.customerServiceId)
    ) {
      throw new ProvisioningServiceError(
        "Customer service does not belong to this customer.",
        404,
        "service_not_found",
      );
    }

    const taskId = `PRV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    const selectedService = input.customerServiceId
      ? customer.services.find((entry) => entry.id === input.customerServiceId)
      : null;

    // Perform database updates transactionally
    await prisma.$transaction(async (tx) => {
      const serviceWhere = selectedService
        ? { id: selectedService.id }
        : { customer_id: customer.id };
      await tx.customerService.updateMany({
        where: serviceWhere,
        data: { status: "SUSPENDED" },
      });

      if (selectedService) {
        const activeServiceCount = await tx.customerService.count({
          where: { customer_id: customer.id, status: { not: "SUSPENDED" } },
        });
        await tx.customer.update({
          where: { id: customer.id },
          data: {
            status: activeServiceCount > 0 ? "ACTIVE" : "SUSPENDED",
            billing_status: activeServiceCount > 0 ? "CURRENT" : "SUSPENDED",
          },
        });
        if (selectedService.subscription_id) {
          await tx.subscription.update({
            where: { id: selectedService.subscription_id },
            data: { status: "SUSPENDED" },
          });
        }
      } else {
        await tx.customer.update({
          where: { id: customer.id },
          data: { status: "SUSPENDED", billing_status: "SUSPENDED" },
        });
        await tx.subscription.updateMany({
          where: { customer_id: customer.id },
          data: { status: "SUSPENDED" },
        });
      }

      const radiusUserWhere = selectedService
        ? {
            customer_id: customer.id,
            entitlements: { some: { customer_service_id: selectedService.id } },
          }
        : { customer_id: customer.id };
      await tx.radiusUser.updateMany({
        where: radiusUserWhere,
        data: { status: "SUSPENDED" },
      });

      await tx.radiusEntitlement.updateMany({
        where: selectedService
          ? { customer_service_id: selectedService.id }
          : { customer_id: customer.id },
        data: { state: "SUSPENDED", reason: input.reason ?? "Service suspended" },
      });

      await tx.provisioningTask.create({
        data: {
          business_id: taskId,
          customer_id: customer.id,
          customer_service_id: input.customerServiceId ?? null,
          action: "SUSPEND",
          status: "PENDING",
          idempotency_key: input.idempotencyKey ?? null,
          payload: { reason: input.reason ?? "Suspended for billing/policy" },
        },
      });

      if (input.actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: input.actor.employeeId,
            actor_name: input.actor.fullName,
            action: AuditAction.STATUS_CHANGE,
            module: "provisioning",
            entity_type: "SERVICE_SUSPENSION",
            entity_id: customer.id,
            reason: input.reason ?? "Customer service suspended",
          },
        });
      }
    });

    if (selectedService) {
      await radiusAaaCache.refreshForService(selectedService.id).catch(() => undefined);
    } else {
      await radiusAaaCache.refreshForCustomer(customer.id).catch(() => undefined);
    }
    return { customerId: customer.id, status: "SUSPENDED" };
  }

  async reactivateService(input: ReactivateServiceInput) {
    const existingTask = await this.checkIdempotency(input.idempotencyKey, {
      action: "REACTIVATE",
      customerId: input.customerId,
      customerServiceId: input.customerServiceId ?? null,
    });
    if (existingTask) {
      return {
        customerId: input.customerId,
        status: "ACTIVE",
        task: existingTask,
        alreadyProcessed: true,
      };
    }
    const customer = await prisma.customer.findUnique({
      where: { id: input.customerId },
      include: {
        services: true,
        radius_users: true,
      },
    });

    if (!customer) {
      throw new ProvisioningServiceError("Customer not found.", 404, "customer_not_found");
    }
    if (
      input.customerServiceId &&
      !customer.services.some((service) => service.id === input.customerServiceId)
    ) {
      throw new ProvisioningServiceError(
        "Customer service does not belong to this customer.",
        404,
        "service_not_found",
      );
    }

    const selectedService = input.customerServiceId
      ? customer.services.find((entry) => entry.id === input.customerServiceId)
      : null;
    const reactivatableServices = customer.services.filter(
      (service) => !service.deletedAt && service.status === "SUSPENDED",
    );
    if (
      (selectedService && (selectedService.deletedAt || selectedService.status !== "SUSPENDED")) ||
      (!selectedService && reactivatableServices.length === 0)
    ) {
      throw new ProvisioningServiceError(
        "Only non-deleted suspended services can be reactivated.",
        409,
        "service_not_reactivatable",
      );
    }
    const reactivatableServiceIds = selectedService
      ? [selectedService.id]
      : reactivatableServices.map(({ id }) => id);
    const taskId = `PRV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    await prisma.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: customer.id },
        data: { status: "ACTIVE", billing_status: "CURRENT" },
      });

      const serviceWhere = selectedService
        ? { id: selectedService.id, deletedAt: null, status: "SUSPENDED" as const }
        : {
            customer_id: customer.id,
            id: { in: reactivatableServiceIds },
            status: "SUSPENDED" as const,
            deletedAt: null,
          };
      await tx.customerService.updateMany({
        where: serviceWhere,
        data: { status: "ACTIVE" },
      });

      if (selectedService) {
        if (selectedService.subscription_id) {
          await tx.subscription.update({
            where: { id: selectedService.subscription_id },
            data: { status: "ACTIVE" },
          });
        }
      } else {
        await tx.subscription.updateMany({
          where: { customer_id: customer.id, status: "SUSPENDED" },
          data: { status: "ACTIVE" },
        });
      }

      const radiusUserWhere = selectedService
        ? {
            customer_id: customer.id,
            entitlements: { some: { customer_service_id: selectedService.id } },
          }
        : {
            customer_id: customer.id,
            entitlements: { some: { customer_service_id: { in: reactivatableServiceIds } } },
          };
      await tx.radiusUser.updateMany({
        where: radiusUserWhere,
        data: { status: "ACTIVE" },
      });

      await tx.radiusEntitlement.updateMany({
        where: selectedService
          ? { customer_service_id: selectedService.id }
          : {
              customer_id: customer.id,
              customer_service_id: { in: reactivatableServiceIds },
              state: "SUSPENDED",
            },
        data: { state: "ACTIVE", reason: input.reason ?? "Payment / reactivation received" },
      });

      await tx.provisioningTask.create({
        data: {
          business_id: taskId,
          customer_id: customer.id,
          customer_service_id: input.customerServiceId ?? null,
          action: "REACTIVATE",
          status: "PENDING",
          idempotency_key: input.idempotencyKey ?? null,
          payload: { reason: input.reason ?? "Reactivated after payment" },
        },
      });

      if (input.actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: input.actor.employeeId,
            actor_name: input.actor.fullName,
            action: AuditAction.STATUS_CHANGE,
            module: "provisioning",
            entity_type: "SERVICE_REACTIVATION",
            entity_id: customer.id,
            reason: input.reason ?? "Customer service reactivated",
          },
        });
      }
    });

    if (selectedService) {
      await radiusAaaCache.refreshForService(selectedService.id).catch(() => undefined);
    } else {
      await radiusAaaCache.refreshForCustomer(customer.id).catch(() => undefined);
    }
    return { customerId: customer.id, status: "ACTIVE" };
  }

  async changePackage(input: ChangePackageInput) {
    const existingTask = await this.checkIdempotency(input.idempotencyKey, {
      action: "CHANGE_PACKAGE",
      customerServiceId: input.customerServiceId,
      packageName: input.packageName,
    });
    if (existingTask) {
      return {
        customerServiceId: input.customerServiceId,
        packageName: input.packageName,
        task: existingTask,
        alreadyProcessed: true,
      };
    }
    const service = await prisma.customerService.findUnique({
      where: { id: input.customerServiceId },
    });
    if (!service) {
      throw new ProvisioningServiceError("Customer service not found.", 404, "service_not_found");
    }
    if (input.customerId && service.customer_id !== input.customerId) {
      throw new ProvisioningServiceError("Customer service not found.", 404, "service_not_found");
    }
    if (service.deletedAt || service.status === "TERMINATED") {
      throw new ProvisioningServiceError(
        "A terminated service cannot change packages.",
        409,
        "service_not_active",
      );
    }

    const taskId = `PRV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    await prisma.$transaction(async (tx) => {
      // 1. Update customer service
      await tx.customerService.update({
        where: { id: service.id },
        data: { package_name: input.packageName },
      });

      // Package changes are scoped to this service. Updating every active customer
      // package would accidentally terminate or reconfigure unrelated services.

      // 3. Update the selected service subscription
      if (service.subscription_id) {
        await tx.subscription.update({
          where: { id: service.subscription_id },
          data: {
            package_name: input.packageName,
            ...(input.websitePackageId ? { website_package_id: input.websitePackageId } : {}),
          },
        });
      }

      // 4. Update entitlement profile if specified
      if (input.radiusProfileId) {
        await tx.radiusEntitlement.updateMany({
          where: { customer_service_id: service.id },
          data: {
            radius_profile_id: input.radiusProfileId,
            reason: `Package changed to ${input.packageName}`,
          },
        });
      }

      const speedMbps = input.speed
        ? Number.parseInt(String(input.speed).match(/(\d+)/)?.[1] ?? "", 10)
        : Number.NaN;
      await tx.provisioningTask.create({
        data: {
          business_id: taskId,
          customer_id: service.customer_id,
          customer_service_id: service.id,
          action: "CHANGE_PACKAGE",
          status: "PENDING",
          idempotency_key: input.idempotencyKey ?? null,
          payload: {
            newPackage: input.packageName,
            speed: input.speed,
            ...(Number.isFinite(speedMbps) && speedMbps > 0
              ? { download_mbps: speedMbps, upload_mbps: speedMbps }
              : {}),
            profileId: input.radiusProfileId,
          },
        },
      });

      if (input.actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: input.actor.employeeId,
            actor_name: input.actor.fullName,
            action: AuditAction.UPDATE,
            module: "provisioning",
            entity_type: "PACKAGE_CHANGE",
            entity_id: service.id,
            old_value: { packageName: service.package_name },
            new_value: { packageName: input.packageName },
            reason: `Changed package to ${input.packageName}`,
          },
        });
      }
    });

    await radiusAaaCache.refreshForService(service.id).catch(() => undefined);
    return { customerServiceId: service.id, packageName: input.packageName };
  }

  // ==================== RECONCILIATION & AUDIT ====================

  async detectInconsistencies(customerId?: string): Promise<ServiceInconsistency[]> {
    const where = customerId ? { id: customerId } : {};
    const customers = await prisma.customer.findMany({
      where,
      include: {
        services: true,
        subscriptions: true,
        radius_users: true,
        radius_entitlements: true,
      },
    });

    const issues: ServiceInconsistency[] = [];

    for (const cust of customers) {
      // 1. Check Customer status vs Service status
      for (const s of cust.services) {
        if (cust.status === "ACTIVE" && s.status === "SUSPENDED") {
          issues.push({
            customerId: cust.id,
            customerName: cust.name,
            issue: "CUSTOMER_ACTIVE_SERVICE_SUSPENDED",
            details: { serviceId: s.id, serviceStatus: s.status, customerStatus: cust.status },
          });
        } else if (cust.status === "SUSPENDED" && s.status === "ACTIVE") {
          issues.push({
            customerId: cust.id,
            customerName: cust.name,
            issue: "CUSTOMER_SUSPENDED_SERVICE_ACTIVE",
            details: { serviceId: s.id, serviceStatus: s.status, customerStatus: cust.status },
          });
        }
      }

      // 2. Check Customer status vs RadiusEntitlement
      for (const ent of cust.radius_entitlements) {
        if (cust.status === "ACTIVE" && ent.state === "SUSPENDED") {
          issues.push({
            customerId: cust.id,
            customerName: cust.name,
            issue: "CUSTOMER_ACTIVE_ENTITLEMENT_SUSPENDED",
            details: { entitlementId: ent.id, state: ent.state, customerStatus: cust.status },
          });
        } else if (cust.status === "SUSPENDED" && ent.state === "ACTIVE") {
          issues.push({
            customerId: cust.id,
            customerName: cust.name,
            issue: "CUSTOMER_SUSPENDED_ENTITLEMENT_ACTIVE",
            details: { entitlementId: ent.id, state: ent.state, customerStatus: cust.status },
          });
        }
      }

      // 3. Check Customer status vs RadiusUser
      for (const ru of cust.radius_users) {
        if (cust.status === "SUSPENDED" && ru.status === "ACTIVE") {
          issues.push({
            customerId: cust.id,
            customerName: cust.name,
            issue: "CUSTOMER_SUSPENDED_RADIUS_USER_ACTIVE",
            details: { radiusUserId: ru.id, status: ru.status },
          });
        }
      }
    }

    return issues;
  }

  async reconcileCustomer(
    customerId: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        services: true,
        subscriptions: true,
        radius_users: true,
        radius_entitlements: true,
        invoices: {
          where: { status: { in: ["DUE", "REMINDER", "GRACE_PERIOD", "SUSPENDED"] } },
        },
      },
    });

    if (!customer) {
      throw new ProvisioningServiceError("Customer not found.", 404, "customer_not_found");
    }

    // Determine target status from billing: if has SUSPENDED invoice, should be SUSPENDED; else ACTIVE
    const hasSuspendedInvoice = customer.invoices.some((inv) => inv.status === "SUSPENDED");
    const targetStatus = hasSuspendedInvoice ? "SUSPENDED" : "ACTIVE";

    await prisma.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: customer.id },
        data: {
          status: targetStatus === "SUSPENDED" ? "SUSPENDED" : customer.status,
          billing_status: hasSuspendedInvoice ? "SUSPENDED" : "CURRENT",
        },
      });

      await tx.customerService.updateMany({
        where: { customer_id: customer.id },
        data: { status: targetStatus },
      });

      await tx.subscription.updateMany({
        where: { customer_id: customer.id },
        data: { status: targetStatus },
      });

      await tx.radiusUser.updateMany({
        where: { customer_id: customer.id },
        data: { status: targetStatus },
      });

      await tx.radiusEntitlement.updateMany({
        where: { customer_id: customer.id },
        data: { state: targetStatus, reason: "State reconciled with billing" },
      });

      if (actor?.employeeId) {
        await tx.auditLog.create({
          data: {
            actor_id: actor.employeeId,
            actor_name: actor.fullName,
            action: AuditAction.UPDATE,
            module: "provisioning",
            entity_type: "RECONCILIATION",
            entity_id: customer.id,
            reason: `Reconciled customer state to ${targetStatus}`,
          },
        });
      }
    });

    await radiusAaaCache.refreshForCustomer(customer.id).catch(() => undefined);
    return { customerId: customer.id, reconciledStatus: targetStatus };
  }

  async listTasks(query?: { customerId?: string; status?: string; limit?: number }) {
    const where: any = {};
    if (query?.customerId) where.customer_id = query.customerId;
    if (query?.status) where.status = query.status;

    return prisma.provisioningTask.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query?.limit ?? 50,
    });
  }

  async retryTask(
    identifier: string,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    const task = await prisma.provisioningTask.findFirst({
      where: { OR: [{ id: identifier }, { business_id: identifier }] },
    });
    if (!task) {
      throw new ProvisioningServiceError("Provisioning task not found.", 404, "task_not_found");
    }
    if (!["FAILED", "BLOCKED"].includes(task.status)) {
      throw new ProvisioningServiceError(
        `Only FAILED or BLOCKED tasks can be retried (current: ${task.status}).`,
        409,
        "task_not_retryable",
      );
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const changed = await transaction.provisioningTask.updateMany({
        where: { id: task.id, status: task.status },
        data: {
          status: "PENDING",
          retry_count: 0,
          next_retry_at: null,
          locked_until: null,
          completed_at: null,
          error_message: null,
          result_message: null,
        },
      });
      if (changed.count !== 1) {
        throw new ProvisioningServiceError(
          "Provisioning task changed while being retried.",
          409,
          "task_not_retryable",
        );
      }
      await transaction.auditLog.create({
        data: {
          actor_id: actor?.employeeId,
          actor_name: actor?.fullName ?? "Provisioning operator",
          action: AuditAction.STATUS_CHANGE,
          module: "provisioning",
          entity_type: "TASK_REQUEUED",
          entity_id: task.id,
          old_value: { status: task.status, retryCount: task.retry_count },
          new_value: { status: "PENDING", retryCount: 0 },
          reason: "Provisioning task manually requeued after operator review.",
        },
      });
      return transaction.provisioningTask.findUniqueOrThrow({ where: { id: task.id } });
    });
    return updated;
  }
}

export const provisioningService = new ProvisioningService();
