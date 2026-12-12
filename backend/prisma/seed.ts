import { prisma } from "../src/database/prisma.js";
import { seedIspRoleTemplates } from "./seed-isp-role-templates.js";

async function main(): Promise<void> {
  const department = await prisma.department.upsert({
    where: { name: "Demo Operations" },
    update: {},
    create: {
      name: "Demo Operations",
      description: "Development/demo seed data only.",
    },
  });

  const designation = await prisma.designation.upsert({
    where: { name: "Demo Operations Lead" },
    update: {},
    create: { name: "Demo Operations Lead", department: department.name },
  });

  const level = await prisma.level.upsert({
    where: { name: "Demo L1" },
    update: {},
    create: { name: "Demo L1", rank: 1, description: "Development/demo seed data only." },
  });

  const team = await prisma.team.upsert({
    where: { name: "Demo Home Support L1" },
    update: {},
    create: {
      name: "Demo Home Support L1",
      department_id: department.id,
    },
  });

  const role = await prisma.role.upsert({
    where: { name: "DEMO_SUPPORT_AGENT" },
    update: {},
    create: {
      name: "DEMO_SUPPORT_AGENT",
      scope: "DEMO",
      description: "Development/demo role. Not enforced by the mock API.",
    },
  });

  const permissionNames = ["demo.customers.read", "demo.tickets.read", "demo.tickets.update"];

  const permissions = await Promise.all(
    permissionNames.map((name) =>
      prisma.permission.upsert({
        where: { name },
        update: {},
        create: { name, area: "DEMO", description: "Development/demo permission." },
      }),
    ),
  );

  const employee = await prisma.employee.upsert({
    where: { business_id: "EMP-000001" },
    update: {},
    create: {
      business_id: "EMP-000001",
      full_name: "Demo Support Agent",
      email: "demo.employee@example.com",
      mobile: "+2348000000001",
      department_id: department.id,
      team_id: team.id,
      designation_id: designation.id,
      level_id: level.id,
      status: "ACTIVE",
    },
  });

  await prisma.team.update({
    where: { id: team.id },
    data: { manager_id: employee.id },
  });

  await prisma.employeeRole.upsert({
    where: {
      employee_id_role_id: {
        employee_id: employee.id,
        role_id: role.id,
      },
    },
    update: {},
    create: {
      employee_id: employee.id,
      role_id: role.id,
    },
  });

  await Promise.all(
    permissions.map((permission) =>
      prisma.rolePermission.upsert({
        where: {
          role_id_permission_id: {
            role_id: role.id,
            permission_id: permission.id,
          },
        },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      }),
    ),
  );

  const homeCustomer = await prisma.customer.upsert({
    where: { business_id: "ALP-000001" },
    update: {},
    create: {
      business_id: "ALP-000001",
      type: "HOME",
      name: "Demo Home Customer",
      email: "home.customer@example.com",
      mobile: "+2348000000101",
      package_name: "Home 25",
    },
  });

  const smeCustomer = await prisma.customer.upsert({
    where: { business_id: "ALP-000002" },
    update: {},
    create: {
      business_id: "ALP-000002",
      type: "SME",
      name: "Demo SME Customer",
      company_name: "Demo SME Ltd",
      email: "sme.customer@example.com",
      mobile: "+2348000000102",
      package_name: "SME Pro 100",
    },
  });

  const corporateCustomer = await prisma.customer.upsert({
    where: { business_id: "ALP-000003" },
    update: {},
    create: {
      business_id: "ALP-000003",
      type: "CORPORATE",
      name: "Demo Corporate Customer",
      company_name: "Demo Corporate Ltd",
      email: "corporate.customer@example.com",
      mobile: "+2348000000103",
      package_name: "Corporate 500",
      contacts: {
        create: [
          {
            name: "Demo Corporate Primary Contact",
            role: "Operations",
            email: "corporate.primary@example.com",
            is_primary: true,
          },
          {
            name: "Demo Corporate Billing Contact",
            role: "Billing",
            email: "corporate.billing@example.com",
          },
        ],
      },
    },
  });

  const packages = await Promise.all([
    prisma.websitePackage.upsert({
      where: { business_id: "PKG-HOME-000001" },
      update: {},
      create: {
        business_id: "PKG-HOME-000001",
        name: "Home 25",
        tier: "HOME",
        price: 4800,
        speed: "25 Mbps",
        features: ["Unlimited data", "Home support"],
      },
    }),
    prisma.websitePackage.upsert({
      where: { business_id: "PKG-SME-000001" },
      update: {},
      create: {
        business_id: "PKG-SME-000001",
        name: "SME Pro 100",
        tier: "SME",
        price: 12000,
        speed: "100 Mbps",
        features: ["Business support", "Static IP option"],
      },
    }),
    prisma.websitePackage.upsert({
      where: { business_id: "PKG-CORP-000001" },
      update: {},
      create: {
        business_id: "PKG-CORP-000001",
        name: "Corporate 500",
        tier: "CORPORATE",
        price: 45000,
        speed: "500 Mbps",
        features: ["Priority support", "Service review"],
      },
    }),
  ]);

  const customerPackages = [
    { customer: homeCustomer, websitePackage: packages[0], name: "Home 25" },
    { customer: smeCustomer, websitePackage: packages[1], name: "SME Pro 100" },
    { customer: corporateCustomer, websitePackage: packages[2], name: "Corporate 500" },
  ];

  for (const entry of customerPackages) {
    const customerPackage = await prisma.customerPackage.findFirst({
      where: {
        customer_id: entry.customer.id,
        package_name: entry.name,
      },
    });

    if (!customerPackage) {
      await prisma.customerPackage.create({
        data: {
          customer_id: entry.customer.id,
          website_package_id: entry.websitePackage.id,
          package_name: entry.name,
          speed: entry.websitePackage.speed,
          billing_cycle: "MONTHLY",
        },
      });
    }

    const customerService = await prisma.customerService.findFirst({
      where: {
        customer_id: entry.customer.id,
        service_type: "INTERNET",
        package_name: entry.name,
      },
    });

    if (!customerService) {
      await prisma.customerService.create({
        data: {
          customer_id: entry.customer.id,
          service_type: "INTERNET",
          package_name: entry.name,
          status: "ACTIVE",
          start_date: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
    }
  }

  const lead = await prisma.lead.upsert({
    where: { business_id: "LEAD-000001" },
    update: {},
    create: {
      business_id: "LEAD-000001",
      name: "Demo New Connection Lead",
      type: "HOME",
      email: "lead@example.com",
      mobile: "+2348000000201",
      status: "ASSIGNED",
      assigned_employee_id: employee.id,
      assignments: {
        create: { employee_id: employee.id, status: "ASSIGNED" },
      },
      follow_ups: {
        create: {
          due_at: new Date("2030-01-15T09:00:00.000Z"),
          note: "Development/demo follow-up.",
          status: "PENDING",
        },
      },
    },
  });

  const ticket = await prisma.ticket.upsert({
    where: { business_id: "TKT-000001" },
    update: {},
    create: {
      business_id: "TKT-000001",
      customer_id: homeCustomer.id,
      type: "HOME",
      category: "Connectivity",
      issue_type: "HOME_SUPPORT_L1",
      issue: "Demo connection diagnostics",
      status: "DIAGNOSING",
      assigned_employee_id: employee.id,
      team_id: team.id,
      assignments: {
        create: { employee_id: employee.id, team_id: team.id, status: "ASSIGNED" },
      },
      status_history: {
        create: { status: "NEW", note: "Development/demo ticket created." },
      },
    },
  });

  const pop = await prisma.pop.upsert({
    where: { business_id: "POP-000001" },
    update: {},
    create: {
      business_id: "POP-000001",
      name: "Demo Central POP",
      area: "Demo District",
      engineer_id: employee.id,
    },
  });

  const stockLocation = await prisma.stockLocation.upsert({
    where: { code: "DEMO-STORE-01" },
    update: {},
    create: { code: "DEMO-STORE-01", name: "Demo Central Store" },
  });

  const inventoryItem = await prisma.inventoryItem.upsert({
    where: { business_id: "INV-000001" },
    update: {},
    create: {
      business_id: "INV-000001",
      sku: "DEMO-ONT-001",
      name: "Demo Optical Network Terminal",
      category: "CPE",
      quantity: 10,
      available: 10,
      minimum_level: 2,
      stock_location_id: stockLocation.id,
    },
  });

  await prisma.materialRequest.upsert({
    where: { business_id: "MR-000001" },
    update: {},
    create: {
      business_id: "MR-000001",
      inventory_item_id: inventoryItem.id,
      quantity: 1,
      requested_by_id: employee.id,
      ticket_id: ticket.id,
      stock_location_id: stockLocation.id,
      status: "REQUESTED",
    },
  });

  const subscription =
    (await prisma.subscription.findFirst({
      where: {
        customer_id: smeCustomer.id,
        package_name: "SME Pro 100",
        status: "ACTIVE",
      },
    })) ??
    (await prisma.subscription.create({
      data: {
        customer_id: smeCustomer.id,
        website_package_id: packages[1].id,
        package_name: "SME Pro 100",
        billing_cycle: "MONTHLY",
        status: "ACTIVE",
        start_date: new Date("2026-01-01T00:00:00.000Z"),
      },
    }));

  const invoice = await prisma.invoice.upsert({
    where: { business_id: "INV-000001" },
    update: {},
    create: {
      business_id: "INV-000001",
      customer_id: smeCustomer.id,
      subscription_id: subscription.id,
      period: "DEMO-2026-10",
      amount: 12000,
      total: 12000,
      due_date: new Date("2026-10-31T00:00:00.000Z"),
      status: "DUE",
      status_history: {
        create: { status: "DUE", reason: "Development/demo seed invoice." },
      },
    },
  });

  await prisma.campaign.upsert({
    where: { business_id: "CMP-000001" },
    update: {},
    create: {
      business_id: "CMP-000001",
      name: "Demo Home Connection Offer",
      target: "HOME",
      website_package_id: packages[0].id,
      package_name: "Home 25",
      discount: 10,
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      end_date: new Date("2026-12-31T23:59:59.000Z"),
      status: "ACTIVE",
      active: true,
    },
  });

  await prisma.offer.upsert({
    where: { business_id: "OFF-000001" },
    update: {},
    create: {
      business_id: "OFF-000001",
      name: "Demo SME Package Discount",
      target: "SME",
      website_package_id: packages[1].id,
      package_name: "SME Pro 100",
      discount: 5,
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      end_date: new Date("2026-12-31T23:59:59.000Z"),
      status: "ACTIVE",
      active: true,
    },
  });

  await prisma.websiteCampaign.upsert({
    where: { business_id: "WCMP-000001" },
    update: {},
    create: {
      business_id: "WCMP-000001",
      name: "Demo Home Website Campaign",
      target: "HOME",
      website_package_id: packages[0].id,
      package_name: "Home 25",
      discount: 10,
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      end_date: new Date("2026-12-31T23:59:59.000Z"),
      status: "ACTIVE",
      active: true,
    },
  });

  await prisma.websiteOffer.upsert({
    where: { business_id: "WOFF-000001" },
    update: {},
    create: {
      business_id: "WOFF-000001",
      name: "Demo Website SME Offer",
      target: "SME",
      website_package_id: packages[1].id,
      package_name: "SME Pro 100",
      discount: 5,
      start_date: new Date("2026-10-01T00:00:00.000Z"),
      end_date: new Date("2026-12-31T23:59:59.000Z"),
      status: "ACTIVE",
      active: true,
    },
  });

  const coverageArea = await prisma.coverageArea.findFirst({
    where: { name: "Demo Central District" },
  });

  if (!coverageArea) {
    await prisma.coverageArea.create({
      data: {
        name: "Demo Central District",
        status: "ACTIVE",
        area_type: "DEMO",
        region: "Demo Region",
        notes: "Development/demo coverage area.",
      },
    });
  }

  await seedIspRoleTemplates();

  console.info(
    `Seeded development/demo records: ${corporateCustomer.business_id}, ${lead.business_id}, ${invoice.business_id}, ${pop.business_id}`,
  );
}

main()
  .catch((error: unknown) => {
    console.error("Development database seed failed.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
