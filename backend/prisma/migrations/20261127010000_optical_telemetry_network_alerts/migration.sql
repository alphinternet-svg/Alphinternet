CREATE TYPE "OpticalSignalStatus" AS ENUM ('HEALTHY', 'WARNING_HIGH_ATTENUATION', 'CRITICAL_LOS', 'DYING_GASP_POWER_OFF', 'UNREACHABLE');
CREATE TYPE "NetworkAlertSource" AS ENUM ('ZABBIX', 'SNMP_OPTICAL', 'SYSLOG_TRAP');
CREATE TYPE "NetworkAlertSeverity" AS ENUM ('INFO', 'WARNING', 'AVERAGE', 'HIGH', 'DISASTER');
CREATE TYPE "NetworkAlertProblemState" AS ENUM ('PROBLEM', 'RESOLVED');

ALTER TABLE "Ticket" ADD COLUMN "assigned_stage" "SupportStage";
ALTER TABLE "Incident" ADD COLUMN "assigned_team" TEXT;
ALTER TABLE "OnuDevice"
  ADD COLUMN "last_rx_dbm" DOUBLE PRECISION,
  ADD COLUMN "last_tx_dbm" DOUBLE PRECISION,
  ADD COLUMN "optical_status" "OpticalSignalStatus" NOT NULL DEFAULT 'HEALTHY',
  ADD COLUMN "last_polled_at" TIMESTAMP(3);

CREATE TABLE "OpticalTelemetryReading" (
  "id" TEXT NOT NULL,
  "olt_id" TEXT NOT NULL,
  "onu_id" TEXT NOT NULL,
  "customer_service_id" TEXT,
  "rx_power_dbm" DOUBLE PRECISION,
  "tx_power_dbm" DOUBLE PRECISION,
  "olt_rx_power_dbm" DOUBLE PRECISION,
  "temperature_c" DOUBLE PRECISION,
  "voltage_v" DOUBLE PRECISION,
  "signal_status" "OpticalSignalStatus" NOT NULL,
  "dying_gasp" BOOLEAN NOT NULL DEFAULT false,
  "polled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OpticalTelemetryReading_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NetworkAlertEvent" (
  "id" TEXT NOT NULL,
  "source" "NetworkAlertSource" NOT NULL,
  "external_event_id" TEXT NOT NULL,
  "trigger_key" TEXT NOT NULL,
  "host_identifier" TEXT NOT NULL,
  "pop_id" TEXT,
  "olt_id" TEXT,
  "onu_id" TEXT,
  "severity" "NetworkAlertSeverity" NOT NULL,
  "problem_state" "NetworkAlertProblemState" NOT NULL,
  "raw_payload" JSONB NOT NULL,
  "incident_id" TEXT,
  "ticket_id" TEXT,
  "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NetworkAlertEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NetworkAlertEvent_external_event_id_key" ON "NetworkAlertEvent"("external_event_id");
CREATE INDEX "OpticalTelemetryReading_onu_id_polled_at_idx" ON "OpticalTelemetryReading"("onu_id", "polled_at");
CREATE INDEX "OpticalTelemetryReading_signal_status_polled_at_idx" ON "OpticalTelemetryReading"("signal_status", "polled_at");
CREATE INDEX "OpticalTelemetryReading_olt_id_polled_at_idx" ON "OpticalTelemetryReading"("olt_id", "polled_at");
CREATE INDEX "NetworkAlertEvent_source_problem_state_processed_at_idx" ON "NetworkAlertEvent"("source", "problem_state", "processed_at");
CREATE INDEX "NetworkAlertEvent_pop_id_problem_state_idx" ON "NetworkAlertEvent"("pop_id", "problem_state");
CREATE INDEX "NetworkAlertEvent_olt_id_problem_state_idx" ON "NetworkAlertEvent"("olt_id", "problem_state");
CREATE INDEX "NetworkAlertEvent_onu_id_problem_state_idx" ON "NetworkAlertEvent"("onu_id", "problem_state");
CREATE INDEX "NetworkAlertEvent_trigger_key_host_identifier_problem_state_idx" ON "NetworkAlertEvent"("trigger_key", "host_identifier", "problem_state");
CREATE INDEX "NetworkAlertEvent_incident_id_idx" ON "NetworkAlertEvent"("incident_id");
CREATE INDEX "NetworkAlertEvent_ticket_id_idx" ON "NetworkAlertEvent"("ticket_id");

ALTER TABLE "OpticalTelemetryReading" ADD CONSTRAINT "OpticalTelemetryReading_olt_id_fkey" FOREIGN KEY ("olt_id") REFERENCES "OltDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpticalTelemetryReading" ADD CONSTRAINT "OpticalTelemetryReading_onu_id_fkey" FOREIGN KEY ("onu_id") REFERENCES "OnuDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpticalTelemetryReading" ADD CONSTRAINT "OpticalTelemetryReading_customer_service_id_fkey" FOREIGN KEY ("customer_service_id") REFERENCES "CustomerService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NetworkAlertEvent" ADD CONSTRAINT "NetworkAlertEvent_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NetworkAlertEvent" ADD CONSTRAINT "NetworkAlertEvent_olt_id_fkey" FOREIGN KEY ("olt_id") REFERENCES "OltDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NetworkAlertEvent" ADD CONSTRAINT "NetworkAlertEvent_onu_id_fkey" FOREIGN KEY ("onu_id") REFERENCES "OnuDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NetworkAlertEvent" ADD CONSTRAINT "NetworkAlertEvent_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NetworkAlertEvent" ADD CONSTRAINT "NetworkAlertEvent_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;
