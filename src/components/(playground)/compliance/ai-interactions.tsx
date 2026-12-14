"use client";

/**
 * SHIELD: Compliance → AI interactions.
 *
 * Every prompt people submitted to an AI site in a managed browser, sensitive
 * or not: who, when, which app and model, the account type, the prompt's
 * length, attached file types, the kinds of sensitive data found and the
 * guard's decision. Prompt and response text are never in the list: where the
 * organisation stores them, a reviewer allowed to read request contents opens
 * them one record at a time, and each opening is recorded in the audit log.
 */

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { FileText, MessagesSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { downloadCsv, ExportButton, Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel } from "@/components/(playground)/compliance/labels";
import EntityLink from "@/components/(playground)/collector/entity-link";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { InteractionContent, InteractionRow, InteractionsReport } from "@/lib/platform/compliance/ai-interactions";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const ALL = "__all__";
const SERIES = { all: "#a8a29e", sensitive: "#d97706" };

type Filters = { decision: string; accountType: string; client: string; userName: string; kind: string; q: string; withContent: boolean; sensitive: boolean; notSent: boolean };
const NO_FILTERS: Filters = { decision: "", accountType: "", client: "", userName: "", kind: "", q: "", withContent: false, sensitive: false, notSent: false };

const decisionLabel = (d: string) => getMessage().AI_INTERACTIONS_DECISION_LABELS[d] || d;
const accountLabel = (a: string) => getMessage().AI_INTERACTIONS_ACCOUNT_LABELS[a] || a;

const DECISION_TONE: Record<string, string> = {
	blocked: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	redacted: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	"warned-sent": "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
	warned: "bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
	allowed: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[180px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{getMessage().AI_INTERACTIONS_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function Breakdown({ title, items, onPick, id }: { title: string; items: { key: string; label: string; count: number; flagged?: number }[]; onPick: (key: string) => void; id?: string }) {
	const m = getMessage();
	return (
		<Panel id={id} title={title}>
			{items.length ? (
				<ul className="space-y-1.5 text-sm">
					{items.map((item) => (
						<li key={item.key} className="flex items-center justify-between gap-2">
							<button type="button" onClick={() => onPick(item.key)} className="truncate text-left text-stone-800 hover:underline dark:text-stone-200">
								{item.label}
							</button>
							<span className="tabular-nums text-stone-500 dark:text-stone-400">
								{item.count.toLocaleString()}
								{item.flagged ? <span className="ml-1 text-amber-700 dark:text-amber-400">({item.flagged})</span> : null}
							</span>
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_NONE_FOUND}</p>
			)}
		</Panel>
	);
}

function ContentDialog({ eventId, onClose }: { eventId: string | null; onClose: () => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ loading: boolean; error: string; content: InteractionContent | null }>({ loading: false, error: "", content: null });

	useEffect(() => {
		if (!eventId) return;
		let live = true;
		setState({ loading: true, error: "", content: null });
		fetch("/api/compliance/ai-interactions/content", {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			body: JSON.stringify({ eventId }),
		})
			.then(async (res) => {
				const body = (await res.json().catch(() => ({}))) as { data?: InteractionContent; err?: string };
				if (!live) return;
				if (!res.ok || !body.data) setState({ loading: false, error: body.err || m.AI_INTERACTIONS_CONTENT_FAILED, content: null });
				else setState({ loading: false, error: "", content: body.data });
			})
			.catch(() => live && setState({ loading: false, error: m.AI_INTERACTIONS_CONTENT_FAILED, content: null }));
		return () => {
			live = false;
		};
	}, [eventId, m.AI_INTERACTIONS_CONTENT_FAILED]);

	const block = "max-h-72 overflow-y-auto whitespace-pre-wrap wrap-break-word rounded-md border border-stone-200 bg-stone-50 p-3 font-mono text-xs text-stone-800 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200";
	return (
		<Dialog open={!!eventId} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-3xl">
				<DialogHeader>
					<DialogTitle>{m.AI_INTERACTIONS_CONTENT_TITLE}</DialogTitle>
					<DialogDescription>{m.AI_INTERACTIONS_CONTENT_MASKED_NOTE}</DialogDescription>
				</DialogHeader>
				{state.loading ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_CONTENT_LOADING}</p>
				) : state.error ? (
					<p className="text-sm text-red-600 dark:text-red-400">{state.error}</p>
				) : state.content ? (
					<div className="flex flex-col gap-3">
						<div>
							<h3 className="mb-1 text-xs font-semibold text-stone-600 dark:text-stone-300">{m.AI_INTERACTIONS_CONTENT_PROMPT}</h3>
							<pre className={block}>{state.content.prompt}</pre>
						</div>
						<div>
							<h3 className="mb-1 text-xs font-semibold text-stone-600 dark:text-stone-300">{m.AI_INTERACTIONS_CONTENT_RESPONSE}</h3>
							{state.content.response ? (
								<pre className={block}>{state.content.response}</pre>
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_CONTENT_RESPONSE_NONE}</p>
							)}
						</div>
						{state.content.truncated ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.AI_INTERACTIONS_CONTENT_TRUNCATED}</p> : null}
					</div>
				) : null}
				<div className="flex justify-end">
					<Button size="sm" variant="outline" onClick={onClose}>
						{m.AI_INTERACTIONS_CLOSE}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function InteractionsTable({ rows, onPick, onOpen }: { rows: InteractionRow[]; onPick: (key: keyof Filters, value: string) => void; onOpen: (eventId: string) => void }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_NONE_FOUND}</p>;
	const chip = "rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700";
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_WHEN}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_WHO}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_APP}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_PROMPT}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_DATA}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_DECISION}</th>
						<th className="py-2 pr-3 font-medium">{m.AI_INTERACTIONS_COL_CONTENT}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr key={r.eventId} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.occurredAt)}</td>
							<td className="py-2 pr-3">
								<EntityLink kind="person" name={r.userName} isolate />
								<div className="text-xs text-stone-500 dark:text-stone-400">{accountLabel(r.accountType)}</div>
							</td>
							<td className="py-2 pr-3">
								<button type="button" onClick={() => onPick("client", r.client)} className="hover:underline">
									{clientLabel(r.client)}
								</button>
								{r.model ? <div className="text-xs text-stone-500 dark:text-stone-400">{r.model}</div> : null}
							</td>
							<td className="whitespace-nowrap py-2 pr-3 text-xs text-stone-600 dark:text-stone-300">
								{m.AI_INTERACTIONS_CHARS(r.promptLength)}
								{r.attachmentCount ? <div>{m.AI_INTERACTIONS_FILES(r.attachmentCount, r.attachmentTypes.join(", "))}</div> : null}
							</td>
							<td className="py-2 pr-3">
								<div className="flex flex-wrap gap-1">
									{r.kinds.map((k) => (
										<button key={k} type="button" onClick={() => onPick("kind", k)} className={chip}>
											{k}
										</button>
									))}
								</div>
							</td>
							<td className="py-2 pr-3">
								<span className={`inline-flex w-fit rounded-sm px-1.5 py-0.5 text-xs font-medium ${DECISION_TONE[r.decision] || DECISION_TONE.allowed}`}>
									{decisionLabel(r.decision)}
								</span>
								{!r.sent ? <div className="text-[11px] text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_NOT_SENT_BADGE}</div> : null}
							</td>
							<td className="py-2 pr-3">
								{r.hasPrompt || r.hasResponse ? (
									<button
										type="button"
										title={m.AI_INTERACTIONS_VIEW_CONTENT_HINT}
										onClick={() => onOpen(r.eventId)}
										className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400"
									>
										<FileText className="h-3.5 w-3.5" />
										{m.AI_INTERACTIONS_VIEW_CONTENT}
									</button>
								) : (
									<span className="text-xs text-stone-400 dark:text-stone-500">{m.AI_INTERACTIONS_NO_CONTENT}</span>
								)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function AiInteractions() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<InteractionsReport>();
	// SHIELD: workspace detail drawers — a person's name elsewhere in Compliance opens this page on them (?user=).
	const linkedUser = useSearchParams().get("user") || "";
	// SHIELD: drill-down (C5) — ?account= (company, personal, unknown) opens on that kind of account.
	const requestedAccount = useSearchParams().get("account") || "";
	const linkedAccount = ["company", "personal", "unknown"].includes(requestedAccount) ? requestedAccount : "";
	const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, ...(linkedUser ? { userName: linkedUser } : {}), ...(linkedAccount ? { accountType: linkedAccount } : {}) });
	useEffect(() => {
		if (linkedUser) setFilters((current) => (current.userName === linkedUser ? current : { ...current, userName: linkedUser }));
	}, [linkedUser]);
	// SHIELD: page standard — Interactions clears every filter; Personal accounts shows only those.
	const isOnly = (next: Filters) => (Object.keys(NO_FILTERS) as (keyof Filters)[]).every((k) => filters[k] === next[k]);
	const personalOnly: Filters = { ...NO_FILTERS, accountType: "personal" };
	const [search, setSearch] = useState("");
	const [exporting, setExporting] = useState<"" | "csv" | "json">("");
	const [includeContent, setIncludeContent] = useState(false);
	const [open, setOpen] = useState<string | null>(null);
	// SHIELD: drill-down (C11) — ?event=<id> opens one interaction in full.
	useEffect(() => {
		const id = new URLSearchParams(globalThis.location?.search || "").get("event");
		if (id && /^[A-Za-z0-9_-]{8,64}$/.test(id)) setOpen(id);
	}, []);
	// SHIELD: drill-down (C11) — a trend bar narrows the page's window to its bucket.
	const updateFilter = useRootStore(getUpdateFilter);

	const body = useCallback(
		(extra: Record<string, unknown> = {}) => {
			const scoped = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
			return JSON.stringify({ ...getFilterParamsForDashboard(filter), ...scoped, ...extra });
		},
		[filter, filters]
	);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		fireRequest({ body: body(), requestType: "POST", url: "/api/compliance/ai-interactions", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [body, filter, pingStatus]);

	const pick = (key: keyof Filters, value: string) => setFilters((current) => ({ ...current, [key]: current[key] === value ? "" : value }));

	const exportAs = async (format: "csv" | "json") => {
		setExporting(format);
		try {
			await downloadCsv("/api/compliance/ai-interactions/export", body({ format, includeContent }), `shield360-ai-interactions.${format === "json" ? "jsonl" : "csv"}`);
		} finally {
			setExporting("");
		}
	};

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{m.AI_INTERACTIONS_LOAD_FAILED}</p>;

	const report = data as InteractionsReport | undefined;
	const s = report?.summary;
	const chips = (["client", "userName", "kind", "q"] as const).filter((key) => filters[key]);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<form
					onSubmit={(e) => {
						e.preventDefault();
						setFilters((f) => ({ ...f, q: search.trim() }));
					}}
				>
					<Input
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						onBlur={() => setFilters((f) => (f.q === search.trim() ? f : { ...f, q: search.trim() }))}
						placeholder={m.AI_INTERACTIONS_SEARCH_PLACEHOLDER}
						aria-label={m.AI_INTERACTIONS_SEARCH_LABEL}
						className="h-8 w-[240px] text-xs"
						maxLength={128}
					/>
				</form>
				<FilterSelect
					label={m.AI_INTERACTIONS_FILTER_DECISIONS}
					value={filters.decision}
					options={Object.keys(m.AI_INTERACTIONS_DECISION_LABELS).map((value) => ({ value, label: decisionLabel(value) }))}
					onChange={(v) => setFilters((f) => ({ ...f, decision: v }))}
				/>
				<FilterSelect
					label={m.AI_INTERACTIONS_FILTER_ACCOUNTS}
					value={filters.accountType}
					options={Object.keys(m.AI_INTERACTIONS_ACCOUNT_LABELS).map((value) => ({ value, label: accountLabel(value) }))}
					onChange={(v) => setFilters((f) => ({ ...f, accountType: v }))}
				/>
				<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
					<Checkbox checked={filters.withContent} onCheckedChange={(v) => setFilters((f) => ({ ...f, withContent: v === true }))} />
					{m.AI_INTERACTIONS_FILTER_WITH_CONTENT}
				</label>
				{chips.map((key) => (
					<button
						key={key}
						type="button"
						aria-label={m.AI_INTERACTIONS_CLEAR_FILTER}
						onClick={() => {
							if (key === "q") setSearch("");
							setFilters((f) => ({ ...f, [key]: "" }));
						}}
						className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
					>
						{key === "client" ? clientLabel(filters[key]) : filters[key]}
						<X className="h-3 w-3" />
					</button>
				))}
				<div className="ml-auto flex flex-wrap items-center gap-2">
					<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300" title={m.AI_INTERACTIONS_EXPORT_WITH_CONTENT_HINT}>
						<Checkbox checked={includeContent} onCheckedChange={(v) => setIncludeContent(v === true)} disabled={!s?.withContent} />
						{m.AI_INTERACTIONS_EXPORT_WITH_CONTENT}
					</label>
					<ExportButton onClick={() => exportAs("csv")} busy={exporting === "csv"} disabled={!s?.interactions || !!exporting} label={m.AI_INTERACTIONS_EXPORT_CSV} />
					<ExportButton onClick={() => exportAs("json")} busy={exporting === "json"} disabled={!s?.interactions || !!exporting} label={m.AI_INTERACTIONS_EXPORT_JSON} />
				</div>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
				<Tile onClick={() => setFilters(NO_FILTERS)} pressed={isOnly(NO_FILTERS)} label={m.AI_INTERACTIONS_TILE_INTERACTIONS} value={s?.interactions || 0} />
				<Tile href="#ai-interactions-people" label={m.AI_INTERACTIONS_TILE_PEOPLE} value={s?.people || 0} />
				<Tile onClick={() => setFilters({ ...NO_FILTERS, sensitive: true })} pressed={isOnly({ ...NO_FILTERS, sensitive: true })} label={m.AI_INTERACTIONS_TILE_SENSITIVE} value={s?.withSensitive || 0} hint={m.AI_INTERACTIONS_TILE_SENSITIVE_HINT} tone={s?.withSensitive ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={() => setFilters({ ...NO_FILTERS, notSent: true })} pressed={isOnly({ ...NO_FILTERS, notSent: true })} label={m.AI_INTERACTIONS_TILE_NOT_SENT} value={s?.notSent || 0} hint={m.AI_INTERACTIONS_TILE_NOT_SENT_HINT} />
				<Tile onClick={() => setFilters(personalOnly)} pressed={isOnly(personalOnly)} label={m.AI_INTERACTIONS_TILE_PERSONAL} value={s?.personal || 0} hint={m.AI_INTERACTIONS_TILE_PERSONAL_HINT} />
			</div>

			{!s?.interactions ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<MessagesSquare className="mx-auto h-8 w-8 text-stone-400 dark:text-stone-500" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.AI_INTERACTIONS_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
						{/* SHIELD: workspace isolation — the computer fleet is Security's page. */}
						{m.AI_INTERACTIONS_EMPTY_BODY}
					</p>
				</div>
			) : (
				<>
					<Panel title={m.AI_INTERACTIONS_PANEL_TREND}>
						<div className="h-56">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart
									data={(report?.trend || []).map((t) => ({ ...t, other: t.interactions - t.withSensitive }))}
									className="cursor-pointer"
									onClick={(state) => {
										const bucket = String((state as { activeLabel?: string } | null)?.activeLabel ?? "");
										const start = new Date(bucket.includes("T") ? bucket : `${bucket.replace(" ", "T")}${bucket.length <= 10 ? "T00:00:00" : ""}Z`);
										if (!bucket || !Number.isFinite(start.getTime())) return;
										const width = bucket.length <= 10 ? 86_400_000 : 3_600_000;
										updateFilter("timeLimit.type", "CUSTOM", { start, end: new Date(start.getTime() + width - 1) });
									}}
								>
									<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
									<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
									<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
									<Tooltip />
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="withSensitive" name={m.AI_INTERACTIONS_SERIES_SENSITIVE} stackId="a" fill={SERIES.sensitive} />
									<Bar dataKey="other" name={m.AI_INTERACTIONS_SERIES_ALL} stackId="a" fill={SERIES.all} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</Panel>

					<div className="grid gap-4 lg:grid-cols-3">
						<Breakdown
							title={m.AI_INTERACTIONS_PANEL_APPS}
							items={(report?.byApp || []).map((a) => ({ key: a.client, label: clientLabel(a.client), count: a.interactions, flagged: a.withSensitive }))}
							onPick={(v) => pick("client", v)}
						/>
						<Breakdown
							id="ai-interactions-people"
							title={m.AI_INTERACTIONS_PANEL_PEOPLE}
							items={(report?.byPerson || []).map((p) => ({ key: p.userName, label: p.userName, count: p.interactions, flagged: p.withSensitive }))}
							onPick={(v) => pick("userName", v)}
						/>
						<Breakdown
							title={m.AI_INTERACTIONS_PANEL_KINDS}
							items={(report?.byKind || []).map((k) => ({ key: k.kind, label: k.kind, count: k.interactions }))}
							onPick={(v) => pick("kind", v)}
						/>
					</div>

					<Panel
						title={m.AI_INTERACTIONS_PANEL_RECORDS}
						actions={report?.truncated ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_TRUNCATED}</span> : undefined}
					>
						<InteractionsTable rows={report?.rows || []} onPick={pick} onOpen={setOpen} />
					</Panel>
				</>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_INTERACTIONS_FOOTNOTE}</p>
			<ContentDialog eventId={open} onClose={() => setOpen(null)} />
		</div>
	);
}
