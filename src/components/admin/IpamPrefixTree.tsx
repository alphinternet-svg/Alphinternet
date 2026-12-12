import { useMemo } from "react";
import { ChevronRight, Clock3, GitBranch, Plus, UserRoundCheck } from "lucide-react";

import type { IpamPrefixRecord, IpamPrefixStatus } from "@/services/backend-api";
import { cn } from "@/lib/utils";
import { NocBadge, NocButton, nocMonoClass } from "@/components/admin/NocUi";
import {
  bigIntRatio,
  canCarveChild,
  delegationLengths,
  formatCapacity,
  formatPercentage,
  isQuarantineExpired,
  recordCapacity,
  roleLabels,
  statusTones,
} from "@/components/admin/ipam-utils";

type IpamPrefixTreeProps = {
  prefixes: IpamPrefixRecord[];
  visibleIds: Set<string>;
  selectedId: string | null;
  expandedIds: Set<string>;
  popNames: Map<string, string>;
  customerNames: Map<string, string>;
  canManage: boolean;
  canAllocate: boolean;
  onToggle: (prefixId: string) => void;
  onSelect: (prefix: IpamPrefixRecord) => void;
  onCarve: (prefix: IpamPrefixRecord) => void;
  onDelegate: (prefix: IpamPrefixRecord) => void;
};

type TreeNodeProps = Omit<IpamPrefixTreeProps, "prefixes" | "visibleIds"> & {
  prefix: IpamPrefixRecord;
  children: IpamPrefixRecord[];
  childrenByParent: Map<string, IpamPrefixRecord[]>;
  utilizationByPrefix: Map<string, Array<{ status: IpamPrefixStatus; capacity: bigint }>>;
  directChildCounts: Map<string, number>;
  depth: number;
};

const segmentColors: Record<IpamPrefixStatus, string> = {
  AVAILABLE: "bg-[#10B981]",
  ALLOCATED: "bg-[#0EA5E9]",
  RESERVED: "bg-[#F59E0B]",
  QUARANTINED: "bg-[#EF4444]",
};

