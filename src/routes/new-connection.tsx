import { createFileRoute } from "@tanstack/react-router";
import { SiteLayout, PageHeader, Section } from "@/components/site/Layout";
import { ConnectionForm } from "@/components/site/ConnectionForm";
import type { Segment } from "@/types";

type Search = { package?: string; type?: Segment; area?: string };

export const Route = createFileRoute("/new-connection")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search["package"] === "string" ? { package: search["package"] } : {}),
    ...(search["type"] === "home" || search["type"] === "sme" || search["type"] === "corporate"
      ? { type: search["type"] }
      : {}),
    ...(typeof search["area"] === "string" ? { area: search["area"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Get Connected — ALPHINTERNET" },
      { name: "description", content: "Request a new ALPHINTERNET connection." },
      { property: "og:title", content: "Get Connected — ALPHINTERNET" },
      { property: "og:description", content: "Request a new ALPHINTERNET connection." },
    ],
  }),
  component: Page,
});

function Page() {
  const search = Route.useSearch();

  return (
    <SiteLayout>
      <PageHeader
        eyebrow="New connection"
        title="Get Connected"
        description="Tell us where you are and we'll be in touch shortly."
      />
      <Section>
        <ConnectionForm
          initial={{
            ...(search["package"] ? { packageId: search["package"] } : {}),
            ...(search["type"] ? { customerType: search["type"] } : {}),
            ...(search["area"] ? { area: search["area"] } : {}),
          }}
        />
      </Section>
    </SiteLayout>
  );
}
