ALTER TABLE "OltDevice" ADD COLUMN "snmp_profile" TEXT;

ALTER TABLE "PonPort" ADD COLUMN "snmp_if_index" INTEGER;

ALTER TABLE "OnuDevice" ADD COLUMN "snmp_if_index" INTEGER;
