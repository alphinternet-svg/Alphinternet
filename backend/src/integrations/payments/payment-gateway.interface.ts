import type { PaymentGatewayProvider } from "@prisma/client";

export type InitiateCheckoutInput = {
  amount: string;
  currency: string;
  customerId: string;
  intentBusinessId: string;
  idempotencyKey: string;
  callbackUrl: string;
  invoiceId?: string | null;
  metadata?: Record<string, unknown>;
};

export type InitiateCheckoutResult = {
  redirectUrl: string;
  gatewayPaymentId: string;
  verificationChallenge?: string;
  raw?: Record<string, unknown>;
};

export type VerifiedGatewayPayment = {
  provider: PaymentGatewayProvider;
  gatewayTransactionId: string;
  gatewayPaymentId: string;
  paidAmount: string;
  currency: string;
  status: "Completed" | "Failed" | "Pending";
  rawPayload: Record<string, unknown>;
};

export type WebhookVerificationContext = {
  expectedChallenge?: string;
  expectedGatewayPaymentId?: string;
  expectedIntentBusinessId?: string;
  expectedAmount?: string;
  expectedCurrency?: string;
};

export type WebhookAcknowledgement = {
  acknowledged: true;
};

export type WebhookVerificationResult = VerifiedGatewayPayment | WebhookAcknowledgement;

export class PaymentGatewayError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "payment_gateway_error",
  ) {
    super(message);
    this.name = "PaymentGatewayError";
  }
}

export interface PaymentGatewayAdapter {
  readonly provider: PaymentGatewayProvider;
  initiateCheckout(input: InitiateCheckoutInput): Promise<InitiateCheckoutResult>;
  queryPaymentForReconciliation(input: {
    gatewayPaymentId: string;
    intentBusinessId: string;
    amount: string;
    currency: string;
  }): Promise<VerifiedGatewayPayment | null>;
  /**
   * Cryptographically verify an inbound webhook/IPN and confirm the payment
   * via a mandatory server-to-server query against the provider (or sandbox/mock).
   */
  verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    body: unknown,
    rawBody?: Buffer,
    context?: WebhookVerificationContext,
  ): Promise<WebhookVerificationResult>;
}
