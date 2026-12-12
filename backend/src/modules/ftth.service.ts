import { randomUUID } from "node:crypto";
import { AuditAction } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";
import { getOltDriver } from "../integrations/olt/index.js";
import type {
  AssignOnuInput,
  CreateOltInput,
  CreateOnuInput,
  CreatePonPortInput,
  CreateSplitterInput,
  ReleaseOnuInput,
  ReplaceOnuInput,
  UpdateOltInput,
} from "./ftth.types.js";

export class FtthServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "ftth_operation_failed",
  ) {
    super(message);
    this.name = "FtthServiceError";
  }
}

function normalizeSnmpIfIndex(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new FtthServiceError(
      "SNMP if-index must be a positive 31-bit integer.",
      400,
      "invalid_snmp_if_index",
    );
  }
  return value;
}

function normalizeSnmpProfile(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(normalized)) {
    throw new FtthServiceError(
      "SNMP profile must be a lowercase profile identifier.",
      400,
      "invalid_snmp_profile",
    );
  }
  return normalized;
}

export class FtthService {
  // ==================== OLT OPERATIONS ====================

  async listOlts() {
    const olts = await prisma.oltDevice.findMany({
      orderBy: [{ name: "asc" }],
      include: {
        pop: { select: { id: true, name: true, area: true } },
        _count: {
          select: {
            pon_ports: true,
            onus: true,
          },
        },
      },
    });
    return olts;
  }

  async getOlt(id: string) {
    const olt = await prisma.oltDevice.findUnique({
      where: { id },
      include: {
        pop: true,
        pon_ports: {
          orderBy: { port_index: "asc" },
          include: {
            _count: { select: { onus: true, splitters: true } },
          },
        },
        _count: { select: { onus: true } },
      },
    });
    if (!olt) {
      throw new FtthServiceError("OLT device not found.", 404, "olt_not_found");
    }
    return olt;
  }

