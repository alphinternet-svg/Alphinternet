import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { CustomerService } from "../src/modules/customer.service.js";
import { PrismaCustomerRepository } from "../src/modules/customer.prisma-repository.js";
import {
  CommunicationLogService,
  CommunicationLogServiceError,
} from "../src/modules/communication-log.service.js";
import { MockCommunicationLogRepository } from "../src/modules/communication-log.mock-repository.js";
import { PrismaCommunicationLogRepository } from "../src/modules/communication-log.prisma-repository.js";
import { createCommunicationLogsRouter } from "../src/modules/communication-logs.js";
import type { CommunicationLogRepository } from "../src/modules/communication-log.types.js";

test("communication log service persists related communication history in PostgreSQL", async (t) => {
  const repository = new PrismaCommunicationLogRepository();
  const service = new CommunicationLogService(repository);
  const businessId = `LEAD-COMM-TEST-${randomUUID()}`;
  const followUpAt = new Date(Date.now() + 86400000);
  const createdLogIds: string[] = [];
  let leadId: string | null = null;

  try {
    await prisma.$connect();
    const [customer, employee, ticket] = await Promise.all([
      prisma.customer.findUnique({
        where: { business_id: "ALP-000001" },
        select: { id: true, business_id: true, name: true },
      }),
      prisma.employee.findFirst({
        where: { status: "ACTIVE", deletedAt: null },
        select: { id: true, business_id: true, full_name: true },
      }),
      prisma.ticket.findUnique({
        where: { business_id: "TKT-000001" },
        select: { id: true, business_id: true },
      }),
    ]);
    assert.ok(customer, "Seeded customer is required for communication history tests.");
    assert.ok(employee, "Seeded employee is required for ownership tests.");
    assert.ok(ticket, "Seeded ticket is required for relation compatibility tests.");

    const lead = await prisma.lead.create({
      data: {
        business_id: businessId,
        name: "Temporary Communication Test Lead",
        type: "HOME",
        email: `comm-${randomUUID()}@example.com`,
        mobile: `+8801${Math.floor(100000000 + Math.random() * 899999999)}`,
        source: "Other",
      },
      select: { id: true, business_id: true },
    });
    leadId = lead.id;

    await t.test(
      "creates log with customer, lead, employee, ticket, and lead follow-up",
      async () => {
        const communication = await service.create({
          customerId: customer.business_id,
          leadId: lead.business_id,
          employeeId: employee.business_id,
          ticketId: ticket.business_id,
          type: "PHONE",
          direction: "OUTBOUND",
          result: "CALLBACK_REQUESTED",
          note: "Please call again tomorrow.",
          followUpAt,
        });
        createdLogIds.push(communication.id);

        assert.equal(communication.customerId, customer.id);
        assert.equal(communication.leadId, lead.id);
        assert.equal(communication.employeeId, employee.id);
        assert.equal(communication.ticketId, ticket.id);
        assert.equal(communication.employee, employee.full_name);
        assert.equal(communication.customer?.businessId, customer.business_id);
        assert.equal(communication.lead?.businessId, lead.business_id);
        assert.equal(communication.ticket?.businessId, ticket.business_id);
        assert.equal(communication.followUp, followUpAt.toISOString().slice(0, 10));
        assert.equal(communication.result, "CALLBACK_REQUESTED");

        const followUp = await prisma.leadFollowUp.findFirst({
          where: { lead_id: lead.id, due_at: followUpAt },
        });
        assert.ok(followUp);
        assert.equal(followUp.status, "PENDING");
      },
    );

    await t.test(
      "lists with pagination, search, relation filters, type, direction, and result",
      async () => {
        const second = await service.create({
          customerId: customer.business_id,
          leadId: lead.business_id,
          employeeId: employee.id,
          ticketId: ticket.id,
          type: "SMS",
          direction: "INBOUND",
          result: "ANSWERED",
          note: "Customer confirmed the details.",
        });
        createdLogIds.push(second.id);

        const queryBase = {
          leadId: lead.business_id,
          page: 1,
          limit: 20,
          sortBy: "createdAt" as const,
          sortOrder: "desc" as const,
        };
        const all = await service.list(queryBase);
        const search = await service.list({ ...queryBase, search: "confirmed the details" });
        const customerFilter = await service.list({
          ...queryBase,
          customerId: customer.business_id,
        });
        const employeeFilter = await service.list({
          ...queryBase,
          employeeId: employee.business_id,
        });
        const ticketFilter = await service.list({ ...queryBase, ticketId: ticket.business_id });
        const typeFilter = await service.list({ ...queryBase, type: "PHONE" });
        const directionFilter = await service.list({ ...queryBase, direction: "OUTBOUND" });
        const resultFilter = await service.list({ ...queryBase, result: "CALLBACK_REQUESTED" });
        const page = await service.list({ ...queryBase, limit: 1 });

        assert.equal(all.total, 2);
        assert.equal(search.total, 1);
        assert.equal(search.data[0]?.id, second.id);
        assert.equal(customerFilter.total, 2);
        assert.equal(employeeFilter.total, 2);
        assert.equal(ticketFilter.total, 2);
        assert.equal(typeFilter.total, 1);
        assert.equal(directionFilter.total, 1);
        assert.equal(resultFilter.total, 1);
        assert.equal(page.data.length, 1);
        assert.equal(page.total, 2);

        const customerDetail = await new CustomerService(new PrismaCustomerRepository()).get(
          customer.business_id,
        );
        assert.ok(customerDetail.communicationLogs.some((entry) => entry.id === second.id));
      },
    );

    await t.test("loads communication detail and returns not found for missing IDs", async () => {
      const record = await service.get(createdLogIds[0] ?? "");
      assert.equal(record.lead?.businessId, businessId);
      assert.equal(record.employee, employee.full_name);
      assert.equal(record.ticket?.businessId, ticket.business_id);

      await assert.rejects(
        service.get(randomUUID()),
        (error: unknown) =>
          error instanceof CommunicationLogServiceError &&
          error.statusCode === 404 &&
          error.code === "communication_log_not_found",
      );
    });

    await t.test(
      "rejects missing relation, follow-up date, and invalid related records",
      async () => {
        await assert.rejects(
          service.create({ type: "PHONE", direction: "OUTBOUND" }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 400 &&
            error.code === "communication_relation_required",
        );
        await assert.rejects(
          service.create({
            leadId: lead.business_id,
            type: "PHONE",
            direction: "OUTBOUND",
            result: "CALLBACK_REQUESTED",
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 400 &&
            error.code === "follow_up_date_required",
        );
        await assert.rejects(
          service.create({
            customerId: customer.business_id,
            type: "PHONE",
            direction: "OUTBOUND",
            followUpAt,
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 400 &&
            error.code === "follow_up_requires_lead",
        );
        await assert.rejects(
          service.create({
            customerId: "ALP-DOES-NOT-EXIST",
            type: "PHONE",
            direction: "OUTBOUND",
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 404 &&
            error.code === "customer_not_found",
        );
        await assert.rejects(
          service.create({
            leadId: "LEAD-DOES-NOT-EXIST",
            type: "PHONE",
            direction: "OUTBOUND",
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 404 &&
            error.code === "lead_not_found",
        );
        await assert.rejects(
          service.create({
            employeeId: "EMP-DOES-NOT-EXIST",
            ticketId: ticket.business_id,
            type: "PHONE",
            direction: "OUTBOUND",
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 404 &&
            error.code === "employee_not_found",
        );
        await assert.rejects(
          service.create({
            ticketId: "TKT-DOES-NOT-EXIST",
            type: "PHONE",
            direction: "OUTBOUND",
          }),
          (error: unknown) =>
            error instanceof CommunicationLogServiceError &&
            error.statusCode === 404 &&
            error.code === "ticket_not_found",
        );
      },
    );

    await t.test(
      "serves HTTP list, detail, create, validation, and sanitized failures",
      async () => {
        const app = express();
        app.use(express.json());
        app.use("/api/v1/communication-logs", createCommunicationLogsRouter(repository));
        const server = app.listen(0);
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        const baseUrl = `http://127.0.0.1:${address.port}/api/v1/communication-logs`;

        try {
          const listResponse = await fetch(`${baseUrl}?leadId=${businessId}`);
          assert.equal(listResponse.status, 200);
          const list = (await listResponse.json()) as { data: unknown[]; total: number };
          assert.equal(list.total, 2);

          const detailResponse = await fetch(`${baseUrl}/${createdLogIds[0]}`);
          assert.equal(detailResponse.status, 200);

          const invalidResponse = await fetch(baseUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ type: "NOT_A_TYPE", direction: "OUTBOUND" }),
          });
          assert.equal(invalidResponse.status, 400);

          const missingResponse = await fetch(`${baseUrl}/${randomUUID()}`);
          assert.equal(missingResponse.status, 404);
        } finally {
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }

        const failingRepository: CommunicationLogRepository = {
          list: async () => {
            throw new Error("database connection detail must not leak");
          },
          findById: async () => null,
          create: async () => {
            throw new Error("database connection detail must not leak");
          },
        };
        const failingApp = express();
        failingApp.use(express.json());
        failingApp.use(
          "/api/v1/communication-logs",
          createCommunicationLogsRouter(failingRepository),
        );
        const failingServer = failingApp.listen(0);
        await new Promise<void>((resolve) => failingServer.once("listening", resolve));
        const failingAddress = failingServer.address();
        assert.ok(failingAddress && typeof failingAddress !== "string");
        try {
          const response = await fetch(
            `http://127.0.0.1:${failingAddress.port}/api/v1/communication-logs`,
          );
          assert.equal(response.status, 500);
          const body = await response.text();
          assert.ok(!body.includes("database connection detail"));
        } finally {
          await new Promise<void>((resolve, reject) =>
            failingServer.close((error) => (error ? reject(error) : resolve())),
          );
        }
      },
    );

    await t.test("supports an explicitly selected mock repository independently", async () => {
      const mockRepository = new MockCommunicationLogRepository();
      const mockService = new CommunicationLogService(mockRepository);
      const initial = await mockService.list({
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      assert.equal(initial.total, 2);
      assert.ok(initial.data.some((entry) => entry.id === "COM-8801"));

      const created = await mockService.create({
        leadId: "LEAD-3018",
        type: "PHONE",
        direction: "OUTBOUND",
        result: "ANSWERED",
        note: "Created in explicit mock mode.",
      });
      assert.equal((await mockRepository.findById(created.id))?.id, created.id);
      const filtered = await mockService.list({
        leadId: "LEAD-3018",
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      assert.equal(filtered.total, 2);
    });
  } finally {
    if (createdLogIds.length) {
      await prisma.communicationLog.deleteMany({ where: { id: { in: createdLogIds } } });
    }
    if (leadId) {
      await prisma.$transaction([
        prisma.leadFollowUp.deleteMany({ where: { lead_id: leadId } }),
        prisma.leadStatusHistory.deleteMany({ where: { lead_id: leadId } }),
        prisma.lead.delete({ where: { id: leadId } }),
      ]);
    }
    await prisma.$disconnect();
  }
});
