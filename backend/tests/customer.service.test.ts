import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { MockCustomerRepository } from "../src/modules/customer.mock-repository.js";
import { PrismaCustomerRepository } from "../src/modules/customer.prisma-repository.js";
import { CustomerService, CustomerServiceError } from "../src/modules/customer.service.js";

test("customer service reads and writes PostgreSQL while preserving the mock repository", async (t) => {
  const repository = new PrismaCustomerRepository();
  const service = new CustomerService(repository);
  const businessId = `ALP-TEST-${randomUUID()}`;

  try {
    await prisma.$connect();

    await t.test("lists seeded customers from PostgreSQL", async () => {
      const result = await service.list({
        page: 1,
        limit: 20,
        sortBy: "businessId",
        sortOrder: "asc",
      });

      assert.ok(result.total >= 3);
      assert.ok(result.data.some((customer) => customer.businessId === "ALP-000001"));
    });

    await t.test("loads customer detail and related corporate records", async () => {
      const customer = await service.get("ALP-000003");

      assert.equal(customer.customerType, "CORPORATE");
      assert.equal(customer.contacts.length, 2);
      assert.ok(customer.services.length > 0);
      assert.ok(customer.packages.length > 0);
      assert.ok(customer.packages[0]?.websitePackage);
      const homeCustomer = await service.get("ALP-000001");
      assert.ok(homeCustomer.tickets.some((ticket) => ticket.businessId === "TKT-000001"));
      const smeCustomer = await service.get("ALP-000002");
      assert.ok(smeCustomer.subscriptions.some((subscription) => subscription.status === "ACTIVE"));
    });

    await t.test("searches and filters customer records", async () => {
      const search = await service.list({
        search: "ALP-000001",
        page: 1,
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      const home = await service.list({
        customerType: "HOME",
        page: 1,
        limit: 100,
        sortBy: "businessId",
        sortOrder: "asc",
      });
      const sme = await service.list({
        customerType: "SME",
        page: 1,
        limit: 100,
        sortBy: "businessId",
        sortOrder: "asc",
      });
      const corporate = await service.list({
        customerType: "CORPORATE",
        page: 1,
        limit: 100,
        sortBy: "businessId",
        sortOrder: "asc",
      });

      assert.ok(search.data.some((customer) => customer.businessId === "ALP-000001"));
      assert.ok(home.data.some((customer) => customer.businessId === "ALP-000001"));
      assert.ok(sme.data.some((customer) => customer.businessId === "ALP-000002"));
      assert.ok(corporate.data.some((customer) => customer.businessId === "ALP-000003"));
    });

    await t.test("creates a corporate customer with contacts and relationships", async () => {
      const customer = await service.create({
        businessId,
        customerType: "CORPORATE",
        fullName: "Automated CRM Test Customer",
        email: "crm.test@example.com",
        mobile: "+2348000000999",
        status: "PENDING",
        packageName: "Corporate Test Package",
        area: "Automated Test Area",
        contacts: [
          {
            name: "Primary Test Contact",
            email: `primary-${businessId}@example.com`,
            isPrimary: true,
          },
          {
            name: "Billing Test Contact",
            email: `billing-${businessId}@example.com`,
          },
        ],
      });
      const detail = await service.get(customer.id);

      assert.equal(customer.businessId, businessId);
      assert.equal(detail.contacts.length, 2);
      assert.equal(detail.services[0]?.packageName, "Corporate Test Package");
      assert.equal(detail.packages[0]?.packageName, "Corporate Test Package");
      const inactive = await service.list({
        active: false,
        page: 1,
        limit: 100,
        sortBy: "businessId",
        sortOrder: "asc",
      });
      assert.ok(inactive.data.some((entry) => entry.businessId === businessId));
    });

    await t.test("rejects duplicate business IDs", async () => {
      await assert.rejects(
        service.create({
          businessId,
          customerType: "HOME",
          fullName: "Duplicate Test Customer",
          email: "duplicate@example.com",
          mobile: "+2348000000000",
          status: "PENDING",
          packageName: "Home Test Package",
          area: "Duplicate Test Area",
        }),
        (error: unknown) =>
          error instanceof CustomerServiceError &&
          error.statusCode === 409 &&
          error.code === "duplicate_business_id",
      );
    });

    await t.test("updates allowed fields but not the immutable business ID", async () => {
      const created = await service.get(businessId);
      const updated = await service.update(businessId, {
        fullName: "Updated CRM Test Customer",
        status: "ACTIVE",
      });

      assert.equal(updated.id, created.id);
      assert.equal(updated.businessId, businessId);
      assert.equal(updated.fullName, "Updated CRM Test Customer");
      assert.equal(updated.status, "ACTIVE");
      const active = await service.list({
        active: true,
        page: 1,
        limit: 100,
        sortBy: "businessId",
        sortOrder: "asc",
      });
      assert.ok(active.data.some((entry) => entry.businessId === businessId));
    });

    await t.test("changes a package for only the selected customer service", async () => {
      const fixtureId = randomUUID();
      const fixtureCustomer = await prisma.customer.create({
        data: {
          business_id: `PKG-CHANGE-CUST-${fixtureId}`,
          type: "HOME",
          name: "Package Change Fixture",
          status: "ACTIVE",
        },
        select: { id: true },
      });
      const [targetService, siblingService] = await Promise.all([
        prisma.customerService.create({
          data: {
            customer_id: fixtureCustomer.id,
            service_type: "INTERNET",
            package_name: "Old target package",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
        prisma.customerService.create({
          data: {
            customer_id: fixtureCustomer.id,
            service_type: "INTERNET",
            package_name: "Sibling package",
            status: "ACTIVE",
          },
          select: { id: true },
        }),
      ]);
      const websitePackage = await prisma.websitePackage.create({
        data: {
          business_id: `PKG-CHANGE-${fixtureId}`,
          name: "New target package",
          tier: "HOME",
          speed: "100 Mbps",
          active: true,
        },
        select: { id: true },
      });
      try {
        const change = await service.changeServicePackage(
          fixtureCustomer.id,
          targetService.id,
          websitePackage.id,
          `PKG-CHANGE-KEY-${fixtureId}`,
        );
        assert.equal(change.customerServiceId, targetService.id);
        const [target, sibling] = await Promise.all([
          prisma.customerService.findUniqueOrThrow({ where: { id: targetService.id } }),
          prisma.customerService.findUniqueOrThrow({ where: { id: siblingService.id } }),
        ]);
        assert.equal(target.package_name, "New target package");
        assert.equal(sibling.package_name, "Sibling package");
        assert.equal(sibling.status, "ACTIVE");
        assert.equal(
          await prisma.provisioningTask.count({
            where: { customer_id: fixtureCustomer.id, customer_service_id: siblingService.id },
          }),
          0,
        );
      } finally {
        await prisma.provisioningTask.deleteMany({ where: { customer_id: fixtureCustomer.id } });
        await prisma.customerService.deleteMany({ where: { customer_id: fixtureCustomer.id } });
        await prisma.websitePackage.delete({ where: { id: websitePackage.id } });
        await prisma.customer.delete({ where: { id: fixtureCustomer.id } });
      }
    });

    await t.test("returns not found for missing customers", async () => {
      await assert.rejects(
        service.get("ALP-DOES-NOT-EXIST"),
        (error: unknown) =>
          error instanceof CustomerServiceError &&
          error.statusCode === 404 &&
          error.code === "customer_not_found",
      );
      await assert.rejects(
        service.update("ALP-DOES-NOT-EXIST", { status: "ACTIVE" }),
        (error: unknown) =>
          error instanceof CustomerServiceError &&
          error.statusCode === 404 &&
          error.code === "customer_not_found",
      );
    });

    await t.test("retains the original in-memory mock repository", async () => {
      const mockService = new CustomerService(new MockCustomerRepository());
      const result = await mockService.list({
        page: 1,
        limit: 20,
        sortBy: "businessId",
        sortOrder: "asc",
      });

      assert.equal(result.total, 2);
      assert.equal(result.data[0]?.businessId, "ALP-1001");
    });
  } finally {
    const customer = await prisma.customer.findUnique({ where: { business_id: businessId } });
    if (customer) {
      await prisma.$transaction([
        prisma.customerContact.deleteMany({ where: { customer_id: customer.id } }),
        prisma.customerAddress.deleteMany({ where: { customer_id: customer.id } }),
        prisma.customerService.deleteMany({ where: { customer_id: customer.id } }),
        prisma.customerPackage.deleteMany({ where: { customer_id: customer.id } }),
        prisma.customer.delete({ where: { id: customer.id } }),
      ]);
    }
    await prisma.$disconnect();
  }
});
