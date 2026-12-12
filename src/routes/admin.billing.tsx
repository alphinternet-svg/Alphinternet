import { createFileRoute } from "@tanstack/react-router";

import { BillingTaxComplianceWorkspace } from "@/components/admin/BillingTaxComplianceWorkspace";

export const Route = createFileRoute("/admin/billing")({
  head: () => ({
    meta: [
      { title: "Billing & Tax Compliance — ALPHINTERNET" },
      {
        name: "description",
        content:
          "Mushak-6.3 tax invoice ledger, immutable credit notes, and fiscal sequence audit.",
      },
    ],
  }),
  component: BillingTaxComplianceWorkspace,
});
