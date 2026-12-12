import {
  createHmac,
  createVerify,
  randomBytes,
  X509Certificate,
} from "node:crypto";

import { env } from "../../config/env.js";
import {
  asRecord,
  currencyString,
  gatewayRequest,
  headerValue,
  moneyString,
  requiredString,
  timingSafeEqual,
} from "./gateway-http.js";
import type {
  InitiateCheckoutInput,
  InitiateCheckoutResult,
  PaymentGatewayAdapter,
  VerifiedGatewayPayment,
  WebhookAcknowledgement,
  WebhookVerificationContext,
  WebhookVerificationResult,
} from "./payment-gateway.interface.js";
import { PaymentGatewayError } from "./payment-gateway.interface.js";

type BkashPaymentResponse = {
  paymentId?: string;
  paymentID?: string;
  trxId?: string;
  trxID?: string;
  transactionStatus?: string;
  amount?: string | number;
  currency?: string;
  merchantInvoiceNumber?: string;
};

type BkashOptions = {
  mode?: "mock" | "sandbox" | "live";
  baseUrl?: string;
  appKey?: string;
  appSecret?: string;
  username?: string;
  password?: string;
  webhookSecret?: string;
  snsTopicArn?: string;
  snsPublicKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type MockPayment = {
  amount: string;
  currency: string;
  intentBusinessId: string;
  trxID?: string;
};

type CachedWebhook = {
  expiresAt: number;
  result: WebhookVerificationResult;
};

const SNS_SIGNED_FIELDS = [
  "Message",
  "MessageId",
  "Subject",
  "SubscribeURL",
  "Timestamp",
  "Token",
  "TopicArn",
  "Type",
] as const;
const WEBHOOK_CACHE_MS = 10 * 60 * 1000;
const SNS_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export class BkashGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider = "BKASH" as const;
  private readonly mode: "mock" | "sandbox" | "live";
  private readonly baseUrl: string;
  private readonly appKey: string;
  private readonly appSecret: string;
  private readonly username: string;
  private readonly password: string;
  private readonly webhookSecret: string;
  private readonly snsTopicArn: string;
  private readonly snsPublicKey?: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly timeoutMs?: number;
  private readonly mockPayments = new Map<string, MockPayment>();
  private readonly webhookCache = new Map<string, CachedWebhook>();
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(options: BkashOptions = {}) {
    this.mode = options.mode ?? env.PAYMENT_GATEWAY_MODE;
    this.baseUrl = (options.baseUrl ?? env.BKASH_BASE_URL).replace(/\/+$/, "");
    this.appKey = options.appKey ?? env.BKASH_APP_KEY;
    this.appSecret = options.appSecret ?? env.BKASH_APP_SECRET;
    this.username = options.username ?? env.BKASH_USERNAME;
    this.password = options.password ?? env.BKASH_PASSWORD;
    this.webhookSecret = options.webhookSecret ?? env.BKASH_WEBHOOK_SECRET;
    this.snsTopicArn = options.snsTopicArn ?? env.BKASH_SNS_TOPIC_ARN;
    this.snsPublicKey = options.snsPublicKey;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
  }

  async initiateCheckout(input: InitiateCheckoutInput): Promise<InitiateCheckoutResult> {
    return this.createPayment(input);
  }

  async createPayment(input: InitiateCheckoutInput): Promise<InitiateCheckoutResult> {
    const amount = moneyString(input.amount, "bkash_invalid_amount");
    const currency = currencyString(input.currency);
    const paymentId = `BKASH-PAY-${randomBytes(12).toString("hex")}`;
    if (this.mode === "mock") {
      this.mockPayments.set(paymentId, {
        amount,
        currency,
        intentBusinessId: input.intentBusinessId,
      });
      const redirectUrl = new URL(input.callbackUrl);
      redirectUrl.searchParams.set("provider", "bkash");
      redirectUrl.searchParams.set("paymentID", paymentId);
      redirectUrl.searchParams.set("intent", input.intentBusinessId);
      return {
        redirectUrl: redirectUrl.toString(),
        gatewayPaymentId: paymentId,
        raw: { mode: "mock", paymentId },
      };
    }

    this.assertConfigured();
    const token = await this.fetchToken();
    const payload = await gatewayRequest<BkashPaymentResponse & { bkashURL?: string }>(
      this.httpConfig(),
      "/payment/create",
      {
        headers: { Authorization: token, "X-App-Key": this.appKey },
        json: {
          payerReference: input.customerId,
          callbackURL: input.callbackUrl,
          amount,
          currency,
          intent: "sale",
          merchantInvoiceNumber: input.intentBusinessId,
        },
        errorCode: "bkash_create_failed",
        failureMessage: "bKash createPayment failed.",
      },
    );
    const gatewayPaymentId = requiredString(
      payload.paymentId ?? payload.paymentID,
      "bKash createPayment returned no paymentId.",
      "bkash_create_incomplete",
      502,
    );
    const redirectUrl = requiredString(
      payload.bkashURL,
      "bKash createPayment returned no checkout URL.",
      "bkash_create_incomplete",
      502,
    );
    return { redirectUrl, gatewayPaymentId, raw: payload };
  }

  async executePayment(paymentId: string): Promise<BkashPaymentResponse> {
    if (this.mode === "mock") return this.queryPayment(paymentId);
    this.assertConfigured();
    const token = await this.fetchToken();
    return gatewayRequest<BkashPaymentResponse>(this.httpConfig(), "/payment/execute", {
      headers: { Authorization: token, "X-App-Key": this.appKey },
      json: { paymentId },
      errorCode: "bkash_execute_failed",
      failureMessage: "bKash executePayment failed.",
    });
  }

  async queryPayment(paymentId: string): Promise<BkashPaymentResponse> {
    if (this.mode === "mock") {
      const payment = this.mockPayments.get(paymentId);
      if (!payment) {
        throw new PaymentGatewayError("bKash mock payment was not found.", 404, "bkash_payment_not_found");
      }
      return {
        paymentId,
        trxId: payment.trxID,
        transactionStatus: "Completed",
        amount: payment.amount,
        currency: payment.currency,
        merchantInvoiceNumber: payment.intentBusinessId,
      };
    }

    this.assertConfigured();
    const token = await this.fetchToken();
    return gatewayRequest<BkashPaymentResponse>(this.httpConfig(), "/query/payment", {
      headers: { Authorization: token, "X-App-Key": this.appKey },
      json: { paymentId },
      errorCode: "bkash_query_failed",
      failureMessage: "bKash queryPayment failed.",
    });
  }

  async queryPaymentForReconciliation(input: {
    gatewayPaymentId: string;
    intentBusinessId: string;
    amount: string;
    currency: string;
  }): Promise<VerifiedGatewayPayment | null> {
    const payment = await this.queryPayment(input.gatewayPaymentId);
    if (
      payment.transactionStatus?.toLowerCase() !== "completed" ||
      (payment.paymentId ?? payment.paymentID) !== input.gatewayPaymentId ||
      payment.merchantInvoiceNumber !== input.intentBusinessId
    ) {
      return null;
    }
    return {
      provider: this.provider,
      gatewayTransactionId: requiredString(
        payment.trxId ?? payment.trxID,
        "bKash query returned no transaction ID.",
        "bkash_query_incomplete",
        502,
      ),
      gatewayPaymentId: input.gatewayPaymentId,
      paidAmount: moneyString(payment.amount, "bkash_invalid_amount"),
      currency: currencyString(payment.currency),
      status: "Completed",
      rawPayload: { reconciliationQuery: payment },
    };
  }

  async verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    body: unknown,
    rawBody?: Buffer,
    context?: WebhookVerificationContext,
  ): Promise<WebhookVerificationResult> {
    const mockSignature = headerValue(headers, "x-bkash-signature");
    if (this.mode === "mock" && !this.snsPublicKey && mockSignature) {
      return this.verifyMockWebhook(body, rawBody, mockSignature, context);
    }
    return this.verifySnsWebhook(body, headers, context);
  }

  private async verifyMockWebhook(
    body: unknown,
    rawBody: Buffer | undefined,
    signature: string,
    context?: WebhookVerificationContext,
  ): Promise<VerifiedGatewayPayment> {
    if (!rawBody) {
      throw new PaymentGatewayError("Invalid bKash webhook signature.", 401, "bkash_invalid_signature");
    }
    const expected = createHmac("sha256", this.webhookSecret).update(rawBody).digest("hex");
    if (!timingSafeEqual(signature.toLowerCase(), expected)) {
      throw new PaymentGatewayError("Invalid bKash webhook signature.", 401, "bkash_invalid_signature");
    }
    return this.verifyPaymentMessage(asRecord(body), context);
  }

  private async verifySnsWebhook(
    body: unknown,
    headers: Record<string, string | string[] | undefined>,
    context?: WebhookVerificationContext,
  ): Promise<WebhookVerificationResult> {
    const envelope = asRecord(body);
    const type = requiredString(
      envelope.Type,
      "SNS message type is required.",
      "bkash_invalid_sns",
      401,
    );
    const headerType = headerValue(headers, "x-amz-sns-message-type");
    if (headerType && headerType !== type) {
      throw new PaymentGatewayError("SNS message type does not match its header.", 401, "bkash_invalid_sns");
    }
    if (envelope.SignatureVersion !== "1") {
      throw new PaymentGatewayError("Unsupported SNS signature version.", 401, "bkash_invalid_sns");
    }
    const topicArn = requiredString(envelope.TopicArn, "SNS TopicArn is required.", "bkash_invalid_sns");
    if (this.snsTopicArn && topicArn !== this.snsTopicArn) {
      throw new PaymentGatewayError("SNS TopicArn is not allowed.", 401, "bkash_invalid_sns_topic");
    }
    const timestamp = Date.parse(requiredString(envelope.Timestamp, "SNS timestamp is required.", "bkash_invalid_sns"));
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > SNS_TIMESTAMP_TOLERANCE_MS) {
      throw new PaymentGatewayError("SNS timestamp is invalid or stale.", 401, "bkash_stale_sns");
    }
    const messageId = requiredString(envelope.MessageId, "SNS MessageId is required.", "bkash_invalid_sns");

    const publicKey = await this.loadSnsPublicKey(
      requiredString(envelope.SigningCertURL, "SNS signing certificate is required.", "bkash_invalid_sns"),
      topicArn,
    );
    const canonical = SNS_SIGNED_FIELDS.filter((field) => envelope[field] !== undefined)
      .map((field) => `${field}\n${String(envelope[field])}\n`)
      .join("");
    const signature = requiredString(
      envelope.Signature,
      "SNS signature is required.",
      "bkash_invalid_sns",
      401,
    );
    const verifier = createVerify("RSA-SHA1");
    verifier.update(canonical, "utf8");
    verifier.end();
    if (!verifier.verify(publicKey, Buffer.from(signature, "base64"))) {
      throw new PaymentGatewayError("Invalid bKash SNS signature.", 401, "bkash_invalid_signature");
    }
    const cached = this.webhookCache.get(messageId);
    if (cached && cached.expiresAt > Date.now()) return cached.result;

    let result: WebhookVerificationResult;
    if (type === "SubscriptionConfirmation") {
      await this.confirmSnsSubscription(
        requiredString(envelope.SubscribeURL, "SNS SubscribeURL is required.", "bkash_invalid_sns"),
        requiredString(envelope.Token, "SNS confirmation token is required.", "bkash_invalid_sns"),
        topicArn,
      );
      result = { acknowledged: true } satisfies WebhookAcknowledgement;
    } else if (type === "Notification") {
      const messageValue = requiredString(envelope.Message, "SNS message is required.", "bkash_invalid_sns");
      let message: Record<string, unknown>;
      try {
        message = asRecord(JSON.parse(messageValue), "bkash_invalid_sns_message");
      } catch (error) {
        if (error instanceof PaymentGatewayError) throw error;
        throw new PaymentGatewayError("SNS message is not valid JSON.", 400, "bkash_invalid_sns_message");
      }
      result = await this.verifyPaymentMessage(message, context);
    } else {
      throw new PaymentGatewayError("Unsupported SNS message type.", 400, "bkash_invalid_sns_type");
    }

    this.webhookCache.set(messageId, { expiresAt: Date.now() + WEBHOOK_CACHE_MS, result });
    if (this.webhookCache.size > 10_000) {
      for (const [key, entry] of this.webhookCache) {
        if (entry.expiresAt <= Date.now()) this.webhookCache.delete(key);
      }
    }
    return result;
  }

  private async verifyPaymentMessage(
    message: Record<string, unknown>,
    context?: WebhookVerificationContext,
  ): Promise<VerifiedGatewayPayment> {
    const intentBusinessId =
      typeof message.merchantInvoiceNumber === "string" ? message.merchantInvoiceNumber.trim() : "";
    if (context?.expectedIntentBusinessId && intentBusinessId !== context.expectedIntentBusinessId) {
      throw new PaymentGatewayError("bKash merchant invoice does not match the payment intent.", 409, "bkash_intent_mismatch");
    }
    const mockByOrder = [...this.mockPayments.entries()].find(
      ([, payment]) => payment.intentBusinessId === intentBusinessId,
    )?.[0];
    const paymentId = requiredString(
      message.paymentId ?? message.paymentID ?? context?.expectedGatewayPaymentId ?? mockByOrder,
      "bKash notification is missing a payment reference.",
      "bkash_missing_payment_id",
    );
    const transactionId = requiredString(message.trxID ?? message.trxId, "bKash notification missing trxID.", "bkash_missing_trx");
    if (message.transactionStatus !== "Completed") {
      throw new PaymentGatewayError("bKash payment is not completed.", 400, "bkash_not_completed");
    }
    const amount = moneyString(message.amount, "bkash_invalid_amount");
    const currency = currencyString(message.currency, "");
    if (context?.expectedAmount && context.expectedAmount !== amount) {
      throw new PaymentGatewayError("bKash amount does not match the payment intent.", 400, "bkash_amount_mismatch");
    }
    if (context?.expectedCurrency && context.expectedCurrency !== currency) {
      throw new PaymentGatewayError("bKash currency does not match the payment intent.", 400, "bkash_currency_mismatch");
    }

    const payment = this.mockPayments.get(paymentId);
    if (this.mode === "mock") {
      if (!payment) {
        throw new PaymentGatewayError("bKash mock payment was not found.", 404, "bkash_payment_not_found");
      }
      if (intentBusinessId && payment.intentBusinessId !== intentBusinessId) {
        throw new PaymentGatewayError("bKash transaction does not match checkout.", 409, "bkash_transaction_mismatch");
      }
      if (payment.amount !== amount || payment.currency !== currency) {
        throw new PaymentGatewayError("bKash payment amount does not match checkout.", 400, "bkash_amount_mismatch");
      }
      if (payment.trxID && payment.trxID !== transactionId) {
        throw new PaymentGatewayError("bKash transaction does not match checkout.", 409, "bkash_transaction_mismatch");
      }
      payment.trxID = transactionId;
    }

    const queried = await this.queryPayment(paymentId);
    const queriedPaymentId = queried.paymentId ?? queried.paymentID;
    const queriedTransactionId = queried.trxId ?? queried.trxID;
    if (
      queried.transactionStatus !== "Completed" ||
      queriedPaymentId !== paymentId ||
      queriedTransactionId !== transactionId ||
      moneyString(queried.amount, "bkash_invalid_amount") !== amount ||
      currencyString(queried.currency, "") !== currency ||
      (context?.expectedIntentBusinessId
        ? queried.merchantInvoiceNumber !== context.expectedIntentBusinessId
        : queried.merchantInvoiceNumber && queried.merchantInvoiceNumber !== intentBusinessId)
    ) {
      throw new PaymentGatewayError("bKash payment details do not match the notification.", 409, "bkash_verification_mismatch");
    }
    return {
      provider: this.provider,
      gatewayTransactionId: transactionId,
      gatewayPaymentId: paymentId,
      paidAmount: amount,
      currency,
      status: "Completed",
      rawPayload: { message, query: queried },
    };
  }

  private async loadSnsPublicKey(certificateUrl: string, topicArn: string): Promise<string> {
    if (this.snsPublicKey) return this.snsPublicKey;
    const url = this.snsUrl(certificateUrl, topicArn);
    if (!url.pathname.endsWith(".pem")) {
      throw new PaymentGatewayError("SNS signing certificate URL is invalid.", 401, "bkash_invalid_sns");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs ?? 10_000);
    try {
      const response = await (this.fetchImpl ?? fetch)(url, { redirect: "error", signal: controller.signal });
      if (!response.ok) {
        throw new PaymentGatewayError("SNS signing certificate could not be loaded.", 502, "bkash_sns_certificate_failed");
      }
      const certificate = await response.text();
      if (certificate.length > 65_536 || !certificate.includes("BEGIN CERTIFICATE")) {
        throw new PaymentGatewayError("SNS signing certificate is invalid.", 502, "bkash_sns_certificate_failed");
      }
      return new X509Certificate(certificate).publicKey.export({ type: "spki", format: "pem" }).toString();
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw error;
      throw new PaymentGatewayError("SNS signing certificate could not be loaded.", 502, "bkash_sns_certificate_failed");
    } finally {
      clearTimeout(timeout);
    }
  }

  private async confirmSnsSubscription(subscribeUrl: string, token: string, topicArn: string): Promise<void> {
    if (this.mode === "mock") return;
    const url = this.snsUrl(subscribeUrl, topicArn);
    url.searchParams.set("Token", token);
    url.searchParams.set("TopicArn", topicArn);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs ?? 10_000);
    try {
      const response = await (this.fetchImpl ?? fetch)(url, { redirect: "error", signal: controller.signal });
      if (!response.ok) {
        throw new PaymentGatewayError("SNS subscription confirmation failed.", 502, "bkash_sns_confirmation_failed");
      }
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw error;
      throw new PaymentGatewayError("SNS subscription confirmation failed.", 502, "bkash_sns_confirmation_failed");
    } finally {
      clearTimeout(timeout);
    }
  }

  private snsUrl(value: string, topicArn: string): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new PaymentGatewayError("SNS URL is invalid.", 401, "bkash_invalid_sns");
    }
    const [, partition, , region] = topicArn.split(":");
    const expectedHost =
      partition === "aws-cn"
        ? `sns.${region}.amazonaws.com.cn`
        : `sns.${region}.amazonaws.com`;
    if (url.protocol !== "https:" || url.hostname !== expectedHost || url.username || url.password) {
      throw new PaymentGatewayError("SNS URL is not allowed.", 401, "bkash_invalid_sns");
    }
    return url;
  }

  private assertConfigured(): void {
    if (!this.appKey || !this.appSecret || !this.username || !this.password) {
      throw new PaymentGatewayError("bKash gateway is not configured.", 503, "bkash_not_configured");
    }
    if (!this.snsTopicArn) {
      throw new PaymentGatewayError("bKash SNS TopicArn is not configured.", 503, "bkash_not_configured");
    }
    if (this.mode === "live") {
      const url = new URL(this.baseUrl);
      if (url.protocol !== "https:" || url.hostname.includes("sandbox")) {
        throw new PaymentGatewayError("bKash live endpoint is not configured.", 503, "bkash_not_configured");
      }
    }
  }

  private httpConfig() {
    return {
      baseUrl: this.baseUrl,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
    };
  }

  private async fetchToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) {
      return this.accessToken.value;
    }
    const payload = await gatewayRequest<{ id_token?: string; expires_in?: string | number }>(
      this.httpConfig(),
      "/auth/grant-token",
      {
        headers: { username: this.username, password: this.password },
        json: { app_key: this.appKey, app_secret: this.appSecret },
        errorCode: "bkash_token_failed",
        failureMessage: "bKash token grant failed.",
      },
    );
    const token = requiredString(
      payload.id_token,
      "bKash token grant returned no id_token.",
      "bkash_token_incomplete",
      502,
    );
    const expiresIn = Number(payload.expires_in ?? 3600);
    this.accessToken = {
      value: token,
      expiresAt: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 3_600_000),
    };
    return token;
  }
}
