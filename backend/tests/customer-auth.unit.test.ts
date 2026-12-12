import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { CustomerLoginRateLimiter } from "../src/modules/customer-auth.js";
import {
  assertCustomerPortalDatabaseSources,
  CustomerPortalError,
} from "../src/modules/customer-portal.js";
import {
  createCustomerInvitationDelivery,
  createInvitationToken,
  CustomerInvitationDeliveryError,
  hashInvitationToken,
} from "../src/modules/customer-invitation-delivery.js";

test("customer login rate limiting is isolated by identity and source and expires", () => {
  const limiter = new CustomerLoginRateLimiter();
  const now = Date.now();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal(limiter.consume("customer@example.invalid", "192.0.2.1", now), true);
  }
  assert.equal(limiter.consume("customer@example.invalid", "192.0.2.1", now), false);
  assert.equal(limiter.consume("other@example.invalid", "192.0.2.1", now), true);
  assert.equal(limiter.consume("customer@example.invalid", "192.0.2.2", now), true);
  assert.equal(
    limiter.consume("customer@example.invalid", "192.0.2.1", now + 16 * 60 * 1000),
    true,
  );
});

test("customer portal rejects explicitly selected mock data sources", () => {
  assert.doesNotThrow(() =>
    assertCustomerPortalDatabaseSources({
      customer: "database",
      billing: "database",
      tickets: "database",
    }),
  );
  assert.throws(
    () =>
      assertCustomerPortalDatabaseSources({
        customer: "database",
        billing: "mock",
        tickets: "database",
      }),
    (error: unknown) =>
      error instanceof CustomerPortalError &&
      error.statusCode === 503 &&
      error.code === "customer_portal_database_required",
  );
});

test("customer invitation delivery uses secure hashing and mocked provider errors are surfaced", async () => {
  const token = createInvitationToken();
  assert.equal(hashInvitationToken(token), createHash("sha256").update(token).digest("hex"));

  const unconfigured = createCustomerInvitationDelivery({
    client: null,
    from: "noreply@example.com",
    baseUrl: "https://example.com/customer-auth/activate",
  });
  await assert.rejects(
    unconfigured.sendInvitation({
      to: "customer@example.com",
      customerName: "Example Customer",
      activationUrl: "https://example.com/customer-auth/activate?token=test",
      expiresAt: new Date(Date.now() + 60_000),
    }),
    (error: unknown) =>
      error instanceof CustomerInvitationDeliveryError &&
      error.code === "customer_invitation_delivery_unavailable",
  );

  const mockedClient = {
    emails: {
      send: async () => ({
        error: { message: "resend rejected the message" },
      }),
    },
  };
  const failing = createCustomerInvitationDelivery({
    client: mockedClient,
    from: "noreply@example.com",
    baseUrl: "https://example.com/customer-auth/activate",
  });
  await assert.rejects(
    failing.sendInvitation({
      to: "customer@example.com",
      customerName: "Example Customer",
      activationUrl: "https://example.com/customer-auth/activate?token=test",
      expiresAt: new Date(Date.now() + 60_000),
    }),
    (error: unknown) =>
      error instanceof CustomerInvitationDeliveryError &&
      error.code === "customer_invitation_delivery_failed",
  );

  const successfulClient = {
    emails: {
      send: async () => ({ data: { id: "msg_123" } }),
    },
  };
  const successful = createCustomerInvitationDelivery({
    client: successfulClient,
    from: "noreply@example.com",
    baseUrl: "https://example.com/customer-auth/activate",
  });
  await assert.doesNotReject(() =>
    successful.sendInvitation({
      to: "customer@example.com",
      customerName: "Example Customer",
      activationUrl: "https://example.com/customer-auth/activate?token=test",
      expiresAt: new Date(Date.now() + 60_000),
    }),
  );
});
