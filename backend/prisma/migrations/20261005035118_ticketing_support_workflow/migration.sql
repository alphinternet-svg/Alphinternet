-- AlterTable
ALTER TABLE "CustomerConfirmation" ADD COLUMN     "communication_log_id" TEXT,
ADD COLUMN     "contacted_by_employee_id" TEXT,
ADD COLUMN     "outcome" TEXT;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "lead_id" TEXT;

-- AlterTable
ALTER TABLE "TicketAssignment" ADD COLUMN     "assigned_by_employee_id" TEXT,
ADD COLUMN     "department_id" TEXT,
ADD COLUMN     "pop_id" TEXT,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "unassigned_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TicketEscalation" ADD COLUMN     "from_employee_id" TEXT,
ADD COLUMN     "from_team_id" TEXT,
ADD COLUMN     "resolved_at" TIMESTAMP(3),
ADD COLUMN     "to_team_id" TEXT;

-- AlterTable
ALTER TABLE "TicketStatusHistory" ADD COLUMN     "changed_by_employee_id" TEXT,
ADD COLUMN     "old_status" "TicketStatus";

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAssignment" ADD CONSTRAINT "TicketAssignment_assigned_by_employee_id_fkey" FOREIGN KEY ("assigned_by_employee_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAssignment" ADD CONSTRAINT "TicketAssignment_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAssignment" ADD CONSTRAINT "TicketAssignment_pop_id_fkey" FOREIGN KEY ("pop_id") REFERENCES "Pop"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketStatusHistory" ADD CONSTRAINT "TicketStatusHistory_changed_by_employee_id_fkey" FOREIGN KEY ("changed_by_employee_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketEscalation" ADD CONSTRAINT "TicketEscalation_from_team_id_fkey" FOREIGN KEY ("from_team_id") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketEscalation" ADD CONSTRAINT "TicketEscalation_to_team_id_fkey" FOREIGN KEY ("to_team_id") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketEscalation" ADD CONSTRAINT "TicketEscalation_from_employee_id_fkey" FOREIGN KEY ("from_employee_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerConfirmation" ADD CONSTRAINT "CustomerConfirmation_contacted_by_employee_id_fkey" FOREIGN KEY ("contacted_by_employee_id") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerConfirmation" ADD CONSTRAINT "CustomerConfirmation_communication_log_id_fkey" FOREIGN KEY ("communication_log_id") REFERENCES "CommunicationLog"("id") ON DELETE SET NULL ON UPDATE CASCADE;
