"use client";

// SHIELD: operator console — the cross-customer queue: every customer's open
// alerts, incidents, findings and pending actions in working order, with the
// SLA clock, tier and assignee, and faceted counts that filter the list.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { OpsLoadState, SeverityPill, opsFetch, type Loaded } from "@/components/ops/ops-shared";

type Due = { kind: "none" } | { kind: "due"; minutes: number } | { kind: "overdue"; minutes: number } | { kind: "responded"; minutes: number; met: boolean | null };
export type QueueItem = {
	id: string;
	customerId: string;
	customerName: string;
	tier: string | null;
	kind: string;
	ref: string;
	severity: string;
	detail: string | null;
	title: string;
	openedAt: string;
	dueAt: string | null;
	due: Due;
	assigneeUserId: string | null;
	assigneeName: string | null;
};
type QueueData = { items: QueueItem[]; facets: { severity: Record<string, number>; kind: Record<string, number>; customer: Record<string, number> }; viewer: { name: string; admin: boolean } };
type Filter = { severity: string | null; kind: string | null; customerId: string | null; assignee: "me" | "none" | null };

const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const KINDS = ["alert", "incident", "finding", "action"];

function query(filter: Filter): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
	const text = params.toString();
	return text ? `?${text}` : "";
}

function DueText({ due }: { due: Due }) {
	const m = getMessage();
	if (due.kind === "overdue") return <span className="font-medium text-red-700 dark:text-red-300">{m.OPS_DUE_OVERDUE(m.MANAGED_DURATION(due.minutes))}</span>;
	if (due.kind === "due") return <span className={due.minutes <= 60 ? "text-amber-700 dark:text-amber-400" : ""}>{m.OPS_DUE_IN(m.MANAGED_DURATION(due.minutes))}</span>;
	return <span className="text-stone-400">{m.OPS_DUE_NONE}</span>;
}

function Facet({ title, options, counts, value, onPick, label }: { title: string; options: string[]; counts: Record<string, number>; value: string | null; onPick: (v: string | null) => void; label: (v: string) => string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</p>
			<button type="button" onClick={() => onPick(null)} className={`flex justify-between rounded px-2 py-1 text-left text-xs ${value === null ? "bg-stone-200 dark:bg-stone-800" : "hover:bg-stone-100 dark:hover:bg-stone-900"}`}>
				{m.OPS_FILTER_ALL}
			</button>
			{options.map((option) => (
				<button key={option} type="button" onClick={() => onPick(option)} className={`flex justify-between gap-2 rounded px-2 py-1 text-left text-xs ${value === option ? "bg-stone-200 dark:bg-stone-800" : "hover:bg-stone-100 dark:hover:bg-stone-900"}`}>
					<span className="truncate">{label(option)}</span>
					<span className="tabular-nums text-stone-500 dark:text-stone-400">{counts[option] ?? 0}</span>
				</button>
			))}
		</div>
	);
}

export default function OpsQueue({ customerNames, initialCustomerId = null }: { customerNames: Record<string, string>; initialCustomerId?: string | null }) {
	const m = getMessage();
	const [filter, setFilter] = useState<Filter>({ severity: null, kind: null, customerId: initialCustomerId, assignee: null });
	const [loaded, setLoaded] = useState<Loaded<QueueData>>({ state: "loading" });
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoaded({ state: "loading" });
		const result = await opsFetch<QueueData>(`/api/ops/queue${query(filter)}`);
		setLoaded(result.ok ? { state: "ready", data: result.data } : { state: "failed", message: result.message, mfa: result.mfa });
	}, [filter]);

	useEffect(() => {
		void load();
	}, [load]);

	const assign = async (item: QueueItem, take: boolean) => {
		setBusy(item.id);
		const result = await opsFetch(`/api/ops/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ assign: take ? "me" : null }) });
		setBusy(null);
		if (!result.ok) {
			toast.error(result.message, { id: "ops-assign" });
			return;
		}
		await load();
	};

	const data = loaded.state === "ready" ? loaded.data : null;
	const set = (patch: Partial<Filter>) => setFilter((f) => ({ ...f, ...patch }));
	const customerIds = data ? Object.keys(data.facets.customer) : [];

	return (
		<div className="flex flex-col gap-4 p-4 md:flex-row" data-testid="ops-queue">
			<aside className="flex w-full shrink-0 flex-col gap-4 md:w-56">
				<Facet title={m.OPS_FACET_SEVERITY} options={SEVERITIES} counts={data?.facets.severity ?? {}} value={filter.severity} onPick={(v) => set({ severity: v })} label={(v) => m.OPS_SEVERITY[v] ?? v} />
				<Facet title={m.OPS_FACET_KIND} options={KINDS} counts={data?.facets.kind ?? {}} value={filter.kind} onPick={(v) => set({ kind: v })} label={(v) => m.OPS_KIND[v] ?? v} />
				<Facet title={m.OPS_FACET_CUSTOMER} options={customerIds} counts={data?.facets.customer ?? {}} value={filter.customerId} onPick={(v) => set({ customerId: v })} label={(v) => customerNames[v] ?? v} />
				<Facet title={m.OPS_FACET_ASSIGNEE} options={["me", "none"]} counts={{}} value={filter.assignee} onPick={(v) => set({ assignee: v as Filter["assignee"] })} label={(v) => (v === "me" ? m.OPS_ASSIGNEE_ME : m.OPS_ASSIGNEE_NONE)} />
			</aside>
			<section className="min-w-0 flex-1">
				<OpsLoadState loaded={loaded} onRetry={() => void load()} />
				{data ? (
					data.items.length ? (
						<div className="overflow-x-auto rounded-md border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
							<table className="w-full text-left text-xs">
								<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
									<tr>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_SEVERITY}</th>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_CUSTOMER}</th>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_ITEM}</th>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_OPENED}</th>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_DUE}</th>
										<th className="px-3 py-2 font-medium">{m.OPS_COL_ASSIGNEE}</th>
									</tr>
								</thead>
								<tbody>
									{data.items.map((item) => (
										<tr key={item.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800">
											<td className="px-3 py-2"><SeverityPill severity={item.severity} /></td>
											<td className="px-3 py-2">
												<Link href={`/ops/customers/${item.customerId}`} className="font-medium underline-offset-2 hover:underline">{item.customerName}</Link>
												{item.tier ? <span className="ml-1 text-stone-500 dark:text-stone-400">{m.MANAGED_TIER_LABEL[item.tier as "watch"] ?? item.tier}</span> : null}
											</td>
											<td className="px-3 py-2">
												<span className="text-stone-500 dark:text-stone-400">{m.OPS_KIND[item.kind] ?? item.kind}</span> <span>{item.title}</span>
												{item.detail ? <span className="ml-1 text-stone-500 dark:text-stone-400">({item.detail})</span> : null}
												<span className="block font-mono text-[10px] text-stone-400">{item.ref}</span>
											</td>
											<td className="px-3 py-2 whitespace-nowrap">{formatDateTime(item.openedAt)}</td>
											<td className="px-3 py-2 whitespace-nowrap"><DueText due={item.due} /></td>
											<td className="px-3 py-2 whitespace-nowrap">
												{item.assigneeName ? <span className="mr-2">{item.assigneeName}</span> : null}
												<Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy === item.id} onClick={() => void assign(item, !item.assigneeName)}>
													{item.assigneeName ? m.OPS_RELEASE : m.OPS_TAKE}
												</Button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : (
						<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-xs text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.OPS_QUEUE_EMPTY}</p>
					)
				) : null}
			</section>
		</div>
	);
}
