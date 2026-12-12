CREATE TABLE IF NOT EXISTS "ZabbixHostMapping" (
    "id" TEXT NOT NULL,
    "pop_id" TEXT,
    "zabbix_host_id" TEXT NOT NULL,
    "zabbix_host_name" TEXT NOT NULL,
    "device_type" TEXT,
    "status" TEXT DEFAULT 'MONITORED',
    "last_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ZabbixHostMapping_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ZabbixHostMapping_zabbix_host_id_key" UNIQUE ("zabbix_host_id"),
    CONSTRAINT "ZabbixHostMapping_pop_id_fkey"
      FOREIGN KEY ("pop_id") REFERENCES "Pop"("id")
      ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ZabbixHostMapping_pop_id_status_idx"
ON "ZabbixHostMapping"("pop_id", "status");

CREATE TABLE IF NOT EXISTS "MonitoringEvent" (
    "id" TEXT NOT NULL,
    "zabbix_event_id" TEXT,
    "zabbix_problem_id" TEXT,
    "host_mapping_id" TEXT,
    "pop_id" TEXT,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "problem_name" TEXT NOT NULL,
    "acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "last_seen_at" TIMESTAMP(3),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MonitoringEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MonitoringEvent_zabbix_event_id_key" UNIQUE ("zabbix_event_id"),
    CONSTRAINT "MonitoringEvent_host_mapping_id_fkey"
      FOREIGN KEY ("host_mapping_id") REFERENCES "ZabbixHostMapping"("id")
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "MonitoringEvent_pop_id_fkey"
      FOREIGN KEY ("pop_id") REFERENCES "Pop"("id")
      ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "MonitoringEvent_pop_id_status_idx"
ON "MonitoringEvent"("pop_id", "status");

CREATE INDEX IF NOT EXISTS "MonitoringEvent_host_mapping_id_status_idx"
ON "MonitoringEvent"("host_mapping_id", "status");

CREATE INDEX IF NOT EXISTS "MonitoringEvent_zabbix_problem_id_idx"
ON "MonitoringEvent"("zabbix_problem_id");
