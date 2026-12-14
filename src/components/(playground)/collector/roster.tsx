"use client";

// People or Computers under Visibility: everyone (or every computer) the
// collector saw in the chosen window, searchable and sortable, each opening
// their detail page.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Laptop, Search, UserRound } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import { type DetailsKind, computerHref, detailsHref, personHref } from "@/lib/visibility/subject-links";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Input } from "@/components/ui/input";
import type { RosterRow } from "@/lib/platform/collector/roster";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type SortKey = "spend" | "activeHours" | "responses" | "lastSeen" | "name";

type RosterReply = { data?: RosterRow[]; enrolled?: number };

const rosterRows = (reply: RosterReply | RosterRow[] | null | undefined): RosterRow[] =>
	Array.isArray(reply) ? reply : Array.isArray(reply?.data) ? reply.data : [];

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const RISK_STYLE: Record<string, string> = {
	critical: "border-red-400 text-red-700 dark:text-red-400",
	high: "border-red-300 text-red-600",
	medium: "border-amber-300 text-amber-700",
};

const money = (v: number) => v.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: v >= 100 ? 0 : 2 });
const hours = (v: number) => (v >= 1 ? `${v.toFixed(1)} h` : `${Math.round(v * 60)} min`);

export default function Roster({ kind }: { kind: DetailsKind }) {
	const person = kind === "person";
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	// SHIELD: the reply is { data, enrolled? }; an older reply was the bare list.
	const roster = useFetchWrapper<RosterReply | RosterRow[]>();
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<SortKey>("spend");
	const m = getMessage();

	const load = () => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		roster.fireRequest({
			requestType: "POST",
			url: "/api/visibility/roster",
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), kind }),
			responseDataKey: "",
		});
	};

	useEffect(() => {
		load();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, kind]);

	const list = useMemo(() => rosterRows(roster.data), [roster.data]);
	const enrolled = !Array.isArray(roster.data) && typeof roster.data?.enrolled === "number" ? roster.data.enrolled : null;
	const total = list.length;
	const trimmedQuery = query.trim();

	const rows = useMemo(() => {
		const all = list;
		const q = query.trim().toLowerCase();
		const matched = q
			? all.filter((r) => [r.name, r.displayName, r.department, r.jobTitle, ...r.related, ...r.tools].some((v) => v.toLowerCase().includes(q)))
			: all;
		const by: Record<SortKey, (a: RosterRow, b: RosterRow) => number> = {
			spend: (a, b) => b.spend - a.spend,
			activeHours: (a, b) => b.activeHours - a.activeHours,
			responses: (a, b) => b.responses - a.responses,
			lastSeen: (a, b) => b.lastSeen.localeCompare(a.lastSeen),
			name: (a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name),
		};
		return [...matched].sort(by[sort]);
	}, [list, query, sort]);

	const head = (key: SortKey, label: string, right = false, title?: string) => (
		<th className={`px-3 py-2 font-medium ${right ? "text-right" : ""}`} title={title}>
			<button type="button" onClick={() => setSort(key)} className={`hover:underline ${sort === key ? "text-stone-900 dark:text-stone-100" : ""}`}>
				{label}
				{sort === key ? " ↓" : ""}
			</button>
		</th>
	);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.ROSTER_EYEBROW}
				title={person ? m.ROSTER_TITLE_PEOPLE : m.ROSTER_TITLE_COMPUTERS}
				description={person ? m.ROSTER_PURPOSE_PEOPLE : m.ROSTER_PURPOSE_COMPUTERS}
				icon={person ? <UserRound className="h-4 w-4" /> : <Laptop className="h-4 w-4" />}
				tone={TONE}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<div className="relative w-full max-w-sm">
					<Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-stone-400" />
					<Input
						className="h-8 pl-8 text-xs"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={person ? m.ROSTER_SEARCH_PEOPLE : m.ROSTER_SEARCH_COMPUTERS}
						autoFocus
					/>
				</div>
				<Filter />
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-4">
				{roster.error && !roster.isLoading ? (
					<div role="alert" className="flex items-center gap-3 text-xs text-red-600 dark:text-red-400">
						{m.ROSTER_LOAD_FAILED}
						<Button size="sm" variant="outline" onClick={load}>
							{m.ROSTER_RETRY}
						</Button>
					</div>
				) : (
					<p className="text-xs text-stone-500">
						{roster.isLoading && !roster.data
							? m.ROSTER_LOADING
							: total === 0
								? m.ROSTER_EMPTY(person)
								: rows.length === 0 && trimmedQuery
									? m.ROSTER_NO_MATCH(trimmedQuery, total, person)
									: !person && !trimmedQuery && enrolled !== null && enrolled >= rows.length
										? m.ROSTER_COUNT_OF_ENROLLED(rows.length, enrolled)
										: m.ROSTER_COUNT(rows.length, person)}
					</p>
				)}
				{rows.length > 0 && (
					<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
						<table className="w-full text-xs">
							<thead>
								<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800">
									{head("name", person ? m.ROSTER_COL_PERSON : m.ROSTER_COL_COMPUTER)}
									<th className="px-3 py-2 font-medium">{person ? m.ROSTER_TITLE_COMPUTERS : m.ROSTER_TITLE_PEOPLE}</th>
									<th className="px-3 py-2 font-medium">{m.ROSTER_COL_TOOLS}</th>
									{head("activeHours", m.ROSTER_COL_ACTIVE, true)}
									{head("responses", m.ROSTER_COL_REQUESTS, true)}
									{/* SHIELD: the usage priced at list API rates, not the bill (Home's "Cost" counts seats and plans). */}
									{head("spend", m.HOME_SUMMARY_COL_LIST_RATES, true, m.ROSTER_LIST_RATES_HELP)}
									{!person && <th className="px-3 py-2 font-medium">{m.ROSTER_COL_SECURITY}</th>}
									{head("lastSeen", m.ROSTER_COL_LAST_SEEN)}
								</tr>
							</thead>
							<tbody>
								{rows.map((r) => (
									<tr key={r.name} className="border-b border-stone-100 last:border-0 hover:bg-stone-50 dark:border-stone-900 dark:hover:bg-stone-900/50">
										<td className="px-3 py-2">
											<Link href={detailsHref(kind, r.name)} className="font-medium text-stone-900 hover:underline dark:text-stone-100">
												{r.displayName || r.name}
											</Link>
											<div className="text-[11px] text-stone-500">
												{[r.displayName ? r.name : "", r.jobTitle, r.department, !person && r.os ? (m.LIVE_TRAFFIC_OS_LABELS[r.os] ?? r.os) : ""].filter(Boolean).join(" · ")}
											</div>
										</td>
										<td className="px-3 py-2">
											<div className="flex flex-wrap gap-1">
												{r.related.slice(0, 3).map((o) => (
													<Link key={o} href={person ? computerHref(o) : personHref(o)}>
														<Badge variant="outline" className="font-normal hover:bg-stone-100 dark:hover:bg-stone-800">
															{o}
														</Badge>
													</Link>
												))}
												{r.related.length > 3 && <span className="text-stone-400">+{r.related.length - 3}</span>}
											</div>
										</td>
										<td className="max-w-[18rem] px-3 py-2 text-stone-600 dark:text-stone-300">
											<div className="truncate" title={[...r.tools, ...r.models].join(", ")}>
												{[...r.tools, ...r.models].join(", ") || <span className="text-stone-400">—</span>}
											</div>
										</td>
										<td className="px-3 py-2 text-right tabular-nums">{r.activeHours ? hours(r.activeHours) : "—"}</td>
										<td className="px-3 py-2 text-right tabular-nums">{r.responses ? r.responses.toLocaleString() : "—"}</td>
										<td className="px-3 py-2 text-right tabular-nums">{r.spend ? money(r.spend) : "—"}</td>
										{!person && (
											<td className="px-3 py-2">
												{r.riskLevel && r.riskLevel !== "none" && r.riskLevel !== "low" ? (
													<Badge variant="outline" className={RISK_STYLE[r.riskLevel] || ""}>
														{m.ROSTER_RISK_LABELS[r.riskLevel] ?? r.riskLevel}
														{r.openAlerts ? ` · ${m.ROSTER_OPEN_ALERTS(r.openAlerts)}` : ""}
													</Badge>
												) : r.riskLevel ? (
													<span className="text-stone-500">{m.ROSTER_RISK_LABELS[r.riskLevel] ?? r.riskLevel}</span>
												) : (
													<span className="text-stone-400">—</span>
												)}
											</td>
										)}
										<td className="whitespace-nowrap px-3 py-2 text-stone-500">{r.lastSeen ? formatDateTime(r.lastSeen) : "—"}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</div>
		</div>
	);
}
