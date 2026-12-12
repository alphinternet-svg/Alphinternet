import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { PrismaCommunicationLogRepository } from "../src/modules/communication-log.prisma-repository.js";
import { CustomerService } from "../src/modules/customer.service.js";
import { PrismaCustomerRepository } from "../src/modules/customer.prisma-repository.js";
import { MockLeadRepository } from "../src/modules/lead.mock-repository.js";
import { PrismaLeadRepository } from "../src/modules/lead.prisma-repository.js";
import { LeadService, LeadServiceError } from "../src/modules/lead.service.js";

test("lead service uses PostgreSQL and retains an explicit mock repository", async (t) => {
  const repository = new PrismaLeadRepository();
  const service = new LeadService(repository);
  const businessId = `LEAD-TEST-${randomUUID()}`;
  const reusedLeadBusinessId = `LEAD-TEST-${randomUUID()}`;
  const email = `lead-test-${randomUUID()}@example.com`;
  const mobile = `+8801${Math.floor(100000000 + Math.random() * 899999999)}`;
  let customerId: string | null = null;
  let leadDatabaseId: string | null = null;
  let conversionCommunicationId: string | null = null;

  try {
    await prisma.$connect();

    await t.test("lists seeded leads and verifies the seeded employee assignment", async () => {
      const result = await service.list({
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      const seededLead = result.data.find((lead) => lead.businessId === "LEAD-000001");

      assert.ok(seededLead);
      assert.ok(seededLead.assignedEmployeeId);
      const detail = await service.get("LEAD-000001");
      assert.equal(detail.status, "ASSIGNED");
      assert.ok(detail.assignments.some((assignment) => assignment.employeeId));
      assert.ok(detail.followUps.length > 0);
    });

    await t.test("searches and filters by status, customer type, and source", async () => {
      const search = await service.list({
        search: "LEAD-000001",
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      const assigned = await service.list({
        status: "ASSIGNED",
        assigned: true,
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      const home = await service.list({
        customerType: "HOME",
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      const website = await service.list({
        source: "Website",
        page: 1,
        limit: 100,
        sortBy: "createdAt",
        sortOrder: "desc",
      });

      assert.ok(search.data.some((lead) => lead.businessId === "LEAD-000001"));
      assert.ok(
        assigned.data.every((lead) => lead.status === "ASSIGNED" && lead.assignedEmployeeId),
      );
      assert.ok(home.data.every((lead) => lead.customerType === "HOME"));
      assert.ok(website.data.every((lead) => lead.source.toLowerCase() === "website"));
    });

    await t.test("creates, assigns, updates, and advances a temporary lead", async () => {
      const created = await service.create({
        businessId,
        name: "Automated Lead Test",
        email,
        mobile,
        source: "Referral",
        customerType: "CORPORATE",
        area: "Automated Test Area",
        notes: "Created by the backend integration test.",
      });
      leadDatabaseId =
        (
          await prisma.lead.findUnique({
            where: { business_id: businessId },
            select: { id: true },
          })
        )?.id ?? null;
      assert.equal(created.businessId, businessId);
      assert.equal(created.customerType, "CORPORATE");
      assert.equal(created.status, "NEW");
      const communication = await new PrismaCommunicationLogRepository().create({
        leadId: businessId,
        type: "PHONE",
        direction: "OUTBOUND",
        result: "ANSWERED",
        note: "Retain this communication after conversion.",
      });
      conversionCommunicationId = communication.id;
      await assert.rejects(
        service.convert(businessId),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 409 &&
          error.code === "lead_not_won",
      );

      const employee = await prisma.employee.findFirst({
        where: { status: "ACTIVE", deletedAt: null },
        select: { id: true },
      });
      assert.ok(employee, "An active employee is required for assignment verification.");

      const assigned = await service.assign(businessId, {
        employeeId: employee.id,
        followUpAt: new Date(Date.now() + 86400000),
        note: "Call the corporate contact.",
      });
      assert.equal(assigned.status, "ASSIGNED");
      assert.ok(assigned.assignments.some((assignment) => assignment.employeeId === employee.id));
      assert.ok(assigned.followUps.length > 0);

      const updated = await service.update(businessId, {
        name: "Updated Automated Lead",
        notes: "Updated by test.",
      });
      assert.equal(updated.name, "Updated Automated Lead");
      assert.equal(updated.businessId, businessId);

      await service.updateStatus(businessId, "CONTACTED");
      await service.updateStatus(businessId, "QUALIFIED");
      await service.updateStatus(businessId, "NEGOTIATION");
      const won = await service.updateStatus(businessId, "WON");
      assert.equal(won.status, "WON");
      assert.deepEqual(
        won.statusHistory.slice(0, 4).map((entry) => entry.status),
        ["WON", "NEGOTIATION", "QUALIFIED", "CONTACTED"],
      );
    });

    await t.test("converts once transactionally and prevents a duplicate customer", async () => {
      const conversion = await service.convert(businessId);
      customerId = conversion.customer.id;
      assert.equal(conversion.lead.status, "WON");
      assert.equal(conversion.customer.type, "CORPORATE");
      assert.equal(conversion.customer.reused, false);

      const customer = await prisma.customer.findUnique({
        where: { id: customerId },
        include: { contacts: true, addresses: true },
      });
      assert.equal(customer?.type, "CORPORATE");
      assert.equal(customer?.email, email);
      assert.equal(customer?.mobile, mobile);
      assert.equal(customer?.contacts.length, 1);
      assert.equal(customer?.contacts[0]?.email, email);
      assert.equal(customer?.addresses[0]?.area, "Automated Test Area");
      const retainedCommunication = await prisma.communicationLog.findUnique({
        where: { id: conversionCommunicationId ?? "" },
        select: { lead_id: true, customer_id: true },
      });
      assert.equal(retainedCommunication?.lead_id, leadDatabaseId);
      assert.equal(retainedCommunication?.customer_id, customerId);
      const customerDetail = await new CustomerService(new PrismaCustomerRepository()).get(
        conversion.customer.businessId,
      );
      assert.ok(
        customerDetail.communicationLogs.some((entry) => entry.id === conversionCommunicationId),
      );

      const repeated = await service.convert(businessId);
      assert.equal(repeated.customer.id, customerId);
      assert.equal(repeated.customer.reused, true);
      await service.create({
        businessId: reusedLeadBusinessId,
        name: "Existing Customer Reuse Test",
        email,
        mobile,
        source: "Referral",
        customerType: "CORPORATE",
        status: "WON",
      });
      const reused = await service.convert(reusedLeadBusinessId);
      assert.equal(reused.customer.id, customerId);
      assert.equal(reused.customer.reused, true);
      const matchingCustomers = await prisma.customer.count({
        where: {
          OR: [{ email }, { mobile }],
          deletedAt: null,
        },
      });
      assert.equal(matchingCustomers, 1);
    });

    await t.test("rejects duplicate IDs, invalid transitions, and missing leads", async () => {
      await assert.rejects(
        service.create({
          businessId,
          name: "Duplicate Test Lead",
          email: `duplicate-${randomUUID()}@example.com`,
          source: "Website",
          customerType: "HOME",
        }),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 409 &&
          error.code === "duplicate_business_id",
      );

      await assert.rejects(
        service.updateStatus(businessId, "CONTACTED"),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 400 &&
          error.code === "invalid_status_transition",
      );
      await assert.rejects(
        service.get("LEAD-DOES-NOT-EXIST"),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 404 &&
          error.code === "lead_not_found",
      );
      await assert.rejects(
        service.update("LEAD-DOES-NOT-EXIST", { name: "Missing Lead" }),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 404 &&
          error.code === "lead_not_found",
      );
      await assert.rejects(
        service.assign(businessId, { employeeId: "EMPLOYEE-DOES-NOT-EXIST" }),
        (error: unknown) =>
          error instanceof LeadServiceError &&
          error.statusCode === 404 &&
          error.code === "employee_not_found",
      );
    });

    await t.test("keeps a separately selectable mock data source", async () => {
      const mockService = new LeadService(new MockLeadRepository());
      const mockResult = await mockService.list({
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      assert.ok(mockResult.total >= 4);
      assert.ok(mockResult.data.some((lead) => lead.businessId === "LEAD-3018"));
      const mockLead = await mockService.create({
        name: "Mock-only test lead",
        email: `mock-${randomUUID()}@example.com`,
        source: "Other",
        customerType: "SME",
      });
      assert.equal(mockLead.customerType, "SME");
    });
  } finally {
    const leads = await prisma.lead.findMany({
      where: { business_id: { in: [businessId, reusedLeadBusinessId] } },
      select: { id: true },
    });
    const customer = customerId
      ? await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } })
      : null;
    await prisma.$transaction(async (transaction) => {
      for (const lead of leads) {
        await transaction.communicationLog.deleteMany({ where: { lead_id: lead.id } });
        await transaction.leadAssignment.deleteMany({ where: { lead_id: lead.id } });
        await transaction.leadFollowUp.deleteMany({ where: { lead_id: lead.id } });
        await transaction.leadStatusHistory.deleteMany({ where: { lead_id: lead.id } });
        await transaction.lead.update({
          where: { id: lead.id },
          data: { customer_id: null },
        });
        await transaction.lead.delete({ where: { id: lead.id } });
      }
      if (customer) {
        await transaction.customerContact.deleteMany({
          where: { customer_id: customer.id },
        });
        await transaction.customerAddress.deleteMany({
          where: { customer_id: customer.id },
        });
        await transaction.customerService.deleteMany({
          where: { customer_id: customer.id },
        });
        await transaction.customerPackage.deleteMany({
          where: { customer_id: customer.id },
        });
        await transaction.customer.delete({ where: { id: customer.id } });
      }
    });
    await prisma.$disconnect();
  }
});
