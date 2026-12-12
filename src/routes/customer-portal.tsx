import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CircleHelp, LoaderCircle, LogOut, MessageSquareText, RefreshCw } from "lucide-react";
import { SubscriberSelfCareWorkspace } from "@/components/customer/SubscriberSelfCareWorkspace";
import { Logo } from "@/components/site/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BackendApiError, backendApi, type CustomerPortalSnapshot } from "@/services/backend-api";

export const Route = createFileRoute("/customer-portal")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    section?: "Overview" | "Services" | "Usage" | "Outages" | "Invoices" | "Payments" | "Support" | "Profile";
    paymentIntentId?: string;
  } => ({
    ...(search["section"] === "Overview" ||
    search["section"] === "Services" ||
    search["section"] === "Usage" ||
    search["section"] === "Outages" ||
    search["section"] === "Invoices" ||
    search["section"] === "Payments" ||
    search["section"] === "Support" ||
    search["section"] === "Profile"
      ? { section: search["section"] }
      : {}),
    ...(typeof search["paymentIntentId"] === "string" &&
    search["paymentIntentId"].trim() &&
    search["paymentIntentId"].length <= 128
      ? { paymentIntentId: search["paymentIntentId"] }
      : {}),
  }),
  head: () => ({
    meta: [
      { title: "Customer Portal — ALPHINTERNET" },
      { name: "description", content: "View your ALPHINTERNET services, invoices, and support." },
    ],
  }),
  component: Portal,
});

const sections = ["Overview", "Services", "Usage", "Outages", "Invoices", "Payments", "Support", "Profile"] as const;
type PortalSection = (typeof sections)[number];
type PortalCustomer = { id: string; name: string; email: string };

function date(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString();
}

function statusLabel(value: string | null | undefined): string {
  return value?.replaceAll("_", " ") || "NOT AVAILABLE";
}

function StatusTag({ value }: { value: string | null | undefined }) {
  return (
    <span className="inline-flex rounded-full border border-[#475569] px-2.5 py-1 text-xs font-medium text-slate-300">
      {statusLabel(value)}
    </span>
  );
}

