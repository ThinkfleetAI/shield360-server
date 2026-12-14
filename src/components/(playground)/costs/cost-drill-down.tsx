"use client";

/**
 * Cost drill-down — deep cost breakdown: who is spending, on which
 * applications, with which models, and how much it costs across AI, cloud
 * and personnel. Answers the CIO's questions: "How much is this app costing
 * me? Who is using the tokens? What was the cost by month?"
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import getMessage from "@/constants/messages";
import { Empty, Failed, Forbidden, Loading, useScopeKey } from "@/components/(playground)/alerts/parts";
import { getRequestHeaders } from "@/utils/api";
import { cn } from "@/lib/utils";

// ------------------------------------------------------------------ types

type DrillRow = { name: string; email?: string; cost: number; tokens: number; requests: number };

type DrillData = {
	total: { cost: number; tokens: number; requests: number; prevCost: number };
	byApp: DrillRow[];
	byPerson: DrillRow[];
	byModel: DrillRow[];
	byAgent: DrillRow[];
};

type Period = "monthly" | "yearly";

type Load<T> =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: T };

// ------------------------------------------------------------------ data

function useDrillData(period: Period): [Load<DrillData>, () => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<DrillData>>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		fetch(`/api/costs/drill-down?period=${period}`, { cache: "no-store", headers: getRequestHeaders() })
			.then(async (res) => {
				if (id !== latest.current) return;
				const body = (await res.json().catch(() => ({}))) as { data?: DrillData; err?: string };
				if (!res.ok) {
					const message = body.err || "Could not load cost data.";
					setLoad(res.status === 403 ? { state: "forbidden", message } : { state: "error", message });
					return;
				}
				setLoad({ state: "ready", data: body.data as DrillData });
			})
			.catch(() => {
				if (id !== latest.current) return;
				setLoad({ state: "error", message: "Could not load cost data." });
			});
	}, [period, scopeKey]);

	useEffect(() => {
		fetchNow();
	}, [fetchNow]);

	return [load, fetchNow];
}

// ------------------------------------------------------------------ format

function fmtUsd(value: number): string {
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
	}).format(Number.isFinite(value) ? value : 0);
}

function fmtNum(value: number): string {
	return new Intl.NumberFormat("en-US").format(Math.round(value));
}

function changePct(current: number, prev: number): { text: string; positive: boolean } | null {
	if (!prev || !Number.isFinite(prev) || !Number.isFinite(current)) return null;
	const pct = ((current - prev) / prev) * 100;
	const sign = pct >= 0 ? "+" : "";
	return { text: `${sign}${pct.toFixed(1)}%`, positive: pct <= 0 };
}

// ------------------------------------------------------------------ table

type SortKey = "name" | "cost" | "tokens" | "requests";

function useSorted(rows: DrillRow[]): { sorted: DrillRow[]; sortBy: SortKey; toggle: (key: SortKey) => void; desc: boolean } {
	const [sortBy, setSortBy] = useState<SortKey>("cost");
	const [desc, setDesc] = useState(true);

	const toggle = useCallback(
		(key: SortKey) => {
			if (key === sortBy) setDesc((d) => !d);
			else {
				setSortBy(key);
				setDesc(key !== "name");
			}
		},
		[sortBy]
	);

	const sorted = [...rows].sort((a, b) => {
		const av = sortBy === "name" ? a.name.toLowerCase() : a[sortBy];
		const bv = sortBy === "name" ? b.name.toLowerCase() : b[sortBy];
		const cmp = av < bv ? -1 : av > bv ? 1 : 0;
		return desc ? -cmp : cmp;
	});

	return { sorted, sortBy, toggle, desc };
}

function SortHeader({ label, field, sortBy, desc, toggle }: { label: string; field: SortKey; sortBy: SortKey; desc: boolean; toggle: (k: SortKey) => void }) {
	const active = sortBy === field;
	return (
		<th
			className={cn("cursor-pointer select-none px-3 py-2 text-left text-xs font-medium uppercase tracking-wider", active ? "text-stone-900 dark:text-stone-100" : "text-stone-500 dark:text-stone-400")}
			onClick={() => toggle(field)}
		>
			{label}
			{active ? (desc ? " ↓" : " ↑") : ""}
		</th>
	);
}

function DrillTable({ title, rows, showEmail }: { title: string; rows: DrillRow[]; showEmail?: boolean }) {
	const [open, setOpen] = useState(true);
	const { sorted, sortBy, toggle, desc } = useSorted(rows);
	const m = getMessage();

	if (!rows.length) return null;

	return (
		<div className="rounded-lg border border-stone-200 dark:border-stone-800">
			<button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold text-stone-800 dark:text-stone-200" onClick={() => setOpen((o) => !o)}>
				{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
				{title}
				<span className="ml-auto text-xs font-normal text-stone-500 dark:text-stone-400">{rows.length}</span>
			</button>
			{open && (
				<div className="overflow-x-auto">
					<table className="w-full text-sm">
						<thead className="border-t border-stone-200 bg-stone-50 dark:border-stone-800 dark:bg-stone-900/50">
							<tr>
								<SortHeader label="Name" field="name" sortBy={sortBy} desc={desc} toggle={toggle} />
								{showEmail && <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">Email</th>}
								<SortHeader label={m.AI_CONTROLS_DRILL_TOKENS} field="tokens" sortBy={sortBy} desc={desc} toggle={toggle} />
								<SortHeader label={m.AI_CONTROLS_DRILL_REQUESTS} field="requests" sortBy={sortBy} desc={desc} toggle={toggle} />
								<SortHeader label={m.AI_CONTROLS_DRILL_COST} field="cost" sortBy={sortBy} desc={desc} toggle={toggle} />
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{sorted.map((row, i) => (
								<tr key={row.name + i} className="hover:bg-stone-50 dark:hover:bg-stone-900/30">
									<td className="whitespace-nowrap px-3 py-2 font-medium text-stone-800 dark:text-stone-200">{row.name}</td>
									{showEmail && <td className="whitespace-nowrap px-3 py-2 text-stone-500 dark:text-stone-400">{row.email || "—"}</td>}
									<td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-stone-600 dark:text-stone-400">{fmtNum(row.tokens)}</td>
									<td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-stone-600 dark:text-stone-400">{fmtNum(row.requests)}</td>
									<td className="whitespace-nowrap px-3 py-2 text-right tabular-nums font-medium text-stone-800 dark:text-stone-200">{fmtUsd(row.cost)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

// ------------------------------------------------------------------ page

function PeriodPill({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			onClick={onClick}
			className={cn(
				"rounded-full px-3 py-1 text-xs font-medium transition-colors",
				active ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" : "text-stone-500 hover:text-stone-700 dark:text-stone-400 dark:hover:text-stone-200"
			)}
		>
			{label}
		</button>
	);
}

export default function CostDrillDown() {
	const m = getMessage();
	const [period, setPeriod] = useState<Period>("monthly");
	const [load, refresh] = useDrillData(period);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={refresh} />;

	const { total, byApp, byPerson, byModel, byAgent } = load.data;
	const change = changePct(total.cost, total.prevCost);
	const empty = !byApp.length && !byPerson.length && !byModel.length && !byAgent.length;

	return (
		<div className="flex flex-col gap-6 p-1">
			{/* Header */}
			<div className="flex items-center justify-between">
				<div>
					<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">{m.AI_CONTROLS_DRILL_SUBTITLE}</h2>
				</div>
				<div className="flex items-center gap-1 rounded-full border border-stone-200 px-1 py-0.5 dark:border-stone-700">
					<PeriodPill active={period === "monthly"} label={m.AI_CONTROLS_DRILL_PERIOD_MONTHLY} onClick={() => setPeriod("monthly")} />
					<PeriodPill active={period === "yearly"} label={m.AI_CONTROLS_DRILL_PERIOD_YEARLY} onClick={() => setPeriod("yearly")} />
				</div>
			</div>

			{/* Summary cards */}
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
				<div className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
					<p className="text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">{m.AI_CONTROLS_DRILL_TOTAL}</p>
					<p className="mt-1 text-2xl font-bold tabular-nums text-stone-900 dark:text-stone-100">{fmtUsd(total.cost)}</p>
					{change && (
						<p className={cn("mt-0.5 text-xs font-medium", change.positive ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400")}>
							{change.text} vs previous period
						</p>
					)}
				</div>
				<div className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
					<p className="text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">{m.AI_CONTROLS_DRILL_TOKENS}</p>
					<p className="mt-1 text-2xl font-bold tabular-nums text-stone-900 dark:text-stone-100">{fmtNum(total.tokens)}</p>
				</div>
				<div className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950">
					<p className="text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400">{m.AI_CONTROLS_DRILL_REQUESTS}</p>
					<p className="mt-1 text-2xl font-bold tabular-nums text-stone-900 dark:text-stone-100">{fmtNum(total.requests)}</p>
				</div>
			</div>

			{/* Breakdown tables */}
			{empty ? (
				<Empty>No AI spend recorded in this period.</Empty>
			) : (
				<div className="flex flex-col gap-4">
					<DrillTable title={m.AI_CONTROLS_DRILL_BY_APP} rows={byApp} />
					<DrillTable title={m.AI_CONTROLS_DRILL_BY_PERSON} rows={byPerson} showEmail />
					<DrillTable title={m.AI_CONTROLS_DRILL_BY_MODEL} rows={byModel} />
					<DrillTable title={m.AI_CONTROLS_DRILL_BY_AGENT} rows={byAgent} />
				</div>
			)}
		</div>
	);
}
