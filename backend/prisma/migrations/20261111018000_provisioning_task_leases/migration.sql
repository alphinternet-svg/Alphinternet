ALTER TABLE "ProvisioningTask"
ADD COLUMN "locked_until" TIMESTAMP(3);

ALTER TABLE "ProvisioningTask"
ADD COLUMN "result_message" TEXT;
