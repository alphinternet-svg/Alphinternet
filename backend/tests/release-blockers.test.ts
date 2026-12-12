import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { EmployeeStatus } from "@prisma/client";

import { prisma } from "../src/database/prisma.js";
import { EmployeeService } from "../src/modules/employee.service.js";
import { PrismaEmployeeRepository } from "../src/modules/employee.prisma-repository.js";
import { InventoryService } from "../src/modules/inventory.service.js";
import { createPrismaInventoryRepository } from "../src/modules/inventory.prisma-repository.js";
import {
  deterministicPppoeUsername,
  provisioningService,
} from "../src/modules/provisioning.service.js";
import { createPrismaRadiusRepository } from "../src/modules/radius.prisma-repository.js";
import { MockTicketRepository } from "../src/modules/ticket.mock-repository.js";
import { PrismaTicketRepository } from "../src/modules/ticket.prisma-repository.js";

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

function rejectsWithCode(code: string) {
  return (error: unknown) => errorCode(error) === code;
}

async function createEmployee(suffix: string, label: string) {
  return prisma.employee.create({
    data: {
      business_id: `RB-EMP-${label}-${suffix}`,
      full_name: `Release Blocker ${label} ${suffix}`,
      status: "ACTIVE",
      access_state: "ACTIVE",
    },
    select: { id: true, business_id: true },
  });
}

