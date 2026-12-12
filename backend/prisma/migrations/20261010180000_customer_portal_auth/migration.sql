-- Customer accounts are created only from employee-issued, single-use invitations.
CREATE TABLE "CustomerAccount" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "email_verified_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CustomerSession" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CustomerInvitation" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CustomerAccount_customer_id_key" ON "CustomerAccount"("customer_id");
CREATE UNIQUE INDEX "CustomerAccount_email_key" ON "CustomerAccount"("email");
CREATE INDEX "CustomerAccount_is_active_idx" ON "CustomerAccount"("is_active");
CREATE UNIQUE INDEX "CustomerSession_token_hash_key" ON "CustomerSession"("token_hash");
CREATE INDEX "CustomerSession_account_id_expires_at_idx" ON "CustomerSession"("account_id", "expires_at");
CREATE INDEX "CustomerSession_revoked_at_idx" ON "CustomerSession"("revoked_at");
CREATE UNIQUE INDEX "CustomerInvitation_token_hash_key" ON "CustomerInvitation"("token_hash");
CREATE INDEX "CustomerInvitation_customer_id_expires_at_idx" ON "CustomerInvitation"("customer_id", "expires_at");

ALTER TABLE "TicketMessage"
ADD COLUMN "is_customer_visible" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "CustomerAccount"
ADD CONSTRAINT "CustomerAccount_customer_id_fkey"
FOREIGN KEY ("customer_id") REFERENCES "Customer"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CustomerSession"
ADD CONSTRAINT "CustomerSession_account_id_fkey"
FOREIGN KEY ("account_id") REFERENCES "CustomerAccount"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CustomerInvitation"
ADD CONSTRAINT "CustomerInvitation_customer_id_fkey"
FOREIGN KEY ("customer_id") REFERENCES "Customer"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CustomerInvitation"
ADD CONSTRAINT "CustomerInvitation_created_by_id_fkey"
FOREIGN KEY ("created_by_id") REFERENCES "Employee"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
