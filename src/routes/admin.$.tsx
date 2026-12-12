import { createFileRoute } from "@tanstack/react-router";
import { AdminWorkspace } from "@/components/admin/AdminWorkspace";

export const Route = createFileRoute("/admin/$")({
  validateSearch: (search: Record<string, unknown>): { search?: string } =>
    typeof search["search"] === "string" ? { search: search["search"] } : {},
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const { _splat } = Route.useParams();
  const { search } = Route.useSearch();
  return <AdminWorkspace splat={_splat ?? ""} initialSearch={search ?? ""} />;
}