  async createOlt(input: CreateOltInput, performedById?: string | null) {
    const name = input.name.trim();
    if (!name) {
      throw new FtthServiceError("OLT name is required.", 400, "olt_missing_name");
    }

    if (input.popId) {
      const pop = await prisma.pop.findUnique({ where: { id: input.popId } });
      if (!pop) throw new FtthServiceError("Referenced POP does not exist.", 404, "pop_not_found");
    }

    const businessId = `OLT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    const olt = await prisma.$transaction(async (tx) => {
      const created = await tx.oltDevice.create({
        data: {
          business_id: businessId,
          name,
          pop_id: input.popId ?? null,
          ip_address: input.ipAddress ?? null,
          management_ip: input.managementIp ?? input.ipAddress ?? null,
          ssh_port: input.sshPort ?? 22,
          snmp_community: input.snmpCommunity ?? null,
          credential_ref: input.credentialRef ?? null,
          driver_mode: input.driverMode ?? "dry-run",
          snmp_profile: normalizeSnmpProfile(input.snmpProfile),
          model: input.model ?? null,
          vendor: input.vendor ?? "GENERIC",
          description: input.description ?? null,
        },
      });

      // Optionally auto-create initial PON ports
      const portCount = Math.min(input.portCount ?? 8, 32);
      if (portCount > 0) {
        const ports = [];
        for (let i = 1; i <= portCount; i++) {
          ports.push({
            olt_id: created.id,
            name: `PON 1/1/${i}`,
            port_index: i,
            capacity: 64,
            status: "ACTIVE" as const,
          });
        }
        await tx.ponPort.createMany({ data: ports });
      }

      if (performedById) {
        await tx.auditLog.create({
          data: {
            actor_id: performedById,
            action: AuditAction.CREATE,
            module: "ftth",
            entity_type: "OLT_DEVICE",
            entity_id: created.id,
            new_value: { name: created.name, business_id: created.business_id },
            reason: "Created OLT device",
          },
        });
      }

      return created;
    });

    return olt;
  }

  async updateOlt(id: string, input: UpdateOltInput, performedById?: string | null) {
    const existing = await prisma.oltDevice.findUnique({ where: { id } });
    if (!existing) throw new FtthServiceError("OLT device not found.", 404, "olt_not_found");

    if (input.popId) {
      const pop = await prisma.pop.findUnique({ where: { id: input.popId } });
      if (!pop) throw new FtthServiceError("Referenced POP does not exist.", 404, "pop_not_found");
    }

    const updated = await prisma.oltDevice.update({
      where: { id },
      data: {
        ...(input.name ? { name: input.name.trim() } : {}),
        ...(input.popId !== undefined ? { pop_id: input.popId } : {}),
        ...(input.ipAddress !== undefined ? { ip_address: input.ipAddress } : {}),
        ...(input.managementIp !== undefined ? { management_ip: input.managementIp } : {}),
        ...(input.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
        ...(input.snmpCommunity !== undefined ? { snmp_community: input.snmpCommunity } : {}),
        ...(input.credentialRef !== undefined ? { credential_ref: input.credentialRef } : {}),
        ...(input.driverMode !== undefined ? { driver_mode: input.driverMode } : {}),
        ...(input.snmpProfile !== undefined
          ? { snmp_profile: normalizeSnmpProfile(input.snmpProfile) }
          : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.vendor !== undefined ? { vendor: input.vendor } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
    });

    if (performedById) {
      await prisma.auditLog.create({
        data: {
          actor_id: performedById,
          action: AuditAction.UPDATE,
          module: "ftth",
          entity_type: "OLT_DEVICE",
          entity_id: updated.id,
          old_value: { name: existing.name, status: existing.status },
          new_value: { name: updated.name, status: updated.status },
          reason: "Updated OLT device",
        },
      });
    }

    return updated;
  }

  // ==================== PON PORT OPERATIONS ====================

  async listPonPorts(oltId: string) {
    const olt = await prisma.oltDevice.findUnique({ where: { id: oltId } });
    if (!olt) throw new FtthServiceError("OLT not found.", 404, "olt_not_found");

    const ports = await prisma.ponPort.findMany({
      where: { olt_id: oltId },
      orderBy: { port_index: "asc" },
      include: {
        splitters: true,
        _count: { select: { onus: true, splitters: true } },
      },
    });

    return ports.map((port) => ({
      ...port,
      onuCount: port._count.onus,
      availableCapacity: Math.max(0, port.capacity - port._count.onus),
      isFull: port._count.onus >= port.capacity,
    }));
  }

  async createPonPort(input: CreatePonPortInput) {
    const olt = await prisma.oltDevice.findUnique({ where: { id: input.oltId } });
    if (!olt) throw new FtthServiceError("OLT not found.", 404, "olt_not_found");

    const existing = await prisma.ponPort.findUnique({
      where: { olt_id_port_index: { olt_id: input.oltId, port_index: input.portIndex } },
    });
    if (existing) {
      throw new FtthServiceError(
        `Port index ${input.portIndex} already exists on this OLT.`,
        409,
        "pon_port_duplicate_index",
      );
    }

    return prisma.ponPort.create({
      data: {
        olt_id: input.oltId,
        name: input.name.trim(),
        port_index: input.portIndex,
        snmp_if_index: normalizeSnmpIfIndex(input.snmpIfIndex),
        capacity: input.capacity ?? 64,
        description: input.description ?? null,
      },
    });
  }

  async updatePonPortSnmpIndex(id: string, snmpIfIndex: number | null) {
    const existing = await prisma.ponPort.findUnique({ where: { id } });
    if (!existing) throw new FtthServiceError("PON port not found.", 404, "pon_port_not_found");
    return prisma.ponPort.update({
      where: { id },
      data: { snmp_if_index: normalizeSnmpIfIndex(snmpIfIndex) },
    });
  }

  // ==================== SPLITTER OPERATIONS ====================

  async listSplitters(query?: { popId?: string; ponPortId?: string }) {
    const where: { pop_id?: string; pon_port_id?: string } = {};
    if (query?.popId) where.pop_id = query.popId;
    if (query?.ponPortId) where.pon_port_id = query.ponPortId;

    const splitters = await prisma.fiberSplitter.findMany({
      where,
      orderBy: { name: "asc" },
      include: {
        pop: { select: { id: true, name: true } },
        pon_port: {
          select: { id: true, name: true, olt: { select: { id: true, name: true } } },
        },
        _count: { select: { onus: true } },
      },
    });

    return splitters.map((s) => ({
      ...s,
      onuCount: s._count.onus,
      availableCapacity: Math.max(0, s.capacity - s._count.onus),
      isFull: s._count.onus >= s.capacity,
    }));
  }

  async createSplitter(input: CreateSplitterInput, performedById?: string | null) {
    const name = input.name.trim();
    if (!name)
      throw new FtthServiceError("Splitter name is required.", 400, "splitter_missing_name");

    if (input.ponPortId) {
      const port = await prisma.ponPort.findUnique({ where: { id: input.ponPortId } });
      if (!port) throw new FtthServiceError("PON port not found.", 404, "pon_port_not_found");
    }

    const businessId = `FDP-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    const splitter = await prisma.fiberSplitter.create({
      data: {
        business_id: businessId,
        name,
        pop_id: input.popId ?? null,
        pon_port_id: input.ponPortId ?? null,
        ratio: input.ratio ?? "1:8",
        capacity: input.capacity ?? 8,
        location: input.location ?? null,
        status: input.status ?? "ACTIVE",
      },
    });

    if (performedById) {
      await prisma.auditLog.create({
        data: {
          actor_id: performedById,
          action: AuditAction.CREATE,
          module: "ftth",
          entity_type: "FIBER_SPLITTER",
          entity_id: splitter.id,
          new_value: { name: splitter.name, ratio: splitter.ratio },
          reason: "Created fiber splitter",
        },
      });
    }

    return splitter;
  }

