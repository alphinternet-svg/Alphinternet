import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SiteLayout, PageHeader, Section, StateMessage } from "@/components/site/Layout";
import { CampaignCard } from "@/components/site/CampaignCard";
import { segmentLabels } from "@/data/brand";
import { q } from "@/services/api";
import { useSharedMockRefresh } from "@/hooks/useSharedMockRefresh";
import type { Segment } from "@/types";
import { cn } from "@/lib/utils";

const title = "Offers & Campaigns — ALPHINTERNET";
const desc = "Limited-time Internet offers and discounts for Home, SME and Corporate customers.";

export const Route = createFileRoute("/offers")({
  head: () => ({
    meta: [
      { title },
      { name: "description", content: desc },
      { property: "og:title", content: title },
      { property: "og:description", content: desc },
    ],
  }),
  component: OffersPage,
});

function OffersPage() {
  useSharedMockRefresh();
  const campaignsQuery = useQuery(q.campaigns());
  const packagesQuery = useQuery(q.packages());
  const [seg, setSeg] = useState<Segment | "all">("all");
  const campaigns = campaignsQuery.data ?? [];
  const packages = packagesQuery.data ?? [];
  const list = campaigns.filter((c) => seg === "all" || c.targetSegment === seg);
  return (
    <SiteLayout>
      <PageHeader
        eyebrow="Offers"
        title="Current offers"
        description="Limited-time discounts on new connections and upgrades."
      />
      <Section>
        {campaignsQuery.isPending || packagesQuery.isPending ? (
          <StateMessage title="Loading offers" description="Fetching current campaigns." />
        ) : campaignsQuery.isError || packagesQuery.isError ? (
          <StateMessage
            title="Offers are temporarily unavailable"
            description="We could not load current campaigns and packages. Please try again later."
            tone="error"
          />
        ) : (
          <>
            <div className="mb-8 flex flex-wrap gap-2">
              {(["all", "home", "sme", "corporate"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={seg === s}
                  onClick={() => setSeg(s)}
                  className={cn(
                    "rounded-full border px-4 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    seg === s
                      ? "border-primary bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {s === "all" ? "All offers" : segmentLabels[s]}
                </button>
              ))}
            </div>
            {list.length ? (
              <div className="grid gap-6 lg:grid-cols-2">
                {list.map((c) => (
                  <CampaignCard
                    key={c.id}
                    campaign={c}
                    pkg={packages.find((p) => p.id === c.packageId)}
                  />
                ))}
              </div>
            ) : (
              <StateMessage
                title="No active offers"
                description="Check back soon — new campaigns launch every month."
              />
            )}
          </>
        )}
      </Section>
    </SiteLayout>
  );
}