test("RADIUS entitlements enforce customer ownership and conflicting aliases fail closed", async () => {
  const suffix = randomUUID();
  const repository = createPrismaRadiusRepository();
  const [customerA, customerB] = await Promise.all(
    ["A", "B"].map((label) =>
      prisma.customer.create({
        data: {
          business_id: `RB-RAD-CUST-${label}-${suffix}`,
          name: `RADIUS Ownership Customer ${label}`,
          type: "HOME",
          status: "PENDING",
        },
        select: { id: true, business_id: true },
      }),
    ),
  );
  const [subscriptionA, subscriptionB] = await Promise.all(
    [
      { customer: customerA, label: "A" },
      { customer: customerB, label: "B" },
    ].map(({ customer, label }) =>
      prisma.subscription.create({
        data: {
          customer_id: customer.id,
          package_name: `RADIUS Ownership Package ${label}`,
          status: "PENDING",
        },
        select: { id: true },
      }),
    ),
  );
  const [serviceA, serviceA2, serviceB] = await Promise.all(
    [
      { customer: customerA, subscription: subscriptionA, label: "A" },
      { customer: customerA, subscription: subscriptionA, label: "A2" },
      { customer: customerB, subscription: subscriptionB, label: "B" },
    ].map(({ customer, subscription, label }) =>
      prisma.customerService.create({
        data: {
          customer_id: customer.id,
          subscription_id: subscription.id,
          service_type: "FTTH_INTERNET",
          package_name: `RADIUS Ownership Service ${label}`,
          status: "PENDING_ACTIVATION",
        },
        select: { id: true },
      }),
    ),
  );
  const [profileA, profileB] = await Promise.all(
    ["A", "B"].map((label) =>
      prisma.radiusProfile.create({
        data: {
          business_id: `RB-RAD-PRO-${label}-${suffix}`,
          name: `RADIUS Ownership Profile ${label} ${suffix}`,
          status: "ACTIVE",
        },
        select: { id: true, business_id: true },
      }),
    ),
  );
  const deterministicUsername = deterministicPppoeUsername(customerA.id, serviceA2.id);
  const [userA, userB, deterministicUser] = await Promise.all(
    [
      { customer: customerA, username: `rb-rad-a-${suffix}`, label: "A" },
      { customer: customerB, username: `rb-rad-b-${suffix}`, label: "B" },
      { customer: customerA, username: deterministicUsername, label: "DET" },
    ].map(({ customer, username, label }) =>
      prisma.radiusUser.create({
        data: {
          business_id: `RB-RAD-USR-${label}-${suffix}`,
          customer_id: customer.id,
          username,
          password_hash: "configured-password-hash",
          radius_profile_id: profileA.id,
          status: "PENDING",
        },
        select: { id: true, business_id: true },
      }),
    ),
  );

  try {
    assert.equal(
      deterministicUsername,
      `pppoe-${customerA.id}-${serviceA2.id}`,
    );
    const valid = await repository.createEntitlement({
      businessId: `RB-RAD-ENT-VALID-${suffix}`,
      customerId: customerA.id,
      customerServiceId: serviceA.id,
      subscriptionId: subscriptionA.id,
      radiusUserId: userA.id,
      radiusProfileId: profileA.id,
      state: "PENDING",
    });
    assert.equal(valid.customerId, customerA.id);

    for (const input of [
      { customerId: customerA.id, customerServiceId: serviceB.id },
      { customerId: customerA.id, subscriptionId: subscriptionB.id },
      { customerId: customerA.id, radiusUserId: userB.id },
      { customerBusinessId: customerB.business_id, customerServiceId: serviceA.id },
    ]) {
      await assert.rejects(
        repository.createEntitlement({
          businessId: `RB-RAD-ENT-BAD-${randomUUID()}`,
          radiusProfileId: profileA.id,
          ...input,
        }),
        rejectsWithCode("entitlement_customer_mismatch"),
      );
    }

    await assert.rejects(
      repository.createEntitlement({
        businessId: `RB-RAD-ENT-ALIAS-${suffix}`,
        customerId: customerA.id,
        customerBusinessId: customerB.business_id,
      }),
      rejectsWithCode("customer_not_found"),
    );
    await assert.rejects(
      repository.createEntitlement({
        businessId: `RB-RAD-ENT-USER-ALIAS-${suffix}`,
        customerId: customerA.id,
        radiusUserId: userA.id,
        radiusUserBusinessId: userB.business_id,
      }),
      rejectsWithCode("radius_user_not_found"),
    );
    await assert.rejects(
      repository.createEntitlement({
        businessId: `RB-RAD-ENT-PRO-ALIAS-${suffix}`,
        customerId: customerA.id,
        radiusProfileId: profileA.id,
        radiusProfileBusinessId: profileB.business_id,
      }),
      rejectsWithCode("radius_profile_not_found"),
    );
    await assert.rejects(
      repository.updateEntitlement(valid.id, { radiusUserId: userB.id }),
      rejectsWithCode("entitlement_customer_mismatch"),
    );

    const activated = await provisioningService.activateService({
      customerServiceId: serviceA2.id,
    });
    assert.equal(activated.service.status, "ACTIVE");
    assert.equal(
      (activated.task.payload as { username?: string }).username,
      deterministicUsername,
    );
    await assert.rejects(
      provisioningService.activateService({
        customerServiceId: serviceB.id,
        pppoeUsername: deterministicUsername,
      }),
      rejectsWithCode("radius_user_mismatch"),
    );
    await assert.rejects(
      provisioningService.activateService({
        customerServiceId: serviceA.id,
        pppoeUsername: deterministicUsername,
      }),
      rejectsWithCode("radius_user_already_bound"),
    );
    await assert.rejects(
      provisioningService.activateService({
        customerServiceId: serviceA2.id,
        username: "first-name",
        pppoeUsername: "different-name",
      }),
      rejectsWithCode("radius_username_conflict"),
    );
  } finally {
    await prisma.provisioningTask.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.radiusEntitlement.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.radiusUser.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.radiusProfile.deleteMany({ where: { id: { in: [profileA.id, profileB.id] } } });
    await prisma.subscription.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.customerService.deleteMany({
      where: { customer_id: { in: [customerA.id, customerB.id] } },
    });
    await prisma.customer.deleteMany({ where: { id: { in: [customerA.id, customerB.id] } } });
  }
});

