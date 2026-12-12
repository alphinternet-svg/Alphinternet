-- CreateTable
CREATE TABLE "RadiusProfile" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "service_class" TEXT,
    "bandwidth_profile" TEXT,
    "session_timeout" INTEGER,
    "ip_pool" TEXT,
    "vendor_attributes" JSONB,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiusProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RadiusUser" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "username" TEXT NOT NULL,
    "full_name" TEXT,
    "password_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "radius_profile_id" TEXT,
    "last_auth_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "RadiusUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NasDevice" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "host" TEXT,
    "vendor" TEXT NOT NULL DEFAULT 'MIKROTIK',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "shared_secret_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NasDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RadiusEntitlement" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT,
    "customer_service_id" TEXT,
    "subscription_id" TEXT,
    "radius_user_id" TEXT,
    "radius_profile_id" TEXT,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "effective_from" TIMESTAMP(3),
    "effective_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiusEntitlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RadiusAccountSession" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "radius_user_id" TEXT NOT NULL,
    "nas_device_id" TEXT,
    "framed_ip" TEXT,
    "state" TEXT NOT NULL DEFAULT 'STARTED',
    "started_at" TIMESTAMP(3),
    "stopped_at" TIMESTAMP(3),
    "duration_seconds" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiusAccountSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RadiusAccountingRecord" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "session_id" TEXT,
    "radius_user_id" TEXT NOT NULL,
    "nas_device_id" TEXT,
    "record_type" TEXT NOT NULL DEFAULT 'START',
    "start_time" TIMESTAMP(3),
    "stop_time" TIMESTAMP(3),
    "duration_seconds" INTEGER,
    "bytes_in" BIGINT,
    "bytes_out" BIGINT,
    "framed_ip" TEXT,
    "terminate_cause" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiusAccountingRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RadiusProfile_business_id_key" ON "RadiusProfile"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusProfile_name_key" ON "RadiusProfile"("name");

-- CreateIndex
CREATE INDEX "RadiusProfile_status_name_idx" ON "RadiusProfile"("status", "name");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusUser_business_id_key" ON "RadiusUser"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusUser_username_key" ON "RadiusUser"("username");

-- CreateIndex
CREATE INDEX "RadiusUser_customer_id_status_idx" ON "RadiusUser"("customer_id", "status");

-- CreateIndex
CREATE INDEX "RadiusUser_status_username_idx" ON "RadiusUser"("status", "username");

-- CreateIndex
CREATE UNIQUE INDEX "NasDevice_business_id_key" ON "NasDevice"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "NasDevice_identifier_key" ON "NasDevice"("identifier");

-- CreateIndex
CREATE INDEX "NasDevice_status_enabled_idx" ON "NasDevice"("status", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusEntitlement_business_id_key" ON "RadiusEntitlement"("business_id");

-- CreateIndex
CREATE INDEX "RadiusEntitlement_customer_id_state_idx" ON "RadiusEntitlement"("customer_id", "state");

-- CreateIndex
CREATE INDEX "RadiusEntitlement_radius_user_id_state_idx" ON "RadiusEntitlement"("radius_user_id", "state");

-- CreateIndex
CREATE INDEX "RadiusEntitlement_subscription_id_state_idx" ON "RadiusEntitlement"("subscription_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusAccountSession_business_id_key" ON "RadiusAccountSession"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusAccountSession_session_id_key" ON "RadiusAccountSession"("session_id");

-- CreateIndex
CREATE INDEX "RadiusAccountSession_radius_user_id_state_idx" ON "RadiusAccountSession"("radius_user_id", "state");

-- CreateIndex
CREATE INDEX "RadiusAccountSession_nas_device_id_started_at_idx" ON "RadiusAccountSession"("nas_device_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "RadiusAccountingRecord_business_id_key" ON "RadiusAccountingRecord"("business_id");

-- CreateIndex
CREATE INDEX "RadiusAccountingRecord_radius_user_id_start_time_idx" ON "RadiusAccountingRecord"("radius_user_id", "start_time");

-- CreateIndex
CREATE INDEX "RadiusAccountingRecord_nas_device_id_record_type_idx" ON "RadiusAccountingRecord"("nas_device_id", "record_type");

-- AddForeignKey
ALTER TABLE "RadiusUser" ADD CONSTRAINT "RadiusUser_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusUser" ADD CONSTRAINT "RadiusUser_radius_profile_id_fkey" FOREIGN KEY ("radius_profile_id") REFERENCES "RadiusProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_radius_user_id_fkey" FOREIGN KEY ("radius_user_id") REFERENCES "RadiusUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusEntitlement" ADD CONSTRAINT "RadiusEntitlement_radius_profile_id_fkey" FOREIGN KEY ("radius_profile_id") REFERENCES "RadiusProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusAccountSession" ADD CONSTRAINT "RadiusAccountSession_radius_user_id_fkey" FOREIGN KEY ("radius_user_id") REFERENCES "RadiusUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusAccountSession" ADD CONSTRAINT "RadiusAccountSession_nas_device_id_fkey" FOREIGN KEY ("nas_device_id") REFERENCES "NasDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusAccountingRecord" ADD CONSTRAINT "RadiusAccountingRecord_radius_user_id_fkey" FOREIGN KEY ("radius_user_id") REFERENCES "RadiusUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RadiusAccountingRecord" ADD CONSTRAINT "RadiusAccountingRecord_nas_device_id_fkey" FOREIGN KEY ("nas_device_id") REFERENCES "NasDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
