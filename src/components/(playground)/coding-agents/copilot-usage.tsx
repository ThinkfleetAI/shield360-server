"use client";

// GitHub Copilot: what GitHub reports (the GitHub Copilot connector's daily
// usage reports, seat list and audit log) beside what Shield360's hooks saw of
// Copilot's agent. Every section says which of the two it shows, and what
// cannot be seen at all, so a measured figure is never read as an estimate or
// the other way round.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import type { CopilotOverview, CopilotBreakdownRow, CopilotWindow } from "@/lib/platform/copilot/read";
import type { CopilotHookSurface } from "@/lib/platform/copilot/hooks";
import { useRootStore } from "@/store";
import { getPingDetails } from "@/selectors/database-config";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type CopilotData = CopilotOverview & { hooks: CopilotHookSurface[] };

const WINDOWS: CopilotWindow[] = [7, 28, 90];
const fmt = (v: number) => v.toLocaleString();

const SOURCE_TONE = {
	measured: "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300",
	observed: "border-sky-300 text-sky-700 dark:border-sky-800 dark:text-sky-300",
	derived: "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300",
	none: "border-stone-300 text-stone-600 dark:border-stone-700 dark:text-stone-400",
} as const;

function SourceBadge({ kind }: { kind: keyof typeof SOURCE_TONE }) {
	const m = getMessage();
	const label = { measured: m.COPILOT_SOURCE_MEASURED, observed: m.COPILOT_SOURCE_OBSERVED, derived: m.COPILOT_SOURCE_DERIVED, none: m.COPILOT_NOT_OBSERVABLE }[kind];
	return (
		<Badge variant="outline" className={`text-[10px] font-medium ${SOURCE_TONE[kind]}`}>
			{label}
		</Badge>
	);
}

function Section({ title, source, note, children }: { title: string; source: keyof typeof SOURCE_TONE; note?: string; children: React.ReactNode }) {
	return (
		<section className="rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-950">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5 dark:border-stone-800">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
				<SourceBadge kind={source} />
			</div>
			<div className="space-y-2 p-4">
				{note ? <p className="text-xs text-stone-500 dark:text-stone-400">{note}</p> : null}
				{children}
			</div>
		</section>
	);
}

