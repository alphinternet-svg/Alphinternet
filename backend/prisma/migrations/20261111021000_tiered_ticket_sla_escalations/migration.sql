CREATE TABLE "SlaEscalationStep" (
    "id" TEXT NOT NULL,
    "policy_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "after_minutes" INTEGER NOT NULL,
    "support_stage" "SupportStage",
    "team_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlaEscalationStep_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "TicketEscalation"
ADD COLUMN "sla_escalation_step_id" TEXT;

ALTER TABLE "Ticket"
ADD COLUMN "sla_escalation_step_id" TEXT;

ALTER TABLE "Ticket"
ADD CONSTRAINT "Ticket_sla_escalation_step_id_fkey"
FOREIGN KEY ("sla_escalation_step_id") REFERENCES "SlaEscalationStep"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "TicketEscalation_ticket_id_sla_escalation_step_id_key"
ON "TicketEscalation"("ticket_id", "sla_escalation_step_id");

CREATE UNIQUE INDEX "SlaEscalationStep_policy_id_position_key"
ON "SlaEscalationStep"("policy_id", "position");

CREATE INDEX "SlaEscalationStep_team_id_idx"
ON "SlaEscalationStep"("team_id");

ALTER TABLE "SlaEscalationStep"
ADD CONSTRAINT "SlaEscalationStep_policy_id_fkey"
FOREIGN KEY ("policy_id") REFERENCES "SlaPolicy"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SlaEscalationStep"
ADD CONSTRAINT "SlaEscalationStep_team_id_fkey"
FOREIGN KEY ("team_id") REFERENCES "Team"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TicketEscalation"
ADD CONSTRAINT "TicketEscalation_sla_escalation_step_id_fkey"
FOREIGN KEY ("sla_escalation_step_id") REFERENCES "SlaEscalationStep"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "SlaEscalationStep" (
    "id", "policy_id", "position", "after_minutes", "team_id", "updated_at"
)
SELECT
    md5(random()::text || clock_timestamp()::text || policy."id"),
    policy."id",
    0,
    0,
    policy."escalation_team_id",
    CURRENT_TIMESTAMP
FROM "SlaPolicy" AS policy
WHERE policy."escalation_team_id" IS NOT NULL;
