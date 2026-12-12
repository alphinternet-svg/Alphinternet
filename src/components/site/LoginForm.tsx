import { Link, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { backendApi } from "@/services/backend-api";

export function LoginForm() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [forgot, setForgot] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await backendApi.customerAuth.login(email, pw);
      setPw("");
      await navigate({ to: "/customer-portal" });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Sign in failed. Please check your details and try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <Label htmlFor="identifier" className="mb-1.5 block">
          Email
        </Label>
        <Input
          id="identifier"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          className="h-11"
          maxLength={254}
          placeholder="name@example.com"
          required
        />
      </div>
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          <button
            type="button"
            onClick={() => setForgot(true)}
            className="text-xs text-primary hover:underline"
          >
            Forgot Password
          </button>
        </div>
        <Input
          id="password"
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          autoComplete="current-password"
          className="h-11"
          maxLength={128}
          required
        />
      </div>
      {forgot && (
        <p className="rounded-md border bg-secondary p-3 text-xs text-muted-foreground">
          Password reset will be available soon. Call our hotline to reset your password today.
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" className="w-full font-semibold" disabled={loading}>
        {loading && <Loader2 className="h-4 w-4 animate-spin" />}Login
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        New customer?{" "}
        <Link to="/new-connection" className="font-medium text-primary hover:underline">
          Request a connection
        </Link>
      </p>
      <p className="text-center text-xs text-muted-foreground">
        Sign in is available only for customer accounts created from a verified staff invitation.
      </p>
    </form>
  );
}
