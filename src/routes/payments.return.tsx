import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AlertTriangle, LoaderCircle, ShieldCheck } from "lucide-react";
import { PENDING_PAYMENT_INTENT_STORAGE_KEY } from "@/components/customer/SubscriberSelfCareWorkspace";
import { BackendApiError, backendApi } from "@/services/backend-api";

export const Route = createFileRoute("/payments/return")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    provider?: string;
    intent?: string;
    paymentIntentId?: string;
    status?: string;
  } => ({
    ...(typeof search["provider"] === "string" && search["provider"].length <= 32
      ? { provider: search["provider"] }
      : {}),
    ...(typeof search["intent"] === "string" &&
    search["intent"].trim() &&
    search["intent"].length <= 128
      ? { intent: search["intent"] }
      : {}),
    ...(typeof search["paymentIntentId"] === "string" &&
    search["paymentIntentId"].trim() &&
    search["paymentIntentId"].length <= 128
      ? { paymentIntentId: search["paymentIntentId"] }
      : {}),
    ...(typeof search["status"] === "string" && search["status"].length <= 64
      ? { status: search["status"] }
      : {}),
  }),
  head: () => ({
    meta: [{ title: "Confirming Payment — ALPHINTERNET" }, { name: "robots", content: "noindex" }],
  }),
  component: PaymentReturnPage,
});

function PaymentReturnPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [checkingSession, setCheckingSession] = useState(true);
  const paymentIntentId = search.paymentIntentId ?? search.intent ?? null;

  useEffect(() => {
    let cancelled = false;
    let resolvedIntentId = paymentIntentId;
    if (!resolvedIntentId && typeof window !== "undefined") {
      try {
        resolvedIntentId = window.sessionStorage.getItem(PENDING_PAYMENT_INTENT_STORAGE_KEY);
      } catch {
        resolvedIntentId = null;
      }
    }
    if (!resolvedIntentId) {
      setCheckingSession(false);
      setError(
        "No payment reference was returned. Open the customer portal to review your invoices.",
      );
      return;
    }
    try {
      window.sessionStorage.setItem(PENDING_PAYMENT_INTENT_STORAGE_KEY, resolvedIntentId);
    } catch {
      // The authenticated status endpoint remains the source of truth without local persistence.
    }
    void backendApi.customerAuth
      .me()
      .then(() => {
        if (cancelled) return;
        setCheckingSession(false);
        void navigate({
          to: "/customer-portal",
          search: { section: "Payments", paymentIntentId: resolvedIntentId! },
          replace: true,
        });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setCheckingSession(false);
        if (cause instanceof BackendApiError && cause.status === 401) {
          setError("Your customer session expired. Sign in again to verify this payment securely.");
        } else {
          setError(
            cause instanceof Error
              ? cause.message
              : "The payment tracker could not be opened. Please retry from the customer portal.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [navigate, paymentIntentId]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0F172A] px-4 text-slate-100">
      <section className="w-full max-w-lg rounded-xl border border-[#334155] bg-[#1E293B] p-6 text-center sm:p-8">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#0EA5E9]/40 bg-[#0EA5E9]/10 text-[#7DD3FC]">
          {error ? (
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          ) : checkingSession ? (
            <LoaderCircle className="h-6 w-6 animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          )}
        </div>
        <h1 className="mt-5 text-2xl font-semibold text-white">
          {error ? "Payment verification needs attention" : "Confirming your payment"}
        </h1>
        <p className="mt-3 text-sm text-slate-400" role={error ? "alert" : "status"}>
          {error ??
            "Checking your customer session and opening the secure tracker. Gateway redirect parameters are not treated as proof of payment."}
        </p>
        {!error && paymentIntentId && (
          <p className="mt-4 break-all rounded-lg border border-[#334155] bg-[#0F172A] p-3 font-mono text-xs tabular-nums text-[#7DD3FC]">
            {paymentIntentId}
          </p>
        )}
        <Link
          to="/customer-portal"
          className="mt-6 inline-flex min-h-10 items-center justify-center rounded-lg bg-[#0EA5E9] px-4 py-2 text-sm font-semibold text-[#082F49] transition hover:bg-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]"
        >
          Open customer portal
        </Link>
      </section>
    </main>
  );
}
