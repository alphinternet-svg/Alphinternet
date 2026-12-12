import { createFileRoute } from "@tanstack/react-router";

import { FieldOperationsWorkspace } from "@/components/admin/FieldOperationsWorkspace";

export const Route = createFileRoute("/admin/field/pop")({
  component: () => <FieldOperationsWorkspace mode="pop" />,
});