test("material requests enforce parent-ticket, technician, requester and supervisory boundaries", async () => {
  const suffix = randomUUID();
  const [technician, otherTechnician, supervisor] = await Promise.all([
    createEmployee(suffix, "TECH"),
    createEmployee(suffix, "OTHER"),
    createEmployee(suffix, "SUP"),
  ]);
  const department = await prisma.department.create({
    data: { code: `RB-MR-DEPT-${suffix}`, name: `Material Request Scope ${suffix}` },
    select: { id: true },
  });
  await prisma.employee.updateMany({
    where: { id: { in: [technician.id, otherTechnician.id, supervisor.id] } },
    data: { department_id: department.id },
  });
  const [ticketA, ticketB] = await Promise.all([
    prisma.ticket.create({
      data: {
        business_id: `RB-MR-TKT-A-${suffix}`,
        customer_name: "Material Request Customer A",
        status: "ASSIGNED",
        assigned_employee_id: technician.id,
      },
      select: { id: true },
    }),
    prisma.ticket.create({
      data: {
        business_id: `RB-MR-TKT-B-${suffix}`,
        customer_name: "Material Request Customer B",
        status: "ASSIGNED",
        assigned_employee_id: otherTechnician.id,
      },
      select: { id: true },
    }),
  ]);
  await prisma.ticketAssignment.createMany({
    data: [
      { ticket_id: ticketA.id, employee_id: technician.id, department_id: department.id },
      { ticket_id: ticketA.id, employee_id: otherTechnician.id, department_id: department.id },
    ],
  });
  const [jobA, jobB] = await Promise.all(
    [
      { ticket: ticketA, engineer: technician, label: "A" },
      { ticket: ticketB, engineer: otherTechnician, label: "B" },
    ].map(({ ticket, engineer, label }) =>
      prisma.fieldJob.create({
        data: {
          business_id: `RB-MR-JOB-${label}-${suffix}`,
          ticket_id: ticket.id,
          engineer_id: engineer.id,
          status: "ASSIGNED",
        },
        select: { id: true },
      }),
    ),
  );
  const item = await prisma.inventoryItem.create({
    data: {
      business_id: `RB-MR-ITEM-${suffix}`,
      name: "Release Blocker Material",
      sku: `RB-MR-SKU-${suffix}`,
    },
    select: { id: true },
  });
  const ticketRepository = new PrismaTicketRepository();
  const inventoryRepository = createPrismaInventoryRepository();
  const inventoryService = new InventoryService(inventoryRepository);
  const requestIds: string[] = [];

  try {
    const base = {
      inventoryItemId: item.id,
      quantity: 1,
      requestedByEmployeeId: technician.id,
      fieldJobId: jobA.id,
    };
    await assert.rejects(
      ticketRepository.createMaterialRequest(ticketA.id, base),
      rejectsWithCode("actor_required"),
    );
    await assert.rejects(
      ticketRepository.createMaterialRequest(
        ticketA.id,
        { ...base, fieldJobId: jobB.id },
        technician.id,
      ),
      rejectsWithCode("field_job_not_found"),
    );
    await assert.rejects(
      ticketRepository.createMaterialRequest(
        ticketA.id,
        { ...base, requestedByEmployeeId: otherTechnician.id },
        otherTechnician.id,
      ),
      rejectsWithCode("field_job_technician_forbidden"),
    );
    await assert.rejects(
      ticketRepository.createMaterialRequest(ticketA.id, base, otherTechnician.id),
      rejectsWithCode("material_request_actor_mismatch"),
    );

    const allowed = await ticketRepository.createMaterialRequest(
      ticketA.id,
      base,
      technician.id,
    );
    assert.equal(allowed?.status, "WAITING_MATERIAL");
    const history = await prisma.ticketStatusHistory.findFirstOrThrow({
      where: { ticket_id: ticketA.id, note: "Material request created." },
    });
    assert.equal(history.changed_by_employee_id, technician.id);

    const supervised = await ticketRepository.createMaterialRequest(
      ticketA.id,
      {
        ...base,
        requestedByEmployeeId: otherTechnician.id,
      },
      supervisor.id,
      true,
    );
    assert.equal(supervised?.status, "WAITING_MATERIAL");

    const inventoryRequest = await inventoryService.createRequest(
      {
        businessId: `RB-MR-INV-${suffix}`,
        inventoryItemId: item.id,
        quantity: 1,
        ticketId: ticketA.id,
        fieldJobId: jobA.id,
        requestedById: otherTechnician.id,
      },
      { actorType: "EMPLOYEE", employeeId: technician.id, fullName: "Technician" },
    );
    requestIds.push(inventoryRequest.id);
    assert.equal(inventoryRequest.requestedById, technician.id);
    await assert.rejects(
      inventoryService.createRequest(
        {
          inventoryItemId: item.id,
          quantity: 1,
          ticketId: ticketA.id,
          fieldJobId: jobA.id,
        },
        { actorType: "EMPLOYEE", employeeId: otherTechnician.id, fullName: "Other" },
      ),
      rejectsWithCode("field_job_technician_forbidden"),
    );
    await assert.rejects(
      inventoryService.createRequest(
        {
          inventoryItemId: item.id,
          quantity: 1,
          ticketId: ticketA.id,
          fieldJobId: jobB.id,
        },
        { actorType: "EMPLOYEE", employeeId: technician.id, fullName: "Technician" },
      ),
      rejectsWithCode("field_job_not_found"),
    );
    await assert.rejects(
      inventoryService.createRequest(
        { inventoryItemId: item.id, quantity: 1, fieldJobId: jobA.id },
        { actorType: "EMPLOYEE", employeeId: technician.id, fullName: "Technician" },
      ),
      rejectsWithCode("ticket_required"),
    );
    await assert.rejects(
      inventoryService.createRequest(
        { inventoryItemId: item.id, quantity: 1 },
        { actorType: "EMPLOYEE", employeeId: "missing-employee", fullName: "Missing" },
      ),
      rejectsWithCode("actor_invalid"),
    );
    await assert.rejects(
      inventoryService.createRequest({ inventoryItemId: item.id, quantity: 1 }),
      rejectsWithCode("actor_required"),
    );

    const systemRequest = await inventoryService.createRequest(
      { businessId: `RB-MR-SYSTEM-${suffix}`, inventoryItemId: item.id, quantity: 1 },
      { actorType: "SYSTEM" },
    );
    requestIds.push(systemRequest.id);
    assert.equal(systemRequest.requestedById, null);
    const systemAudit = await prisma.auditLog.findFirstOrThrow({
      where: { entity_id: systemRequest.id, entity_type: "MaterialRequest" },
    });
    assert.equal(systemAudit.actor_id, null);
    assert.equal(systemAudit.actor_name, "SYSTEM");
  } finally {
    await prisma.materialRequest.deleteMany({ where: { inventory_item_id: item.id } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { entity_id: { in: requestIds } },
          { actor_id: { in: [technician.id, otherTechnician.id, supervisor.id] } },
        ],
      },
    });
    await prisma.fieldJob.deleteMany({ where: { id: { in: [jobA.id, jobB.id] } } });
    await prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: { in: [ticketA.id, ticketB.id] } } });
    await prisma.ticketAssignment.deleteMany({ where: { ticket_id: { in: [ticketA.id, ticketB.id] } } });
    await prisma.ticket.deleteMany({ where: { id: { in: [ticketA.id, ticketB.id] } } });
    await prisma.inventoryItem.delete({ where: { id: item.id } });
    await prisma.employee.deleteMany({
      where: { id: { in: [technician.id, otherTechnician.id, supervisor.id] } },
    });
    await prisma.department.delete({ where: { id: department.id } });
  }
});

