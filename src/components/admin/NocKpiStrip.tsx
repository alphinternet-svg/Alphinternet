import { Activity, Network, Power, Unplug } from "lucide-react";

import { cn } from "@/lib/utils";
import { NocBadge, type NocTone } from "@/components/admin/NocUi";

export type KpiFilter = "outages" | "critical" | "warning" | "power" | null;

export type NocKpiCounts = {
  outages: number;
  critical: number;
  warning: number;
  power: number;
};

type KpiCard = {
  key: Exclude<KpiFilter, null>;
  label: string;
  threshold: string;
  tone: NocTone;
  icon: typeof Network;
  pulse?: boolean;
};

const cards: KpiCard[] = [
  {
    key: "outages",
    label: "Active Master Outages",
    threshold: "Open NOC incident groups",
    tone: "sky",
    icon: Network,
  },
  {
    key: "critical",
    label: "Critical Fiber Cuts",
    threshold: "LOS ≤ -32 dBm",
    tone: "rose",
    icon: Unplug,
    pulse: true,
  },
  {
    key: "warning",
    label: "High Attenuation Warnings",
    threshold: "-27.0 to -31.9 dBm",
    tone: "amber",
    icon: Activity,
  },
  {
    key: "power",
    label: "Dying Gasp / Power Off",
    threshold: "Customer power indication",
    tone: "violet",
    icon: Power,
  },
];

const accentClasses: Record<NocTone, string> = {
  sky: "text-[#38BDF8]",
  emerald: "text-[#34D399]",
  amber: "text-[#FBBF24]",
  rose: "text-[#F87171]",
  violet: "text-[#A78BFA]",
  slate: "text-slate-400",
};

export function NocKpiStrip({
  counts,
  selected,
  onSelect,
}: {
  counts: NocKpiCounts;
  selected: KpiFilter;
  onSelect: (filter: KpiFilter) => void;
}) {
  return (
    <section aria-label="NOC threshold summary" className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => {
          const active = selected === card.key;
          const Icon = card.icon;
          return (
            <button
              key={card.key}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(active ? null : card.key)}
              className={cn(
                "group min-w-0 rounded-xl border border-[#334155] bg-[#1E293B] p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40",
                active
                  ? "border-[#0EA5E9] bg-[#0EA5E9]/10 ring-1 ring-[#0EA5E9]/30"
                  : "hover:border-[#475569] hover:bg-[#233044]",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[0.68rem] font-medium uppercase tracking-[0.08em] text-slate-400">
                    {card.label}
                  </p>
                  <p className="mt-1 font-mono text-[0.62rem] text-slate-500">{card.threshold}</p>
                </div>
                <span
                  className={cn(
                    "grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[#334155] bg-[#0F172A]",
                    accentClasses[card.tone],
                  )}
                >
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-3 flex items-end justify-between gap-2">
                <strong className="font-mono text-3xl font-semibold tabular-nums text-slate-50">
                  {counts[card.key]}
                </strong>
                {active ? (
                  <NocBadge tone="sky">Filtering</NocBadge>
                ) : card.pulse && counts[card.key] > 0 ? (
                  <NocBadge tone={card.tone} pulse>
                    Live
                  </NocBadge>
                ) : (
                  <span className="font-mono text-[0.6rem] uppercase tracking-[0.1em] text-slate-600 transition group-hover:text-slate-400">
                    Click to filter
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 font-mono text-[0.6rem] text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
          Healthy &gt; -27 dBm
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#F59E0B]" />
          Warning -27 to -31.9 dBm
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" />
          Critical ≤ -32 dBm
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#8B5CF6]" />
          Dying gasp = power investigation
        </span>
      </div>
    </section>
  );
}
