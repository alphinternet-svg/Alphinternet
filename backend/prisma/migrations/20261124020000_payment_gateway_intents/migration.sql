-- CreateEnum
CREATE TYPE "PaymentGatewayProvider" AS ENUM ('BKASH', 'NAGAD', 'SSLCOMMERZ', 'MANUAL_CASH');

-- CreateEnum
CREATE TYPE "PaymentIntentStatus" AS ENUM ('INITIATED', 'PENDING_GATEWAY', 'VERIFIED', 'FAILED', 'EXPIRED', 'REFUNDED');

-- CreateTable
CREATE TABLE "PaymentIntent" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "customer_service_id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "payment_id" TEXT,
    "provider" "PaymentGatewayProvider" NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "gateway_transaction_id" TEXT,
    "gateway_payment_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "status" "PaymentIntentStatus" NOT NULL DEFAULT 'INITIATED',
    "duration_days" INTEGER NOT NULL DEFAULT 30,
    "raw_webhook_payload" JSONB,
    "redirect_url" TEXT,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentIntent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_business_id_key" ON "PaymentIntent"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_payment_id_key" ON "PaymentIntent"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_gateway_transaction_id_key" ON "PaymentIntent"("gateway_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_gateway_payment_id_key" ON "PaymentIntent"("gateway_payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_idempotency_key_key" ON "PaymentIntent"("idempotency_key");

-- CreateIndex
CREATE INDEX "PaymentIntent_provider_gateway_transaction_id_idx" ON "PaymentIntent"("provider", "gateway_transaction_id");

-- CreateIndex
CREATE INDEX "PaymentIntent_customer_service_id_status_idx" ON "PaymentIntent"("customer_service_id", "status");

-- CreateIndex
CREATE INDEX "PaymentIntent_invoice_id_status_idx" ON "PaymentIntent"("invoice_id", "status");

-- CreateIndex
CREATE INDEX "PaymentIntent_status_created_at_idx" ON "PaymentIntent"("status", "created_at");

-- AddForeignKey
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentIntent" ADD CONSTRAINT "PaymentIntent_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