test("mock ticket repositories enforce material boundaries and keep instance-local state", async () => {
  const first = new MockTicketRepository();
  const second = new MockTicketRepository();
  const created = await first.createFieldJob(
    "TKT-1001",
    { engineerId: "MOCK-EMPLOYEE" },
    "MOCK-EMPLOYEE",
  );
  const correctJobId = created?.fieldJobs[0]?.id;
  assert.ok(correctJobId);
  const foreign = await first.createFieldJob(
    "TKT-1002",
    { engineerId: "MOCK-EMPLOYEE" },
    "MOCK-EMPLOYEE",
  );
  const foreignJobId = foreign?.fieldJobs[0]?.id;
  assert.ok(foreignJobId);
  const wrongTechnicianJob = await first.createFieldJob(
    "TKT-1001",
    { engineerId: "OTHER-EMPLOYEE" },
    "MOCK-EMPLOYEE",
  );
  const wrongTechnicianJobId = wrongTechnicianJob?.fieldJobs[0]?.id;
  assert.ok(wrongTechnicianJobId);

  const input = {
    inventoryItemId: "MOCK-ITEM",
    quantity: 1,
    requestedByEmployeeId: "MOCK-EMPLOYEE",
    fieldJobId: correctJobId,
  };
  await assert.rejects(
    first.createMaterialRequest("TKT-1001", input),
    rejectsWithCode("actor_required"),
  );
  await assert.rejects(
    first.createMaterialRequest("TKT-1001", { ...input, fieldJobId: foreignJobId }, "MOCK-EMPLOYEE"),
    rejectsWithCode("field_job_not_found"),
  );
  await assert.rejects(
    first.createMaterialRequest(
      "TKT-1001",
      { ...input, fieldJobId: wrongTechnicianJobId },
      "MOCK-EMPLOYEE",
    ),
    rejectsWithCode("field_job_technician_forbidden"),
  );
  await assert.rejects(
    first.createMaterialRequest("TKT-1001", input, "OTHER-EMPLOYEE"),
    rejectsWithCode("material_request_actor_mismatch"),
  );
  assert.equal((await first.createMaterialRequest("TKT-1001", input, "MOCK-EMPLOYEE"))?.status, "WAITING_MATERIAL");
  assert.equal(
    (
      await first.createMaterialRequest(
        "TKT-1001",
        { ...input, requestedByEmployeeId: "OTHER-EMPLOYEE" },
        "SUPERVISOR",
        true,
      )
    )?.status,
    "WAITING_MATERIAL",
  );

  const untouched = await second.findById("TKT-1001");
  assert.equal(untouched?.status, "ASSIGNED");
  assert.equal(untouched?.fieldJobs.length, 0);
  assert.equal(untouched?.materialRequests.length, 0);
});

