import { randomUUID } from "node:crypto";
import {
  AuditAction,
  ConnectionRequestStatus,
  CustomerType,
  LeadStatus,
  Prisma,
  type Customer,
} from "@prisma/client";

import { prisma } from "../database/prisma.js";
import type { AuthenticatedEmployee } from "./auth.types.js";

const transitions: Record<ConnectionRequestStatus, readonly ConnectionRequestStatus[]> = {
  RECEIVED: ["UNDER_REVIEW", "REJECTED"],
  UNDER_REVIEW: ["APPROVED", "REJECTED"],
  APPROVED: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["INSTALLING", "CANCELLED"],
  INSTALLING: ["COMPLETED"],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

function businessId(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

export class ConnectionRequestServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "ConnectionRequestServiceError";
  }
}

export type PublicConnectionRequestInput = {
  name: string;
  mobile: string;
  email?: string;
  customerType: CustomerType;
  area: string;
  address: string;
  packageId?: string;
  packageName?: string;
  preferredInstallationAt?: Date;
  message?: string;
};

export type ConnectionRequestUpdateInput = {
  workflowStatus?: ConnectionRequestStatus;
  assignedPopId?: string | null;
  assignedTechnicianId?: string | null;
  preferredInstallationAt?: Date | null;
};

export class ConnectionRequestService {
  async create(input: PublicConnectionRequestInput) {
    const requestId = businessId("CON");
    const leadId = businessId("LEAD");
    const notes = [input.message?.trim() ? `Message: ${input.message.trim()}` : ""]
      .filter(Boolean)
      .join("\n");

    return prisma.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          business_id: leadId,
          name: input.name,
          mobile: input.mobile,
          email: input.email,
          source: "Website",
          type: input.customerType,
          area: input.area,
          notes: notes || null,
          status: LeadStatus.NEW,
          history: {
            create: { status: LeadStatus.NEW, note: "Website connection request received." },
          },
        },
        select: { id: true, business_id: true },
      });

      const connectionRequest = await tx.connectionRequest.create({
        data: {
          business_id: requestId,
          lead_id: lead.id,
          requested_package_id: input.packageId ?? null,
          requested_package_name: input.packageName ?? null,
          installation_address: input.address,
          preferred_installation_at: input.preferredInstallationAt ?? null,
        },
        select: { id: true, business_id: true, workflow_status: true },
      });

      return {
        ...connectionRequest,
        lead_business_id: lead.business_id,
      };
    });
  }

  async list() {
    return prisma.connectionRequest.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        lead: {
          select: {
            business_id: true,
            name: true,
            mobile: true,
            email: true,
            type: true,
            area: true,
          },
        },
        assigned_pop: { select: { id: true, name: true } },
        assigned_technician: { select: { id: true, name: true } },
        customer_service: { select: { id: true, customer_id: true, status: true } },
      },
    });
  }

  async update(
    identifier: string,
    input: ConnectionRequestUpdateInput,
    actor?: Pick<AuthenticatedEmployee, "employeeId" | "fullName">,
  ) {
    return prisma.$transaction(
      async (tx) => {
        const request = await tx.connectionRequest.findFirst({
          where: { OR: [{ id: identifier }, { business_id: identifier }] },
          include: { lead: true },
        });
        if (!request) {
          throw new ConnectionRequestServiceError(
            "Connection request was not found.",
            404,
            "connection_request_not_found",
          );
        }

        if (
          request.workflow_status === ConnectionRequestStatus.COMPLETED &&
          input.workflowStatus === ConnectionRequestStatus.COMPLETED
        ) {
          return request;
        }

        const nextStatus = input.workflowStatus ?? request.workflow_status;
        if (
          nextStatus !== request.workflow_status &&
          !transitions[request.workflow_status].includes(nextStatus)
        ) {
          throw new ConnectionRequestServiceError(
            `A connection request cannot move from ${request.workflow_status} to ${nextStatus}.`,
            409,
            "invalid_connection_request_transition",
          );
        }

        const assignedPopId =
          input.assignedPopId === undefined ? request.assigned_pop_id : input.assignedPopId;
        const assignedTechnicianId =
          input.assignedTechnicianId === undefined
            ? request.assigned_technician_id
            : input.assignedTechnicianId;
        const preferredInstallationAt =
          input.preferredInstallationAt === undefined
            ? request.preferred_installation_at
            : input.preferredInstallationAt;

        if (assignedPopId && !(await tx.pop.findUnique({ where: { id: assignedPopId } }))) {
          throw new ConnectionRequestServiceError(
            "Assigned POP was not found.",
            404,
            "pop_not_found",
          );
        }
        if (
          assignedTechnicianId &&
          !(await tx.technician.findUnique({ where: { id: assignedTechnicianId } }))
        ) {
          throw new ConnectionRequestServiceError(
            "Assigned technician was not found.",
            404,
            "technician_not_found",
          );
        }

        if (["SCHEDULED", "INSTALLING", "COMPLETED"].includes(nextStatus)) {
          if (!assignedPopId || !assignedTechnicianId || !preferredInstallationAt) {
            throw new ConnectionRequestServiceError(
              "Assign a POP and technician and set an installation date before scheduling.",
              400,
              "installation_assignment_required",
            );
          }
        }

        let customerServiceId = request.customer_service_id;
        let installationCompletedAt = request.installation_completed_at;
        if (nextStatus === "COMPLETED") {
          if (!request.lead.type) {
            throw new ConnectionRequestServiceError(
              "The lead must have a customer type before installation can be completed.",
              409,
              "customer_type_required",
            );
          }
          if (request.lead.status === LeadStatus.LOST) {
            throw new ConnectionRequestServiceError(
              "A lost lead cannot be completed as a connection.",
              409,
              "lost_lead_cannot_be_completed",
            );
          }
          const customer = await this.findOrCreateCustomer(
            tx,
            request.lead,
            request.installation_address,
          );
          const service = await tx.customerService.create({
            data: {
              customer_id: customer.id,
              service_type: "INTERNET",
              package_name: request.requested_package_name,
              status: "PENDING_ACTIVATION",
            },
            select: { id: true },
          });
          customerServiceId = service.id;
          installationCompletedAt = new Date();

          if (request.lead.status !== LeadStatus.WON) {
            await tx.leadStatusHistory.create({
              data: {
                lead_id: request.lead_id,
                status: LeadStatus.WON,
                note: "Connection installed; customer profile and service created.",
              },
            });
          }
          await tx.lead.update({
            where: { id: request.lead_id },
            data: { status: LeadStatus.WON, customer_id: customer.id },
          });
          await tx.communicationLog.updateMany({
            where: { lead_id: request.lead_id, customer_id: null },
            data: { customer_id: customer.id },
          });
          await tx.provisioningTask.create({
            data: {
              business_id: businessId("PRV"),
              customer_id: customer.id,
              customer_service_id: service.id,
              action: "ACTIVATE",
              status: "PENDING",
              idempotency_key: `connection-request:${request.id}`,
              payload: {
                connectionRequestId: request.business_id,
                packageId: request.requested_package_id,
                packageName: request.requested_package_name,
                followUpRequired: "Configure credentials/profile and confirm NAS activation.",
              },
            },
          });
        }

        const updated = await tx.connectionRequest.update({
          where: { id: request.id },
          data: {
            workflow_status: nextStatus,
            assigned_pop_id: assignedPopId,
            assigned_technician_id: assignedTechnicianId,
            preferred_installation_at: preferredInstallationAt,
            customer_service_id: customerServiceId,
            installation_completed_at: installationCompletedAt,
          },
          include: {
            lead: { select: { business_id: true, name: true, mobile: true, email: true } },
            assigned_pop: { select: { id: true, name: true } },
            assigned_technician: { select: { id: true, name: true } },
            customer_service: { select: { id: true, customer_id: true, status: true } },
          },
        });
        if (
          input.workflowStatus ||
          input.assignedPopId !== undefined ||
          input.assignedTechnicianId !== undefined ||
          input.preferredInstallationAt !== undefined
        ) {
          await tx.auditLog.create({
            data: {
              actor_id: actor?.employeeId,
              actor_name: actor?.fullName,
              action: input.workflowStatus ? AuditAction.STATUS_CHANGE : AuditAction.UPDATE,
              module: "connection_requests",
              entity_type: "CONNECTION_REQUEST",
              entity_id: request.id,
              old_value: {
                workflowStatus: request.workflow_status,
                assignedPopId: request.assigned_pop_id,
                assignedTechnicianId: request.assigned_technician_id,
              },
              new_value: {
                workflowStatus: updated.workflow_status,
                assignedPopId: updated.assigned_pop_id,
                assignedTechnicianId: updated.assigned_technician_id,
              },
            },
          });
        }
        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async findOrCreateCustomer(
    tx: Prisma.TransactionClient,
    lead: {
      customer_id: string | null;
      business_id: string;
      name: string;
      mobile: string | null;
      email: string | null;
      type: CustomerType | null;
      area: string | null;
    },
    installationAddress: string,
  ) {
    let customer: Customer | null = null;
    if (lead.customer_id) {
      customer = await tx.customer.findUnique({ where: { id: lead.customer_id } });
    }

    customer ??= await tx.customer.findFirst({
      where: {
        type: lead.type ?? undefined,
        deletedAt: null,
        OR: [
          ...(lead.email ? [{ email: { equals: lead.email, mode: "insensitive" as const } }] : []),
          ...(lead.mobile ? [{ mobile: lead.mobile }] : []),
        ],
      },
    });

    customer ??= await tx.customer.create({
      data: {
        business_id: businessId("ALP"),
        type: lead.type ?? CustomerType.HOME,
        name: lead.name,
        mobile: lead.mobile,
        email: lead.email,
        status: "PENDING",
        ...(lead.type === CustomerType.CORPORATE
          ? {
              contacts: {
                create: {
                  name: lead.name,
                  email: lead.email,
                  mobile: lead.mobile,
                  is_primary: true,
                },
              },
            }
          : {}),
      },
    });

    const existingAddress = await tx.customerAddress.findFirst({
      where: { customer_id: customer.id, address_line_1: installationAddress },
      select: { id: true },
    });
    if (!existingAddress) {
      const existingPrimary = await tx.customerAddress.findFirst({
        where: { customer_id: customer.id, is_primary: true },
        select: { id: true },
      });
      await tx.customerAddress.create({
        data: {
          customer_id: customer.id,
          label: "Service address",
          address_line_1: installationAddress,
          area: lead.area,
          is_primary: !existingPrimary,
        },
      });
    }

    return customer;
  }
}
