import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BackendApiError, backendApi } from "@/services/backend-api";

type WorkflowStatus =
  | "RECEIVED"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "SCHEDULED"
  | "INSTALLING"
  | "COMPLETED"
  | "REJECTED"
  | "CANCELLED";

type ConnectionRequest = {
  id: string;
  business_id: string;
  workflow_status: WorkflowStatus;
  installation_address: string;
  preferred_installation_at: string | null;
  assigned_pop_id: string | null;
  assigned_technician_id: string | null;
  requested_package_name: string | null;
  lead: {
    business_id: string;
    name: string;
    mobile: string | null;
    email: string | null;
    type: string | null;
    area: string | null;
  };
  customer_service: { id: string; customer_id: string; status: string | null } | null;
};

const nextStatuses: Record<WorkflowStatus, WorkflowStatus[]> = {
  RECEIVED: ["UNDER_REVIEW", "REJECTED"],
  UNDER_REVIEW: ["APPROVED", "REJECTED"],
  APPROVED: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["INSTALLING", "CANCELLED"],
  INSTALLING: ["COMPLETED"],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

function errorMessage(error: unknown): string {
  if (error instanceof BackendApiError) return error.message;
  return error instanceof Error ? error.message : "The request could not be completed.";
}

export function ConnectionRequestsWorkspace() {
  const [requests, setRequests] = useState<ConnectionRequest[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [status, setStatus] = useState<WorkflowStatus>("RECEIVED");
  const [popId, setPopId] = useState("");
  const [technicianId, setTechnicianId] = useState("");
  const [installDate, setInstallDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await backendApi.connectionRequests.list<{ data: ConnectionRequest[] }>();
      setRequests(result.data);
      setSelectedId((current) =>
        result.data.some((request) => request.id === current)
          ? current
          : (result.data[0]?.id ?? ""),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = requests.find((request) => request.id === selectedId) ?? null;
  useEffect(() => {
    if (!selected) return;
    setStatus(selected.workflow_status);
    setPopId(selected.assigned_pop_id ?? "");
    setTechnicianId(selected.assigned_technician_id ?? "");
    setInstallDate(selected.preferred_installation_at?.slice(0, 10) ?? "");
  }, [selected]);

  async function save() {
    if (!selected) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await backendApi.connectionRequests.update<{
        data: ConnectionRequest;
      }>(selected.business_id, {
        workflowStatus: status,
        assignedPopId: popId || null,
        assignedTechnicianId: technicianId || null,
        preferredInstallationAt: installDate
          ? new Date(`${installDate}T00:00:00`).toISOString()
          : null,
      });
      setNotice(
        result.data.workflow_status === "COMPLETED"
          ? "Installation recorded. Service and customer profile were created; network provisioning is queued."
          : "Connection request updated.",
      );
      await load();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Connection requests</h1>
        <p className="text-sm text-muted-foreground">
          Review website requests, assign field work, and record installation completion.
        </p>
      </div>
      {error && (
        <p
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
          role="alert"
        >
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-md border border-primary/40 p-3 text-sm" role="status">
          {notice}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(20rem,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Request queue</CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="text-sm text-muted-foreground">Loading connection requests…</p>
            ) : requests.length === 0 ? (
              <p className="text-sm text-muted-foreground">No connection requests received.</p>
            ) : (
              <div className="space-y-2">
                {requests.map((request) => (
                  <button
                    className={`w-full rounded-md border p-3 text-left transition-colors ${
                      request.id === selectedId
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted/50"
                    }`}
                    key={request.id}
                    onClick={() => setSelectedId(request.id)}
                    type="button"
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{request.lead.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {request.workflow_status.replaceAll("_", " ")}
                      </span>
                    </span>
                    <span className="mt-1 block text-sm text-muted-foreground">
                      {request.business_id} · {request.lead.mobile ?? "No phone"}
                    </span>
                    <span className="mt-1 block truncate text-sm">
                      {request.installation_address}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Request workflow</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!selected ? (
              <p className="text-sm text-muted-foreground">
                Select a request to view its workflow.
              </p>
            ) : (
              <>
                <dl className="space-y-2 text-sm">
                  <div>
                    <dt className="text-muted-foreground">Customer / lead</dt>
                    <dd>
                      {selected.lead.name} · {selected.lead.type ?? "Type not set"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Contact</dt>
                    <dd>
                      {selected.lead.mobile ?? "—"} · {selected.lead.email ?? "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Package</dt>
                    <dd>{selected.requested_package_name ?? "Not selected"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Installation address</dt>
                    <dd>{selected.installation_address}</dd>
                  </div>
                </dl>
                <div className="space-y-2">
                  <Label htmlFor="connection-status">Next workflow status</Label>
                  <select
                    className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                    id="connection-status"
                    onChange={(event) => setStatus(event.target.value as WorkflowStatus)}
                    value={status}
                  >
                    <option value={selected.workflow_status}>
                      {selected.workflow_status.replaceAll("_", " ")}
                    </option>
                    {nextStatuses[selected.workflow_status].map((next) => (
                      <option key={next} value={next}>
                        {next.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="connection-pop">Assigned POP ID</Label>
                  <Input
                    id="connection-pop"
                    onChange={(event) => setPopId(event.target.value)}
                    value={popId}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="connection-technician">Assigned technician ID</Label>
                  <Input
                    id="connection-technician"
                    onChange={(event) => setTechnicianId(event.target.value)}
                    value={technicianId}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="connection-date">Installation date</Label>
                  <Input
                    id="connection-date"
                    onChange={(event) => setInstallDate(event.target.value)}
                    type="date"
                    value={installDate}
                  />
                </div>
                {selected.customer_service && (
                  <p className="text-sm text-muted-foreground">
                    Service {selected.customer_service.id} is{" "}
                    {selected.customer_service.status ?? "pending"}.
                  </p>
                )}
                <Button
                  disabled={saving || selected.workflow_status === "COMPLETED"}
                  onClick={() => void save()}
                >
                  {saving ? "Saving…" : "Save workflow"}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