test("employee activation, suspension and deactivation require lifecycle permissions", async () => {
  const suffix = randomUUID();
  const [manager, globalWithoutLifecycle, target] = await Promise.all([
    createEmployee(suffix, "MANAGER"),
    createEmployee(suffix, "GLOBAL"),
    createEmployee(suffix, "TARGET"),
  ]);
  await prisma.employee.update({
    where: { id: target.id },
    data: { status: "NEW", access_state: "INACTIVE" },
  });
  const department = await prisma.department.create({
    data: {
      code: `RB-LIFECYCLE-${suffix}`,
      name: `Release Blocker Lifecycle ${suffix}`,
      manager_id: manager.id,
    },
    select: { id: true },
  });
  await prisma.employee.updateMany({
    where: { id: { in: [manager.id, target.id] } },
    data: { department_id: department.id },
  });

  const permissionIds = new Map<string, string>();
  for (const name of ["rbac.manage", "employees.manage", "hr.status.manage"]) {
    const [module, action] = name.split(".");
    const permission = await prisma.permission.upsert({
      where: { name },
      update: { active: true, deletedAt: null },
      create: { name, module, action, description: `API permission ${name}.` },
      select: { id: true },
    });
    permissionIds.set(name, permission.id);
  }
  await prisma.employeePermission.create({
    data: {
      employee_id: globalWithoutLifecycle.id,
      permission_id: permissionIds.get("rbac.manage")!,
    },
  });
  const preservedPermission = await prisma.employeePermission.create({
    data: {
      employee_id: target.id,
      permission_id: permissionIds.get("hr.status.manage")!,
    },
  });
  const service = new EmployeeService(new PrismaEmployeeRepository());

  try {
    await assert.rejects(
      service.setStatus(target.id, EmployeeStatus.ACTIVE, {
        actorId: globalWithoutLifecycle.id,
        reason: "Global RBAC alone must not grant lifecycle access.",
      }),
      rejectsWithCode("employee_lifecycle_permission_required"),
    );
    await assert.rejects(
      service.setStatus(target.id, EmployeeStatus.ACTIVE, { reason: "Missing actor." }),
      rejectsWithCode("actor_required"),
    );

    await prisma.employeePermission.create({
      data: {
        employee_id: manager.id,
        permission_id: permissionIds.get("employees.manage")!,
      },
    });
    for (const status of [
      EmployeeStatus.ACTIVE,
      EmployeeStatus.ON_LEAVE,
      EmployeeStatus.ACTIVE,
      EmployeeStatus.INACTIVE,
      EmployeeStatus.ACTIVE,
      EmployeeStatus.SUSPENDED,
    ]) {
      const changed = await service.setStatus(target.id, status, {
        actorId: manager.id,
        reason: "Authorized lifecycle regression transition.",
      });
      assert.equal(changed.status, status);
      if (status === EmployeeStatus.ON_LEAVE) {
        assert.ok(
          await prisma.employeePermission.findFirst({
            where: { id: preservedPermission.id, active: true },
          }),
        );
      }
    }

    await prisma.employeePermission.deleteMany({ where: { employee_id: manager.id } });
    await prisma.employeePermission.create({
      data: {
        employee_id: manager.id,
        permission_id: permissionIds.get("hr.status.manage")!,
      },
    });
    const reactivated = await service.setStatus(target.id, EmployeeStatus.ACTIVE, {
      actorId: manager.id,
      reason: "HR status permission is an alternative lifecycle grant.",
    });
    assert.equal(reactivated.status, "ACTIVE");
  } finally {
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { actor_id: { in: [manager.id, globalWithoutLifecycle.id] } },
          { entity_id: target.business_id },
        ],
      },
    });
    await prisma.employeeHistory.deleteMany({
      where: {
        OR: [
          { employee_id: { in: [manager.id, globalWithoutLifecycle.id, target.id] } },
          { actor_id: { in: [manager.id, globalWithoutLifecycle.id] } },
        ],
      },
    });
    await prisma.employeePermission.deleteMany({
      where: { employee_id: { in: [manager.id, globalWithoutLifecycle.id, target.id] } },
    });
    await prisma.employee.deleteMany({
      where: { id: { in: [manager.id, globalWithoutLifecycle.id, target.id] } },
    });
    await prisma.department.delete({ where: { id: department.id } });
  }
});

after(async () => {
  await prisma.$disconnect();
});
