-- AlterTable
ALTER TABLE "MonitoringEvent" ADD COLUMN     "incident_id" TEXT;

-- CreateTable
CREATE TABLE "ProvisioningTask" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "customer_service_id" TEXT,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "idempotency_key" TEXT,
    "payload" JSONB,
    "error_message" TEXT,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "max_retries" INTEGER NOT NULL DEFAULT 3,
    "next_retry_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProvisioningTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "pop_id" TEXT,
    "ticket_id" TEXT,
    "sla_policy_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledged_at" TIMESTAMP(3),
    "restored_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "sla_breached" BOOLEAN NOT NULL DEFAULT false,
    "root_cause" TEXT,
    "resolution_summary" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProvisioningTask_business_id_key" ON "ProvisioningTask"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "ProvisioningTask_idempotency_key_key" ON "ProvisioningTask"("idempotency_key");

-- CreateIndex
CREATE INDEX "ProvisioningTask_customer_id_status_idx" ON "ProvisioningTask"("customer_id", "status");

-- CreateIndex
CREATE INDEX "ProvisioningTask_status_next_retry_at_idx" ON "ProvisioningTask"("status", "next_retry_at");

-- CreateIndex
CREATE UNIQUE INDEX "Incident_business_id_key" ON "Incident"("business_id");

-- CreateIndex
CREATE INDEX "Incident_status_severity_idx" ON "Incident"("status", "severity");

-- CreateIndex
CREATE INDEX "Incident_pop_id_status_idx" ON "Incident"("pop_id", "status");

-- CreateIndex
CREATE INDEX "Incident_ticket_id_idx" ON "Incident"("ticket_id");

-- CreateIndex
CREATE INDEX "MonitoringEvent_incident_id_idx" ON "MonitoringEvent"("incident_id");

-- AddForeignKey
ALTER TABLE "MonitoringEvent" ADD CONSTRAINT "MonitoringEvent_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_sla_policy_id_fkey" FOREIGN KEY ("sla_policy_id") REFERENCES "SlaPolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;
