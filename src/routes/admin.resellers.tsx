import { createFileRoute } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";

import { ResellerOperationsWorkspace } from "@/components/admin/ResellerOperationsWorkspace";
import { useEmployeeSession } from "@/contexts/employee-session";

export const Route = createFileRoute("/admin/resellers")({
  head: () => ({
    meta: [
      { title: "Reseller & Channel Operations — ALPHINTERNET" },
      {
        name: "description",
        content:
          "Multi-tier reseller hierarchy, sub-client package activation, and transactional wallet ledger control.",
      },
    ],
  }),
  component: ResellerAdmin,
});

function ResellerAdmin() {
  const employee = useEmployeeSession();
  const permissions = new Set(employee.permissions);
  const canRead = permissions.has("reseller.read");

  if (!canRead) {
    return (
      <div className="m-4 flex min-h-64 items-center justify-center rounded-xl border border-[#EF4444]/35 bg-[#1E293B] p-6 text-center">
        <div className="max-w-md">
          <ShieldAlert className="mx-auto h-7 w-7 text-[#F87171]" />
          <h1 className="mt-3 text-base font-semibold text-slate-100">
            Reseller read access required
          </h1>
          <p className="mt-2 text-xs leading-5 text-slate-400">
            Your employee role does not include <span className="font-mono">reseller.read</span>.
            Contact an administrator if you need access to channel hierarchy and sub-client
            portfolios.
          </p>
        </div>
      </div>
    );
  }

  return (
    <ResellerOperationsWorkspace
      canManage={permissions.has("reseller.manage")}
      canReadWallet={permissions.has("reseller.wallet.read")}
      canManageWallet={permissions.has("reseller.wallet.manage")}
    />
  );
}