function shortId(value: string): string {
  return value.length > 13 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function UtilizationBar({
  prefix,
  segments,
}: {
  prefix: IpamPrefixRecord;
  segments: Array<{ status: IpamPrefixStatus; capacity: bigint }>;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.capacity, 0n);

  return (
    <div
      className="flex h-1.5 w-full min-w-24 overflow-hidden rounded-full bg-[#0F172A]"
      role="img"
      aria-label={`${prefix.cidr}: ${segments
        .map(
          (segment) =>
            `${segment.status} ${formatCapacity(segment.capacity, prefix.family)} (${formatPercentage(bigIntRatio(segment.capacity, total) * 100)})`,
        )
        .join(", ")}`}
      title={segments
        .map((segment) => `${segment.status}: ${formatCapacity(segment.capacity, prefix.family)}`)
        .join(" · ")}
    >
      {segments.map((segment, index) => (
        <span
          key={`${segment.status}-${index}`}
          className={cn("h-full", segmentColors[segment.status])}
          style={{
            width: `${bigIntRatio(segment.capacity, total) * 100}%`,
            minWidth: segment.capacity > 0n ? 2 : 0,
          }}
        />
      ))}
    </div>
  );
}

function TreeNode({
  prefix,
  children,
  childrenByParent,
  utilizationByPrefix,
  directChildCounts,
  depth,
  selectedId,
  expandedIds,
  popNames,
  customerNames,
  canManage,
  canAllocate,
  onToggle,
  onSelect,
  onCarve,
  onDelegate,
}: TreeNodeProps) {
  const expanded = expandedIds.has(prefix.id);
  const selected = selectedId === prefix.id;
  const expired = isQuarantineExpired(prefix);
  const popName = prefix.pop_id ? (popNames.get(prefix.pop_id) ?? shortId(prefix.pop_id)) : null;
  const customerName = prefix.customer_id
    ? (customerNames.get(prefix.customer_id) ?? shortId(prefix.customer_id))
    : null;
  const serviceLabel = prefix.customer_service_id
    ? `PPPoE / service ${shortId(prefix.customer_service_id)}`
    : null;
  const canCarve = canManage && canCarveChild(prefix);
  const canDelegate =
    canAllocate && prefix.status !== "QUARANTINED" && delegationLengths(prefix).length > 0;

  return (
    <li>
      <div
        className={cn(
          "group flex min-w-[680px] items-center gap-2 border-b border-[#334155]/70 px-3 py-2.5 transition last:border-b-0",
          selected ? "bg-[#0EA5E9]/10" : "hover:bg-[#0F172A]/60",
        )}
        style={{ boxShadow: selected ? "inset 2px 0 0 #0EA5E9" : undefined }}
      >
        <button
          type="button"
          className="grid h-6 w-6 shrink-0 place-items-center rounded text-slate-500 hover:bg-[#334155] hover:text-slate-100 disabled:cursor-default"
          style={{ marginLeft: depth * 16 }}
          aria-label={
            children.length > 0 ? `${expanded ? "Collapse" : "Expand"} ${prefix.cidr}` : undefined
          }
          aria-expanded={children.length > 0 ? expanded : undefined}
          disabled={children.length === 0}
          onClick={() => onToggle(prefix.id)}
        >
          {children.length > 0 ? (
            <ChevronRight
              className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-90")}
            />
          ) : (
            <span className="h-1 w-1 rounded-full bg-[#475569]" />
          )}
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0EA5E9]/40"
          onClick={() => onSelect(prefix)}
          aria-pressed={selected}
        >
          <span className="w-[172px] shrink-0">
            <span
              className={cn("block truncate text-xs font-medium text-slate-100", nocMonoClass)}
              title={prefix.cidr}
            >
              {prefix.cidr}
            </span>
            <span
              className="mt-0.5 block truncate font-mono text-[0.58rem] text-slate-500"
              title={prefix.business_id}
            >
              {prefix.business_id}
            </span>
          </span>
          <NocBadge tone={prefix.family === "IPV4" ? "sky" : "violet"}>{prefix.family}</NocBadge>
          <span
            className="hidden w-28 shrink-0 truncate text-[0.65rem] text-slate-400 lg:block"
            title={roleLabels[prefix.role]}
          >
            {roleLabels[prefix.role]}
          </span>
          <span className="min-w-0 flex-1 truncate text-[0.65rem] text-slate-400">
            {customerName ?? serviceLabel ?? popName ?? "Unassigned scope"}
            {customerName && serviceLabel ? (
              <span className="text-slate-600"> · {serviceLabel}</span>
            ) : null}
          </span>
          <span className="w-32 shrink-0">
            <UtilizationBar prefix={prefix} segments={utilizationByPrefix.get(prefix.id) ?? []} />
            <span className="mt-1 block text-right font-mono text-[0.56rem] text-slate-600">
              {directChildCounts.get(prefix.id)
                ? `${directChildCounts.get(prefix.id)} direct ${directChildCounts.get(prefix.id) === 1 ? "child" : "children"}`
                : "Leaf allocation"}
            </span>
          </span>
          <span className="w-[104px] shrink-0 text-right">
            <NocBadge tone={statusTones[prefix.status]}>
              {prefix.status === "QUARANTINED" && <Clock3 className="h-2.5 w-2.5" />}
              {expired ? "Reclaimable" : prefix.status}
            </NocBadge>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1 opacity-70 transition group-hover:opacity-100 group-focus-within:opacity-100">
          {canCarve && (
            <NocButton
              size="sm"
              variant="ghost"
              onClick={() => onCarve(prefix)}
              title="Carve child block"
            >
              <Plus className="h-3 w-3" />
              <span className="hidden 2xl:inline">Carve</span>
            </NocButton>
          )}
          {canDelegate && (
            <NocButton
              size="sm"
              variant="ghost"
              onClick={() => onDelegate(prefix)}
              title="Delegate subscriber prefix"
            >
              <UserRoundCheck className="h-3 w-3" />
              <span className="hidden 2xl:inline">Delegate</span>
            </NocButton>
          )}
        </div>
      </div>
      {expanded && children.length > 0 && (
        <ul>
          {children.map((child) => (
            <TreeNode
              key={child.id}
              prefix={child}
              children={childrenByParent.get(child.id) ?? []}
              childrenByParent={childrenByParent}
              utilizationByPrefix={utilizationByPrefix}
              directChildCounts={directChildCounts}
              depth={depth + 1}
              selectedId={selectedId}
              expandedIds={expandedIds}
              popNames={popNames}
              customerNames={customerNames}
              canManage={canManage}
              canAllocate={canAllocate}
              onToggle={onToggle}
              onSelect={onSelect}
              onCarve={onCarve}
              onDelegate={onDelegate}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function IpamPrefixTree(props: IpamPrefixTreeProps) {
  const { prefixes, visibleIds } = props;
  const tree = useMemo(() => {
    const visible = prefixes.filter((prefix) => visibleIds.has(prefix.id));
    const visibleSet = new Set(visible.map((prefix) => prefix.id));
    const children = new Map<string, IpamPrefixRecord[]>();
    const allChildren = new Map<string, IpamPrefixRecord[]>();
    const roots: IpamPrefixRecord[] = [];
    for (const prefix of prefixes) {
      if (!prefix.parent_prefix_id) continue;
      const siblings = allChildren.get(prefix.parent_prefix_id) ?? [];
      siblings.push(prefix);
      allChildren.set(prefix.parent_prefix_id, siblings);
    }
    for (const prefix of visible) {
      if (prefix.parent_prefix_id && visibleSet.has(prefix.parent_prefix_id)) {
        const siblings = children.get(prefix.parent_prefix_id) ?? [];
        siblings.push(prefix);
        children.set(prefix.parent_prefix_id, siblings);
      } else {
        roots.push(prefix);
      }
    }
    const sort = (left: IpamPrefixRecord, right: IpamPrefixRecord) =>
      left.network_start_hex.trim().localeCompare(right.network_start_hex.trim()) ||
      left.prefix_length - right.prefix_length ||
      left.cidr.localeCompare(right.cidr);
    roots.sort(sort);
    for (const siblings of children.values()) siblings.sort(sort);
    for (const siblings of allChildren.values()) siblings.sort(sort);

    const directChildCounts = new Map<string, number>();
    for (const [parentId, siblings] of allChildren)
      directChildCounts.set(parentId, siblings.length);
    const utilizationByPrefix = new Map<
      string,
      Array<{ status: IpamPrefixStatus; capacity: bigint }>
    >();
    const calculateUtilization = (prefix: IpamPrefixRecord) => {
      const existing = utilizationByPrefix.get(prefix.id);
      if (existing) return existing;
      const descendants = allChildren.get(prefix.id) ?? [];
      const grouped = new Map<IpamPrefixStatus, bigint>();
      if (descendants.length === 0) {
        const status = isQuarantineExpired(prefix) ? "AVAILABLE" : prefix.status;
        grouped.set(status, recordCapacity(prefix));
      } else {
        for (const child of descendants) {
          for (const segment of calculateUtilization(child)) {
            grouped.set(segment.status, (grouped.get(segment.status) ?? 0n) + segment.capacity);
          }
        }
        const total = recordCapacity(prefix);
        const used = [...grouped.values()].reduce((sum, value) => sum + value, 0n);
        if (used < total) grouped.set("AVAILABLE", (grouped.get("AVAILABLE") ?? 0n) + total - used);
      }
      const segments = [...grouped.entries()].map(([status, capacity]) => ({ status, capacity }));
      utilizationByPrefix.set(prefix.id, segments);
      return segments;
    };
    for (const prefix of prefixes) calculateUtilization(prefix);
    return { roots, children, utilizationByPrefix, directChildCounts };
  }, [prefixes, visibleIds]);

  if (tree.roots.length === 0) {
    return (
      <div className="flex flex-col items-center px-5 py-12 text-center">
        <GitBranch className="h-6 w-6 text-slate-600" />
        <p className="mt-3 text-sm font-medium text-slate-300">
          No prefix blocks match these filters
        </p>
        <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
          Clear a filter or create a root RIR block to begin the delegation hierarchy.
        </p>
      </div>
    );
  }

  function renderNode(prefix: IpamPrefixRecord, depth: number) {
    const children = tree.children.get(prefix.id) ?? [];
    return (
      <TreeNode
        key={prefix.id}
        prefix={prefix}
        children={children}
        childrenByParent={tree.children}
        utilizationByPrefix={tree.utilizationByPrefix}
        directChildCounts={tree.directChildCounts}
        depth={depth}
        selectedId={props.selectedId}
        expandedIds={props.expandedIds}
        popNames={props.popNames}
        customerNames={props.customerNames}
        canManage={props.canManage}
        canAllocate={props.canAllocate}
        onToggle={props.onToggle}
        onSelect={props.onSelect}
        onCarve={props.onCarve}
        onDelegate={props.onDelegate}
      />
    );
  }

  return (
    <div className="max-h-[720px] overflow-auto">
      <ul aria-label="IP prefix delegation tree">
        {tree.roots.map((prefix) => renderNode(prefix, 0))}
      </ul>
    </div>
  );
}
