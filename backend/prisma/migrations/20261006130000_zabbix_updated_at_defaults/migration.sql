ALTER TABLE "ZabbixHostMapping"
ALTER COLUMN "updated_at" DROP DEFAULT;

ALTER TABLE "MonitoringEvent"
ALTER COLUMN "updated_at" DROP DEFAULT;