function Table({ head, rows, numericFrom = 1 }: { head: string[]; rows: React.ReactNode[][]; numericFrom?: number }) {
	if (!rows.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{getMessage().COPILOT_EMPTY_ROWS}</p>;
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
						{head.map((h, i) => (
							<th key={h} className={`px-3 py-2 font-medium ${i >= numericFrom ? "text-right" : ""}`}>
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, r) => (
						<tr key={r} className="border-b border-stone-100 text-stone-800 last:border-0 dark:border-stone-900 dark:text-stone-200">
							{row.map((cell, i) => (
								<td key={i} className={`px-3 py-1.5 ${i >= numericFrom ? "text-right tabular-nums" : ""}`}>
									{cell}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function Tile({ label, value, source }: { label: string; value: string; source: keyof typeof SOURCE_TONE }) {
	return (
		<div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
			<div className="flex items-center justify-between gap-2">
				<span className="text-[11px] text-stone-500 dark:text-stone-400">{label}</span>
				<span className={`size-1.5 rounded-full ${source === "derived" ? "bg-amber-500" : "bg-emerald-500"}`} aria-hidden />
			</div>
			<div className="mt-0.5 text-lg font-semibold tabular-nums text-stone-900 dark:text-stone-100">{value}</div>
		</div>
	);
}

function breakdownRows(rows: CopilotBreakdownRow[]) {
	return rows.map((r) => [r.key, fmt(r.users), fmt(r.interactions), fmt(r.generations), fmt(r.acceptances), fmt(r.locAdded)]);
}

export default function CopilotUsage() {
	const m = getMessage();
	const [window, setWindow] = useState<CopilotWindow>(28);
	const ping = useRootStore(getPingDetails);
	const { data, fireRequest, isLoading, error } = useFetchWrapper<CopilotData>();

	useEffect(() => {
		if (ping.status !== "success") return;
		fireRequest({ requestType: "POST", url: "/api/coding-agents/copilot", body: JSON.stringify({ window }), responseDataKey: "data" });
		// Re-read when the window or the project's database changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [window, ping]);

	const breakdownHead = [m.COPILOT_COL_KEY, m.COPILOT_COL_USERS, m.COPILOT_COL_INTERACTIONS, m.COPILOT_COL_GENERATIONS, m.COPILOT_COL_ACCEPTANCES, m.COPILOT_COL_LOC_ADDED];

	return (
		<div className="flex flex-col gap-4 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap gap-2 text-[11px] text-stone-500 dark:text-stone-400">
					<span title={m.COPILOT_SOURCE_MEASURED_HELP}><SourceBadge kind="measured" /></span>
					<span title={m.COPILOT_SOURCE_OBSERVED_HELP}><SourceBadge kind="observed" /></span>
					<span title={m.COPILOT_SOURCE_DERIVED_HELP}><SourceBadge kind="derived" /></span>
					<span title={m.COPILOT_NOT_OBSERVABLE_HELP}><SourceBadge kind="none" /></span>
				</div>
				<div className="flex gap-1" role="group">
					{WINDOWS.map((w) => (
						<button
							key={w}
							type="button"
							disabled={isLoading}
							onClick={() => setWindow(w)}
							className={`rounded-md border px-2 py-1 text-xs disabled:opacity-50 ${
								w === window
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 text-stone-700 dark:border-stone-800 dark:text-stone-300"
							}`}
						>
							{m.COPILOT_WINDOW_LABEL(w)}
						</button>
					))}
				</div>
			</div>

			<p className="rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
				{m.COPILOT_NOT_OBSERVABLE_HELP}
			</p>

			{isLoading && !data ? (
				<div className="flex items-center justify-center py-12 text-stone-500">
					<Loader2 className="h-5 w-5 animate-spin" />
				</div>
			) : error && !data ? (
				<p className="text-sm text-red-600 dark:text-red-400">{m.COPILOT_LOAD_FAILED}</p>
			) : data ? (
				<>
					{!data.connected ? (
						<div className="rounded-lg border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
							<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.COPILOT_NOT_CONNECTED_TITLE}</h2>
							<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.COPILOT_NOT_CONNECTED_DESCRIPTION}</p>
							<Link href="/connectors" className="mt-3 inline-block text-xs text-stone-700 underline underline-offset-2 dark:text-stone-300">
								{m.COPILOT_OPEN_CONNECTORS}
							</Link>
						</div>
					) : (
						<>
							<Section title={m.COPILOT_PAGE_TITLE} source="measured" note={data.totals.users ? m.COPILOT_SOURCE_MEASURED_HELP : m.COPILOT_NO_USAGE}>
								<div className="grid grid-cols-2 gap-2 md:grid-cols-5">
									<Tile label={m.COPILOT_TILE_ACTIVE} value={fmt(data.totals.peakDailyActive)} source="measured" />
									<Tile label={m.COPILOT_TILE_PEOPLE} value={fmt(data.totals.users)} source="measured" />
									<Tile label={m.COPILOT_TILE_INTERACTIONS} value={fmt(data.totals.interactions)} source="measured" />
									<Tile label={m.COPILOT_TILE_GENERATIONS} value={fmt(data.totals.generations)} source="measured" />
									<Tile label={m.COPILOT_TILE_ACCEPTANCES} value={fmt(data.totals.acceptances)} source="measured" />
									<Tile
										label={m.COPILOT_TILE_ACCEPT_RATE}
										value={data.totals.generations ? `${Math.round((data.totals.acceptances / data.totals.generations) * 100)}%` : "—"}
										source="derived"
									/>
									<Tile label={m.COPILOT_TILE_LOC_ADDED} value={fmt(data.totals.locAdded)} source="measured" />
									<Tile label={m.COPILOT_TILE_AGENT_USERS} value={fmt(data.totals.agentUsers)} source="measured" />
									<Tile label={m.COPILOT_TILE_CLOUD_AGENT_USERS} value={fmt(data.totals.cloudAgentUsers)} source="measured" />
									<Tile label={m.COPILOT_TILE_CLI_TOKENS} value={fmt(data.totals.cliTokens)} source="measured" />
								</div>
								<p className="text-xs text-stone-600 dark:text-stone-300">
									<span className="font-medium">{m.COPILOT_SEATS_TITLE}: </span>
									{m.COPILOT_SEATS_SUMMARY(data.seats.total, data.seats.active30, data.seats.neverUsed, data.seats.pendingCancellation)}
								</p>
							</Section>

							<Section title={m.COPILOT_USERS_TITLE} source="measured" note={m.COPILOT_USERS_MASKED_NOTE}>
								<Table
									head={[
										m.COPILOT_COL_PERSON,
										m.COPILOT_COL_SURFACES,
										m.COPILOT_COL_LAST_EDITOR,
										m.COPILOT_COL_ACTIVE_DAYS,
										m.COPILOT_COL_INTERACTIONS,
										m.COPILOT_COL_GENERATIONS,
										m.COPILOT_COL_ACCEPTANCES,
										m.COPILOT_COL_LOC_ADDED,
									]}
									numericFrom={3}
									rows={data.users.map((u) => [
										u.login,
										[u.usedAgent && m.COPILOT_USED_AGENT, u.usedChat && m.COPILOT_USED_CHAT, u.usedCli && m.COPILOT_USED_CLI, u.usedCloudAgent && m.COPILOT_USED_CLOUD_AGENT]
											.filter(Boolean)
											.join(", "),
										u.lastActivityEditor,
										fmt(u.activeDays),
										fmt(u.interactions),
										fmt(u.generations),
										fmt(u.acceptances),
										fmt(u.locAdded),
									])}
								/>
							</Section>

							<div className="grid gap-4 lg:grid-cols-2">
								<Section title={m.COPILOT_BY_EDITOR} source="measured">
									<Table head={breakdownHead} rows={breakdownRows(data.byEditor)} />
								</Section>
								<Section title={m.COPILOT_BY_FEATURE} source="measured">
									<Table head={breakdownHead} rows={breakdownRows(data.byFeature)} />
								</Section>
								<Section title={m.COPILOT_BY_LANGUAGE} source="measured">
									<Table head={breakdownHead} rows={breakdownRows(data.byLanguage)} />
								</Section>
								<Section title={m.COPILOT_BY_MODEL} source="measured" note={m.COPILOT_BY_MODEL_NOTE}>
									<Table head={breakdownHead} rows={breakdownRows(data.byModel)} />
								</Section>
							</div>

							<Section title={m.COPILOT_AUDIT_TITLE} source="measured">
								{data.audit.length ? (
									<Table
										head={[m.COPILOT_COL_WHEN, m.COPILOT_COL_ACTION, m.COPILOT_COL_ACTOR, m.COPILOT_COL_TARGET]}
										numericFrom={99}
										rows={data.audit.map((a) => [a.at, a.action, a.actor, a.target])}
									/>
								) : (
									<p className="text-xs text-stone-500 dark:text-stone-400">{m.COPILOT_AUDIT_EMPTY}</p>
								)}
							</Section>
						</>
					)}

					<Section title={m.COPILOT_HOOKS_TITLE} source="observed" note={m.COPILOT_SOURCE_OBSERVED_HELP}>
						{data.hooks.length ? (
							<Table
								head={[m.COPILOT_COL_SURFACE, m.COPILOT_COL_SESSIONS, m.COPILOT_COL_USERS, m.COPILOT_COL_PROMPTS, m.COPILOT_COL_TOOL_CALLS, m.COPILOT_COL_LOC_ADDED, m.COPILOT_COL_GUARD_BLOCKS]}
								rows={data.hooks.map((h) => [m.COPILOT_SURFACE_LABEL(h.surface), fmt(h.sessions), fmt(h.users), fmt(h.prompts), fmt(h.toolCalls), fmt(h.linesAdded), fmt(h.guardBlocks)])}
							/>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.COPILOT_HOOKS_EMPTY}</p>
						)}
					</Section>
				</>
			) : null}
		</div>
	);
}
