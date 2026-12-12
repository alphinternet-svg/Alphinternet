-- Add employee credential and login metadata.
ALTER TABLE "Employee"
ADD COLUMN "password_hash" TEXT,
ADD COLUMN "last_login_at" TIMESTAMP(3);

-- Server-side opaque authentication sessions; only token hashes are stored.
CREATE TABLE "EmployeeSession" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmployeeSession_token_hash_key" ON "EmployeeSession"("token_hash");
CREATE INDEX "EmployeeSession_employee_id_expires_at_idx" ON "EmployeeSession"("employee_id", "expires_at");
CREATE INDEX "EmployeeSession_revoked_at_idx" ON "EmployeeSession"("revoked_at");

ALTER TABLE "EmployeeSession"
ADD CONSTRAINT "EmployeeSession_employee_id_fkey"
FOREIGN KEY ("employee_id") REFERENCES "Employee"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
