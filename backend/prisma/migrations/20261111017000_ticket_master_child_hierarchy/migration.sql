ALTER TABLE "Ticket"
ADD COLUMN "master_ticket_id" TEXT;

CREATE INDEX "Ticket_master_ticket_id_idx" ON "Ticket"("master_ticket_id");

ALTER TABLE "Ticket"
ADD CONSTRAINT "Ticket_master_ticket_id_fkey"
FOREIGN KEY ("master_ticket_id") REFERENCES "Ticket"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
