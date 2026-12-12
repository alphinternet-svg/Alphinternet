ALTER TABLE "NasDevice"
ADD COLUMN "shared_secret_encrypted" TEXT;

CREATE TABLE "NasCommandLog" (
    "id" TEXT NOT NULL,
    "nas_device_id" TEXT,
    "nas_identifier" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "session_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "last_error" TEXT,
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    CONSTRAINT "NasCommandLog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NasCommandLog_nas_device_id_fkey"
      FOREIGN KEY ("nas_device_id") REFERENCES "NasDevice"("id")
      ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "NasCommandLog_status_created_at_idx"
ON "NasCommandLog"("status", "created_at");

CREATE INDEX "NasCommandLog_nas_device_id_created_at_idx"
ON "NasCommandLog"("nas_device_id", "created_at");
