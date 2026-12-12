ALTER TABLE "Ticket"
ADD COLUMN "sla_policy_id" TEXT,
ADD COLUMN "response_due_at" TIMESTAMP(3),
ADD COLUMN "resolution_due_at" TIMESTAMP(3),
ADD COLUMN "first_response_at" TIMESTAMP(3),
ADD COLUMN "response_breached_at" TIMESTAMP(3),
ADD COLUMN "resolution_breached_at" TIMESTAMP(3),
ADD COLUMN "sla_escalated_at" TIMESTAMP(3);

ALTER TABLE "SlaPolicy"
ADD COLUMN "escalation_team_id" TEXT;

CREATE INDEX "Ticket_status_response_due_at_response_breached_at_idx"
ON "Ticket"("status", "response_due_at", "response_breached_at");

CREATE INDEX "Ticket_status_resolution_due_at_resolution_breached_at_idx"
ON "Ticket"("status", "resolution_due_at", "resolution_breached_at");

CREATE INDEX "SlaPolicy_priority_active_idx"
ON "SlaPolicy"("priority", "active");

CREATE INDEX "SlaPolicy_escalation_team_id_idx"
ON "SlaPolicy"("escalation_team_id");

ALTER TABLE "Ticket"
ADD CONSTRAINT "Ticket_sla_policy_id_fkey"
FOREIGN KEY ("sla_policy_id") REFERENCES "SlaPolicy"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SlaPolicy"
ADD CONSTRAINT "SlaPolicy_escalation_team_id_fkey"
FOREIGN KEY ("escalation_team_id") REFERENCES "Team"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
