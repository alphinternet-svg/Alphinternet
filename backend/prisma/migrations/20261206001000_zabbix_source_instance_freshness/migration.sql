ALTER TABLE "NetworkAlertEvent"
ADD COLUMN "source_instance" TEXT NOT NULL DEFAULT 'default',
ADD COLUMN "event_at" TIMESTAMP(3);

DROP INDEX IF EXISTS "NetworkAlertEvent_external_event_id_key";

CREATE UNIQUE INDEX "NetworkAlertEvent_source_source_instance_external_event_id_key"
ON "NetworkAlertEvent" ("source", "source_instance", "external_event_id");
