import { createFileRoute } from "@tanstack/react-router";

import { NocCommandCenter } from "@/components/admin/NocCommandCenter";

export const Route = createFileRoute("/admin/monitoring")({
  component: MonitoringDashboard,
});

function MonitoringDashboard() {
  return <NocCommandCenter />;
}
