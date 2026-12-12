-- CreateEnum
CREATE TYPE "ResellerTier" AS ENUM ('MASTER_DISTRIBUTOR', 'ZONAL_RESELLER', 'SUB_RESELLER');

-- CreateEnum
CREATE TYPE "ResellerStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'INACTIVE');

-- CreateEnum
CREATE TYPE "ResellerWalletEntryType" AS ENUM ('TOPUP_CREDIT', 'SUBCLIENT_ACTIVATION_DEBIT', 'SUBCLIENT_RENEWAL_DEBIT', 'COMMISSION_CREDIT', 'REFUND_CREDIT', 'MANUAL_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "ResellerWalletReferenceType" AS ENUM ('PAYMENT', 'CUSTOMER_SERVICE', 'SUB_RESELLER_TRANSFER', 'ADMIN_ADJUSTMENT');

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "reseller_id" TEXT;

-- AlterTable
ALTER TABLE "CustomerService" ADD COLUMN     "reseller_id" TEXT;

-- CreateTable
CREATE TABLE "Reseller" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "tier" "ResellerTier" NOT NULL,
    "parent_reseller_id" TEXT,
    "customer_id" TEXT,
    "assigned_pop_id" TEXT,
    "contact_phone" TEXT,
    "email" TEXT,
    "commission_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "credit_limit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "ResellerStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Reseller_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResellerPackageRate" (
    "id" TEXT NOT NULL,
    "reseller_id" TEXT NOT NULL,
    "package_id" TEXT NOT NULL,
    "wholesale_price" DECIMAL(14,2) NOT NULL,
    "retail_price" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResellerPackageRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResellerWallet" (
    "id" TEXT NOT NULL,
    "reseller_id" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "available_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "locked_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResellerWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResellerWalletTransaction" (
    "id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "reseller_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "transaction_type" "ResellerWalletEntryType" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balance_before" DECIMAL(14,2) NOT NULL,
    "balance_after" DECIMAL(14,2) NOT NULL,
    "reference_type" "ResellerWalletReferenceType" NOT NULL,
    "reference_id" TEXT,
    "notes" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResellerWalletTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Reseller_business_id_key" ON "Reseller"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "Reseller_code_key" ON "Reseller"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Reseller_customer_id_key" ON "Reseller"("customer_id");

-- CreateIndex
CREATE INDEX "Reseller_parent_reseller_id_status_idx" ON "Reseller"("parent_reseller_id", "status");

-- CreateIndex
CREATE INDEX "Reseller_assigned_pop_id_status_idx" ON "Reseller"("assigned_pop_id", "status");

-- CreateIndex
CREATE INDEX "ResellerPackageRate_package_id_idx" ON "ResellerPackageRate"("package_id");

-- CreateIndex
CREATE UNIQUE INDEX "ResellerPackageRate_reseller_id_package_id_key" ON "ResellerPackageRate"("reseller_id", "package_id");

-- CreateIndex
CREATE UNIQUE INDEX "ResellerWallet_reseller_id_key" ON "ResellerWallet"("reseller_id");

-- CreateIndex
CREATE UNIQUE INDEX "ResellerWalletTransaction_idempotency_key_key" ON "ResellerWalletTransaction"("idempotency_key");

-- CreateIndex
CREATE INDEX "ResellerWalletTransaction_wallet_id_created_at_idx" ON "ResellerWalletTransaction"("wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "ResellerWalletTransaction_reseller_id_created_at_idx" ON "ResellerWalletTransaction"("reseller_id", "created_at");

-- CreateIndex
CREATE INDEX "ResellerWalletTransaction_reference_type_reference_id_idx" ON "ResellerWalletTransaction"("reference_type", "reference_id");

-- CreateIndex
CREATE INDEX "Customer_reseller_id_status_idx" ON "Customer"("reseller_id", "status");

-- CreateIndex
CREATE INDEX "CustomerService_reseller_id_status_idx" ON "CustomerService"("reseller_id", "status");

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_reseller_id_fkey" FOREIGN KEY ("reseller_id") REFERENCES "Reseller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reseller" ADD CONSTRAINT "Reseller_parent_reseller_id_fkey" FOREIGN KEY ("parent_reseller_id") REFERENCES "Reseller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reseller" ADD CONSTRAINT "Reseller_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reseller" ADD CONSTRAINT "Reseller_assigned_pop_id_fkey" FOREIGN KEY ("assigned_pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerPackageRate" ADD CONSTRAINT "ResellerPackageRate_reseller_id_fkey" FOREIGN KEY ("reseller_id") REFERENCES "Reseller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerPackageRate" ADD CONSTRAINT "ResellerPackageRate_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "WebsitePackage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerWallet" ADD CONSTRAINT "ResellerWallet_reseller_id_fkey" FOREIGN KEY ("reseller_id") REFERENCES "Reseller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerWalletTransaction" ADD CONSTRAINT "ResellerWalletTransaction_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "ResellerWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerWalletTransaction" ADD CONSTRAINT "ResellerWalletTransaction_reseller_id_fkey" FOREIGN KEY ("reseller_id") REFERENCES "Reseller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResellerWalletTransaction" ADD CONSTRAINT "ResellerWalletTransaction_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerService" ADD CONSTRAINT "CustomerService_reseller_id_fkey" FOREIGN KEY ("reseller_id") REFERENCES "Reseller"("id") ON DELETE SET NULL ON UPDATE CASCADE;
