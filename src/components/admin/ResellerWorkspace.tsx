import { useCallback, useEffect, useState, type FormEvent } from "react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { BackendApiError, backendApi } from "@/services/backend-api";

type Row = Record<string, unknown>;
type ListResponse = { data: Row[] };
type RecordResponse = { data: Row };

function listFrom(value: ListResponse): Row[] {
  if (!Array.isArray(value.data)) throw new Error("The reseller API returned an invalid list.");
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

export function ResellerWorkspace() {
  const employee = useEmployeeSession();
  const permissions = employee.permissions;
  const can = useCallback((permission: string) => permissions.includes(permission), [permissions]);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [wallet, setWallet] = useState<Row | null>(null);
  const [clients, setClients] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshAccounts = useCallback(async () => {
    setError(null);
    try {
      const response = await backendApi.resellers.accounts<ListResponse>();
      const records = listFrom(response);
      setAccounts(records);
      if (selectedId && !records.some((record) => record["id"] === selectedId)) {
        setSelectedId("");
        setWallet(null);
        setClients([]);
      }
    } catch (requestError) {
      setError(
        requestError instanceof BackendApiError || requestError instanceof Error
          ? requestError.message
          : "Unable to load reseller accounts.",
      );
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const refreshSelected = useCallback(async () => {
    if (!selectedId) {
      setWallet(null);
      setClients([]);
      return;
    }
    try {
      const [walletResponse, clientResponse] = await Promise.all([
        can("reseller.wallet.read")
          ? backendApi.resellers.wallet<RecordResponse>(selectedId)
          : Promise.resolve(null),
        can("reseller.read")
          ? backendApi.resellers.clients<ListResponse>(selectedId)
          : Promise.resolve(null),
      ]);
      setWallet(walletResponse?.data ?? null);
      setClients(clientResponse ? listFrom(clientResponse) : []);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Unable to load reseller details.",
      );
    }
  }, [can, selectedId]);

  useEffect(() => {
    void refreshAccounts();
  }, [refreshAccounts]);

  useEffect(() => {
    void refreshSelected();
  }, [refreshSelected]);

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
      await refreshAccounts();
      await refreshSelected();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  if (loading)
    return <p className="p-6 text-sm text-muted-foreground">Loading reseller records…</p>;

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-semibold">Reseller accounts</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage reseller profiles, sub-clients, and auditable wallet ledger entries.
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

      {can("reseller.manage") && (
        <section className="space-y-3 rounded-xl border p-4">
          <h2 className="font-medium">Create reseller</h2>
          <form
            className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
            onSubmit={(event) =>
              void submit(event, async (form) => {
                const companyName = String(form.get("companyName") ?? "");
                const mobile = String(form.get("mobile") ?? "");
                const email = String(form.get("email") ?? "");
                const allocatedBandwidth = String(form.get("bandwidth") ?? "");
                const result = await backendApi.resellers.createAccount({
                  name: String(form.get("name")),
                  ...(companyName ? { companyName } : {}),
                  ...(mobile ? { mobile } : {}),
                  ...(email ? { email } : {}),
                  ...(allocatedBandwidth ? { allocatedBandwidth } : {}),
                });
                const record = (result as RecordResponse).data;
                if (typeof record["id"] === "string") setSelectedId(record["id"]);
              })
            }
          >
            <input name="name" placeholder="Contact name" required className={inputClass} />
            <input name="companyName" placeholder="Company" className={inputClass} />
            <input name="mobile" placeholder="Phone" className={inputClass} />
            <input name="email" type="email" placeholder="Email" className={inputClass} />
            <div className="flex gap-2">
              <input
                name="bandwidth"
                placeholder="Bandwidth allocation"
                className={`${inputClass} min-w-0 flex-1`}
              />
              <button className={buttonClass} disabled={busy}>
                Create
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-medium">Accounts</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((account) => {
            const customer = account["customer"] as Row | undefined;
            const active = selectedId === account["id"];
            return (
              <button
                type="button"
                key={display(account["id"])}
                onClick={() => setSelectedId(String(account["id"]))}
                className={`rounded-lg border p-3 text-left ${active ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
              >
                <span className="block font-medium">{display(customer?.["name"])}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {display(customer?.["mobile"])} · Balance ৳
                  {Number(account["wallet_balance"] ?? 0).toFixed(2)}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {display(account["allocated_bandwidth"])}
                </span>
              </button>
            );
          })}
          {accounts.length === 0 && (
            <p className="text-sm text-muted-foreground">No reseller accounts.</p>
          )}
        </div>
      </section>

      {selectedId && (
        <>
          {can("reseller.wallet.manage") && (
            <section className="space-y-3 rounded-xl border p-4">
              <div>
                <h2 className="font-medium">Wallet ledger</h2>
                <p className="text-sm text-muted-foreground">
                  Current balance: ৳{Number(wallet?.["wallet_balance"] ?? 0).toFixed(2)}
                </p>
              </div>
              <form
                className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
                onSubmit={(event) =>
                  void submit(event, (form) =>
                    backendApi.resellers.createWalletTransaction(selectedId, {
                      type: String(form.get("type")),
                      amount: String(form.get("amount")),
                      idempotencyKey: `admin-wallet-${crypto.randomUUID()}`,
                      reference: String(form.get("reference") ?? ""),
                      remarks: String(form.get("remarks") ?? ""),
                    }),
                  )
                }
              >
                <select name="type" className={inputClass}>
                  <option value="CREDIT">Credit</option>
                  <option value="DEBIT">Debit</option>
                </select>
                <input
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="Amount"
                  required
                  className={inputClass}
                />
                <input name="reference" placeholder="Reference" className={inputClass} />
                <div className="flex gap-2">
                  <input
                    name="remarks"
                    placeholder="Remarks"
                    className={`${inputClass} min-w-0 flex-1`}
                  />
                  <button className={buttonClass} disabled={busy}>
                    Post
                  </button>
                </div>
              </form>
              {Array.isArray(wallet?.["transactions"]) && (
                <div className="space-y-2">
                  {(wallet["transactions"] as Row[]).map((transaction) => (
                    <div
                      key={display(transaction["id"])}
                      className="flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm"
                    >
                      <span>
                        {display(transaction["type"])} · ৳{Number(transaction["amount"]).toFixed(2)}{" "}
                        · {display(transaction["reference"])}
                      </span>
                      <span className="text-muted-foreground">
                        Balance ৳{Number(transaction["balance_after"]).toFixed(2)} ·{" "}
                        {display(transaction["createdAt"])}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="space-y-3 rounded-xl border p-4">
            <h2 className="font-medium">Sub-clients</h2>
            {can("reseller.manage") && (
              <form
                className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
                onSubmit={(event) =>
                  void submit(event, (form) =>
                    backendApi.resellers.createClient(selectedId, {
                      name: String(form.get("name")),
                      type: String(form.get("type")),
                      ...(form.get("companyName")
                        ? { companyName: String(form.get("companyName")) }
                        : {}),
                      ...(form.get("mobile") ? { mobile: String(form.get("mobile")) } : {}),
                      ...(form.get("email") ? { email: String(form.get("email")) } : {}),
                    }),
                  )
                }
              >
                <input name="name" placeholder="Client name" required className={inputClass} />
                <select name="type" className={inputClass}>
                  <option value="HOME">Home</option>
                  <option value="SME">SME</option>
                  <option value="CORPORATE">Corporate</option>
                </select>
                <input name="companyName" placeholder="Company (optional)" className={inputClass} />
                <div className="flex gap-2">
                  <input
                    name="mobile"
                    placeholder="Phone"
                    className={`${inputClass} min-w-0 flex-1`}
                  />
                  <button className={buttonClass} disabled={busy}>
                    Add client
                  </button>
                </div>
              </form>
            )}
            <div className="space-y-2">
              {clients.map((client) => (
                <div
                  key={display(client["id"])}
                  className="flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm"
                >
                  <span>
                    {display(client["name"])} · {display(client["type"])}
                  </span>
                  <span className="text-muted-foreground">
                    {display(client["mobile"])} · {display(client["status"])}
                  </span>
                </div>
              ))}
              {clients.length === 0 && (
                <p className="text-sm text-muted-foreground">No sub-clients.</p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
