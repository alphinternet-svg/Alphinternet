import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import {
  createSessionToken,
  hashSessionToken,
} from "../src/modules/customer-auth-session.js";
import { ResellerWalletEntryType, ResellerWalletReferenceType } from "@prisma/client";
import { resellerPortalRouter } from "../src/modules/resellers.js";
import {
  activateOrRenewSubClientService,
  creditResellerWallet,
  ResellerWalletError,
  transferWalletBalance,
} from "../src/modules/reseller-wallet.service.js";

test("reseller wallet hierarchy, service billing, and customer portal isolation", async () => {
  const suffix = randomUUID();
  const employee = await prisma.employee.create({
    data: { business_id: `RSP-EMP-${suffix}`, full_name: "Reseller Wallet Test" },
    select: { id: true },
  });
  const [profileA, profileB] = await Promise.all([
    prisma.customer.create({
      data: {
        business_id: `RSP-PROFILE-A-${suffix}`,
        type: "RESELLER",
        name: "Reseller A Portal",
      },
      select: { id: true },
    }),
    prisma.customer.create({
      data: {
        business_id: `RSP-PROFILE-B-${suffix}`,
        type: "RESELLER",
        name: "Reseller B Portal",
      },
      select: { id: true },
    }),
  ]);
  const resellerA = await prisma.reseller.create({
    data: {
      business_id: `RSP-A-${suffix}`,
      name: "Reseller A",
      code: `RSPA-${suffix}`,
      tier: "MASTER_DISTRIBUTOR",
      customer_id: profileA.id,
      credit_limit: 0,
    },
    select: { id: true },
  });
  const child = await prisma.reseller.create({
    data: {
      business_id: `RSP-CHILD-${suffix}`,
      name: "Child Reseller A1",
      code: `RSPC-${suffix}`,
      tier: "ZONAL_RESELLER",
      parent_reseller_id: resellerA.id,
    },
    select: { id: true },
  });
  const resellerB = await prisma.reseller.create({
    data: {
      business_id: `RSP-B-${suffix}`,
      name: "Reseller B",
      code: `RSPB-${suffix}`,
      tier: "MASTER_DISTRIBUTOR",
      customer_id: profileB.id,
    },
    select: { id: true },
  });
  const packageOne = await prisma.websitePackage.create({
    data: {
      business_id: `RSP-PKG1-${suffix}`,
      name: `Reseller Basic ${suffix}`,
      features: [],
      active: true,
    },
    select: { id: true },
  });
  const packageTwo = await prisma.websitePackage.create({
    data: {
      business_id: `RSP-PKG2-${suffix}`,
      name: `Reseller Plus ${suffix}`,
      features: [],
      active: true,
    },
    select: { id: true },
  });
  const subClient = await prisma.customer.create({
    data: {
      business_id: `RSP-CUS-A-${suffix}`,
      type: "HOME",
      name: "Reseller A Sub-client",
      parent_client_id: profileA.id,
      reseller_id: resellerA.id,
    },
    select: { id: true },
  });
  const foreignSubClient = await prisma.customer.create({
    data: {
      business_id: `RSP-CUS-B-${suffix}`,
      type: "HOME",
      name: "Reseller B Sub-client",
      parent_client_id: profileB.id,
      reseller_id: resellerB.id,
    },
    select: { id: true },
  });
  const now = new Date();
  const oldExpiry = new Date(now);
  oldExpiry.setUTCDate(oldExpiry.getUTCDate() - 10);
  const pastCutoff = new Date(now);
  pastCutoff.setUTCDate(pastCutoff.getUTCDate() - 7);
  const suspendedService = await prisma.customerService.create({
    data: {
      customer_id: subClient.id,
      reseller_id: resellerA.id,
      service_type: "INTERNET",
      package_name: "Old Package",
      status: "SUSPENDED",
      original_expiry_at: oldExpiry,
      effective_cutoff_at: pastCutoff,
      suspended_at: pastCutoff,
    },
    select: { id: true },
  });
  const foreignService = await prisma.customerService.create({
    data: {
      customer_id: foreignSubClient.id,
      reseller_id: resellerB.id,
      service_type: "INTERNET",
      status: "ACTIVE",
      original_expiry_at: oldExpiry,
    },
    select: { id: true },
  });
  const concurrentCustomers = await Promise.all(
    [1, 2].map((index) =>
      prisma.customer.create({
        data: {
          business_id: `RSP-CONCURRENT-${index}-${suffix}`,
          type: "HOME",
          name: `Concurrent Sub-client ${index}`,
          reseller_id: resellerA.id,
        },
        select: { id: true },
      }),
    ),
  );
  const pendingServices = await Promise.all(
    concurrentCustomers.map((customer) =>
      prisma.customerService.create({
        data: {
          customer_id: customer.id,
          reseller_id: resellerA.id,
          service_type: "INTERNET",
          status: "PENDING_ACTIVATION",
        },
        select: { id: true },
      }),
    ),
  );
  const activeExpiredService = await prisma.customerService.create({
    data: {
      customer_id: concurrentCustomers[0]!.id,
      reseller_id: resellerA.id,
      service_type: "INTERNET",
      status: "ACTIVE",
      original_expiry_at: oldExpiry,
    },
    select: { id: true },
  });
  await prisma.resellerPackageRate.create({
    data: {
      reseller_id: resellerA.id,
      package_id: packageOne.id,
      wholesale_price: 50,
      retail_price: 70,
    },
    select: { id: true },
  });
  await prisma.resellerPackageRate.create({
    data: {
      reseller_id: resellerA.id,
      package_id: packageTwo.id,
      wholesale_price: 100,
      retail_price: 120,
    },
    select: { id: true },
  });
  const portalAccount = await prisma.customerAccount.create({
    data: {
      customer_id: profileA.id,
      email: `reseller-a-${suffix}@example.test`,
      password_hash: "test-password-hash",
      email_verified_at: now,
    },
    select: { id: true },
  });
  const portalToken = createSessionToken();
  const portalSession = await prisma.customerSession.create({
    data: {
      account_id: portalAccount.id,
      token_hash: hashSessionToken(portalToken),
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
    },
    select: { id: true },
  });

  const app = express();
  app.use(express.json());
  app.use("/resellers/portal", resellerPortalRouter);
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const paymentIds: string[] = [];
  let invoiceId: string | null = null;

  try {
    const topups = await Promise.all(
      [1, 2].map(() =>
        creditResellerWallet({
          resellerId: resellerA.id,
          amount: "250.00",
          idempotencyKey: `topup-${suffix}`,
          transactionType: ResellerWalletEntryType.TOPUP_CREDIT,
          referenceType: ResellerWalletReferenceType.ADMIN_ADJUSTMENT,
          referenceId: `opening-${suffix}`,
          notes: "Integration opening balance",
          createdById: employee.id,
        }),
      ),
    );
    assert.equal(topups.filter(({ alreadyProcessed }) => !alreadyProcessed).length, 1);
    const topup = topups[0]!;
    assert.equal(topup.transaction.balance_before.toFixed(2), "0.00");
    assert.equal(topup.transaction.balance_after.toFixed(2), "250.00");
    const duplicateTopup = await creditResellerWallet({
      resellerId: resellerA.id,
      amount: "250.00",
      idempotencyKey: `topup-${suffix}`,
      transactionType: ResellerWalletEntryType.TOPUP_CREDIT,
      referenceType: ResellerWalletReferenceType.ADMIN_ADJUSTMENT,
      referenceId: `opening-${suffix}`,
      notes: "Integration opening balance",
      createdById: employee.id,
    });
    assert.equal(duplicateTopup.alreadyProcessed, true);
    assert.equal(
      await prisma.resellerWalletTransaction.count({ where: { idempotency_key: `topup-${suffix}` } }),
      1,
    );
    assert.equal(
      (await prisma.resellerWallet.findUniqueOrThrow({ where: { reseller_id: resellerA.id } }))
        .available_balance.toFixed(2),
      "250.00",
    );

    const invoice = await prisma.invoice.create({
      data: {
        business_id: `RSP-INVOICE-${suffix}`,
        customer_id: profileA.id,
        period: "2026-12",
        amount: 100,
        total: 100,
      },
      select: { id: true },
    });
    invoiceId = invoice.id;
    const invoicePayment = await prisma.payment.create({
      data: {
        business_id: `RSP-INVOICE-PAYMENT-${suffix}`,
        invoice_id: invoice.id,
        customer_id: profileA.id,
        amount: 10,
        status: "PAID",
      },
      select: { id: true },
    });
    paymentIds.push(invoicePayment.id);
    await assert.rejects(
      creditResellerWallet({
        resellerId: resellerA.id,
        amount: "10.00",
        idempotencyKey: `invoice-funded-topup-${suffix}`,
        transactionType: ResellerWalletEntryType.TOPUP_CREDIT,
        referenceType: ResellerWalletReferenceType.PAYMENT,
        referenceId: invoicePayment.id,
      }),
      (error: unknown) =>
        error instanceof ResellerWalletError && error.code === "topup_payment_already_allocated",
    );

    const walletPayment = await prisma.payment.create({
      data: {
        business_id: `RSP-WALLET-PAYMENT-${suffix}`,
        customer_id: profileB.id,
        amount: 10,
        status: "PAID",
      },
      select: { id: true },
    });
    paymentIds.push(walletPayment.id);
    const concurrentPaymentCredits = await Promise.allSettled(
      [1, 2].map((attempt) =>
        creditResellerWallet({
          resellerId: resellerB.id,
          amount: "10.00",
          idempotencyKey: `wallet-payment-${attempt}-${suffix}`,
          transactionType: ResellerWalletEntryType.TOPUP_CREDIT,
          referenceType: ResellerWalletReferenceType.PAYMENT,
          referenceId: walletPayment.id,
        }),
      ),
    );
    assert.equal(
      concurrentPaymentCredits.filter(({ status }) => status === "fulfilled").length,
      1,
    );
    assert.equal(
      concurrentPaymentCredits.filter(({ status }) => status === "rejected").length,
      1,
    );
    const wallet = await prisma.resellerWallet.findUniqueOrThrow({
      where: { reseller_id: resellerB.id },
    });
    await assert.rejects(
      prisma.resellerWalletTransaction.create({
        data: {
          wallet_id: wallet.id,
          reseller_id: resellerB.id,
          idempotency_key: `direct-duplicate-payment-${suffix}`,
          transaction_type: ResellerWalletEntryType.TOPUP_CREDIT,
          amount: 10,
          balance_before: wallet.available_balance,
          balance_after: wallet.available_balance.plus(10),
          reference_type: ResellerWalletReferenceType.PAYMENT,
          reference_id: walletPayment.id,
        },
      }),
    );

    const transfer = await transferWalletBalance({
      fromResellerId: resellerA.id,
      toResellerId: child.id,
      amount: "50.00",
      idempotencyKey: `transfer-${suffix}`,
      createdById: employee.id,
    });
    assert.equal(transfer.alreadyProcessed, false);
    assert.equal(transfer.debit.balance_before.toFixed(2), "250.00");
    assert.equal(transfer.debit.balance_after.toFixed(2), "200.00");
    assert.equal(transfer.credit.balance_before.toFixed(2), "0.00");
    assert.equal(transfer.credit.balance_after.toFixed(2), "50.00");
    await assert.rejects(
      transferWalletBalance({
        fromResellerId: resellerA.id,
        toResellerId: child.id,
        amount: "500.00",
        idempotencyKey: `insufficient-${suffix}`,
        createdById: employee.id,
      }),
      (error: unknown) =>
        error instanceof ResellerWalletError && error.code === "insufficient_funds",
    );

    const renewal = await activateOrRenewSubClientService({
      resellerId: resellerA.id,
      customerId: subClient.id,
      serviceId: suspendedService.id,
      packageId: packageOne.id,
      idempotencyKey: `renew-${suffix}`,
      createdById: employee.id,
    });
    assert.equal(renewal.alreadyProcessed, false);
    assert.equal(renewal.walletTransaction.amount.toFixed(2), "50.00");
    assert.equal(renewal.walletTransaction.balance_before.toFixed(2), "200.00");
    assert.equal(renewal.walletTransaction.balance_after.toFixed(2), "150.00");
    assert.equal(renewal.service.status, "ACTIVE");
    assert.ok(renewal.service.original_expiry_at);
    assert.ok(renewal.service.original_expiry_at > now);
    assert.ok(renewal.provisioningTaskId);
    const reactivateTask = await prisma.provisioningTask.findUniqueOrThrow({
      where: { id: renewal.provisioningTaskId! },
    });
    assert.equal(reactivateTask.action, "REACTIVATE_PPPOE_USER");
    const duplicateRenewal = await activateOrRenewSubClientService({
      resellerId: resellerA.id,
      customerId: subClient.id,
      serviceId: suspendedService.id,
      packageId: packageOne.id,
      idempotencyKey: `renew-${suffix}`,
      createdById: employee.id,
    });
    assert.equal(duplicateRenewal.alreadyProcessed, true);
    assert.equal(duplicateRenewal.walletTransaction.id, renewal.walletTransaction.id);

    const proratedExpiredRenewal = await activateOrRenewSubClientService({
      resellerId: resellerA.id,
      customerId: concurrentCustomers[0]!.id,
      serviceId: activeExpiredService.id,
      packageId: packageOne.id,
      idempotencyKey: `prorated-expired-${suffix}`,
      createdById: employee.id,
    });
    assert.equal(proratedExpiredRenewal.walletTransaction.amount.toFixed(2), "50.00");
    const activeExpiredRecord = await prisma.customerService.findUniqueOrThrow({
      where: { id: activeExpiredService.id },
    });
    assert.ok(activeExpiredRecord.original_expiry_at! > now);
    assert.ok(activeExpiredRecord.original_expiry_at!.getTime() - now.getTime() >= 28 * 86400000);

    const concurrentRenewals = await Promise.allSettled(
      pendingServices.map((service, index) =>
        activateOrRenewSubClientService({
          resellerId: resellerA.id,
          customerId: concurrentCustomers[index]!.id,
          serviceId: service.id,
          packageId: packageTwo.id,
          idempotencyKey: `concurrent-${service.id}`,
          createdById: employee.id,
        }),
      ),
    );
    assert.equal(concurrentRenewals.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(concurrentRenewals.filter(({ status }) => status === "rejected").length, 1);
    const finalParentWallet = await prisma.resellerWallet.findUniqueOrThrow({
      where: { reseller_id: resellerA.id },
    });
    assert.equal(finalParentWallet.available_balance.toFixed(2), "25.00");
    const activationTasks = await prisma.provisioningTask.findMany({
      where: { customer_service_id: { in: pendingServices.map(({ id }) => id) } },
      select: { action: true },
    });
    assert.equal(activationTasks.length, 1);
    assert.equal(activationTasks[0]?.action, "ACTIVATE_PPPOE_USER");

    const portalResponse = await fetch(`${baseUrl}/resellers/portal/sub-clients`, {
      headers: { cookie: `alphinternet_customer_session=${encodeURIComponent(portalToken)}` },
    });
    assert.equal(portalResponse.status, 200);
    const portalPayload = (await portalResponse.json()) as {
      data: Array<{ id: string; reseller_id: string }>;
    };
    assert.ok(portalPayload.data.some(({ id }) => id === subClient.id));
    assert.ok(portalPayload.data.every(({ reseller_id }) => reseller_id === resellerA.id));
    assert.ok(!portalPayload.data.some(({ id }) => id === foreignSubClient.id));
    const foreignRenewal = await fetch(
      `${baseUrl}/resellers/portal/sub-clients/${foreignSubClient.id}/services/${foreignService.id}/activate`,
      {
        method: "POST",
        headers: {
          cookie: `alphinternet_customer_session=${encodeURIComponent(portalToken)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          packageId: packageOne.id,
          idempotencyKey: `foreign-${suffix}`,
        }),
      },
    );
    assert.equal(foreignRenewal.status, 404);
  } finally {
    server.close();
    await once(server, "close");
    const customerIds = [
      profileA.id,
      profileB.id,
      subClient.id,
      foreignSubClient.id,
      ...concurrentCustomers.map(({ id }) => id),
    ];
    const serviceIds = [
      suspendedService.id,
      activeExpiredService.id,
      foreignService.id,
      ...pendingServices.map(({ id }) => id),
    ];
    await prisma.customerSession.deleteMany({ where: { id: portalSession.id } });
    await prisma.customerAccount.deleteMany({ where: { id: portalAccount.id } });
    await prisma.paymentAllocation.deleteMany({ where: { payment_id: { in: paymentIds } } });
    await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
    if (invoiceId) await prisma.invoice.deleteMany({ where: { id: invoiceId } });
    await prisma.provisioningTask.deleteMany({ where: { customer_service_id: { in: serviceIds } } });
    await prisma.customerService.deleteMany({ where: { id: { in: serviceIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.reseller.deleteMany({ where: { id: { in: [resellerA.id, child.id, resellerB.id] } } });
    await prisma.websitePackage.deleteMany({ where: { id: { in: [packageOne.id, packageTwo.id] } } });
    await prisma.auditLog.deleteMany({
      where: {
        module: "resellers",
        OR: [
          { actor_id: employee.id },
          { entity_id: { in: [...customerIds, ...serviceIds] } },
        ],
      },
    });
    await prisma.employee.deleteMany({ where: { id: employee.id } });
  }
});
