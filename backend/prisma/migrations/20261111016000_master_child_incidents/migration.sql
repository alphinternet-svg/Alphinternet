ALTER TABLE "Incident" ADD COLUMN "master_incident_id" TEXT;
CREATE INDEX "Incident_master_incident_id_status_idx" ON "Incident"("master_incident_id", "status");
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_master_incident_id_fkey"
    FOREIGN KEY ("master_incident_id") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;
