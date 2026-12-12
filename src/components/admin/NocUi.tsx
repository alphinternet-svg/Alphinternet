import type { ButtonHTMLAttributes, ReactNode } from "react";
import { AlertCircle, Inbox, LoaderCircle } from "lucide-react";

import { cn } from "@/lib/utils";

export const nocPanelClass =
  "rounded-xl border border-[#334155] bg-[#1E293B] shadow-[0_18px_50px_-30px_rgba(0,0,0,0.85)]";
export const nocControlClass =
  "h-9 rounded-md border border-[#334155] bg-[#0F172A] px-3 text-xs text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-[#0EA5E9] focus:ring-2 focus:ring-[#0EA5E9]/20 disabled:cursor-not-allowed disabled:opacity-50";
export const nocMonoClass = "font-mono tabular-nums";

type NocPanelProps = {
  id?: string;
  title: string;
  eyebrow?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
};

export function NocPanel({
  id,
  title,
  eyebrow,
  icon,
  actions,
  children,
  className,
  bodyClassName,
}: NocPanelProps) {
  return (
    <section id={id} className={cn(nocPanelClass, "min-w-0", className)}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#334155] px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          {icon && (
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[#334155] bg-[#0F172A] text-[#0EA5E9]">
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {eyebrow && (
              <p className="font-mono text-[0.6rem] uppercase tracking-[0.18em] text-slate-500">
                {eyebrow}
              </p>
            )}
            <h2 className="truncate text-sm font-semibold text-slate-100">{title}</h2>
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
    </section>
  );
}

export type NocTone = "sky" | "emerald" | "amber" | "rose" | "violet" | "slate";

const toneClasses: Record<NocTone, string> = {
  sky: "border-[#0EA5E9]/35 bg-[#0EA5E9]/10 text-[#38BDF8]",
  emerald: "border-[#10B981]/35 bg-[#10B981]/10 text-[#34D399]",
  amber: "border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FBBF24]",
  rose: "border-[#EF4444]/35 bg-[#EF4444]/10 text-[#F87171]",
  violet: "border-[#8B5CF6]/35 bg-[#8B5CF6]/10 text-[#A78BFA]",
  slate: "border-[#334155] bg-[#0F172A] text-slate-400",
};

export function NocBadge({
  tone = "slate",
  pulse = false,
  className,
  children,
}: {
  tone?: NocTone;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[0.6rem] font-medium uppercase tracking-[0.08em]",
        toneClasses[tone],
        className,
      )}
    >
      {pulse && (
        <span
          aria-hidden="true"
          className="animate-pulse-dot h-1.5 w-1.5 rounded-full bg-current"
        />
      )}
      {children}
    </span>
  );
}

type NocButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
};

const buttonVariants = {
  primary: "border-[#0EA5E9] bg-[#0EA5E9] text-[#082F49] hover:bg-[#38BDF8]",
  secondary: "border-[#334155] bg-[#0F172A] text-slate-300 hover:border-[#475569] hover:text-white",
  ghost: "border-transparent bg-transparent text-slate-400 hover:bg-[#0F172A] hover:text-slate-100",
  danger: "border-[#EF4444]/50 bg-[#EF4444]/10 text-[#F87171] hover:bg-[#EF4444]/20",
};

export function NocButton({
  variant = "secondary",
  size = "md",
  className,
  children,
  ...props
}: NocButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40 disabled:cursor-not-allowed disabled:opacity-45",
        size === "sm" ? "h-7 px-2.5 text-[0.68rem]" : "h-9 px-3 text-xs",
        buttonVariants[variant],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function NocLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 px-4 py-10 text-xs text-slate-400"
    >
      <LoaderCircle className="h-4 w-4 animate-spin text-[#0EA5E9]" />
      {label}
    </div>
  );
}

export function NocError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="m-4 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/5 p-3 text-xs text-[#FCA5A5]"
    >
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="flex-1">{message}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 font-medium underline decoration-[#EF4444]/40 underline-offset-2 hover:text-white"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export function NocEmpty({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
      <span className="grid h-10 w-10 place-items-center rounded-full border border-[#334155] bg-[#0F172A] text-slate-500">
        <Inbox className="h-4 w-4" />
      </span>
      <p className="mt-3 text-sm font-medium text-slate-300">{title}</p>
      <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">{description}</p>
    </div>
  );
}
