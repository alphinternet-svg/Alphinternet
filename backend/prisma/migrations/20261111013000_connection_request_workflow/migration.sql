CREATE TYPE "ConnectionRequestStatus" AS ENUM (
    'RECEIVED',
    'UNDER_REVIEW',
    'APPROVED',
    'SCHEDULED',
    'INSTALLING',
    'COMPLETED',
    'REJECTED',
    'CANCELLED'
);

CREATE TABLE "ConnectionRequest" (
    "id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "requested_package_id" TEXT,
    "requested_package_name" TEXT,
    "installation_address" TEXT NOT NULL,
    "preferred_installation_at" TIMESTAMP(3),
    "assigned_pop_id" TEXT,
    "assigned_technician_id" TEXT,
    "workflow_status" "ConnectionRequestStatus" NOT NULL DEFAULT 'RECEIVED',
    "installation_completed_at" TIMESTAMP(3),
    "customer_service_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectionRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ConnectionRequest_business_id_key" ON "ConnectionRequest"("business_id");
CREATE UNIQUE INDEX "ConnectionRequest_lead_id_key" ON "ConnectionRequest"("lead_id");
CREATE UNIQUE INDEX "ConnectionRequest_customer_service_id_key" ON "ConnectionRequest"("customer_service_id");
CREATE INDEX "ConnectionRequest_workflow_status_created_at_idx" ON "ConnectionRequest"("workflow_status", "created_at");
CREATE INDEX "ConnectionRequest_assigned_pop_id_workflow_status_idx" ON "ConnectionRequest"("assigned_pop_id", "workflow_status");
CREATE INDEX "ConnectionRequest_assigned_technician_id_workflow_status_idx" ON "ConnectionRequest"("assigned_technician_id", "workflow_status");

ALTER TABLE "ConnectionRequest" ADD CONSTRAINT "ConnectionRequest_lead_id_fkey"
    FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ConnectionRequest" ADD CONSTRAINT "ConnectionRequest_assigned_pop_id_fkey"
    FOREIGN KEY ("assigned_pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ConnectionRequest" ADD CONSTRAINT "ConnectionRequest_assigned_technician_id_fkey"
    FOREIGN KEY ("assigned_technician_id") REFERENCES "Technician"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ConnectionRequest" ADD CONSTRAINT "ConnectionRequest_customer_service_id_fkey"
    FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
