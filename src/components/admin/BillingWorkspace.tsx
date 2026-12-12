import { useEffect, useState } from "react";

import { BackendApiError, backendApi } from "@/services/backend-api";

type BillingRecord = Record<string, unknown>;

type BillingPage =
  | "dashboard"
  | "subscriptions"
  | "invoices"
  | "payments"
  | "invoice-detail"
  | "payment-detail"
  | "subscription-detail"
  | "customer-summary";

type BillingData = {
  invoices?: BillingRecord[];
  payments?: BillingRecord[];
  subscriptions?: BillingRecord[];
  record?: BillingRecord;
};

function rowsFromResponse(response: unknown): BillingRecord[] {
  if (
    !response ||
    typeof response !== "object" ||
    !Array.isArray((response as { data?: unknown }).data)
  ) {
    throw new Error("The billing API returned an invalid list response.");
  }
  return (response as { data: BillingRecord[] }).data;
}

function recordFromResponse(response: unknown): BillingRecord {
  if (
    !response ||
    typeof response !== "object" ||
    !(response as { data?: unknown }).data ||
    typeof (response as { data: unknown }).data !== "object"
  ) {
    throw new Error("The billing API returned an invalid detail response.");
  }
  return (response as { data: BillingRecord }).data;
}

function money(value: unknown): string {
  const amount = Number(value);
  return Number.isFinite(amount) ? `৳${amount.toFixed(2)}` : "—";
}

function text(value: unknown): string {
  return value == null || value === "" ? "—" : String(value);
}

function statusValue(value: unknown): string {
  return text(value).replaceAll("_", " ");
}

