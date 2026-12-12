import { useCallback, useEffect, useState, type FormEvent } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type Row = Record<string, unknown>;
type ListResponse = { data: Row[] };
type ItemResponse = { data: Row };

function listFrom(value: ListResponse | null): Row[] {
  if (!value) return [];
  if (!Array.isArray(value.data)) throw new Error("The HRMS API returned an invalid list.");
  return value.data;
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const inputClass =
  "h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const buttonClass =
  "inline-flex h-9 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50";

export function HRMSWorkspace() {
  const employee = useEmployeeSession();
  const permissions = employee.permissions;
  const can = useCallback((permission: string) => permissions.includes(permission), [permissions]);
  const [attendance, setAttendance] = useState<Row[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<Row[]>([]);
  const [payroll, setPayroll] = useState<Row[]>([]);
  const [payrollPolicy, setPayrollPolicy] = useState<Row | null>(null);
  const [compensations, setCompensations] = useState<Row[]>([]);
  const [assets, setAssets] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [
        attendanceResponse,
        leaveResponse,
        payrollResponse,
        payrollPolicyResponse,
        compensationResponse,
        assetResponse,
      ] = await Promise.all([
        can("hrms.attendance.read")
          ? backendApi.hrms.attendance<ListResponse>()
          : Promise.resolve(null),
        can("hrms.leave.read")
          ? backendApi.hrms.leaveRequests<ListResponse>()
          : Promise.resolve(null),
        can("hrms.payroll.read") ? backendApi.hrms.payroll<ListResponse>() : Promise.resolve(null),
        can("hrms.payroll.manage")
          ? backendApi.hrms.payrollPolicy<ItemResponse>()
          : Promise.resolve(null),
        can("hrms.compensation.read")
          ? backendApi.hrms.payrollCompensations<ListResponse>()
          : Promise.resolve(null),
        can("hrms.assets.read") ? backendApi.hrms.assets<ListResponse>() : Promise.resolve(null),
      ]);
      setAttendance(listFrom(attendanceResponse));
      setLeaveRequests(listFrom(leaveResponse));
      setPayroll(listFrom(payrollResponse));
      setCompensations(listFrom(compensationResponse));
      setAssets(listFrom(assetResponse));
      setPayrollPolicy(payrollPolicyResponse?.data ?? null);
    } catch (requestError) {
      setError(
        requestError instanceof BackendApiError || requestError instanceof Error
          ? requestError.message
          : "Unable to load HRMS records.",
      );
    } finally {
      setLoading(false);
    }
  }, [can]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function submit(
    event: FormEvent<HTMLFormElement>,
    action: (form: FormData) => Promise<unknown>,
  ) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action(new FormData(formElement));
      formElement.reset();
      setNotice("Saved successfully.");
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function checkIn() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      let payload: Record<string, unknown> = {};
      if ("geolocation" in navigator) {
        const position = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 10000,
          }),
        ).catch(() => null);
        if (position) {
          payload = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          };
        }
      }
      await backendApi.hrms.checkIn(payload);
      setNotice(
        payload["latitude"] === undefined
          ? "Check-in recorded with network evidence."
          : "Check-in recorded with GPS.",
      );
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to check in.");
    } finally {
      setBusy(false);
    }
  }

  async function checkOut() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await backendApi.hrms.checkOut();
      setNotice("Check-out recorded.");
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to check out.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="p-6 text-sm text-muted-foreground">Loading HRMS records…</p>;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-semibold">HRMS</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Attendance, leave approvals, payroll records, and employee assets.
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

      <section className="space-y-3 rounded-xl border p-4">
        <div>
          <h2 className="font-medium">Attendance</h2>
          <p className="text-xs text-muted-foreground">
            Check-ins use GPS when permission is available, otherwise network evidence.
          </p>
        </div>
        {can("hrms.attendance.create") && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => void checkIn()}
              disabled={busy}
            >
              Check in
            </button>
            <button
              type="button"
              className="h-9 rounded-md border px-3 text-sm disabled:opacity-50"
              onClick={() => void checkOut()}
              disabled={busy}
            >
              Check out
            </button>
          </div>
        )}
        {can("hrms.attendance.read") && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-2">Date</th>
                  <th>Check in</th>
                  <th>Check out</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {attendance.map((row) => (
                  <tr key={display(row["id"])} className="border-b">
                    <td className="py-2">{display(row["work_date"]).slice(0, 10)}</td>
                    <td>{display(row["check_in_at"])}</td>
                    <td>{display(row["check_out_at"])}</td>
                    <td>{display(row["source"])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-medium">Leave requests</h2>
        {can("hrms.leave.create") && (
          <form
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
            onSubmit={(event) =>
              void submit(event, (form) =>
                backendApi.hrms.createLeaveRequest({
                  leaveType: String(form.get("leaveType")),
                  startDate: String(form.get("startDate")),
                  endDate: String(form.get("endDate")),
                  reason: String(form.get("reason") ?? ""),
                }),
              )
            }
          >
            <input name="leaveType" placeholder="Leave type" required className={inputClass} />
            <input name="startDate" type="date" required className={inputClass} />
            <input name="endDate" type="date" required className={inputClass} />
            <input name="reason" placeholder="Reason" className={inputClass} />
            <button className={buttonClass} disabled={busy}>
              Request leave
            </button>
          </form>
        )}
        {can("hrms.leave.read") && (
          <div className="space-y-2">
            {leaveRequests.map((row) => (
              <div
                key={display(row["id"])}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
              >
                <span>
                  {display(row["leave_type"])} · {display(row["start_date"]).slice(0, 10)} –{" "}
                  {display(row["end_date"]).slice(0, 10)} · {display(row["status"])}
                </span>
                {can("hrms.leave.approve") && row["status"] === "PENDING" && (
                  <div className="flex gap-2">
                    {(["APPROVED", "REJECTED"] as const).map((status) => (
                      <button
                        key={status}
                        type="button"
                        className="h-8 rounded-md border px-2 text-xs"
                        onClick={async () => {
                          setBusy(true);
                          setError(null);
                          try {
                            await backendApi.hrms.decideLeaveRequest(String(row["id"]), { status });
                            await refresh();
                          } catch (requestError) {
                            setError(
                              requestError instanceof Error
                                ? requestError.message
                                : "Unable to update leave.",
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                        disabled={busy}
                      >
                        {status}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {leaveRequests.length === 0 && (
              <p className="text-sm text-muted-foreground">No leave requests.</p>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <div>
          <h2 className="font-medium">Payroll</h2>
          <p className="text-xs text-muted-foreground">
            Payroll uses the basic salary effective for the selected month, won leads, recorded
            check-ins, and the configured payroll policy.
          </p>
        </div>
        {can("hrms.payroll.manage") && (
          <form
            key={display(payrollPolicy?.["updatedAt"])}
            className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-5"
            onSubmit={(event) =>
              void submit(event, (form) =>
                backendApi.hrms.updatePayrollPolicy({
                  workStartTime: String(form.get("workStartTime")),
                  lateGraceMinutes: Number(form.get("lateGraceMinutes")),
                  lateDeductionPerDay: String(form.get("lateDeductionPerDay")),
                  commissionPerSale: String(form.get("commissionPerSale")),
                }),
              )
            }
          >
            <label className="grid gap-1 text-xs text-muted-foreground">
              Workday starts
              <input
                name="workStartTime"
                type="time"
                required
                defaultValue={String(payrollPolicy?.["work_start_time"] ?? "09:00")}
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Grace minutes
              <input
                name="lateGraceMinutes"
                type="number"
                min="0"
                max="240"
                required
                defaultValue={Number(payrollPolicy?.["late_grace_minutes"] ?? 10)}
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Deduction per late day
              <input
                name="lateDeductionPerDay"
                type="number"
                min="0"
                step="0.01"
                required
                defaultValue={String(payrollPolicy?.["late_deduction_per_day"] ?? "0")}
                className={inputClass}
              />
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Commission per won sale
              <input
                name="commissionPerSale"
                type="number"
                min="0"
                step="0.01"
                required
                defaultValue={String(payrollPolicy?.["commission_per_sale"] ?? "0")}
                className={inputClass}
              />
            </label>
            <button className={`${buttonClass} self-end`} disabled={busy}>
              Save payroll policy
            </button>
          </form>
        )}
        {can("hrms.compensation.manage") && (
          <form
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(event) =>
              void submit(event, (form) =>
                backendApi.hrms.createPayrollCompensation({
                  employeeId: String(form.get("employeeId")),
                  effectiveFrom: String(form.get("effectiveFrom")),
                  basicSalary: String(form.get("basicSalary")),
                }),
              )
            }
          >
            <input name="employeeId" placeholder="Employee ID" required className={inputClass} />
            <input name="effectiveFrom" type="date" required className={inputClass} />
            <input
              name="basicSalary"
              type="number"
              min="0"
              step="0.01"
              placeholder="Basic salary"
              required
              className={inputClass}
            />
            <button className={buttonClass} disabled={busy}>
              Set effective salary
            </button>
          </form>
        )}
        {can("hrms.compensation.read") && (
          <div className="space-y-2">
            {compensations.map((row) => (
              <div key={display(row["id"])} className="rounded-lg border p-3 text-sm">
                {display(row["employee"] && (row["employee"] as Row)["full_name"])} · Basic{" "}
                {display(row["basic_salary"])} · Effective{" "}
                {display(row["effective_from"]).slice(0, 10)}
              </div>
            ))}
            {compensations.length === 0 && (
              <p className="text-sm text-muted-foreground">No employee compensation records.</p>
            )}
          </div>
        )}
        {can("hrms.payroll.manage") && (
          <form
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6"
            onSubmit={(event) =>
              void submit(event, (form) =>
                backendApi.hrms.createPayroll({
                  employeeId: String(form.get("employeeId")),
                  month: String(form.get("month")),
                  basic: String(form.get("basic")),
                }),
              )
            }
          >
            <input name="employeeId" placeholder="Employee ID" required className={inputClass} />
            <input name="month" type="month" required className={inputClass} />
            <button className={buttonClass} disabled={busy}>
              Generate
            </button>
          </form>
        )}
        {can("hrms.payroll.read") && (
          <div className="space-y-2">
            {payroll.map((row) => (
              <div
                key={display(row["id"])}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
              >
                <span>
                  {display(row["month"])} ·{" "}
                  {display(row["employee"] && (row["employee"] as Row)["full_name"])} · Net{" "}
                  {display(row["net_payable"])} · {display(row["commission_sales_count"])} won sales
                  · {display(row["late_days"])} late days · {row["paid_at"] ? "Paid" : "Unpaid"}
                </span>
                {can("hrms.payroll.manage") && !row["paid_at"] && (
                  <button
                    type="button"
                    className="h-8 rounded-md border px-2 text-xs"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        await backendApi.hrms.markPayrollPaid(String(row["id"]));
                        await refresh();
                      } catch (requestError) {
                        setError(
                          requestError instanceof Error
                            ? requestError.message
                            : "Unable to update payroll.",
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Mark paid
                  </button>
                )}
              </div>
            ))}
            {payroll.length === 0 && (
              <p className="text-sm text-muted-foreground">No payroll records.</p>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-medium">Employee assets</h2>
        {can("hrms.assets.manage") && (
          <form
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(event) =>
              void submit(event, (form) =>
                backendApi.hrms.createAsset({
                  employeeId: String(form.get("employeeId")),
                  assetName: String(form.get("assetName")),
                  serialNo: String(form.get("serialNo") ?? ""),
                }),
              )
            }
          >
            <input name="employeeId" placeholder="Employee ID" required className={inputClass} />
            <input name="assetName" placeholder="Asset name" required className={inputClass} />
            <input name="serialNo" placeholder="Serial number" className={inputClass} />
            <button className={buttonClass} disabled={busy}>
              Assign asset
            </button>
          </form>
        )}
        {can("hrms.assets.read") && (
          <div className="space-y-2">
            {assets.map((row) => (
              <div
                key={display(row["id"])}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
              >
                <span>
                  {display(row["asset_name"])} · {display(row["serial_no"])} · Employee{" "}
                  {display(row["employee_id"])} · {row["returned_at"] ? "Returned" : "Assigned"}
                </span>
                {can("hrms.assets.manage") && !row["returned_at"] && (
                  <button
                    type="button"
                    className="h-8 rounded-md border px-2 text-xs"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        await backendApi.hrms.returnAsset(String(row["id"]));
                        await refresh();
                      } catch (requestError) {
                        setError(
                          requestError instanceof Error
                            ? requestError.message
                            : "Unable to return asset.",
                        );
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Return
                  </button>
                )}
              </div>
            ))}
            {assets.length === 0 && (
              <p className="text-sm text-muted-foreground">No employee assets.</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
