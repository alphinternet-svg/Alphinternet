import { useCallback, useEffect, useMemo, useState } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type Incident = {
  id: string;
  business_id: string;
  title: string;
  severity: string;
  status: string;
  master_incident_id?: string | null;
  master_incident?: { id: string; business_id: string; title: string; status: string } | null;
  child_incidents?: Array<{
    id: string;
    business_id: string;
    title: string;
    severity: string;
    status: string;
  }>;
  _count?: { child_incidents: number };
  sla_breached?: boolean;
  slaStatus?: { hasPolicy?: boolean; resolutionBreached?: boolean };
};

type ListResponse = { data: Incident[]; total: number };
type DetailResponse = { data: Incident };

const buttonClass =
  "inline-flex h-9 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50";

export function IncidentWorkspace() {
  const employee = useEmployeeSession();
  const canManage = employee.permissions.includes("incident.manage");
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<Incident | null>(null);
  const [childId, setChildId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const response = await backendApi.incidents.list<ListResponse>({ limit: 100 });
      if (!Array.isArray(response.data))
        throw new Error("The incident API returned an invalid list.");
      setIncidents(response.data);
      if (!selectedId && response.data[0]) setSelectedId(response.data[0].id);
      if (selectedId && !response.data.some((incident) => incident.id === selectedId)) {
        setSelectedId("");
        setDetail(null);
      }
    } catch (requestError) {
      setError(
        requestError instanceof BackendApiError || requestError instanceof Error
          ? requestError.message
          : "Unable to load incidents.",
      );
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadDetail = useCallback(async () => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    try {
      const response = await backendApi.incidents.get<DetailResponse>(selectedId);
      setDetail(response.data);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Unable to load incident detail.",
      );
    }
  }, [selectedId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const availableChildren = useMemo(
    () =>
      incidents.filter(
        (incident) =>
          incident.id !== detail?.id &&
          !incident.master_incident_id &&
          !incident._count?.child_incidents,
      ),
    [detail?.id, incidents],
  );

  async function perform(action: () => Promise<unknown>, successMessage: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(successMessage);
      await refresh();
      await loadDetail();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "The incident update failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="p-6 text-sm text-muted-foreground">Loading incidents…</p>;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-semibold">Network incidents</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Review incidents, SLA status, and group affected outages under one master incident.
        </p>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-md border border-primary/30 p-3 text-sm">
          {notice}
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <section className="space-y-3 rounded-xl border p-4">
          <h2 className="font-medium">Incident queue ({incidents.length})</h2>
          <div className="space-y-2">
            {incidents.map((incident) => (
              <button
                type="button"
                key={incident.id}
                onClick={() => setSelectedId(incident.id)}
                className={`w-full rounded-lg border p-3 text-left ${selectedId === incident.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
              >
                <span className="flex flex-wrap justify-between gap-2 font-medium">
                  <span>{incident.title}</span>
                  <span>
                    {incident.severity} · {incident.status}
                  </span>
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {incident.business_id}
                  {incident.master_incident
                    ? ` · Child of ${incident.master_incident.business_id}`
                    : ""}
                  {incident.sla_breached ? " · SLA breached" : ""}
                </span>
              </button>
            ))}
            {incidents.length === 0 && (
              <p className="text-sm text-muted-foreground">No incidents found.</p>
            )}
          </div>
        </section>

        <section className="space-y-4 rounded-xl border p-4">
          {detail ? (
            <>
              <div>
                <p className="text-xs text-muted-foreground">{detail.business_id}</p>
                <h2 className="text-lg font-semibold">{detail.title}</h2>
                <p className="mt-1 text-sm">
                  {detail.severity} · {detail.status}
                </p>
              </div>
              {detail.master_incident && (
                <p className="rounded-md bg-muted/50 p-3 text-sm">
                  Child incident of <strong>{detail.master_incident.business_id}</strong>:{" "}
                  {detail.master_incident.title}
                </p>
              )}
              {canManage && !detail.master_incident_id && availableChildren.length > 0 && (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (childId) {
                      void perform(
                        () => backendApi.incidents.linkChild(detail.id, childId),
                        "Incident linked to master outage.",
                      ).then(() => setChildId(""));
                    }
                  }}
                >
                  <select
                    className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
                    value={childId}
                    onChange={(event) => setChildId(event.target.value)}
                    required
                  >
                    <option value="">Select an unlinked incident</option>
                    {availableChildren.map((child) => (
                      <option value={child.id} key={child.id}>
                        {child.business_id} · {child.title}
                      </option>
                    ))}
                  </select>
                  <button className={buttonClass} disabled={busy || !childId}>
                    Link child
                  </button>
                </form>
              )}
              <div className="space-y-2">
                <h3 className="text-sm font-medium">Affected child incidents</h3>
                {(detail.child_incidents ?? []).map((child) => (
                  <div
                    key={child.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
                  >
                    <span>
                      {child.business_id} · {child.title} · {child.status}
                    </span>
                    {canManage && (
                      <button
                        type="button"
                        className="h-8 rounded-md border px-2 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void perform(
                            () => backendApi.incidents.unlinkChild(detail.id, child.id),
                            "Child incident unlinked.",
                          )
                        }
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                ))}
                {(detail.child_incidents ?? []).length === 0 && (
                  <p className="text-sm text-muted-foreground">No child incidents linked.</p>
                )}
              </div>
              {detail.slaStatus?.hasPolicy && (
                <p className="rounded-md border p-3 text-sm">
                  Resolution target:{" "}
                  {detail.slaStatus.resolutionBreached ? "Breached" : "Within SLA"}
                </p>
              )}
              {canManage && detail.status !== "RESOLVED" && (
                <div className="flex gap-2">
                  {detail.status === "OPEN" && (
                    <button
                      type="button"
                      className="h-9 rounded-md border px-3 text-sm"
                      disabled={busy}
                      onClick={() =>
                        void perform(
                          () => backendApi.incidents.acknowledge(detail.id),
                          "Incident acknowledged.",
                        )
                      }
                    >
                      Acknowledge
                    </button>
                  )}
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => {
                      const summary = window.prompt("Resolution summary");
                      if (summary?.trim()) {
                        void perform(
                          () =>
                            backendApi.incidents.resolve(detail.id, {
                              resolutionSummary: summary.trim(),
                            }),
                          "Incident resolved.",
                        );
                      }
                    }}
                  >
                    Resolve
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Select an incident to view its details.</p>
          )}
        </section>
      </div>
    </div>
  );
}
