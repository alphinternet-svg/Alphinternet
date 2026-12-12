import { createFileRoute } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";

import { useEmployeeSession } from "@/contexts/employee-session";
import { IpamPrefixWorkspace } from "@/components/admin/IpamPrefixWorkspace";

export const Route = createFileRoute("/admin/ipam")({
  head: () => ({
    meta: [
      { title: "IPAM Prefix Delegation — ALPHINTERNET" },
      {
        name: "description",
        content:
          "Hierarchical IPv4 and IPv6 CIDR delegation, PoP utilization, subscriber prefixes, and RADIUS bindings.",
      },
    ],
  }),
  component: IpamAdmin,
});

function IpamAdmin() {
  const employee = useEmployeeSession();
  const permissions = new Set(employee.permissions);
  const canRead = permissions.has("ipam.read");

  if (!canRead) {
    return (
      <div className="m-4 flex min-h-64 items-center justify-center rounded-xl border border-[#EF4444]/35 bg-[#1E293B] p-6 text-center">
        <div className="max-w-md">
          <ShieldAlert className="mx-auto h-7 w-7 text-[#F87171]" />
          <h1 className="mt-3 text-base font-semibold text-slate-100">IPAM read access required</h1>
          <p className="mt-2 text-xs leading-5 text-slate-400">
            Your employee role does not include <span className="font-mono">ipam.read</span>.
            Contact an administrator if you need access to prefix allocations and utilization.
          </p>
        </div>
      </div>
    );
  }

  return (
    <IpamPrefixWorkspace
      canRead={canRead}
      canManage={permissions.has("ipam.manage")}
      canAllocate={permissions.has("ipam.allocate")}
      canReadCustomers={permissions.has("customers.read")}
      canReadRadius={permissions.has("radius.read")}
      canReadFieldJobs={permissions.has("field_jobs.read")}
      canReadFtth={permissions.has("ftth.read")}
    />
  );
}
