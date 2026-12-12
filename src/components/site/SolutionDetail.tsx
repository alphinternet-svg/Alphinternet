import { Link } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PackageGrid } from "@/components/site/PackageCard";
import { PageHeader, Section, SiteLayout } from "@/components/site/Layout";
import { segmentLabels } from "@/data/brand";
import { solutionSegments } from "@/data/solutions";
import { q } from "@/services/api";
import { useSharedMockRefresh } from "@/hooks/useSharedMockRefresh";
import type { Segment } from "@/types";

export function SolutionDetail({ segment }: { segment: Segment }) {
  useSharedMockRefresh();
  const { data: packages } = useSuspenseQuery(q.packages());
  const { data: campaigns } = useSuspenseQuery(q.campaigns());
  const solution = solutionSegments.find((item) => item.id === segment);

  if (!solution) {
    throw new Error(`No solution content is configured for ${segment}.`);
  }

  return (
    <SiteLayout>
      <PageHeader
        eyebrow={segmentLabels[segment]}
        title={solution.title}
        description={solution.long}
      >
        <Button asChild size="lg">
          <Link to="/new-connection" search={{ type: segment }}>
            Get Connected <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
      </PageHeader>
      <Section
        eyebrow={`${segmentLabels[segment]} packages`}
        title="Find the right plan"
        description="Compare speeds, features and installation fees. Package details and pricing are managed from our shared package data."
      >
        <PackageGrid
          packages={packages.filter((item) => item.category === segment)}
          campaigns={campaigns}
        />
      </Section>
    </SiteLayout>
  );
}
