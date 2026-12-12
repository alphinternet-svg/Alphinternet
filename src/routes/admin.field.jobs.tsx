import { createFileRoute } from "@tanstack/react-router";

import { FieldOperationsWorkspace } from "@/components/admin/FieldOperationsWorkspace";

export const Route = createFileRoute("/admin/field/jobs")({
  component: () => <FieldOperationsWorkspace mode="jobs" />,
});
