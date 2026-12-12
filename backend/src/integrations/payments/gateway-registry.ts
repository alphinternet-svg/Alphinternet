import type { PaymentGatewayProvider } from "@prisma/client";

import { BkashGatewayAdapter } from "./bkash.adapter.js";
import type { PaymentGatewayAdapter } from "./payment-gateway.interface.js";
import { PaymentGatewayError } from "./payment-gateway.interface.js";
import { NagadGatewayAdapter } from "./nagad.adapter.js";
import { SslCommerzGatewayAdapter } from "./sslcommerz.adapter.js";

export function createPaymentGatewayAdapter(provider: PaymentGatewayProvider): PaymentGatewayAdapter {
  switch (provider) {
    case "BKASH":
      return new BkashGatewayAdapter();
    case "SSLCOMMERZ":
      return new SslCommerzGatewayAdapter();
    case "NAGAD":
      return new NagadGatewayAdapter();
    case "MANUAL_CASH":
      throw new PaymentGatewayError("Manual cash does not use a checkout gateway.", 400, "manual_cash_checkout_unsupported");
  }
}

const adapters = new Map<PaymentGatewayProvider, PaymentGatewayAdapter>();

export function registerPaymentGatewayAdapter(adapter: PaymentGatewayAdapter): void {
  adapters.set(adapter.provider, adapter);
}

export function getPaymentGatewayAdapter(provider: PaymentGatewayProvider): PaymentGatewayAdapter {
  const existing = adapters.get(provider);
  if (existing) return existing;
  const adapter = createPaymentGatewayAdapter(provider);
  adapters.set(provider, adapter);
  return adapter;
}

export function resetPaymentGatewayAdapters(): void {
  adapters.clear();
}
