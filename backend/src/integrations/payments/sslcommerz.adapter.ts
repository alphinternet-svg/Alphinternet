import { createHash, randomBytes } from "node:crypto";

import { env } from "../../config/env.js";
import {
  asRecord,
  currencyString,
  gatewayRequest,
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

type SslCommerzSessionResponse = {
  status?: string;
  GatewayPageURL?: string;
  sessionkey?: string;
};

type SslCommerzValidationResponse = {
  val_id?: string;
  tran_id?: string;
  status?: string;
  amount?: string | number;
  currency?: string;
  store_id?: string;
};

type SslCommerzOptions = {
  mode?: "mock" | "sandbox" | "live";
  baseUrl?: string;
  storeId?: string;
  storePassword?: string;
  webhookBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type MockPayment = {
  tranId: string;
  amount: string;
  currency: string;
  valId: string;
  status: "VALID";
};

export class SslCommerzGatewayAdapter implements PaymentGatewayAdapter {
  readonly provider = "SSLCOMMERZ" as const;
  private readonly mode: "mock" | "sandbox" | "live";
  private readonly baseUrl: string;
  private readonly storeId: string;
  private readonly storePassword: string;
  private readonly webhookBaseUrl: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly timeoutMs?: number;
  private readonly mockPayments = new Map<string, MockPayment>();

  constructor(options: SslCommerzOptions = {}) {
    this.mode = options.mode ?? env.PAYMENT_GATEWAY_MODE;
    this.baseUrl = (options.baseUrl ?? env.SSLCOMMERZ_BASE_URL).replace(/\/+$/, "");
    this.storeId = options.storeId ?? env.SSLCOMMERZ_STORE_ID;
    this.storePassword =
      options.storePassword ?? (env.SSLCOMMERZ_STORE_PASSWD || env.SSLCOMMERZ_STORE_PASSWORD);
    this.webhookBaseUrl = (options.webhookBaseUrl ?? env.PAYMENT_WEBHOOK_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
  }

  async initiateCheckout(input: InitiateCheckoutInput): Promise<InitiateCheckoutResult> {
    const amount = moneyString(input.amount, "sslcommerz_invalid_amount");
    const currency = currencyString(input.currency);
    if (this.mode === "mock") {
      const valId = `SSL-VAL-${randomBytes(12).toString("hex")}`;
      this.mockPayments.set(input.intentBusinessId, {
        tranId: input.intentBusinessId,
        amount,
        currency,
        valId,
        status: "VALID",
      });
      const redirectUrl = new URL(input.callbackUrl);
      redirectUrl.searchParams.set("provider", "sslcommerz");
      redirectUrl.searchParams.set("tran_id", input.intentBusinessId);
      redirectUrl.searchParams.set("val_id", valId);
      redirectUrl.searchParams.set("status", "VALID");
      return {
        redirectUrl: redirectUrl.toString(),
        gatewayPaymentId: input.intentBusinessId,
        raw: { mode: "mock", tran_id: input.intentBusinessId, val_id: valId },
      };
    }

    this.assertConfigured();
    const payload = await gatewayRequest<SslCommerzSessionResponse>(this.httpConfig(), "/gwprocess/v4/api.php", {
      form: {
        store_id: this.storeId,
        store_passwd: this.storePassword,
        total_amount: amount,
        currency,
        tran_id: input.intentBusinessId,
        success_url: input.callbackUrl,
        fail_url: input.callbackUrl,
        cancel_url: input.callbackUrl,
        ipn_url: `${this.webhookBaseUrl}/api/v1/webhooks/payments/sslcommerz`,
        cus_name: input.customerId,
        cus_email: "payments@localhost.invalid",
        cus_phone: "0000000000",
        cus_address1: "Not provided",
        cus_city: "Dhaka",
        cus_country: "Bangladesh",
        cus_postcode: "1000",
        product_name: "Internet service renewal",
        product_category: "Internet",
        product_profile: "general",
        shipping_method: "NO",
        num_of_item: "1",
      },
      errorCode: "sslcommerz_init_failed",
      failureMessage: "SSLCommerz checkout initialization failed.",
    });
    if (payload.status !== "SUCCESS") {
      throw new PaymentGatewayError("SSLCommerz checkout initialization failed.", 502, "sslcommerz_init_failed");
    }
    const redirectUrl = requiredString(
      payload.GatewayPageURL,
      "SSLCommerz returned no checkout URL.",
      "sslcommerz_init_incomplete",
      502,
    );
    return {
      redirectUrl,
      gatewayPaymentId: input.intentBusinessId,
      raw: payload,
    };
  }

  async queryPaymentForReconciliation(input: {
    gatewayPaymentId: string;
    intentBusinessId: string;
    amount: string;
    currency: string;
  }): Promise<VerifiedGatewayPayment | null> {
    const validation = await this.queryTransaction(input.gatewayPaymentId);
    if (!validation || !["VALID", "VALIDATED"].includes(validation.status?.toUpperCase() ?? "")) {
      return null;
    }
    if (
      validation.tran_id !== input.intentBusinessId ||
      validation.store_id !== this.storeId
    ) {
      throw new PaymentGatewayError(
        "SSLCommerz reconciliation details do not match the payment intent.",
        409,
        "sslcommerz_reconciliation_mismatch",
      );
    }
    return {
      provider: this.provider,
      gatewayTransactionId: requiredString(
        validation.val_id,
        "SSLCommerz reconciliation returned no validation ID.",
        "sslcommerz_validation_incomplete",
        502,
      ),
      gatewayPaymentId: input.gatewayPaymentId,
      paidAmount: moneyString(validation.amount, "sslcommerz_invalid_amount"),
      currency: currencyString(validation.currency, ""),
      status: "Completed",
      rawPayload: { reconciliationQuery: validation },
    };
  }

  async verifyWebhook(
    _headers: Record<string, string | string[] | undefined>,
    body: unknown,
    _rawBody?: Buffer,
    context?: WebhookVerificationContext,
  ): Promise<VerifiedGatewayPayment> {
    const ipn = asRecord(body);
    this.verifyIpnHash(ipn);
    const valId = requiredString(ipn.val_id, "SSLCommerz IPN missing val_id.", "sslcommerz_missing_val_id");
    const tranId = requiredString(ipn.tran_id, "SSLCommerz IPN missing tran_id.", "sslcommerz_missing_tran_id");
    const ipnAmount = moneyString(ipn.amount, "sslcommerz_invalid_amount");
    const ipnCurrency = currencyString(ipn.currency, "");
    if (context?.expectedGatewayPaymentId && tranId !== context.expectedGatewayPaymentId) {
      throw new PaymentGatewayError("SSLCommerz transaction does not match the payment intent.", 409, "sslcommerz_intent_mismatch");
    }
    if (context?.expectedIntentBusinessId && tranId !== context.expectedIntentBusinessId) {
      throw new PaymentGatewayError("SSLCommerz transaction does not match the payment intent.", 409, "sslcommerz_intent_mismatch");
    }
    if (context?.expectedAmount && ipnAmount !== context.expectedAmount) {
      throw new PaymentGatewayError("SSLCommerz amount does not match the payment intent.", 400, "sslcommerz_amount_mismatch");
    }
    if (context?.expectedCurrency && ipnCurrency !== context.expectedCurrency) {
      throw new PaymentGatewayError("SSLCommerz currency does not match the payment intent.", 400, "sslcommerz_currency_mismatch");
    }

    if (this.mode === "mock") {
      const payment = this.mockPayments.get(tranId);
      if (!payment || payment.valId !== valId) {
        throw new PaymentGatewayError("SSLCommerz val_id is invalid.", 400, "sslcommerz_invalid_val_id");
      }
      if (payment.amount !== ipnAmount || payment.currency !== ipnCurrency) {
        throw new PaymentGatewayError("SSLCommerz amount does not match checkout.", 400, "sslcommerz_amount_mismatch");
      }
    }

    const validation = await this.validateOrder(valId);
    const status = validation.status?.toUpperCase();
    if (status !== "VALID" && status !== "VALIDATED") {
      throw new PaymentGatewayError("SSLCommerz order validation failed.", 400, "sslcommerz_invalid_order");
    }
    if (
      validation.val_id !== valId ||
      validation.tran_id !== tranId ||
      validation.store_id !== this.storeId ||
      moneyString(validation.amount, "sslcommerz_invalid_amount") !== ipnAmount ||
      currencyString(validation.currency, "") !== ipnCurrency
    ) {
      throw new PaymentGatewayError("SSLCommerz order details do not match the IPN.", 400, "sslcommerz_validation_mismatch");
    }

    return {
      provider: this.provider,
      gatewayTransactionId: valId,
      gatewayPaymentId: tranId,
      paidAmount: ipnAmount,
      currency: ipnCurrency,
      status: "Completed",
      rawPayload: { ipn, validation },
    };
  }

  private verifyIpnHash(ipn: Record<string, unknown>): void {
    const verifyKey = requiredString(ipn.verify_key, "SSLCommerz IPN missing verify_key.", "sslcommerz_invalid_signature", 401);
    const verifySign = requiredString(ipn.verify_sign, "SSLCommerz IPN missing verify_sign.", "sslcommerz_invalid_signature", 401).toLowerCase();
    const keys = verifyKey
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean);
    if (!["val_id", "tran_id", "amount", "currency", "status"].every((key) => keys.includes(key))) {
      throw new PaymentGatewayError("SSLCommerz IPN hash fields are invalid.", 400, "sslcommerz_invalid_hash");
    }
    const hashParts = [...new Set(keys)].sort().map((key) => {
      const value = ipn[key];
      if (typeof value !== "string" && typeof value !== "number") {
        throw new PaymentGatewayError("SSLCommerz IPN hash fields are invalid.", 400, "sslcommerz_invalid_hash");
      }
      return `${key}=${String(value)}`;
    });
    hashParts.push(`store_passwd=${createHash("md5").update(this.storePassword).digest("hex")}`);
    const expected = createHash("md5").update(hashParts.join("&")).digest("hex");
    if (!timingSafeEqual(verifySign, expected)) {
      throw new PaymentGatewayError("Invalid SSLCommerz IPN signature.", 401, "sslcommerz_invalid_signature");
    }
  }

  private async validateOrder(valId: string): Promise<SslCommerzValidationResponse> {
    if (this.mode === "mock") {
      const payment = [...this.mockPayments.values()].find((entry) => entry.valId === valId);
      if (!payment) {
        throw new PaymentGatewayError("SSLCommerz val_id is invalid.", 400, "sslcommerz_invalid_val_id");
      }
      return {
        val_id: valId,
        tran_id: payment.tranId,
        status: payment.status,
        amount: payment.amount,
        currency: payment.currency,
        store_id: this.storeId,
      };
    }

    this.assertConfigured();
    const query = new URLSearchParams({
      val_id: valId,
      store_id: this.storeId,
      store_passwd: this.storePassword,
      format: "json",
    });
    const payload = await gatewayRequest<SslCommerzValidationResponse | SslCommerzValidationResponse[]>(
      this.httpConfig(),
      `/validator/api/validationserverAPI.php?${query.toString()}`,
      {
        method: "GET",
        errorCode: "sslcommerz_validation_failed",
        failureMessage: "SSLCommerz order validation failed.",
      },
    );
    const validation = Array.isArray(payload) ? payload[0] : payload;
    if (!validation || typeof validation !== "object") {
      throw new PaymentGatewayError("SSLCommerz order validation failed.", 502, "sslcommerz_validation_incomplete");
    }
    return validation;
  }

  private async queryTransaction(
    transactionId: string,
  ): Promise<SslCommerzValidationResponse | null> {
    if (this.mode === "mock") {
      const payment = this.mockPayments.get(transactionId);
      return payment
        ? {
            val_id: payment.valId,
            tran_id: payment.tranId,
            status: payment.status,
            amount: payment.amount,
            currency: payment.currency,
            store_id: this.storeId,
          }
        : null;
    }
    this.assertConfigured();
    const query = new URLSearchParams({
      tran_id: transactionId,
      store_id: this.storeId,
      store_passwd: this.storePassword,
      format: "json",
    });
    const response = await gatewayRequest<
      SslCommerzValidationResponse | SslCommerzValidationResponse[]
    >(this.httpConfig(), `/validator/api/merchantTransIDvalidationAPI.php?${query.toString()}`, {
      method: "GET",
      errorCode: "sslcommerz_reconciliation_query_failed",
      failureMessage: "SSLCommerz payment reconciliation query failed.",
    });
    return Array.isArray(response) ? response[0] ?? null : response;
  }

  private assertConfigured(): void {
    if (!this.storeId || !this.storePassword) {
      throw new PaymentGatewayError("SSLCommerz gateway is not configured.", 503, "sslcommerz_not_configured");
    }
    if (this.mode !== "mock" && this.storePassword === "sslcommerz-mock-store-password") {
      throw new PaymentGatewayError(
        "SSLCommerz gateway is not configured.",
        503,
        "sslcommerz_not_configured",
      );
    }
    if (this.mode === "live" && this.liveEndpointInvalid()) {
      throw new PaymentGatewayError("SSLCommerz live gateway is not configured.", 503, "sslcommerz_not_configured");
    }
  }

  private liveEndpointInvalid(): boolean {
    try {
      const url = new URL(this.baseUrl);
      return url.protocol !== "https:" || url.hostname.includes("sandbox");
    } catch {
      return true;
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
