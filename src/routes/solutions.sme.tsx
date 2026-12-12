import { createFileRoute } from "@tanstack/react-router";
import { SolutionDetail } from "@/components/site/SolutionDetail";
import { q } from "@/services/api";

export const Route = createFileRoute("/solutions/sme")({
  head: () => ({ meta: [{ title: "SME Internet — ALPHINTERNET" }] }),
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(q.packages()),
      queryClient.ensureQueryData(q.campaigns()),
    ]),
  component: () => <SolutionDetail segment="sme" />,
});
