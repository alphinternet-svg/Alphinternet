import { createFileRoute } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { Logo } from "@/components/site/Logo";
import { EmployeeAuthError, employeeAuthApi } from "@/services/employee-auth-api";

export const Route = createFileRoute("/employee-login")({
  head: () => ({
    meta: [
      { title: "Employee Sign In — ALPHINTERNET" },
      { name: "description", content: "Sign in to the ALPHINTERNET employee workspace." },
    ],
  }),
  component: EmployeeLoginPage,
});

function EmployeeLoginPage() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await employeeAuthApi.login(identifier, password);
      const requestedPath = new URLSearchParams(window.location.search).get("returnTo");
      const returnPath =
        requestedPath?.startsWith("/admin") && !requestedPath.startsWith("//")
          ? requestedPath
          : "/admin/dashboard";
      window.location.replace(returnPath);
    } catch (cause) {
      setError(
        cause instanceof EmployeeAuthError
          ? cause.message
          : cause instanceof Error
            ? cause.message
            : "Unable to sign in. Please try again.",
      );
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <section className="w-full max-w-md rounded-xl border bg-card p-7 shadow-lg">
        <Logo className="mx-auto mb-8 [&_img]:h-10 [&_img]:w-10" />
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Employee sign in</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Use your employee ID or registered email address.
          </p>
        </div>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <label className="block space-y-1.5 text-sm font-medium">
            Employee ID or email
            <input
              autoComplete="username"
              required
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              className="h-11 w-full rounded-md border border-input bg-background px-3 font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label className="block space-y-1.5 text-sm font-medium">
            Password
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-11 w-full rounded-md border border-input bg-background px-3 font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="h-11 w-full rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="mt-5 text-center text-xs text-muted-foreground">
          Customer portal sign in is separate.
        </p>
      </section>
    </main>
  );
}
