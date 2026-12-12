import { createFileRoute } from "@tanstack/react-router";
import { SiteLayout, PageHeader, Section } from "@/components/site/Layout";
import { brand } from "@/data/brand";
export const Route = createFileRoute("/support")({
  head: () => ({
    meta: [
      { title: "Support — ALPHINTERNET" },
      {
        name: "description",
        content: "ALPHINTERNET support is available 24/7 by phone and email.",
      },
      { property: "og:title", content: "Support — ALPHINTERNET" },
      {
        property: "og:description",
        content: "ALPHINTERNET support is available 24/7 by phone and email.",
      },
    ],
  }),
  component: Page,
});

function Page() {
  return (
    <SiteLayout>
      <PageHeader
        eyebrow="Support"
        title="Need help with your connection?"
        description={`Call ${brand.contact.hotline} or email ${brand.contact.supportEmail}. Our engineers are available 24/7.`}
      />
    </SiteLayout>
  );
}