  // ==================== ONU/ONT LIFECYCLE OPERATIONS ====================

  async listOnus(query?: {
    status?: string;
    oltId?: string;
    ponPortId?: string;
    splitterId?: string;
    customerId?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: any = {};
    if (query?.status) where.status = query.status;
    if (query?.oltId) where.olt_id = query.oltId;
    if (query?.ponPortId) where.pon_port_id = query.ponPortId;
    if (query?.splitterId) where.splitter_id = query.splitterId;
    if (query?.customerId) where.customer_id = query.customerId;
    if (query?.search) {
      where.OR = [
        { serial_number: { contains: query.search, mode: "insensitive" } },
        { business_id: { contains: query.search, mode: "insensitive" } },
        { model: { contains: query.search, mode: "insensitive" } },
        { mac_address: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const limit = query?.limit ?? 50;
    const offset = query?.offset ?? 0;

    const [rows, total] = await Promise.all([
      prisma.onuDevice.findMany({
        where,
        take: limit,
        skip: offset,
        orderBy: { createdAt: "desc" },
        include: {
          customer: { select: { id: true, business_id: true, name: true, status: true } },
          customer_service: { select: { id: true, service_type: true, package_name: true } },
          olt: { select: { id: true, name: true, model: true } },
          pon_port: { select: { id: true, name: true, port_index: true } },
          splitter: { select: { id: true, name: true, ratio: true } },
        },
      }),
      prisma.onuDevice.count({ where }),
    ]);

    return { data: rows, total, limit, offset };
  }

  async getOnu(id: string) {
    const onu = await prisma.onuDevice.findUnique({
      where: { id },
      include: {
        customer: true,
        customer_service: true,
        olt: true,
        pon_port: true,
        splitter: true,
        inventory_item: true,
        assignment_history: {
          orderBy: { createdAt: "desc" },
          take: 20,
        },
      },
    });
    if (!onu) throw new FtthServiceError("ONU equipment not found.", 404, "onu_not_found");
    return onu;
  }

  async updateOnuSnmpIndex(id: string, snmpIfIndex: number | null) {
    const existing = await prisma.onuDevice.findUnique({ where: { id } });
    if (!existing) throw new FtthServiceError("ONU not found.", 404, "onu_not_found");
    return prisma.onuDevice.update({
      where: { id },
      data: { snmp_if_index: normalizeSnmpIfIndex(snmpIfIndex) },
    });
  }

  async createOnu(input: CreateOnuInput, performedById?: string | null) {
    const serial = input.serialNumber.trim().toUpperCase();
    if (!serial)
      throw new FtthServiceError("Serial number is required.", 400, "onu_missing_serial");

    const existing = await prisma.onuDevice.findUnique({
      where: { serial_number: serial },
    });
    if (existing) {
      throw new FtthServiceError(
        `ONU with serial number ${serial} already exists.`,
        409,
        "onu_duplicate_serial",
      );
    }

    if (input.inventoryItemId) {
      const item = await prisma.inventoryItem.findUnique({
        where: { id: input.inventoryItemId },
      });
      if (!item)
        throw new FtthServiceError("Inventory item not found.", 404, "inventory_item_not_found");
    }

    const businessId = `ONU-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    const onu = await prisma.onuDevice.create({
      data: {
        business_id: businessId,
        serial_number: serial,
        mac_address: input.macAddress ?? null,
        model: input.model ?? null,
        vendor: input.vendor ?? null,
        inventory_item_id: input.inventoryItemId ?? null,
        notes: input.notes ?? null,
        status: "IN_STOCK",
      },
    });

    if (performedById) {
      await prisma.auditLog.create({
        data: {
          actor_id: performedById,
          action: AuditAction.CREATE,
          module: "ftth",
          entity_type: "ONU_DEVICE",
          entity_id: onu.id,
          new_value: { serial_number: onu.serial_number, business_id: onu.business_id },
          reason: "Created ONU device record",
        },
      });
    }

    return onu;
  }

  async assignOnu(input: AssignOnuInput) {
    const onu = await prisma.onuDevice.findUnique({ where: { id: input.onuId } });
    if (!onu) throw new FtthServiceError("ONU not found.", 404, "onu_not_found");

    if (onu.status !== "IN_STOCK" && onu.customer_id) {
      throw new FtthServiceError(
        `ONU ${onu.serial_number} is already assigned to a customer.`,
        409,
        "onu_already_assigned",
      );
    }

    // Validate customer
    const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new FtthServiceError("Customer not found.", 404, "customer_not_found");

    // Validate customer service if provided
    if (input.customerServiceId) {
      const service = await prisma.customerService.findUnique({
        where: { id: input.customerServiceId },
      });
      if (!service)
        throw new FtthServiceError("Customer service not found.", 404, "service_not_found");
      if (service.customer_id !== input.customerId) {
        throw new FtthServiceError(
          "Customer service does not belong to specified customer.",
          400,
          "service_customer_mismatch",
        );
      }
    }

    // Validate PON Port and check capacity
    if (input.ponPortId) {
      const port = await prisma.ponPort.findUnique({
        where: { id: input.ponPortId },
        include: { _count: { select: { onus: true } } },
      });
      if (!port) throw new FtthServiceError("PON port not found.", 404, "pon_port_not_found");
      if (port._count.onus >= port.capacity) {
        throw new FtthServiceError(
          `PON port ${port.name} has reached maximum capacity (${port.capacity} ONUs).`,
          409,
          "ftth_pon_port_full",
        );
      }
    }

    // Validate Splitter and check capacity
    if (input.splitterId) {
      const splitter = await prisma.fiberSplitter.findUnique({
        where: { id: input.splitterId },
        include: { _count: { select: { onus: true } } },
      });
      if (!splitter) throw new FtthServiceError("Splitter not found.", 404, "splitter_not_found");
      if (splitter._count.onus >= splitter.capacity) {
        throw new FtthServiceError(
          `Splitter ${splitter.name} has reached maximum capacity (${splitter.capacity} ports).`,
          409,
          "ftth_splitter_full",
        );
      }
    }

    const assigned = await prisma.$transaction(async (tx) => {
      const updated = await tx.onuDevice.update({
        where: { id: onu.id },
        data: {
          customer_id: input.customerId,
          customer_service_id: input.customerServiceId ?? null,
          olt_id: input.oltId ?? null,
          pon_port_id: input.ponPortId ?? null,
          splitter_id: input.splitterId ?? null,
          splitter_port: input.splitterPort ?? null,
          pon_board: input.ponBoard ?? 1,
          onu_index: input.onuIndex ?? 1,
          snmp_if_index: normalizeSnmpIfIndex(input.snmpIfIndex),
          line_profile: input.lineProfile ?? "DEFAULT-LINE",
          service_profile: input.serviceProfile ?? "DEFAULT-SRV",
          vlan_id: input.vlanId ?? 100,
          status: "ASSIGNED",
          provisioning_state: "UNREGISTERED",
          installed_at: new Date(),
          updatedAt: new Date(),
        },
      });

      await tx.onuAssignmentHistory.create({
        data: {
          onu_id: onu.id,
          customer_id: input.customerId,
          customer_service_id: input.customerServiceId ?? null,
          olt_id: input.oltId ?? null,
          pon_port_id: input.ponPortId ?? null,
          action: "ASSIGNED",
          from_status: onu.status,
          to_status: "ASSIGNED",
          reason: input.reason ?? "ONU assigned to customer",
          performed_by_id: input.performedById ?? null,
        },
      });

      const targetOltId = input.oltId ?? onu.olt_id;
      if (targetOltId) {
        await tx.provisioningTask.create({
          data: {
            business_id: `PROV-ONU-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
            customer_id: input.customerId,
            customer_service_id: input.customerServiceId ?? null,
            action: "PROVISION_ONU",
            status: "PENDING",
            idempotency_key: `PROV_ONU_${onu.id}_${Date.now()}`,
            payload: {
              onuId: onu.id,
              serialNumber: onu.serial_number,
              oltId: targetOltId,
              ponPortId: input.ponPortId ?? onu.pon_port_id,
              ponBoard: input.ponBoard ?? 1,
              onuIndex: input.onuIndex ?? 1,
              snmpIfIndex: normalizeSnmpIfIndex(input.snmpIfIndex),
              lineProfile: input.lineProfile ?? "DEFAULT-LINE",
              serviceProfile: input.serviceProfile ?? "DEFAULT-SRV",
              vlanId: input.vlanId ?? 100,
            },
          },
        });
      }

      if (input.performedById) {
        await tx.auditLog.create({
          data: {
            actor_id: input.performedById,
            action: AuditAction.ASSIGN,
            module: "ftth",
            entity_type: "ONU_DEVICE",
            entity_id: onu.id,
            new_value: {
              serial_number: onu.serial_number,
              customerId: input.customerId,
              oltId: input.oltId,
              ponPortId: input.ponPortId,
            },
            reason: input.reason ?? "ONU assigned to customer",
          },
        });
      }

      return updated;
    });

    return assigned;
  }

  async replaceOnu(input: ReplaceOnuInput) {
    const current = await prisma.onuDevice.findUnique({
      where: { id: input.currentOnuId },
      include: { pon_port: true },
    });
    if (!current)
      throw new FtthServiceError("Current ONU not found.", 404, "current_onu_not_found");

    if (!current.customer_id) {
      throw new FtthServiceError(
        "Current ONU is not assigned to any customer.",
        400,
        "current_onu_not_assigned",
      );
    }

    const replacement = await prisma.onuDevice.findUnique({
      where: { id: input.replacementOnuId },
    });
    if (!replacement) {
      throw new FtthServiceError("Replacement ONU not found.", 404, "replacement_onu_not_found");
    }

    if (replacement.status !== "IN_STOCK" && replacement.customer_id) {
      throw new FtthServiceError(
        `Replacement ONU ${replacement.serial_number} is not available in stock.`,
        409,
        "replacement_onu_unavailable",
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // 1. Mark current ONU as FAULTY and detach customer
      const retired = await tx.onuDevice.update({
        where: { id: current.id },
        data: {
          status: "FAULTY",
          customer_id: null,
          customer_service_id: null,
          pon_board: null,
          onu_index: null,
          snmp_if_index: null,
          notes: `Replaced by ${replacement.serial_number}: ${input.reason ?? "Equipment replacement"}`,
          updatedAt: new Date(),
        },
      });

      if (current.olt_id) {
        await tx.provisioningTask.create({
          data: {
            business_id: `REPLACE-DEPROV-${randomUUID().slice(0, 8).toUpperCase()}`,
            customer_id: current.customer_id ?? "SYSTEM",
            customer_service_id: current.customer_service_id,
            action: "DEPROVISION_ONU",
            status: "PENDING",
            idempotency_key: `REPLACE_DEPROVISION_ONU_${current.id}_${replacement.id}`,
            payload: {
              onuId: current.id,
              serialNumber: current.serial_number,
              oltId: current.olt_id,
              ponPortId: current.pon_port_id,
              ponPortIndex: current.pon_port?.port_index ?? null,
              ponBoard: current.pon_board ?? 1,
              onuIndex: current.onu_index ?? 1,
              replacementOnuId: replacement.id,
            },
          },
        });
      }

      await tx.onuAssignmentHistory.create({
        data: {
          onu_id: current.id,
          customer_id: current.customer_id,
          customer_service_id: current.customer_service_id,
          olt_id: current.olt_id,
          pon_port_id: current.pon_port_id,
          action: "REPLACED",
          from_status: current.status,
          to_status: "FAULTY",
          reason: `Replaced by ONU ${replacement.serial_number}: ${input.reason ?? "Equipment replacement"}`,
          performed_by_id: input.performedById ?? null,
        },
      });

      // 2. Assign replacement ONU to the customer with same network topology
      const deployed = await tx.onuDevice.update({
        where: { id: replacement.id },
        data: {
          status: "ASSIGNED",
          customer_id: current.customer_id,
          customer_service_id: current.customer_service_id,
          olt_id: current.olt_id,
          pon_port_id: current.pon_port_id,
          splitter_id: current.splitter_id,
          splitter_port: current.splitter_port,
          pon_board: current.pon_board,
          onu_index: current.onu_index,
          snmp_if_index: current.snmp_if_index,
          installed_at: new Date(),
          notes: `Replaced ${current.serial_number}: ${input.reason ?? "Equipment replacement"}`,
          updatedAt: new Date(),
        },
      });

      await tx.onuAssignmentHistory.create({
        data: {
          onu_id: replacement.id,
          customer_id: current.customer_id,
          customer_service_id: current.customer_service_id,
          olt_id: current.olt_id,
          pon_port_id: current.pon_port_id,
          action: "REPLACED",
          from_status: replacement.status,
          to_status: "ASSIGNED",
          reason: `Replaced ${current.serial_number}: ${input.reason ?? "Equipment replacement"}`,
          replaced_onu_id: current.id,
          performed_by_id: input.performedById ?? null,
        },
      });

      if (input.performedById) {
        await tx.auditLog.create({
          data: {
            actor_id: input.performedById,
            action: AuditAction.UPDATE,
            module: "ftth",
            entity_type: "ONU_REPLACEMENT",
            entity_id: replacement.id,
            old_value: { replacedOnuId: current.id, oldSerial: current.serial_number },
            new_value: { newOnuId: replacement.id, newSerial: replacement.serial_number },
            reason: input.reason ?? "ONU equipment replacement",
          },
        });
      }

      return { retired, deployed };
    });

    return result;
  }

  async releaseOnu(input: ReleaseOnuInput) {
    const onu = await prisma.onuDevice.findUnique({
      where: { id: input.onuId },
      include: { pon_port: true },
    });
    if (!onu) throw new FtthServiceError("ONU not found.", 404, "onu_not_found");

    const previousCustomerId = onu.customer_id;
    const targetStatus = input.targetStatus ?? "IN_STOCK";

    const released = await prisma.$transaction(async (tx) => {
      const updated = await tx.onuDevice.update({
        where: { id: onu.id },
        data: {
          customer_id: null,
          customer_service_id: null,
          status: targetStatus,
          provisioning_state: "DEPROVISIONED",
          ...(targetStatus === "IN_STOCK" || targetStatus === "DECOMMISSIONED"
            ? { onu_index: null, snmp_if_index: null }
            : {}),
          updatedAt: new Date(),
        },
      });

      await tx.onuAssignmentHistory.create({
        data: {
          onu_id: onu.id,
          customer_id: previousCustomerId,
          customer_service_id: onu.customer_service_id,
          olt_id: onu.olt_id,
          pon_port_id: onu.pon_port_id,
          action: "RELEASED",
          from_status: onu.status,
          to_status: targetStatus,
          reason: input.reason ?? "ONU released",
          performed_by_id: input.performedById ?? null,
        },
      });

      if (onu.olt_id) {
        await tx.provisioningTask.create({
          data: {
            business_id: `DEPROV-ONU-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
            customer_id: previousCustomerId ?? "SYSTEM",
            customer_service_id: onu.customer_service_id ?? null,
            action: "DEPROVISION_ONU",
            status: "PENDING",
            idempotency_key: `DEPROV_ONU_${onu.id}_${Date.now()}`,
            payload: {
              onuId: onu.id,
              serialNumber: onu.serial_number,
              oltId: onu.olt_id,
              ponPortId: onu.pon_port_id,
              ponPortIndex: onu.pon_port?.port_index ?? null,
              ponBoard: onu.pon_board ?? 1,
              onuIndex: onu.onu_index ?? 1,
            },
          },
        });
      }

      if (input.performedById) {
        await tx.auditLog.create({
          data: {
            actor_id: input.performedById,
            action: AuditAction.STATUS_CHANGE,
            module: "ftth",
            entity_type: "ONU_DEVICE",
            entity_id: onu.id,
            old_value: { status: onu.status, customerId: previousCustomerId },
            new_value: { status: targetStatus, customerId: null },
            reason: input.reason ?? "ONU released from customer",
          },
        });
      }

      return updated;
    });

    return released;
  }

  async provisionOnu(onuId: string, performedById?: string | null) {
    const onu = await prisma.onuDevice.findUnique({
      where: { id: onuId },
      include: { olt: true, pon_port: true },
    });
    if (!onu) throw new FtthServiceError("ONU not found.", 404, "onu_not_found");
    if (!onu.olt)
      throw new FtthServiceError("ONU is not assigned to an OLT.", 400, "onu_missing_olt");
    if (!onu.pon_port)
      throw new FtthServiceError("ONU is not assigned to a PON port.", 400, "onu_missing_pon_port");

    const driver = getOltDriver(onu.olt.vendor, onu.olt.driver_mode);
    const result = await driver.authorizeAndProvisionOnu({
      olt: {
        id: onu.olt.id,
        businessId: onu.olt.business_id,
        name: onu.olt.name,
        vendor: onu.olt.vendor || "GENERIC",
        ipAddress: onu.olt.ip_address,
        managementIp: onu.olt.management_ip,
        sshPort: onu.olt.ssh_port,
        snmpCommunity: onu.olt.snmp_community,
        credentialRef: onu.olt.credential_ref,
        driverMode: onu.olt.driver_mode,
      },
      onu: {
        id: onu.id,
        serialNumber: onu.serial_number,
        macAddress: onu.mac_address,
        model: onu.model,
        ponBoard: onu.pon_board ?? 1,
        ponPortIndex: onu.pon_port.port_index,
        onuIndex: onu.onu_index ?? 1,
        lineProfile: onu.line_profile ?? "DEFAULT-LINE",
        serviceProfile: onu.service_profile ?? "DEFAULT-SRV",
        vlanId: onu.vlan_id ?? 100,
      },
      customerId: onu.customer_id,
      serviceId: onu.customer_service_id,
    });

    const nextState = result.success ? "PROVISIONED" : "FAILED";
    await prisma.onuDevice.update({
      where: { id: onu.id },
      data: {
        provisioning_state: nextState,
        onu_index: result.onuIndex,
        status: result.success ? "PROVISIONED" : onu.status,
        updatedAt: new Date(),
      },
    });

    if (performedById) {
      await prisma.auditLog.create({
        data: {
          actor_id: performedById,
          action: AuditAction.UPDATE,
          module: "ftth",
          entity_type: "ONU_PROVISIONING",
          entity_id: onu.id,
          new_value: { provisioning_state: nextState, result: result.message },
          reason: "Executed OLT hardware provisioning driver",
        },
      });
    }

    return result;
  }

  async getOnuOpticalTelemetry(onuId: string) {
    const onu = await prisma.onuDevice.findUnique({
      where: { id: onuId },
      include: { olt: true, pon_port: true },
    });
    if (!onu) throw new FtthServiceError("ONU not found.", 404, "onu_not_found");
    if (!onu.olt)
      throw new FtthServiceError("ONU is not assigned to an OLT.", 400, "onu_missing_olt");
    if (!onu.pon_port)
      throw new FtthServiceError("ONU is not assigned to a PON port.", 400, "onu_missing_pon_port");

    const driver = getOltDriver(onu.olt.vendor, onu.olt.driver_mode);
    return driver.getOnuOpticalStatus({
      olt: {
        id: onu.olt.id,
        name: onu.olt.name,
        vendor: onu.olt.vendor || "GENERIC",
        ipAddress: onu.olt.ip_address,
        managementIp: onu.olt.management_ip,
        snmpCommunity: onu.olt.snmp_community,
      },
      ponBoard: onu.pon_board ?? 1,
      ponPortIndex: onu.pon_port.port_index,
      onuIndex: onu.onu_index ?? 1,
      serialNumber: onu.serial_number,
    });
  }
}

export const ftthService = new FtthService();