function ListTable({
  rows,
  page,
}: {
  rows: BillingRecord[];
  page: "invoices" | "payments" | "subscriptions";
}) {
  const columns: Record<typeof page, Array<[string, string]>> = {
    invoices: [
      ["Invoice", "businessId"],
      ["Customer", "customerName"],
      ["Total", "total"],
      ["Outstanding", "dueAmount"],
      ["Status", "status"],
    ],
    payments: [
      ["Payment", "businessId"],
      ["Reference", "reference"],
      ["Amount", "amount"],
      ["Method", "method"],
      ["Status", "status"],
    ],
    subscriptions: [
      ["Package", "packageName"],
      ["Billing cycle", "billingCycle"],
      ["Status", "status"],
      ["Start date", "startDate"],
      ["Expiry", "expireDate"],
      ["Grace days", "gracePeriodDays"],
    ],
  };
  const detailBase = `/admin/billing/${page}`;

  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        No billing records were returned by the backend.
      </p>
    );
  }

  return (
    <div className="w-full overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[620px] text-left text-sm">
        <thead className="bg-muted/60">
          <tr>
            {columns[page].map(([label]) => (
              <th className="px-4 py-3 font-medium" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const id = text(row["id"]);
            return (
              <tr className="border-t" key={id}>
                {columns[page].map(([label, key], index) => {
                  const value = row[key];
                  const display = ["total", "dueAmount", "amount"].includes(key)
                    ? money(value)
                    : key === "status"
                      ? statusValue(value)
                      : text(value);
                  return (
                    <td className="px-4 py-3" key={label}>
                      {index === 0 ? (
                        <a
                          className="font-medium text-primary underline-offset-4 hover:underline"
                          href={`${detailBase}/${encodeURIComponent(id)}`}
                        >
                          {display}
                        </a>
                      ) : (
                        display
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DetailRecord({ record }: { record: BillingRecord }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {Object.entries(record).map(([key, value]) => (
        <div className="min-w-0 rounded-lg border p-3" key={key}>
          <dt className="text-xs capitalize text-muted-foreground">
            {key.replaceAll(/([A-Z])/g, " $1")}
          </dt>
          <dd className="mt-1 break-words text-sm">
            {value && typeof value === "object" ? JSON.stringify(value) : text(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function BillingWorkspace({ page, id }: { page: BillingPage; id?: string }) {
  const [data, setData] = useState<BillingData>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    async function load(): Promise<BillingData> {
      if (page === "dashboard") {
        const [invoiceResponse, paymentResponse, subscriptionResponse] = await Promise.all([
          backendApi.billing.invoices({ limit: 100 }),
          backendApi.billing.payments({ limit: 100 }),
          backendApi.billing.subscriptions({ limit: 100 }),
        ]);
        return {
          invoices: rowsFromResponse(invoiceResponse),
          payments: rowsFromResponse(paymentResponse),
          subscriptions: rowsFromResponse(subscriptionResponse),
        };
      }
      if (page === "invoices") {
        return { invoices: rowsFromResponse(await backendApi.billing.invoices({ limit: 100 })) };
      }
      if (page === "payments") {
        return { payments: rowsFromResponse(await backendApi.billing.payments({ limit: 100 })) };
      }
      if (page === "subscriptions") {
        return {
          subscriptions: rowsFromResponse(await backendApi.billing.subscriptions({ limit: 100 })),
        };
      }
      if (!id) throw new Error("A billing record identifier is required.");
      if (page === "invoice-detail") {
        return { record: recordFromResponse(await backendApi.billing.getInvoice(id)) };
      }
      if (page === "payment-detail") {
        return { record: recordFromResponse(await backendApi.billing.getPayment(id)) };
      }
      if (page === "subscription-detail") {
        return { record: recordFromResponse(await backendApi.billing.getSubscription(id)) };
      }
      return { record: recordFromResponse(await backendApi.billing.customerSummary(id)) };
    }

    void load()
      .then((nextData) => {
        if (active) setData(nextData);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const status = cause instanceof BackendApiError ? ` (HTTP ${cause.status})` : "";
        setError(`${cause instanceof Error ? cause.message : "Billing is unavailable."}${status}`);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id, page]);

  const titles: Record<BillingPage, string> = {
    dashboard: "Billing dashboard",
    subscriptions: "Subscriptions",
    invoices: "Invoices",
    payments: "Payments",
    "invoice-detail": "Invoice detail",
    "payment-detail": "Payment detail",
    "subscription-detail": "Subscription detail",
    "customer-summary": "Customer billing summary",
  };
  const listPage =
    page === "invoices" || page === "payments" || page === "subscriptions" ? page : null;
  const invoices = data.invoices ?? [];
  const payments = data.payments ?? [];
  const subscriptions = data.subscriptions ?? [];
  const outstanding = invoices.reduce(
    (sum, invoice) => sum + Math.max(0, Number(invoice["dueAmount"]) || 0),
    0,
  );

  return (
    <section className="space-y-6 p-4 sm:p-6">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          Finance
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">{titles[page]}</h1>
        <nav aria-label="Billing pages" className="flex flex-wrap gap-3 text-sm">
          <a className="text-primary underline-offset-4 hover:underline" href="/admin/billing">
            Dashboard
          </a>
          <a
            className="text-primary underline-offset-4 hover:underline"
            href="/admin/billing/invoices"
          >
            Invoices
          </a>
          <a
            className="text-primary underline-offset-4 hover:underline"
            href="/admin/billing/payments"
          >
            Payments
          </a>
          <a
            className="text-primary underline-offset-4 hover:underline"
            href="/admin/billing/subscriptions"
          >
            Subscriptions
          </a>
        </nav>
      </header>

      {loading ? (
        <p aria-live="polite" className="rounded-xl border p-6 text-sm text-muted-foreground">
          Loading billing data…
        </p>
      ) : error ? (
        <div
          aria-live="assertive"
          className="rounded-xl border border-destructive/40 bg-destructive/5 p-5 text-sm"
          role="alert"
        >
          <h2 className="font-semibold">Billing data unavailable</h2>
          <p className="mt-1">{error}</p>
        </div>
      ) : page === "dashboard" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              ["Invoices", invoices.length],
              ["Payments", payments.length],
              ["Subscriptions", subscriptions.length],
              ["Outstanding", money(outstanding)],
            ].map(([label, value]) => (
              <article className="rounded-xl border p-4" key={label}>
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="mt-2 text-2xl font-semibold">{value}</p>
              </article>
            ))}
          </div>
          <h2 className="text-lg font-semibold">Recent invoices</h2>
          <ListTable page="invoices" rows={invoices.slice(0, 10)} />
          <div className="flex flex-wrap gap-4 text-sm">
            {[...invoices, ...subscriptions]
              .filter((record) => record["customerId"])
              .slice(0, 5)
              .map((record) => (
                <a
                  className="text-primary underline-offset-4 hover:underline"
                  href={`/admin/billing/customers/${encodeURIComponent(text(record["customerId"]))}`}
                  key={text(record["id"])}
                >
                  View customer billing summary
                </a>
              ))}
          </div>
        </>
      ) : listPage ? (
        <ListTable page={listPage} rows={data[listPage] ?? []} />
      ) : data.record ? (
        <DetailRecord record={data.record} />
      ) : (
        <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
          No billing record was returned by the backend.
        </p>
      )}
    </section>
  );
}
