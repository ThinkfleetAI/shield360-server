"use client";

/**
 * Compliance → Audit log.
 *
 * Who changed what in Shield360, who looked at what, and who signed in — for
 * the organisation's owners and admins. "Data access" answers the question a
 * reviewer brings most often: who looked at this person's data, and when.
 */

import { useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { ExportButton, Panel, Tile, downloadCsv } from "@/components/(playground)/compliance/parts";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { AuditReport, AuditRow } from "@/lib/platform/compliance/audit-log";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { auditActionLabel } from "@/lib/platform/governance/report-format";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import getMessage from "@/constants/messages";

type Tab = "" | "change" | "access" | "auth";

const TABS: Tab[] = ["", "change", "access", "auth"];

const OUTCOME_STYLE: Record<string, string> = {
	success: "text-emerald-700 dark:text-emerald-400",
	denied: "text-amber-700 dark:text-amber-400",
	failed: "text-red-700 dark:text-red-400",
};

/** Actions in reviewers' words (lib/platform/governance/report-format.ts), shared with the evidence report. */
export function actionLabel(action: string): string {
	return auditActionLabel(action);
}

function Details({ row }: { row: AuditRow }) {
	const m = getMessage();
	const entries = Object.entries(row.metadata);
	return (
		<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
			<dt className="text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_DETAIL_REQUEST}</dt>
			<dd className="font-mono">{row.method ? `${row.method} ${row.path}` : "—"}{row.status ? ` → ${row.status}` : ""}</dd>
			<dt className="text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_DETAIL_ACTOR_TYPE}</dt>
			<dd>{row.actorType === "api_key" ? m.AUDIT_LOG_ACTOR_API_KEY : row.actorType}</dd>
			<dt className="text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_DETAIL_RECORD_ID}</dt>
			<dd className="font-mono">{row.id}</dd>
			{entries.map(([k, v]) => (
				<Fragment key={k}>
					<dt className="text-stone-500 dark:text-stone-400">{k}</dt>
					<dd className="break-all">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
				</Fragment>
			))}
		</dl>
	);
}

function EventsTable({ rows, onActor, onTarget, initialOpen }: { rows: AuditRow[]; onActor: (a: string) => void; onTarget: (t: string) => void; initialOpen?: string }) {
	const m = getMessage();
	const [open, setOpen] = useState<string | null>(initialOpen ?? null);
	useEffect(() => {
		if (initialOpen) setOpen(initialOpen);
	}, [initialOpen]);
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_NO_MATCH}</p>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="w-6" />
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_WHEN}</th>
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_WHO}</th>
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_WHAT}</th>
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_ABOUT}</th>
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_OUTCOME}</th>
						<th className="py-2 pr-3 font-medium">{m.AUDIT_LOG_COL_FROM}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<Fragment key={r.id}>
							<tr
								className="cursor-pointer border-b border-stone-100 align-top hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
								onClick={() => setOpen(open === r.id ? null : r.id)}
							>
								<td className="py-2 pl-1 text-stone-400">{open === r.id ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</td>
								<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.createdAt)}</td>
								<td className="py-2 pr-3">
									{r.actorEmail ? (
										<button type="button" className="whitespace-nowrap text-left hover:underline" onClick={(e) => { e.stopPropagation(); onActor(r.actorEmail); }}>
											{r.actorEmail}
										</button>
									) : (
										<span className="text-stone-500 dark:text-stone-400">{r.actorType === "system" ? "System" : "Unknown"}</span>
									)}
								</td>
								<td className="py-2 pr-3">{actionLabel(r.action)}</td>
								<td className="py-2 pr-3">
									{r.targetId ? (
										<button type="button" className="hover:underline" onClick={(e) => { e.stopPropagation(); onTarget(r.targetId); }}>
											<span className="text-stone-500 dark:text-stone-400">{r.targetType ? `${r.targetType.replace(/-/g, " ")}: ` : ""}</span>
											{r.targetId}
										</button>
									) : (
										"—"
									)}
								</td>
								<td className={`py-2 pr-3 capitalize ${OUTCOME_STYLE[r.outcome] || ""}`}>{r.outcome}</td>
								<td className="py-2 pr-3 font-mono text-xs text-stone-500 dark:text-stone-400">{r.ip || "—"}</td>
							</tr>
							{open === r.id ? (
								<tr className="border-b border-stone-100 bg-stone-50 dark:border-stone-800/60 dark:bg-stone-900/60">
									<td />
									<td colSpan={6} className="py-3 pr-3">
										<Details row={r} />
									</td>
								</tr>
							) : null}
						</Fragment>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function AuditLog() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AuditReport>();
	// A link from the overview can open one kind of record.
	const params = useSearchParams();
	const linked = params.get("category");
	const [tab, setTab] = useState<Tab>(TABS.includes(linked as Tab) ? (linked as Tab) : "");
	// SHIELD: drill-down (C10) — ?actor=, ?target= narrow to one actor or subject; ?id= opens one record.
	const [actor, setActor] = useState(() => (params.get("actor") || "").slice(0, 256));
	const [target, setTarget] = useState(() => (params.get("target") || "").slice(0, 256));
	const [recordId, setRecordId] = useState(() => (/^[A-Za-z0-9_-]{1,64}$/.test(params.get("id") || "") ? params.get("id")! : ""));
	const [outcome, setOutcome] = useState<"" | "failed" | "denied">(() => (params.get("outcome") === "failed" || params.get("outcome") === "denied" ? (params.get("outcome") as "failed" | "denied") : ""));
	const [searchText, setSearchText] = useState("");
	const [search, setSearch] = useState("");
	const [exporting, setExporting] = useState(false);

	useEffect(() => {
		const t = setTimeout(() => setSearch(searchText.trim()), 350);
		return () => clearTimeout(t);
	}, [searchText]);

	const body = useCallback(
		() =>
			JSON.stringify({
				...getFilterParamsForDashboard(filter),
				category: tab || undefined,
				actor: actor || undefined,
				target: target || undefined,
				search: search || undefined,
				outcome: outcome || undefined,
				id: recordId || undefined,
			}),
		[filter, tab, actor, target, search, outcome, recordId]
	);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		fireRequest({ body: body(), requestType: "POST", url: "/api/compliance/audit", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [body, filter, pingStatus]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) {
		return (
			<p className="text-sm text-red-600 dark:text-red-400">
				{typeof error === "string" ? error : m.AUDIT_LOG_LOAD_FAILED}
			</p>
		);
	}

	const report = data as AuditReport | undefined;
	const s = report?.summary;
	// SHIELD: drill-down — a tile shows exactly the records it counts (its kind and outcome).
	const pickTile = (nextTab: Tab, nextOutcome: "" | "failed" | "denied") => {
		setTab(nextTab);
		setOutcome(nextOutcome);
		setRecordId("");
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<div className="inline-flex rounded-md border border-stone-200 p-0.5 dark:border-stone-800">
					{TABS.map((t) => (
						<button
							key={t || "all"}
							type="button"
							onClick={() => setTab(t)}
							aria-pressed={tab === t}
							className={`rounded px-2.5 py-1 text-xs font-medium ${
								tab === t
									? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900"
									: "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.AUDIT_LOG_TAB_LABELS[t || "all"]}
						</button>
					))}
				</div>
				<div className="relative">
					<Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-stone-400" />
					<Input
						value={searchText}
						onChange={(e) => setSearchText(e.target.value)}
						placeholder={m.AUDIT_LOG_SEARCH}
						className="h-8 w-64 pl-7 text-xs"
					/>
				</div>
				{[
					{ value: actor, clear: () => setActor(""), label: m.AUDIT_LOG_CHIP_BY(actor) },
					{ value: target, clear: () => setTarget(""), label: m.AUDIT_LOG_CHIP_ABOUT(target) },
					{ value: recordId, clear: () => setRecordId(""), label: m.AUDIT_LOG_CHIP_RECORD(recordId) },
					{ value: outcome, clear: () => setOutcome(""), label: m.AUDIT_LOG_CHIP_OUTCOME(outcome) },
				]
					.filter((chip) => chip.value)
					.map((chip) => (
						<button
							key={chip.label}
							type="button"
							onClick={chip.clear}
							className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
						>
							{chip.label}
							<X className="h-3 w-3" />
						</button>
					))}
				<div className="ml-auto">
					<ExportButton
						busy={exporting}
						disabled={!s?.events}
						onClick={async () => {
							setExporting(true);
							await downloadCsv("/api/compliance/audit/export", body(), "shield360-audit-log.csv");
							setExporting(false);
						}}
					/>
				</div>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
				{/* SHIELD: page standard — each count's tile shows those records; Records shows them all. */}
				<Tile onClick={() => pickTile("", "")} pressed={tab === "" && !outcome} label={m.AUDIT_LOG_TILE_RECORDS} value={s?.events || 0} />
				<Tile onClick={() => pickTile("change", "")} pressed={tab === "change" && !outcome} label={m.AUDIT_LOG_TILE_CHANGES} value={s?.changes || 0} />
				<Tile onClick={() => pickTile("access", "")} pressed={tab === "access" && !outcome} label={m.AUDIT_LOG_TILE_ACCESS} value={s?.access || 0} hint={m.AUDIT_LOG_TILE_ACCESS_HINT} />
				<Tile onClick={() => pickTile("auth", "")} pressed={tab === "auth" && !outcome} label={m.AUDIT_LOG_TILE_SIGN_INS} value={s?.signIns || 0} />
				{/* SHIELD: drill-down — failed sign-ins are sign-in records, denials are access records: each tile opens its kind. */}
				<Tile onClick={() => pickTile("auth", "failed")} pressed={tab === "auth" && outcome === "failed"} label={m.AUDIT_LOG_TILE_FAILED_SIGN_INS} value={s?.failedSignIns || 0} tone={s?.failedSignIns ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={() => pickTile("", "denied")} pressed={tab === "" && outcome === "denied"} label={m.AUDIT_LOG_TILE_DENIED} value={s?.denied || 0} hint={m.AUDIT_LOG_TILE_DENIED_HINT} tone={s?.denied ? "text-amber-600 dark:text-amber-400" : undefined} />
			</div>

			<div className="grid gap-4 lg:grid-cols-[1fr_280px]">
				<Panel
					title={m.AUDIT_LOG_TILE_RECORDS}
					actions={report?.truncated ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_TRUNCATED}</span> : undefined}
				>
					<EventsTable rows={report?.events || []} onActor={setActor} onTarget={setTarget} initialOpen={recordId || undefined} />
				</Panel>
				<Panel title={m.AUDIT_LOG_MOST_ACTIVE}>
					<ul className="space-y-1.5 text-sm">
						{(report?.topActors || []).map((a) => (
							<li key={a.actor} className="flex items-center justify-between gap-2">
								<button type="button" onClick={() => setActor(a.actor)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
									{a.actor}
								</button>
								<span className="tabular-nums text-stone-500 dark:text-stone-400">{a.events.toLocaleString()}</span>
							</li>
						))}
						{!report?.topActors.length ? <li className="text-stone-500 dark:text-stone-400">{m.AUDIT_LOG_NO_ACTORS}</li> : null}
					</ul>
				</Panel>
			</div>

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.AUDIT_LOG_FOOTNOTE}
			</p>
		</div>
	);
}
