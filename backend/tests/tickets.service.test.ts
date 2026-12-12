import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { MockTicketRepository } from "../src/modules/ticket.mock-repository.js";
import { PrismaTicketRepository } from "../src/modules/ticket.prisma-repository.js";
import { TicketService, TicketServiceError } from "../src/modules/ticket.service.js";
import { runTicketSlaEnforcement } from "../src/modules/ticket-sla-enforcement.js";

test("ticket service persists support workflows in PostgreSQL and retains explicit mock mode", async (t) => {
  const repository = new PrismaTicketRepository();
  const service = new TicketService(repository);
  const ticketIds: string[] = [];

  try {
    await prisma.$connect();
    const [customer, employee, inventoryItem] = await Promise.all([
      prisma.customer.findUnique({
        where: { business_id: "ALP-000001" },
        select: { id: true, business_id: true },
      }),
      prisma.employee.findFirst({
        where: { status: "ACTIVE", deletedAt: null },
        select: {
          id: true,
          business_id: true,
          team_id: true,
          department_id: true,
        },
      }),
      prisma.inventoryItem.findFirst({
        where: { deletedAt: null },
        select: { id: true },
      }),
    ]);
    assert.ok(customer, "The seeded HOME customer is required.");
    assert.ok(employee, "An active employee is required.");

    await t.test(
      "lists, searches, filters, and loads the seeded ticket relationships",
      async () => {
        const listed = await service.list({
          search: "TKT-000001",
          page: 1,
          limit: 20,
          sortBy: "createdAt",
          sortOrder: "desc",
        });
        assert.equal(listed.total, 1);
        assert.equal(listed.data[0]?.id, "TKT-000001");

        const detail = await service.get("TKT-000001");
        assert.equal(detail.customerRecord?.businessId, "ALP-000001");
        assert.ok(detail.assignmentHistory.some((assignment) => assignment.employeeId));
        assert.ok(detail.statusHistory.length > 0);

        const byType = await service.list({
          customerType: "HOME",
          page: 1,
          limit: 100,
          sortBy: "createdAt",
          sortOrder: "desc",
        });
        assert.ok(byType.data.some((ticket) => ticket.id === "TKT-000001"));

        const assigned = await service.list({
          customerType: "HOME",
          status: "DIAGNOSING",
          assigned: true,
          page: 1,
          limit: 100,
          sortBy: "createdAt",
          sortOrder: "desc",
        });
        assert.ok(assigned.data.some((ticket) => ticket.id === "TKT-000001"));

        if (employee.team_id) {
          const byTeam = await service.list({
            teamId: employee.team_id,
            page: 1,
            limit: 100,
            sortBy: "createdAt",
            sortOrder: "desc",
          });
          assert.ok(byTeam.data.some((ticket) => ticket.id === "TKT-000001"));
        }
        if (employee.department_id) {
          const byDepartment = await service.list({
            departmentId: employee.department_id,
            page: 1,
            limit: 100,
            sortBy: "createdAt",
            sortOrder: "desc",
          });
          assert.ok(byDepartment.data.some((ticket) => ticket.id === "TKT-000001"));
        }
      },
    );

    await t.test(
      "creates, assigns, updates, transitions, confirms, and prevents duplicate IDs",
      async () => {
        const businessId = `TKT-TEST-${randomUUID()}`;
        const ticket = await service.create({
          businessId,
          customerId: customer.business_id,
          issueType: "PHYSICAL_LINE",
          issue: "Temporary ticket-service test",
          category: "TEST",
          priority: "MEDIUM",
        });
        ticketIds.push(ticket.id);
        assert.equal(ticket.customerType, "HOME");

        await assert.rejects(
          service.create({
            businessId,
            customerId: customer.business_id,
            issueType: "OTHER",
            issue: "Duplicate temporary ticket",
            priority: "LOW",
          }),
          (error: unknown) => error instanceof TicketServiceError && error.statusCode === 409,
        );

        const unassignedBefore = await service.list({
          search: businessId,
          assigned: false,
          page: 1,
          limit: 20,
          sortBy: "createdAt",
          sortOrder: "desc",
        });
        assert.equal(unassignedBefore.total, 1);
        const assigned = await service.assign(ticket.id, {
          employeeId: employee.business_id,
          teamId: employee.team_id,
          departmentId: employee.department_id,
          reason: "Automated test assignment",
        });
        assert.equal(assigned.assignedEmployeeId, employee.business_id);
        assert.equal(assigned.teamId, employee.team_id);
        assert.ok(assigned.assignmentHistory.length > 0);
        const unassigned = await service.list({
          search: businessId,
          assigned: false,
          page: 1,
          limit: 20,
          sortBy: "createdAt",
          sortOrder: "desc",
        });
        assert.equal(unassigned.total, 0);

        const updated = await service.update(ticket.id, {
          issue: "Updated temporary ticket",
          priority: "HIGH",
        });
        assert.equal(updated.issue, "Updated temporary ticket");
        assert.equal(updated.priority, "HIGH");

        await service.changeStatus(ticket.id, { status: "IN_PROGRESS" });
        await service.changeStatus(ticket.id, { status: "RESOLVED" });
        await service.changeStatus(ticket.id, { status: "CUSTOMER_CONFIRMATION" });
        const closed = await service.confirm(ticket.id, {
          outcome: "CONFIRMED",
          contactedByEmployeeId: employee.business_id,
          note: "Customer confirmed the service is restored.",
        });
        assert.equal(closed.status, "CLOSED");
        assert.equal(closed.confirmations[0]?.outcome, "CONFIRMED");
        assert.ok(
          closed.statusHistory.some((entry) => entry.oldStatus === "CUSTOMER_CONFIRMATION"),
        );
      },
    );

    await t.test(
      "creates material requests and requires issued material before resuming work",
      async () => {
        if (!inventoryItem) {
          return;
        }
        const ticket = await service.create({
          businessId: `TKT-TEST-${randomUUID()}`,
          customerId: customer.business_id,
          issueType: "PHYSICAL_LINE",
          issue: "Temporary material workflow test",
          priority: "MEDIUM",
        });
        ticketIds.push(ticket.id);
        await service.assign(ticket.id, {
          employeeId: employee.business_id,
          reason: "Assign before requesting material.",
        });
        await service.changeStatus(ticket.id, { status: "IN_PROGRESS" });

        const waiting = await service.createMaterialRequest(ticket.id, {
          inventoryItemId: inventoryItem.id,
          quantity: 1,
          requestedByEmployeeId: employee.business_id,
        }, employee.id);
        assert.equal(waiting.status, "WAITING_MATERIAL");
        assert.equal(waiting.materialRequests[0]?.status, "REQUESTED");

        await assert.rejects(
          service.changeStatus(ticket.id, { status: "IN_PROGRESS" }),
          (error: unknown) => error instanceof TicketServiceError && error.statusCode === 409,
        );

        const requestId = waiting.materialRequests[0]?.id;
        assert.ok(requestId);
        await prisma.materialRequest.update({
          where: { id: requestId },
          data: { status: "ISSUED" },
        });
        const resumed = await service.changeStatus(ticket.id, { status: "IN_PROGRESS" });
        assert.equal(resumed.status, "IN_PROGRESS");
      },
    );

    await t.test(
      "records remarks, creates field jobs, and enforces escalation levels",
      async () => {
        const physical = await service.create({
          businessId: `TKT-TEST-${randomUUID()}`,
          customerId: customer.business_id,
          issueType: "PHYSICAL_LINE",
          issue: "Temporary field job workflow test",
          priority: "MEDIUM",
        });
        ticketIds.push(physical.id);
        await service.assign(physical.id, {
          employeeId: employee.business_id,
          reason: "Assign before creating field work.",
        });
        const remark = await service.addRemark(physical.id, {
          body: "Physical line inspection required.",
          createdByEmployeeId: employee.business_id,
        });
        assert.equal(remark.remarksHistory[0]?.body, "Physical line inspection required.");

        const fieldJob = await service.createFieldJob(
          physical.id,
          {
            engineerId: employee.business_id,
            notes: "Inspect the customer connection.",
            scheduledAt: new Date(Date.now() + 86_400_000),
          },
          employee.id,
        );
        assert.equal(fieldJob.fieldJobs[0]?.engineerId, employee.business_id);

        await assert.rejects(
          service.escalate(physical.id, {
            level: "NOC_L2",
            toEmployeeId: employee.business_id,
            reason: "Incorrect escalation path.",
          }),
          (error: unknown) => error instanceof TicketServiceError && error.statusCode === 400,
        );

        const logical = await service.create({
          businessId: `TKT-TEST-${randomUUID()}`,
          customerId: customer.business_id,
          issueType: "LOGICAL",
          issue: "Temporary NOC escalation test",
          priority: "HIGH",
        });
        ticketIds.push(logical.id);
        await service.assign(logical.id, {
          employeeId: employee.business_id,
          reason: "Assign before escalation.",
        });
        const escalated = await service.escalate(logical.id, {
          level: "NOC_L2",
          fromEmployeeId: employee.business_id,
          toEmployeeId: employee.business_id,
          reason: "Network-layer diagnostics required.",
        });
        assert.equal(escalated.status, "ESCALATED");
        assert.equal(escalated.escalations[0]?.level, "NOC_L2");
      },
    );

    await t.test(
      "completes and reviews a database field job before customer confirmation",
      async () => {
        const ticket = await service.create({
          businessId: `TKT-TEST-${randomUUID()}`,
          customerId: customer.business_id,
          issueType: "PHYSICAL_LINE",
          issue: "Temporary field-job acceptance test",
          priority: "MEDIUM",
        });
        ticketIds.push(ticket.id);

        await service.createFieldJob(
          ticket.id,
          { notes: "Temporary field job for acceptance testing." },
          employee.id,
          true,
        );
        const listed = await service.listFieldJobs({
          ticketId: ticket.id,
          page: 1,
          limit: 10,
          manageAll: true,
        });
        const job = listed.data[0];
        assert.ok(job, "The linked field job should be listed.");

        await service.updateFieldJob(
          job.id,
          {
            action: "assign",
            engineerId: employee.business_id,
            reason: "Assign temporary test field job.",
          },
          employee.id,
          true,
        );
        await service.updateFieldJob(job.id, { action: "start" }, employee.id, true);
        await service.updateFieldJob(
          job.id,
          {
            action: "complete",
            work: "Repaired the temporary test connection.",
            outcome: "Service restored.",
          },
          employee.id,
          true,
        );
        const accepted = await service.updateFieldJob(
          job.id,
          { action: "review", decision: "ACCEPT", reason: "Verified for acceptance test." },
          employee.id,
          true,
        );
        assert.equal(accepted.ticketStatus, "CUSTOMER_CONFIRMATION");

        const confirmation = await service.confirm(ticket.id, {
          outcome: "NO_RESPONSE",
          contactedByEmployeeId: employee.business_id,
          note: "Temporary no-response acceptance test.",
        });
        assert.equal(confirmation.status, "REOPENED");

        const audit = await prisma.auditLog.findMany({
          where: { module: "field_jobs", entity_id: job.id },
          select: { actor_id: true, entity_type: true },
        });
        assert.ok(audit.some((entry) => entry.actor_id === employee.id));
        assert.ok(audit.some((entry) => entry.entity_type === "FIELD_JOB_SUPPORT_ACCEPTED"));
      },
    );

    await t.test("rejects invalid status transitions and reports missing tickets", async () => {
      await assert.rejects(
        service.get(`TKT-MISSING-${randomUUID()}`),
        (error: unknown) => error instanceof TicketServiceError && error.statusCode === 404,
      );

      const ticket = await service.create({
        businessId: `TKT-TEST-${randomUUID()}`,
        customerId: customer.business_id,
        issueType: "OTHER",
        issue: "Temporary transition test",
        priority: "LOW",
      });
      ticketIds.push(ticket.id);
      await assert.rejects(
        service.changeStatus(ticket.id, { status: "CLOSED" }),
        (error: unknown) => error instanceof TicketServiceError && error.statusCode === 409,
      );
    });

    await t.test("links physical child tickets to a master outage without nesting", async () => {
      const master = await service.create({
        businessId: `TKT-MASTER-${randomUUID()}`,
        customerId: customer.business_id,
        issueType: "CABLE_DAMAGE",
        issue: "Temporary fiber outage",
        priority: "HIGH",
      });
      const child = await service.create({
        businessId: `TKT-CHILD-${randomUUID()}`,
        customerId: customer.business_id,
        issueType: "PHYSICAL_LINE",
        issue: "Temporary impacted customer",
        priority: "HIGH",
      });
      const grandchild = await service.create({
        businessId: `TKT-GRANDCHILD-${randomUUID()}`,
        customerId: customer.business_id,
        issueType: "PHYSICAL_LINE",
        issue: "Temporary nested ticket rejection",
        priority: "LOW",
      });
      ticketIds.push(master.id, child.id, grandchild.id);

      const linkedChild = await service.linkChild({
        masterTicketId: master.id,
        childTicketId: child.id,
        changedByEmployeeId: employee.business_id,
      });
      assert.equal(linkedChild.masterTicketId, master.id);
      assert.ok((await service.get(master.id)).childTicketIds.includes(child.id));
      await assert.rejects(
        service.linkChild({ masterTicketId: child.id, childTicketId: grandchild.id }),
        (error: unknown) =>
          error instanceof TicketServiceError &&
          error.code === "ticket_hierarchy_invalid_depth" &&
          error.statusCode === 409,
      );
      await assert.rejects(
        service.linkChild({ masterTicketId: master.id, childTicketId: master.id }),
        (error: unknown) =>
          error instanceof TicketServiceError &&
          error.code === "ticket_hierarchy_self_link" &&
          error.statusCode === 400,
      );

      const unlinkedChild = await service.unlinkChild({
        masterTicketId: master.id,
        childTicketId: child.id,
        changedByEmployeeId: employee.business_id,
      });
      assert.equal(unlinkedChild.masterTicketId, null);
      assert.ok(!(await service.get(master.id)).childTicketIds.includes(child.id));

      const childRecord = await prisma.ticket.findUnique({
        where: { business_id: child.id },
        select: { id: true },
      });
      assert.ok(childRecord);
      const audit = await prisma.auditLog.findMany({
        where: {
          module: "tickets",
          entity_id: childRecord.id,
          entity_type: { in: ["MASTER_CHILD_LINKED", "MASTER_CHILD_UNLINKED"] },
        },
        select: { entity_type: true, actor_id: true },
      });
      assert.ok(audit.some((entry) => entry.entity_type === "MASTER_CHILD_LINKED"));
      assert.ok(audit.some((entry) => entry.entity_type === "MASTER_CHILD_UNLINKED"));
      assert.ok(audit.every((entry) => entry.actor_id === employee.id));
    });

    await t.test(
      "tracks ticket SLA deadlines and advances through delayed escalation tiers",
      async () => {
        const suffix = randomUUID();
        const policy = await prisma.slaPolicy.create({
          data: {
            name: `Ticket SLA ${suffix}`,
            priority: "CRITICAL",
            response_time: "15m",
            resolution_time: "30m",
            escalation_team_id: employee.team_id,
            ...(employee.team_id
              ? {
                  escalation_steps: {
                    create: [
                      { position: 0, after_minutes: 0, team_id: employee.team_id },
                      { position: 1, after_minutes: 10, team_id: employee.team_id },
                    ],
                  },
                }
              : {}),
          },
          select: { id: true },
        });
        let ticketId: string | null = null;
        try {
          const ticket = await service.create({
            businessId: `TKT-SLA-${suffix}`,
            customerId: customer.business_id,
            issueType: "PHYSICAL_LINE",
            issue: "Temporary SLA enforcement test",
            priority: "CRITICAL",
          });
          ticketIds.push(ticket.id);
          ticketId = ticket.id;
          const createdAt = new Date(ticket.createdAt);
          assert.equal(ticket.slaPolicyId, policy.id);
          assert.equal(
            new Date(ticket.responseDueAt!).getTime(),
            createdAt.getTime() + 15 * 60_000,
          );
          assert.equal(
            new Date(ticket.resolutionDueAt!).getTime(),
            createdAt.getTime() + 30 * 60_000,
          );

          const due = new Date(Date.now() - 60_000);
          await prisma.ticket.update({
            where: { business_id: ticket.id },
            data: { response_due_at: due, resolution_due_at: due },
          });
          await service.addMessage(ticket.id, {
            body: "Late customer-visible first response.",
            customerVisible: true,
            employeeId: employee.business_id,
          });
          const now = new Date();
          const firstRun = await runTicketSlaEnforcement({ now });
          assert.equal(firstRun.responseBreaches, 1);
          assert.equal(firstRun.resolutionBreaches, 1);
          assert.equal(firstRun.escalated, employee.team_id ? 1 : 0);

          const enforced = await service.get(ticket.id);
          assert.ok(enforced.firstResponseAt);
          assert.equal(enforced.responseBreachedAt, due.toISOString());
          assert.equal(enforced.resolutionBreachedAt, due.toISOString());
          if (employee.team_id) {
            assert.equal(enforced.status, "ESCALATED");
            assert.equal(enforced.teamId, employee.team_id);
            assert.ok(enforced.slaEscalatedAt);
          }

          const secondRun = await runTicketSlaEnforcement({ now: new Date(now.getTime() + 1000) });
          assert.equal(secondRun.responseBreaches, 0);
          assert.equal(secondRun.resolutionBreaches, 0);
          assert.equal(secondRun.escalated, 0);
          const thirdRun = await runTicketSlaEnforcement({
            now: new Date(now.getTime() + 11 * 60_000),
          });
          assert.equal(thirdRun.escalated, employee.team_id ? 1 : 0);
          const ticketRecord = await prisma.ticket.findUniqueOrThrow({
            where: { business_id: ticket.id },
            select: { id: true, sla_escalation_step_id: true },
          });
          const escalations = await prisma.ticketEscalation.findMany({
            where: { ticket_id: ticketRecord.id, sla_escalation_step_id: { not: null } },
            orderBy: { createdAt: "asc" },
          });
          assert.equal(escalations.length, employee.team_id ? 2 : 0);
          if (employee.team_id) {
            assert.equal(
              ticketRecord.sla_escalation_step_id,
              escalations[1]?.sla_escalation_step_id,
            );
          }
          const audit = await prisma.auditLog.findMany({
            where: {
              module: "tickets",
              entity_id: ticketRecord.id,
              entity_type: {
                in: [
                  "TICKET_RESPONSE_SLA_BREACHED",
                  "TICKET_RESOLUTION_SLA_BREACHED",
                  "TICKET_SLA_ESCALATED",
                ],
              },
            },
            select: { entity_type: true },
          });
          assert.equal(
            audit.filter((entry) => entry.entity_type === "TICKET_RESPONSE_SLA_BREACHED").length,
            1,
          );
          assert.equal(
            audit.filter((entry) => entry.entity_type === "TICKET_RESOLUTION_SLA_BREACHED").length,
            1,
          );
          assert.equal(
            audit.filter((entry) => entry.entity_type === "TICKET_SLA_ESCALATED").length,
            employee.team_id ? 2 : 0,
          );

          const invalidPolicy = await prisma.slaPolicy.create({
            data: {
              name: `Invalid SLA ${suffix}`,
              priority: "LOW",
              response_time: "ten minutes",
              resolution_time: "2h",
            },
            select: { id: true },
          });
          try {
            await assert.rejects(
              service.create({
                businessId: `TKT-SLA-INVALID-${suffix}`,
                customerId: customer.business_id,
                issueType: "OTHER",
                issue: "Invalid SLA policy rejection test",
                priority: "LOW",
              }),
              (error: unknown) =>
                error instanceof TicketServiceError &&
                error.code === "invalid_sla_policy" &&
                error.statusCode === 409,
            );
          } finally {
            await prisma.slaPolicy.delete({ where: { id: invalidPolicy.id } });
          }
        } finally {
          if (ticketId) {
            const record = await prisma.ticket.findUnique({
              where: { business_id: ticketId },
              select: { id: true },
            });
            if (record) {
              await prisma.auditLog.deleteMany({
                where: { module: "tickets", entity_id: record.id },
              });
              await prisma.ticketEscalation.deleteMany({ where: { ticket_id: record.id } });
              await prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: record.id } });
              await prisma.ticketAssignment.deleteMany({ where: { ticket_id: record.id } });
              await prisma.ticketMessage.deleteMany({ where: { ticket_id: record.id } });
            }
            ticketIds.splice(ticketIds.indexOf(ticketId), 1);
            await prisma.ticket.deleteMany({ where: { business_id: ticketId } });
          }
          await prisma.slaPolicy.delete({ where: { id: policy.id } });
        }
      },
    );

    await t.test("keeps the in-memory ticket repository independently selectable", async () => {
      const mockService = new TicketService(new MockTicketRepository());
      const mockList = await mockService.list({
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      assert.ok(mockList.data.some((ticket) => ticket.id === "TKT-1001"));
      const mock = await mockService.create({
        customerId: "MOCK-CUSTOMER",
        issueType: "OTHER",
        issue: "Mock-only test",
        priority: "LOW",
      });
      assert.equal((await mockService.get(mock.id)).issue, "Mock-only test");
      const master = await mockService.create({
        customerId: "MOCK-CUSTOMER",
        issueType: "CABLE_DAMAGE",
        issue: "Mock master outage",
        priority: "HIGH",
      });
      const child = await mockService.create({
        customerId: "MOCK-CUSTOMER",
        issueType: "OTHER",
        issue: "Mock outage child",
        priority: "LOW",
      });
      const linked = await mockService.linkChild({
        masterTicketId: master.id,
        childTicketId: child.id,
      });
      assert.equal(linked.masterTicketId, master.id);
      assert.ok((await mockService.get(master.id)).childTicketIds.includes(child.id));
      await mockService.unlinkChild({ masterTicketId: master.id, childTicketId: child.id });
      assert.equal((await mockService.get(child.id)).masterTicketId, null);
      await mockService.softDelete(mock.id);
      await assert.rejects(
        mockService.get(mock.id),
        (error: unknown) => error instanceof TicketServiceError && error.statusCode === 404,
      );
    });
  } finally {
    for (const businessId of ticketIds) {
      const ticket = await prisma.ticket.findUnique({
        where: { business_id: businessId },
        select: { id: true, field_jobs: { select: { id: true } } },
      });
      if (!ticket) continue;
      const auditEntityIds = [ticket.id, ...ticket.field_jobs.map((job) => job.id)];
      await prisma.$transaction([
        prisma.auditLog.deleteMany({
          where: {
            module: { in: ["tickets", "field_jobs"] },
            entity_id: { in: auditEntityIds },
          },
        }),
        prisma.ticketRemark.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.customerConfirmation.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.ticketEscalation.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.ticketStatusHistory.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.ticketAssignment.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.materialRequest.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.fieldVisit.deleteMany({
          where: { field_job_id: { in: ticket.field_jobs.map((job) => job.id) } },
        }),
        prisma.fieldJob.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.communicationLog.deleteMany({ where: { ticket_id: ticket.id } }),
        prisma.ticket.delete({ where: { id: ticket.id } }),
      ]);
    }
    await prisma.$disconnect();
  }
});