function SectionTitle({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-xl font-semibold text-slate-100">{title}</h2>
      {detail && <p className="mt-1 text-sm text-slate-400">{detail}</p>}
    </div>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-[#475569] p-6 text-center text-sm text-slate-400">
      {children}
    </div>
  );
}

function Portal() {
  const search = Route.useSearch();
  const [screen, setScreen] = useState<"loading" | "anonymous" | "ready" | "error">("loading");
  const [customer, setCustomer] = useState<PortalCustomer | null>(null);
  const [snapshot, setSnapshot] = useState<CustomerPortalSnapshot | null>(null);
  const [section, setSection] = useState<PortalSection>(search.section ?? "Overview");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [ticketDraft, setTicketDraft] = useState({ subject: "", message: "" });
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  async function refreshPortal(showSpinner = true) {
    if (showSpinner) setLoading(true);
    setScreen("loading");
    setPageError("");
    setSnapshot(null);
    setTicketDraft({ subject: "", message: "" });
    setReplyDrafts({});
    try {
      const session = await backendApi.customerAuth.me();
      setCustomer(session.data.customer);
      const result = await backendApi.customerPortal.dashboard();
      setSnapshot(result.data);
      setScreen("ready");
    } catch (cause) {
      setSnapshot(null);
      if (cause instanceof BackendApiError && cause.status === 401) {
        setCustomer(null);
        setScreen("anonymous");
      } else {
        setScreen("error");
        setPageError(
          cause instanceof Error
            ? cause.message
            : "The customer portal could not load. Please retry.",
        );
      }
    } finally {
      setLoading(false);
    }
  }

  async function refreshPortalData() {
    setLoading(true);
    try {
      const result = await backendApi.customerPortal.dashboard();
      setSnapshot(result.data);
      setScreen("ready");
    } catch (cause) {
      showActionError(cause);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshPortal();
  }, []);

  function expireCustomerSession() {
    setCustomer(null);
    setSnapshot(null);
    setTicketDraft({ subject: "", message: "" });
    setReplyDrafts({});
    setSection("Overview");
    setScreen("anonymous");
    setActionError("Your session expired. Sign in again to continue.");
  }

  function showActionError(cause: unknown) {
    if (cause instanceof BackendApiError && cause.status === 401) {
      expireCustomerSession();
      return;
    }
    setActionError(
      cause instanceof Error ? cause.message : "The request failed. Please try again.",
    );
    setActionSuccess("");
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setPageError("");
    setActionError("");
    try {
      await backendApi.customerAuth.login(loginEmail, loginPassword);
      setLoginPassword("");
      await refreshPortal(false);
    } catch (cause) {
      setPageError(cause instanceof Error ? cause.message : "Sign in failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setActionError("");
    try {
      await backendApi.customerAuth.logout();
      setCustomer(null);
      setSnapshot(null);
      setTicketDraft({ subject: "", message: "" });
      setReplyDrafts({});
      setScreen("anonymous");
      setSection("Overview");
      setActionSuccess("");
    } catch (cause) {
      showActionError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      await backendApi.customerPortal.createTicket(ticketDraft);
      setTicketDraft({ subject: "", message: "" });
      setActionSuccess("Your support request was submitted.");
      await refreshPortal(false);
    } catch (cause) {
      showActionError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function sendTicketReply(ticketId: string) {
    const message = replyDrafts[ticketId]?.trim();
    if (!message) return;
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      await backendApi.customerPortal.addTicketMessage(ticketId, message);
      setReplyDrafts((current) => ({ ...current, [ticketId]: "" }));
      setActionSuccess("Your message was added to the support request.");
      await refreshPortal(false);
    } catch (cause) {
      showActionError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function confirmResolution(ticketId: string, outcome: "CONFIRMED" | "NOT_CONFIRMED") {
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      await backendApi.customerPortal.confirmTicket(ticketId, outcome);
      setActionSuccess(
        outcome === "CONFIRMED"
          ? "Resolution confirmed. The ticket is now closed."
          : "The ticket has been reopened for follow-up.",
      );
      await refreshPortal(false);
    } catch (cause) {
      showActionError(cause);
    } finally {
      setBusy(false);
    }
  }

  if (screen === "loading") {
    return (
      <PortalShell>
        <div className="flex min-h-[60vh] items-center justify-center gap-3 text-slate-400">
          <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
          Loading your account…
        </div>
      </PortalShell>
    );
  }

  if (screen === "error") {
    return (
      <PortalShell>
        <div className="mx-auto mt-16 max-w-lg rounded-xl border border-[#334155] bg-[#1E293B] p-6">
          <h1 className="text-xl font-semibold text-slate-100">Portal temporarily unavailable</h1>
          <p className="mt-2 text-sm text-slate-400" role="alert">
            {pageError}
          </p>
          <Button className="mt-5" onClick={() => void refreshPortal()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Retry
          </Button>
        </div>
      </PortalShell>
    );
  }

  if (screen === "anonymous" || !snapshot || !customer) {
    return (
      <PortalShell>
        <div className="mx-auto my-10 grid max-w-5xl gap-8 lg:grid-cols-[1fr_0.9fr] lg:items-center">
          <div className="hidden lg:block">
            <p className="eyebrow text-[#7DD3FC]">ALPHINTERNET customer portal</p>
            <h1 className="mt-3 max-w-xl text-4xl font-bold tracking-tight text-white">
              Your services, billing, and support in one secure place.
            </h1>
            <p className="mt-4 max-w-lg text-slate-400">
              Sign in to view records linked to your verified customer account. Customer access is
              separate from employee sign-in.
            </p>
          </div>
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 shadow-sm sm:p-8">
            <h1 className="text-2xl font-semibold text-white">Customer sign in</h1>
            <p className="mt-2 text-sm text-slate-400">
              Use the email address and password for your verified customer account. To request
              access, contact your account representative.
            </p>
            {pageError && (
              <div
                className="mt-4 rounded-md border border-[#EF4444]/40 p-3 text-sm text-[#FCA5A5]"
                role="alert"
              >
                {pageError}
              </div>
            )}
            {actionError && (
              <div
                className="mt-4 rounded-md border border-[#EF4444]/40 p-3 text-sm text-[#FCA5A5]"
                role="alert"
              >
                {actionError}
              </div>
            )}
            <form className="mt-6 space-y-4" onSubmit={(event) => void signIn(event)}>
              <div className="space-y-2">
                <Label htmlFor="customer-email">Email</Label>
                <Input
                  id="customer-email"
                  type="email"
                  autoComplete="username"
                  required
                  maxLength={254}
                  value={loginEmail}
                  onChange={(event) => setLoginEmail(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer-password">Password</Label>
                <Input
                  id="customer-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={128}
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                />
              </div>
              <Button className="w-full" type="submit" disabled={busy}>
                {busy && <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />}
                Sign in
              </Button>
            </form>
          </section>
        </div>
      </PortalShell>
    );
  }

  const fullAddress = [
    snapshot.customer.address?.address_line_1,
    snapshot.customer.address?.address_line_2,
    snapshot.customer.address?.area,
    snapshot.customer.address?.city,
    snapshot.customer.address?.district,
    snapshot.customer.address?.division,
    snapshot.customer.address?.postal_code,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <PortalShell>
      <div className="flex min-h-screen flex-col bg-[#0F172A] text-slate-100 md:flex-row">
        <aside className="w-full border-b border-[#334155] bg-[#0B1220] p-4 sm:p-5 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
          <Logo />
          <p className="mt-2 text-xs text-slate-500">Customer self-service</p>
          <nav
            className="mt-5 -mx-1 overflow-x-auto pb-1 md:mx-0 md:overflow-visible"
            aria-label="Customer portal"
          >
            <ul className="flex min-w-max gap-1 md:min-w-0 md:flex-col">
              {sections.map((item) => (
                <li key={item}>
                  <button
                    type="button"
                    aria-current={section === item ? "page" : undefined}
                    onClick={() => {
                      setSection(item);
                      setActionError("");
                      setActionSuccess("");
                    }}
                    className={`w-full rounded-md px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9] ${
                      section === item
                        ? "bg-[#0EA5E9]/15 text-[#7DD3FC]"
                        : "text-slate-400 hover:bg-[#1E293B] hover:text-slate-100"
                    }`}
                  >
                    {item}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <main className="min-w-0 flex-1 bg-[#0F172A] p-4 sm:p-6 md:p-10">
          <div className="mx-auto max-w-6xl">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="eyebrow text-[#7DD3FC]">ALPHINTERNET customer portal</p>
                <h1 className="mt-2 break-words text-3xl font-bold text-white">
                  {section === "Overview" ? `Welcome, ${customer.name}` : section}
                </h1>
                <p className={`mt-1 break-all text-sm text-slate-500 font-mono tabular-nums`}>
                  Customer ID {customer.id}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href="/support"
                  className="inline-flex items-center gap-2 rounded-md border border-[#334155] px-3 py-2 text-sm text-slate-200 hover:bg-[#1E293B]"
                >
                  <CircleHelp className="h-4 w-4" /> Get help
                </a>
                <Button
                  variant="outline"
                  className="border-[#334155] bg-[#0F172A] text-slate-200 hover:bg-[#1E293B]"
                  onClick={() => void signOut()}
                  disabled={busy}
                >
                  <LogOut className="mr-2 h-4 w-4" /> Sign out
                </Button>
              </div>
            </header>

            {(actionError || actionSuccess) && (
              <div
                className={`mt-5 rounded-md border p-3 text-sm ${
                  actionError
                    ? "border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]"
                    : "border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]"
                }`}
                role={actionError ? "alert" : "status"}
                aria-live="polite"
              >
                {actionError || actionSuccess}
              </div>
            )}

            {section === "Support" || section === "Profile" ? (
              section === "Support" ? (
                <section className="mt-7">
                  <SectionTitle
                    title="Support tickets"
                    detail="Only customer-visible ticket messages and status information are shown."
                  />
                  <Panel className="mb-6">
                    <form
                      className="grid gap-4 sm:grid-cols-2"
                      onSubmit={(event) => void createTicket(event)}
                    >
                      <div className="space-y-2">
                        <Label htmlFor="ticket-subject">Subject</Label>
                        <Input
                          id="ticket-subject"
                          required
                          minLength={3}
                          maxLength={200}
                          value={ticketDraft.subject}
                          onChange={(event) =>
                            setTicketDraft((current) => ({
                              ...current,
                              subject: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="space-y-2 sm:col-span-2">
                        <Label htmlFor="ticket-message">How can we help?</Label>
                        <Textarea
                          id="ticket-message"
                          required
                          minLength={10}
                          maxLength={5000}
                          rows={4}
                          value={ticketDraft.message}
                          onChange={(event) =>
                            setTicketDraft((current) => ({
                              ...current,
                              message: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Button type="submit" disabled={busy}>
                          <MessageSquareText className="mr-2 h-4 w-4" /> Submit support request
                        </Button>
                      </div>
                    </form>
                  </Panel>
                  {snapshot.tickets.length === 0 ? (
                    <EmptyState>
                      You have no support tickets. Use the form above to contact support.
                    </EmptyState>
                  ) : (
                    <div className="space-y-4">
                      {snapshot.tickets.map((ticket) => (
                        <Panel key={ticket.id}>
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="break-words font-semibold text-slate-100">
                                {ticket.subject}
                              </p>
                              <p className="mt-1 text-xs text-slate-500">
                                {ticket.number} · Updated {date(ticket.updatedAt)}
                              </p>
                            </div>
                            <StatusTag value={ticket.status} />
                          </div>
                          {ticket.latestConfirmation && (
                            <p className="mt-3 text-sm text-slate-400">
                              Latest customer confirmation:{" "}
                              {statusLabel(ticket.latestConfirmation.outcome)}
                            </p>
                          )}
                          {ticket.messages.length > 0 && (
                            <div className="mt-4 space-y-3 border-t border-[#334155] pt-4">
                              {ticket.messages.map((message) => (
                                <div key={message.id} className="rounded-md bg-[#0F172A] p-3">
                                  <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
                                    <span>{message.sender}</span>
                                    <span>{date(message.createdAt)}</span>
                                  </div>
                                  <p className="mt-2 whitespace-pre-wrap text-sm text-slate-200">
                                    {message.body}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                          {!["CLOSED", "CANCELLED"].includes(ticket.status) && (
                            <div className="mt-4 border-t border-[#334155] pt-4">
                              <Label htmlFor={`reply-${ticket.id}`}>Add a follow-up</Label>
                              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                                <Textarea
                                  id={`reply-${ticket.id}`}
                                  rows={2}
                                  maxLength={5000}
                                  value={replyDrafts[ticket.id] ?? ""}
                                  onChange={(event) =>
                                    setReplyDrafts((current) => ({
                                      ...current,
                                      [ticket.id]: event.target.value,
                                    }))
                                  }
                                />
                                <Button
                                  className="sm:self-end"
                                  disabled={busy || !replyDrafts[ticket.id]?.trim()}
                                  onClick={() => void sendTicketReply(ticket.id)}
                                >
                                  Send
                                </Button>
                              </div>
                            </div>
                          )}
                          {ticket.status === "CUSTOMER_CONFIRMATION" && (
                            <div className="mt-4 flex flex-wrap gap-2 border-t border-[#334155] pt-4">
                              <Button
                                disabled={busy}
                                onClick={() => void confirmResolution(ticket.id, "CONFIRMED")}
                              >
                                Confirm resolution
                              </Button>
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => void confirmResolution(ticket.id, "NOT_CONFIRMED")}
                              >
                                Reopen ticket
                              </Button>
                            </div>
                          )}
                        </Panel>
                      ))}
                    </div>
                  )}
                </section>
              ) : (
                <section className="mt-7">
                  <SectionTitle
                    title="Customer profile"
                    detail="These are the contact details currently stored for your customer record."
                  />
                  <Panel>
                    <dl className="grid gap-5 sm:grid-cols-2">
                      <ProfileField label="Customer name" value={snapshot.customer.name} />
                      <ProfileField label="Customer ID" value={snapshot.customer.id} />
                      <ProfileField label="Customer type" value={snapshot.customer.type} />
                      <ProfileField
                        label="Account status"
                        value={statusLabel(snapshot.customer.status)}
                      />
                      <ProfileField
                        label="Email"
                        value={snapshot.customer.email || "Not recorded"}
                      />
                      <ProfileField
                        label="Mobile"
                        value={snapshot.customer.mobile || "Not recorded"}
                      />
                      <ProfileField label="Service address" value={fullAddress || "Not recorded"} />
                    </dl>
                    <p className="mt-6 border-t border-[#334155] pt-4 text-sm text-slate-400">
                      Contact changes require verification and are not available for direct editing
                      here. Please submit a support request if your details need updating.
                    </p>
                  </Panel>
                </section>
              )
            ) : (
              <div className="mt-7">
                <SubscriberSelfCareWorkspace
                  snapshot={snapshot}
                  section={section}
                  initialPaymentIntentId={search.paymentIntentId}
                  onRefresh={refreshPortalData}
                  onSessionExpired={expireCustomerSession}
                  onSectionChange={setSection}
                />
              </div>
            )}

            <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-[#334155] pt-4 text-xs text-slate-500">
              <span>
                Connection status combines stored service, entitlement, and RADIUS accounting
                records.
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void refreshPortalData()}
                disabled={loading}
              >
                <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
              </Button>
            </footer>
          </div>
        </main>
      </div>
    </PortalShell>
  );
}

function PortalShell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-[#0F172A]">{children}</div>;
}

function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`min-w-0 rounded-lg border border-[#334155] bg-[#1E293B] p-4 text-slate-100 sm:p-5 ${className}`}
    >
      {children}
    </div>
  );
}

function ProfileField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 break-words text-sm text-slate-200">{value}</dd>
    </div>
  );
}
