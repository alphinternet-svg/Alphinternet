import { createFileRoute } from "@tanstack/react-router";
import { SiteLayout, PageHeader, Section } from "@/components/site/Layout";
import { SolutionCard } from "@/components/site/Cards";
import { solutionSegments } from "@/data/solutions";

export const Route = createFileRoute("/solutions/")({
  component: Page,
});

function Page() {
  return (
    <SiteLayout>
      <PageHeader
        eyebrow="Solutions"
        title="Solutions for every scale"
        description="Purpose-built connectivity for households, growing businesses and enterprise teams."
      />
      <Section>
        <div className="grid gap-5 md:grid-cols-3">
          {solutionSegments.map((solution, index) => (
            <SolutionCard
              key={solution.id}
              index={`0${index + 1}`}
              segment={solution.id}
              title={solution.title}
              description={solution.description}
              cta={solution.cta}
              icon={solution.icon}
              highlights={solution.highlights}
            />
          ))}
        </div>
      </Section>
    </SiteLayout>
  );
}
