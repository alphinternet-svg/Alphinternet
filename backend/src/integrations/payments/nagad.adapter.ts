import {
  constants,
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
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
  WebhookVerificationContext,
} from "./payment-gateway.interface.js";
import { PaymentGatewayError } from "./payment-gateway.interface.js";

type NagadOptions = {
  mode?: "mock" | "sandbox" | "live";
  baseUrl?: string;
  merchantId?: string;
  merchantPrivateKey?: string;
  pgPublicKey?: string;
  merchantIp?: string;
  webhookSecret?: string;
  mockPgPrivateKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type NagadInitializeResponse = {
  sensitiveData?: string;
  signature?: string;
  reason?: string;
  message?: string;
};

type NagadCompleteResponse = {
  status?: string;
  callBackUrl?: string;
  reason?: string;
  message?: string;
};

type NagadVerificationResponse = {
  merchantId?: string;
  orderId?: string;
  paymentRefId?: string;
  amount?: string | number;
  status?: string;
  statusCode?: string;
  issuerPaymentRefNo?: string;
};

type MockPayment = {
  orderId: string;
  paymentReferenceId: string;
  amount: string;
  currency: string;
  challenge: string;
  issuerPaymentRefNo: string;
};

function normalizeKey(value: string, type: "PRIVATE" | "PUBLIC"): string {
  const normalized = value.replace(/\\n/g, "\n").trim();
  if (/-----BEGIN /.test(normalized)) return normalized;
  return `-----BEGIN ${type} KEY-----\n${normalized}\n-----END ${type} KEY-----`;
}

function bdtDateTime(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}${value("month")}${value("day")}${value("hour")}${value("minute")}${value("second")}`;
}

function callbackUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PaymentGatewayError("Nagad returned an invalid checkout URL.", 502, "nagad_invalid_callback");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new PaymentGatewayError("Nagad returned an invalid checkout URL.", 502, "nagad_invalid_callback");
  }
  return url.toString();
}

export class NagadGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider = "NAGAD" as const;
  private readonly mode: "mock" | "sandbox" | "live";
  private readonly baseUrl: string;
  private readonly merchantId: string;
  private readonly merchantPrivateKey: string;
  private readonly pgPublicKey: string;
  private readonly merchantIp: string;
  private readonly webhookSecret: string;
  private readonly mockPgPrivateKey: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly timeoutMs?: number;
  private readonly mockPayments = new Map<string, MockPayment>();

  constructor(options: NagadOptions = {}) {
    this.mode = options.mode ?? env.PAYMENT_GATEWAY_MODE;
    this.baseUrl = (options.baseUrl ?? env.NAGAD_BASE_URL).replace(/\/+$/, "");
    this.merchantId = options.merchantId ?? env.NAGAD_MERCHANT_ID;
    this.merchantPrivateKey =
      options.merchantPrivateKey ?? (env.NAGAD_PRIVATE_KEY || env.NAGAD_MERCHANT_PRIVATE_KEY);
    this.pgPublicKey = options.pgPublicKey ?? env.NAGAD_PG_PUBLIC_KEY;
    this.merchantIp = options.merchantIp ?? env.NAGAD_MERCHANT_IP;
    this.webhookSecret = options.webhookSecret ?? env.PAYMENT_WEBHOOK_SECRET;
    this.mockPgPrivateKey = options.mockPgPrivateKey ?? this.merchantPrivateKey;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
  }

  async initiateCheckout(input: InitiateCheckoutInput): Promise<InitiateCheckoutResult> {
    this.assertConfigured();
    const amount = moneyString(input.amount, "nagad_invalid_amount");
    const currency = currencyString(input.currency);
    if (currency !== "BDT") {
      throw new PaymentGatewayError("Nagad checkout supports BDT only.", 400, "nagad_invalid_currency");
    }
    if (!/^[A-Za-z0-9]{5,20}$/.test(input.intentBusinessId)) {
      throw new PaymentGatewayError("Nagad order ID must be 5 to 20 alphanumeric characters.", 400, "nagad_invalid_order_id");
    }

    const dateTime = bdtDateTime();
    const clientChallenge = randomBytes(20).toString("hex").toUpperCase();
    const sensitive = {
      merchantId: this.merchantId,
      datetime: dateTime,
      orderId: input.intentBusinessId,
      challenge: clientChallenge,
    };
    const payload = {
      dateTime,
      sensitiveData: this.encrypt(JSON.stringify(sensitive)),
      signature: this.sign(JSON.stringify(sensitive)),
    };
    const endpoint = `/check-out/initialize/${encodeURIComponent(this.merchantId)}/${encodeURIComponent(input.intentBusinessId)}`;
    const response =
      this.mode === "mock"
        ? this.mockInitialize(input.intentBusinessId, clientChallenge, dateTime)
        : await gatewayRequest<NagadInitializeResponse>(this.httpConfig(), endpoint, {
            headers: this.headers(),
            json: payload,
            errorCode: "nagad_init_failed",
            failureMessage: "Nagad checkout initialization failed.",
          });

    const sensitiveData = requiredString(
      response.sensitiveData,
      "Nagad initialize returned no sensitiveData.",
      "nagad_init_incomplete",
      502,
    );
    const signature = requiredString(
      response.signature,
      "Nagad initialize returned no signature.",
      "nagad_init_incomplete",
      502,
    );
    const plaintext = this.decrypt(sensitiveData);
    if (!this.verify(plaintext, signature)) {
      throw new PaymentGatewayError("Nagad initialize signature is invalid.", 502, "nagad_invalid_signature");
    }
    let decrypted: Record<string, unknown>;
    try {
      decrypted = asRecord(JSON.parse(plaintext), "nagad_invalid_init_response");
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw error;
      throw new PaymentGatewayError("Nagad initialize response is invalid.", 502, "nagad_invalid_init_response");
    }
    const paymentReferenceId = requiredString(
      decrypted.paymentReferenceId,
      "Nagad initialize returned no paymentReferenceId.",
      "nagad_init_incomplete",
      502,
    );
    const serverChallenge = requiredString(
      decrypted.challenge,
      "Nagad initialize returned no challenge.",
      "nagad_init_incomplete",
      502,
    );
    if (serverChallenge !== clientChallenge) {
      throw new PaymentGatewayError("Nagad challenge does not match checkout.", 502, "nagad_challenge_mismatch");
    }

    const completeSensitive = {
      merchantId: this.merchantId,
      orderId: input.intentBusinessId,
      currencyCode: "050",
      amount,
      challenge: serverChallenge,
    };
    const completePayload = {
      sensitiveData: this.encrypt(JSON.stringify(completeSensitive)),
      signature: this.sign(JSON.stringify(completeSensitive)),
      merchantCallbackURL: input.callbackUrl,
    };
    const complete =
      this.mode === "mock"
        ? this.mockComplete(input, paymentReferenceId, serverChallenge)
        : await gatewayRequest<NagadCompleteResponse>(
            this.httpConfig(),
            `/check-out/complete/${encodeURIComponent(paymentReferenceId)}`,
            {
              headers: this.headers(),
              json: completePayload,
              errorCode: "nagad_complete_failed",
              failureMessage: "Nagad checkout completion failed.",
            },
          );
    if (complete.status !== "Success") {
      throw new PaymentGatewayError("Nagad checkout completion failed.", 502, "nagad_complete_failed");
    }
    const redirectUrl = callbackUrl(
      requiredString(complete.callBackUrl, "Nagad returned no checkout URL.", "nagad_complete_incomplete", 502),
    );
    return {
      redirectUrl,
      gatewayPaymentId: paymentReferenceId,
      verificationChallenge: serverChallenge,
      raw: { initialize: response, complete },
    };
  }

  async queryPaymentForReconciliation(input: {
    gatewayPaymentId: string;
    intentBusinessId: string;
    amount: string;
    currency: string;
  }): Promise<VerifiedGatewayPayment | null> {
    const verification =
      this.mode === "mock"
        ? (() => {
            const payment = this.mockPayments.get(input.gatewayPaymentId);
            return payment
              ? {
                  merchantId: this.merchantId,
                  orderId: payment.orderId,
                  paymentRefId: payment.paymentReferenceId,
                  amount: payment.amount,
                  status: "Success",
                  issuerPaymentRefNo: payment.issuerPaymentRefNo,
                }
              : null;
          })()
        : await gatewayRequest<NagadVerificationResponse>(
            this.httpConfig(),
            `/verify/payment/${encodeURIComponent(input.gatewayPaymentId)}`,
            {
              method: "GET",
              headers: this.headers(),
              errorCode: "nagad_verify_failed",
              failureMessage: "Nagad payment reconciliation query failed.",
            },
          );
    if (!verification || verification.status !== "Success") return null;
    if (
      verification.merchantId !== this.merchantId ||
      verification.orderId !== input.intentBusinessId ||
      verification.paymentRefId !== input.gatewayPaymentId
    ) {
      throw new PaymentGatewayError(
        "Nagad reconciliation details do not match the payment intent.",
        409,
        "nagad_reconciliation_mismatch",
      );
    }
    return {
      provider: this.provider,
      gatewayTransactionId: requiredString(
        verification.issuerPaymentRefNo,
        "Nagad verification returned no issuer payment reference.",
        "nagad_verify_incomplete",
        502,
      ),
      gatewayPaymentId: input.gatewayPaymentId,
      paidAmount: moneyString(verification.amount, "nagad_invalid_amount"),
      currency: input.currency,
      status: "Completed",
      rawPayload: { reconciliationQuery: verification },
    };
  }

  async verifyWebhook(
    headers: Record<string, string | string[] | undefined>,
    body: unknown,
    rawBody?: Buffer,
    context?: WebhookVerificationContext,
  ): Promise<VerifiedGatewayPayment> {
    this.verifyWebhookSignature(headers, rawBody);
    const notification = asRecord(body);
    if (
      !context?.expectedChallenge ||
      !context.expectedGatewayPaymentId ||
      !context.expectedIntentBusinessId ||
      !context.expectedAmount
    ) {
      throw new PaymentGatewayError("Nagad payment intent was not found.", 404, "nagad_intent_not_found");
    }
    const paymentReferenceId = requiredString(
      context.expectedGatewayPaymentId,
      "Nagad payment reference is required.",
      "nagad_missing_payment_reference",
    );
    const notifiedReference =
      notification.payment_ref_id ?? notification.paymentRefId ?? notification.paymentReferenceId;
    if (typeof notifiedReference === "string" && notifiedReference.trim() !== paymentReferenceId) {
      throw new PaymentGatewayError("Nagad payment reference does not match the intent.", 409, "nagad_reference_mismatch");
    }
    const orderId = requiredString(
      context.expectedIntentBusinessId ?? notification.order_id ?? notification.orderId,
      "Nagad order ID is required.",
      "nagad_missing_order_id",
    );
    const notifiedOrder = notification.order_id ?? notification.orderId;
    if (typeof notifiedOrder === "string" && notifiedOrder.trim() !== orderId) {
      throw new PaymentGatewayError("Nagad order ID does not match the intent.", 409, "nagad_order_mismatch");
    }
    if (notification.status !== undefined && notification.status !== "Success") {
      throw new PaymentGatewayError("Nagad payment is not successful.", 400, "nagad_not_completed");
    }
    if (notification.amount !== undefined && context.expectedAmount !== moneyString(notification.amount, "nagad_invalid_amount")) {
      throw new PaymentGatewayError("Nagad amount does not match the intent.", 400, "nagad_amount_mismatch");
    }
    const currency = currencyString(notification.currency ?? context.expectedCurrency ?? "BDT");
    if (context.expectedCurrency && currency !== context.expectedCurrency) {
      throw new PaymentGatewayError("Nagad currency does not match the intent.", 400, "nagad_currency_mismatch");
    }

    const verification =
      this.mode === "mock"
        ? this.mockVerify(paymentReferenceId, context.expectedChallenge)
        : await gatewayRequest<NagadVerificationResponse>(
            this.httpConfig(),
            `/verify/payment/${encodeURIComponent(paymentReferenceId)}`,
            {
              method: "GET",
              headers: this.headers(),
              errorCode: "nagad_verify_failed",
              failureMessage: "Nagad payment verification failed.",
            },
          );
    if (verification.status !== "Success") {
      throw new PaymentGatewayError("Nagad payment verification failed.", 400, "nagad_not_completed");
    }
    if (
      verification.merchantId !== this.merchantId ||
      verification.orderId !== orderId ||
      verification.paymentRefId !== paymentReferenceId ||
      moneyString(verification.amount, "nagad_invalid_amount") !== context.expectedAmount
    ) {
      throw new PaymentGatewayError("Nagad payment details do not match the intent.", 409, "nagad_verification_mismatch");
    }
    const issuerPaymentReference = requiredString(
      verification.issuerPaymentRefNo,
      "Nagad verification returned no issuer payment reference.",
      "nagad_verify_incomplete",
      502,
    );
    return {
      provider: this.provider,
      gatewayTransactionId: issuerPaymentReference,
      gatewayPaymentId: paymentReferenceId,
      paidAmount: moneyString(verification.amount, "nagad_invalid_amount"),
      currency,
      status: "Completed",
      rawPayload: { notification, verification },
    };
  }

  private verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody?: Buffer,
  ): void {
    const signature = headerValue(headers, "x-payment-signature");
    if (!this.webhookSecret || !signature || !rawBody) {
      throw new PaymentGatewayError("Invalid Nagad webhook signature.", 401, "nagad_invalid_signature");
    }
    const supplied = signature.toLowerCase().replace(/^sha256=/, "");
    const expected = createHmac("sha256", this.webhookSecret).update(rawBody).digest("hex");
    if (!timingSafeEqual(supplied, expected)) {
      throw new PaymentGatewayError("Invalid Nagad webhook signature.", 401, "nagad_invalid_signature");
    }
  }

  private mockInitialize(orderId: string, challenge: string, dateTime: string): NagadInitializeResponse {
    const paymentReferenceId = `NAGAD-REF-${randomBytes(10).toString("hex")}`;
    const plaintext = JSON.stringify({ paymentReferenceId, challenge, acceptDateTime: dateTime });
    const merchantPublicKey = createPublicKey(this.merchantPrivateKey).export({ type: "spki", format: "pem" });
    return {
      sensitiveData: publicEncrypt(
        { key: merchantPublicKey, padding: constants.RSA_PKCS1_PADDING },
        Buffer.from(plaintext),
      ).toString("base64"),
      signature: createSign("SHA256").update(plaintext).sign(this.mockPgPrivateKey, "base64"),
    };
  }

  private mockComplete(
    input: InitiateCheckoutInput,
    paymentReferenceId: string,
    challenge: string,
  ): NagadCompleteResponse {
    const redirectUrl = new URL(input.callbackUrl);
    redirectUrl.searchParams.set("provider", "nagad");
    redirectUrl.searchParams.set("payment_ref_id", paymentReferenceId);
    redirectUrl.searchParams.set("order_id", input.intentBusinessId);
    redirectUrl.searchParams.set("status", "Success");
    this.mockPayments.set(paymentReferenceId, {
      orderId: input.intentBusinessId,
      paymentReferenceId,
      amount: moneyString(input.amount, "nagad_invalid_amount"),
      currency: currencyString(input.currency),
      challenge,
      issuerPaymentRefNo: `NAGAD-TRX-${randomBytes(10).toString("hex")}`,
    });
    return { status: "Success", callBackUrl: redirectUrl.toString() };
  }

  private mockVerify(paymentReferenceId: string, expectedChallenge: string): NagadVerificationResponse {
    const payment = this.mockPayments.get(paymentReferenceId);
    if (!payment || payment.challenge !== expectedChallenge) {
      throw new PaymentGatewayError("Nagad mock payment was not found.", 404, "nagad_payment_not_found");
    }
    return {
      merchantId: this.merchantId,
      orderId: payment.orderId,
      paymentRefId: payment.paymentReferenceId,
      amount: payment.amount,
      status: "Success",
      statusCode: "00_000_000",
      issuerPaymentRefNo: payment.issuerPaymentRefNo,
    };
  }

  private headers(): Record<string, string> {
    return {
      "X-KM-IP-V4": this.merchantIp,
      "X-KM-Client-Type": "PC_WEB",
      "X-KM-Api-Version": "v-0.2.0",
    };
  }

  private assertConfigured(): void {
    if (!this.merchantId || !this.merchantPrivateKey || !this.pgPublicKey) {
      throw new PaymentGatewayError("Nagad gateway is not configured.", 503, "nagad_not_configured");
    }
    if (this.mode === "live" && !this.webhookSecret) {
      throw new PaymentGatewayError("Nagad gateway is not configured.", 503, "nagad_not_configured");
    }
    try {
      createPrivateKey(normalizeKey(this.merchantPrivateKey, "PRIVATE"));
      createPublicKey(normalizeKey(this.pgPublicKey, "PUBLIC"));
      createPrivateKey(normalizeKey(this.mockPgPrivateKey, "PRIVATE"));
    } catch {
      throw new PaymentGatewayError("Nagad RSA keys are invalid.", 503, "nagad_not_configured");
    }
    if (this.mode === "live") {
      const url = new URL(this.baseUrl);
      if (url.protocol !== "https:" || url.hostname.includes("sandbox")) {
        throw new PaymentGatewayError("Nagad live endpoint is not configured.", 503, "nagad_not_configured");
      }
    }
  }

  private encrypt(value: string): string {
    return publicEncrypt(
      { key: normalizeKey(this.pgPublicKey, "PUBLIC"), padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(value),
    ).toString("base64");
  }

  private decrypt(value: string): string {
    try {
      return privateDecrypt(
        { key: normalizeKey(this.merchantPrivateKey, "PRIVATE"), padding: constants.RSA_PKCS1_PADDING },
        Buffer.from(value, "base64"),
      ).toString("utf8");
    } catch {
      throw new PaymentGatewayError("Nagad sensitive data could not be decrypted.", 502, "nagad_decrypt_failed");
    }
  }

  private sign(value: string): string {
    return createSign("SHA256")
      .update(value)
      .sign(normalizeKey(this.merchantPrivateKey, "PRIVATE"), "base64");
  }

  private verify(value: string, signature: string): boolean {
    try {
      const verifier = createVerify("SHA256");
      verifier.update(value);
      verifier.end();
      return verifier.verify(normalizeKey(this.pgPublicKey, "PUBLIC"), Buffer.from(signature, "base64"));
    } catch {
      return false;
    }
  }

  private httpConfig() {
    return {
      baseUrl: this.baseUrl,
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
    };
  }
}
