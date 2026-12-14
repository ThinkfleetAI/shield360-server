"use client";

/**
 * SHIELD: Monitor → Activity provenance.
 *
 * One row per action an AI agent took — a shell command, a file edit, an MCP
 * tool call, a request through the AI proxy — with who started it, which
 * agent and model did it, on what system, with how much privilege, under
 * whose approval, what happened and what it cost. Filters narrow the
 * timeline; a row opens every field; a session opens its steps in order with
 * the cost roll-up. Credentials only ever appear as tokens.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Footprints, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import FeatureAccess from "@/components/rbac/feature-access";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { ProvenanceRow, ProvenanceSummary, CostPerOutcome } from "@/lib/platform/provenance/queries";
import { ACTION_TYPES, PRIVILEGE_LEVELS } from "@/lib/platform/provenance/extract";
import { POLICY_DECISIONS, PROVENANCE_RESULTS, PROVENANCE_SOURCES } from "@/lib/platform/provenance/constants";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import ProvenanceDetailSheet from "./provenance-detail";
import ProvenanceSessionSheet from "./provenance-session";
import ProvenanceIntegrity from "./provenance-integrity";
import {
	actionTypeLabel,
	decisionLabel,
	PrivilegeBadge,
	privilegeLabel,
	resultLabel,
	ResultBadge,
	sourceLabel,
	targetSummary,
	usd,
} from "./labels";

const ALL = "__all__";

type Filters = {
	agent: string;
	model: string;
	person: string;
	host: string;
	actionType: string;
	target: string;
	privilege: string;
	result: string;
	policyDecision: string;
	source: string;
	minCostUsd: string;
};

const NO_FILTERS: Filters = { agent: "", model: "", person: "", host: "", actionType: "", target: "", privilege: "", result: "", policyDecision: "", source: "", minCostUsd: "" };

// SHIELD: recording is false when the deployment has provenance switched off (PROVENANCE_ENABLED).
type Page = { rows: ProvenanceRow[]; next: string | null; summary?: ProvenanceSummary; recording?: boolean };

type Load = { state: "loading" } | { state: "forbidden" } | { state: "error" } | { state: "ready"; page: Page; cost: CostPerOutcome | null };

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[160px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.PROVENANCE_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function query(window: { start: string; end: string }, filters: Filters, extra: Record<string, string> = {}): string {
	const params = new URLSearchParams({ start: window.start, end: window.end, ...extra });
	for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
	return params.toString();
}

async function getJson<T>(url: string): Promise<{ status: number; data?: T }> {
	const response = await fetch(url, { headers: getRequestHeaders({}) });
	if (!response.ok) return { status: response.status };
	const body = (await response.json()) as { data?: T };
	return { status: response.status, data: body.data };
}

function Timeline({ rows, onOpen, onSession }: { rows: ProvenanceRow[]; onOpen: (id: string) => void; onSession: (id: string) => void }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_WHEN}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_ACTION}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_TARGET}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_AGENT}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_WHO}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_PRIVILEGE}</th>
						<th className="px-3 py-2 font-medium">{m.PROVENANCE_COLUMN_RESULT}</th>
						<th className="px-3 py-2 text-right font-medium">{m.PROVENANCE_COLUMN_COST}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr
							key={r.recordId}
							tabIndex={0}
							onClick={() => onOpen(r.recordId)}
							onKeyDown={(event) => {
								if (event.key === "Enter") onOpen(r.recordId);
							}}
							className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:border-stone-800/60 dark:hover:bg-stone-800/40 dark:focus:bg-stone-800/40"
						>
							<td className="whitespace-nowrap px-3 py-2 tabular-nums text-stone-600 dark:text-stone-400">{formatDateTime(r.occurredAt)}</td>
							<td className="max-w-md px-3 py-2">
								<div className="text-xs font-medium text-stone-500 dark:text-stone-400">
									{actionTypeLabel(r.actionType)}
									{r.actionTool ? ` · ${r.actionTool}` : ""}
								</div>
								{r.actionText ? (
									<code className="block truncate font-mono text-xs text-stone-800 dark:text-stone-200" title={r.actionText}>
										{r.actionText}
									</code>
								) : r.actionRetained ? null : (
									<span className="text-xs italic text-stone-400 dark:text-stone-500">{m.PROVENANCE_TEXT_NOT_KEPT}</span>
								)}
							</td>
							<td className="max-w-xs truncate px-3 py-2 text-xs" title={targetSummary(r.target)}>
								{targetSummary(r.target)}
							</td>
							<td className="px-3 py-2 text-xs">
								<div>{r.agent || "—"}</div>
								<div className="text-stone-500 dark:text-stone-400">{r.model || sourceLabel(r.source)}</div>
							</td>
							<td className="px-3 py-2 text-xs">
								<div className="truncate">{r.initiatingHuman || r.person || r.osUser || "—"}</div>
								<div className="truncate text-stone-500 dark:text-stone-400">{r.hostName || "—"}</div>
							</td>
							<td className="px-3 py-2">
								<PrivilegeBadge value={r.privilegeLevel} />
							</td>
							<td className="px-3 py-2">
								<ResultBadge value={r.result} />
								{r.policyDecision !== "none" && r.policyDecision ? <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{decisionLabel(r.policyDecision)}</div> : null}
								{r.approvalBy ? <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_APPROVED_BY_SHORT(r.approvalBy)}</div> : null}
							</td>
							<td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-xs">
								{usd(r.costUsd + r.toolCostUsd)}
								{r.sessionId ? (
									<button
										type="button"
										onClick={(event) => {
											event.stopPropagation();
											onSession(r.sessionId);
										}}
										className="block w-full text-right text-xs text-sky-700 hover:underline dark:text-sky-400"
									>
										{m.PROVENANCE_OPEN_SESSION}
									</button>
								) : null}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function ActivityProvenance() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [targetDraft, setTargetDraft] = useState("");
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [more, setMore] = useState(false);
	const [opened, setOpened] = useState<string | null>(null);
	const [session, setSession] = useState<string | null>(null);
	const [exporting, setExporting] = useState(false);

	const range = useMemo(() => {
		const end = filter.timeLimit?.end ? new Date(filter.timeLimit.end) : new Date();
		const start = filter.timeLimit?.start ? new Date(filter.timeLimit.start) : new Date(end.getTime() - 7 * 86400000);
		return { start: start.toISOString(), end: end.toISOString() };
	}, [filter.timeLimit?.start, filter.timeLimit?.end]);

	// A link may open a record or a session directly (?record=…, ?session=…).
	useEffect(() => {
		const search = new URLSearchParams(globalThis.location?.search || "");
		const record = search.get("record");
		if (record && /^[0-9a-f]{32}$/.test(record)) setOpened(record);
		const linked = search.get("session");
		if (linked && /^[A-Za-z0-9._:@/-]{1,128}$/.test(linked)) setSession(linked);
	}, []);

	const fetchPage = useCallback(async () => {
		setLoad({ state: "loading" });
		try {
			const [page, cost] = await Promise.all([
				getJson<Page>(`/api/provenance?${query(range, filters, { summary: "1", limit: "100" })}`),
				getJson<CostPerOutcome>(`/api/provenance/cost?${new URLSearchParams(range).toString()}`),
			]);
			if (page.status === 403 || page.status === 401) return setLoad({ state: "forbidden" });
			if (!page.data) return setLoad({ state: "error" });
			setLoad({ state: "ready", page: page.data, cost: cost.data || null });
		} catch {
			setLoad({ state: "error" });
		}
	}, [range, filters]);

	useEffect(() => {
		if (pingStatus !== "success") return;
		void fetchPage();
	}, [fetchPage, pingStatus]);

	const loadMore = async () => {
		if (load.state !== "ready" || !load.page.next) return;
		setMore(true);
		try {
			const next = await getJson<Page>(`/api/provenance?${query(range, filters, { limit: "100", before: load.page.next })}`);
			if (next.data) setLoad({ ...load, page: { ...load.page, rows: [...load.page.rows, ...next.data.rows], next: next.data.next } });
		} finally {
			setMore(false);
		}
	};

	const exportAs = async (format: "csv" | "json") => {
		setExporting(true);
		try {
			const response = await fetch(`/api/provenance/export?${query(range, filters, { format })}`, { headers: getRequestHeaders({}) });
			if (!response.ok) throw new Error(String(response.status));
			const blob = await response.blob();
			const filename = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-activity-provenance.${format}`;
			const href = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = href;
			anchor.download = filename;
			anchor.click();
			URL.revokeObjectURL(href);
		} catch {
			toast.error(m.PROVENANCE_EXPORT_FAILED, { id: "provenance-export" });
		} finally {
			setExporting(false);
		}
	};

	const set = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));

	if (pingStatus !== "success" || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.PROVENANCE_FORBIDDEN}</p>;
	}
	if (load.state === "error") {
		return (
			<div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.PROVENANCE_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchPage()}>
					{m.PROVENANCE_RETRY}
				</Button>
			</div>
		);
	}

	const { page, cost } = load;
	const s = page.summary;
	const options = (values: string[] | undefined) => (values || []).map((v) => ({ value: v, label: v }));
	const active = (Object.entries(filters) as [keyof Filters, string][]).filter(([, v]) => v);

	return (
		<div className="flex flex-col gap-4">
			{page.recording === false ? (
				<div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
					<p className="font-medium">{m.PROVENANCE_RECORDING_DISABLED_TITLE}</p>
					<p className="mt-1 text-xs">{m.PROVENANCE_RECORDING_DISABLED_BODY}</p>
				</div>
			) : null}
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
				<ValueTile label={m.PROVENANCE_TILE_COST_OF_AUTONOMY} value={usd(cost?.costOfAutonomyUsd ?? 0)} hint={m.PROVENANCE_TILE_COST_OF_AUTONOMY_HINT} />
				<ValueTile label={m.PROVENANCE_TILE_COST_PER_SUCCESS} value={usd(cost?.costPerSuccessfulActionUsd)} hint={m.PROVENANCE_TILE_COST_PER_SUCCESS_HINT(cost?.successfulActions || 0)} />
				<ValueTile label={m.PROVENANCE_TILE_WASTED} value={usd(cost?.wastedCostUsd ?? 0)} hint={m.PROVENANCE_TILE_WASTED_HINT} tone="text-orange-600 dark:text-orange-400" />
				<ValueTile
					label={m.PROVENANCE_TILE_COST_PER_PR}
					value={usd(cost?.pullRequests.costPerMergedPullRequestUsd)}
					hint={m.PROVENANCE_TILE_COST_PER_PR_HINT(cost?.pullRequests.merged || 0)}
				/>
				<Tile label={m.PROVENANCE_TILE_ACTIONS} value={s?.actions || 0} hint={m.PROVENANCE_TILE_ACTIONS_HINT(s?.agents || 0, s?.people || 0)} />
				<Tile label={m.PROVENANCE_TILE_PRIVILEGED} value={s?.privileged || 0} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.PROVENANCE_TILE_DENIED} value={s?.denied || 0} hint={m.PROVENANCE_TILE_APPROVALS_HINT(s?.approvals || 0)} tone="text-red-600 dark:text-red-400" />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect label={m.PROVENANCE_FILTER_AGENT} value={filters.agent} options={options(s?.options.agents)} onChange={(v) => set("agent", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_MODEL} value={filters.model} options={options(s?.options.models)} onChange={(v) => set("model", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_PERSON} value={filters.person} options={options(s?.options.people)} onChange={(v) => set("person", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_HOST} value={filters.host} options={options(s?.options.hosts)} onChange={(v) => set("host", v)} />
				<FilterSelect
					label={m.PROVENANCE_FILTER_ACTION_TYPE}
					value={filters.actionType}
					options={ACTION_TYPES.map((v) => ({ value: v, label: actionTypeLabel(v) }))}
					onChange={(v) => set("actionType", v)}
				/>
				<FilterSelect label={m.PROVENANCE_FILTER_PRIVILEGE} value={filters.privilege} options={PRIVILEGE_LEVELS.map((v) => ({ value: v, label: privilegeLabel(v) }))} onChange={(v) => set("privilege", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_RESULT} value={filters.result} options={PROVENANCE_RESULTS.map((v) => ({ value: v, label: resultLabel(v) }))} onChange={(v) => set("result", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_DECISION} value={filters.policyDecision} options={POLICY_DECISIONS.map((v) => ({ value: v, label: decisionLabel(v) }))} onChange={(v) => set("policyDecision", v)} />
				<FilterSelect label={m.PROVENANCE_FILTER_SOURCE} value={filters.source} options={PROVENANCE_SOURCES.map((v) => ({ value: v, label: sourceLabel(v) }))} onChange={(v) => set("source", v)} />
				<form
					className="flex items-center gap-1"
					onSubmit={(event) => {
						event.preventDefault();
						set("target", targetDraft.trim());
					}}
				>
					<Input className="h-8 w-[180px] text-xs" placeholder={m.PROVENANCE_FILTER_TARGET} aria-label={m.PROVENANCE_FILTER_TARGET} value={targetDraft} onChange={(event) => setTargetDraft(event.target.value)} />
				</form>
				<Input
					className="h-8 w-[120px] text-xs"
					type="number"
					min={0}
					step="0.01"
					placeholder={m.PROVENANCE_FILTER_MIN_COST}
					aria-label={m.PROVENANCE_FILTER_MIN_COST}
					value={filters.minCostUsd}
					onChange={(event) => set("minCostUsd", event.target.value)}
				/>
				{active.length ? (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							setFilters(NO_FILTERS);
							setTargetDraft("");
						}}
					>
						<X className="mr-1 h-3.5 w-3.5" />
						{m.PROVENANCE_CLEAR_FILTERS}
					</Button>
				) : null}
				<FeatureAccess access="provenance.export" hideWhenDenied>
					<div className="ml-auto flex gap-2">
						<Button size="sm" variant="outline" onClick={() => void exportAs("csv")} disabled={exporting || !page.rows.length}>
							<Download className="mr-1.5 h-3.5 w-3.5" />
							{exporting ? m.PROVENANCE_EXPORTING : m.PROVENANCE_EXPORT_CSV}
						</Button>
						<Button size="sm" variant="outline" onClick={() => void exportAs("json")} disabled={exporting || !page.rows.length}>
							{m.PROVENANCE_EXPORT_JSON}
						</Button>
					</div>
				</FeatureAccess>
			</div>

			{!page.rows.length ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<Footprints className="mx-auto h-8 w-8 text-stone-400 dark:text-stone-500" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{active.length ? m.PROVENANCE_EMPTY_FILTERED : m.PROVENANCE_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.PROVENANCE_EMPTY_BODY}</p>
				</div>
			) : (
				<>
					<Timeline rows={page.rows} onOpen={setOpened} onSession={setSession} />
					{page.next ? (
						<div className="flex justify-center">
							<Button size="sm" variant="outline" onClick={() => void loadMore()} disabled={more}>
								{more ? m.PROVENANCE_LOADING_MORE : m.PROVENANCE_LOAD_MORE}
							</Button>
						</div>
					) : null}
				</>
			)}

			<ProvenanceIntegrity range={range} />

			{cost && cost.byOutcome.length ? (
				<section className="rounded-lg border border-stone-200 bg-white p-4 text-sm dark:border-stone-800 dark:bg-stone-900">
					<h2 className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.PROVENANCE_COST_BY_OUTCOME}</h2>
					<ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
						{cost.byOutcome.map((o) => (
							<li key={o.outcome} className="flex justify-between gap-2 text-stone-700 dark:text-stone-300">
								<span>{m.PROVENANCE_SESSION_OUTCOME_LABELS[o.outcome] || o.outcome}</span>
								<span className="tabular-nums text-stone-500 dark:text-stone-400">{m.PROVENANCE_COST_BY_OUTCOME_LINE(o.sessions, usd(o.costUsd), usd(o.costPerSessionUsd))}</span>
							</li>
						))}
					</ul>
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_COST_NOTE}</p>
				</section>
			) : null}

			<ProvenanceDetailSheet
				recordId={opened}
				onClose={() => setOpened(null)}
				onSession={(id) => {
					setOpened(null);
					setSession(id);
				}}
			/>
			<ProvenanceSessionSheet
				sessionId={session}
				onClose={() => setSession(null)}
				onOpen={(id) => {
					setSession(null);
					setOpened(id);
				}}
			/>
		</div>
	);
}
