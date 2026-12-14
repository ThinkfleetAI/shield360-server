"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import { docsPageUrl } from "@/constants/documentation-links";
import getMessage from "@/constants/messages";
import {
	ASSURANCE_LEVELS,
	INBOUND_DECISIONS,
	INBOUND_LIMITS,
	INBOUND_MODES,
	INBOUND_STATUSES,
	MIN_ASSURANCE_LEVELS,
	type InboundDecisionRow,
	type InboundMode,
	type MinAssurance,
	type InboundPolicy,
	type InboundSummary,
	type OperatorSeen,
} from "@/lib/platform/inbound-agents/types";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, SELECT_CLASSES, TABLE, TD, TH, THEAD, callAuthz, when } from "./shared";

// SHIELD: inbound agents — Security → Agent authorization → Inbound agents.
// Other organisations' agents that call this environment's own APIs and MCP
// servers with an agent passport: the receiver policy the SDK verifiers
// follow, the operators seen, the inbound decision log with its export, and
// how to install the verifier. Presentation only: every route checks the
// caller's permission and environment again.

type Overview = {
	policy: InboundPolicy;
	updatedAt: string | null;
	summary: InboundSummary;
	operators: OperatorSeen[];
	summaryDays: number;
	retentionDays: number;
	canManage: boolean;
	canExport: boolean;
};

type LogPage = {
	records: InboundDecisionRow[];
	total: number;
	page: number;
	pageSize: number;
	operators: { id: string; name: string }[];
	agents: { id: string; name: string }[];
	canExport: boolean;
};

type Filters = { status: string; decision: string; assurance: string; operator: string; agent: string; from: string; to: string };
const NO_FILTERS: Filters = { status: "", decision: "", assurance: "", operator: "", agent: "", from: "", to: "" };

const DOCS_PAGE = "latest/shield360/inbound-agents";

/** The filters as the routes read them: dates as the start and end of the chosen local days. */
function queryOf(filters: Filters, extra: Record<string, string> = {}): string {
	const params = new URLSearchParams();
	for (const key of ["status", "decision", "assurance", "operator", "agent"] as const) if (filters[key]) params.set(key, filters[key]);
	if (filters.from) params.set("from", new Date(`${filters.from}T00:00:00`).toISOString());
	if (filters.to) params.set("to", new Date(`${filters.to}T23:59:59.999`).toISOString());
	for (const [k, v] of Object.entries(extra)) params.set(k, v);
	return params.toString();
}

const operatorsText = (ops: string[]) => ops.join("\n");
const operatorsOf = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((t) => t.trim())
		.filter(Boolean);

function ErrorBox({ message, onRetry }: { message: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div className="flex items-center gap-3 rounded-md border border-red-200 p-3 text-sm text-red-700 dark:border-red-900 dark:text-red-300" role="alert">
			{message}
			<Button size="sm" variant="outline" onClick={onRetry}>
				{m.AGENT_AUTHZ_RETRY}
			</Button>
		</div>
	);
}

function PolicyEditor({ overview, canEdit, onSaved }: { overview: Overview; canEdit: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState<InboundPolicy>(overview.policy);
	const [operators, setOperators] = useState(operatorsText(overview.policy.operators));
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setDraft(overview.policy);
		setOperators(operatorsText(overview.policy.operators));
	}, [overview.policy]);

	const next = { ...draft, operators: operatorsOf(operators) };
	const changed = JSON.stringify(next) !== JSON.stringify(overview.policy);

	const save = async () => {
		setSaving(true);
		try {
			await callAuthz("/api/inbound-agents", { method: "PUT", body: JSON.stringify(next) });
			toast.success(m.INBOUND_AGENTS_SAVED);
			onSaved();
		} catch (e) {
			toast.error((e as Error).message || m.INBOUND_AGENTS_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const toggle = (key: "requireAgent" | "requireOnBehalfOf" | "online", label: string, hint: string) => (
		<label className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-100">
			<input type="checkbox" className="mt-1" checked={draft[key]} disabled={!canEdit} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.checked }))} />
			<span>
				{label}
				<span className={`block ${MUTED}`}>{hint}</span>
			</span>
		</label>
	);

	return (
		<section className={SECTION_CLASSES} aria-labelledby="inbound-policy">
			<h3 id="inbound-policy" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.INBOUND_AGENTS_POLICY_TITLE}
			</h3>
			<p className={MUTED}>{m.INBOUND_AGENTS_POLICY_HINT}</p>
			<label className="flex max-w-xs flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				{m.INBOUND_AGENTS_MODE}
				<select className={SELECT_CLASSES} value={draft.mode} disabled={!canEdit} onChange={(e) => setDraft((d) => ({ ...d, mode: e.target.value as InboundMode }))}>
					{INBOUND_MODES.map((mode) => (
						<option key={mode} value={mode}>
							{m.INBOUND_AGENTS_MODE_LABELS[mode]}
						</option>
					))}
				</select>
			</label>
			<p className={MUTED}>{m.INBOUND_AGENTS_MODE_HINTS[draft.mode]}</p>
			{toggle("requireAgent", m.INBOUND_AGENTS_REQUIRE_AGENT, m.INBOUND_AGENTS_REQUIRE_AGENT_HINT)}
			<label className="flex max-w-xs flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				{m.INBOUND_AGENTS_MIN_ASSURANCE}
				<select
					className={SELECT_CLASSES}
					value={draft.minAssurance}
					disabled={!canEdit}
					onChange={(e) => setDraft((d) => ({ ...d, minAssurance: e.target.value as MinAssurance }))}
				>
					{MIN_ASSURANCE_LEVELS.map((level) => (
						<option key={level} value={level}>
							{m.INBOUND_AGENTS_MIN_ASSURANCE_LABELS[level]}
						</option>
					))}
				</select>
			</label>
			<ul className={`${MUTED} list-disc pl-4`}>
				{ASSURANCE_LEVELS.slice()
					.reverse()
					.map((level) => (
						<li key={level}>
							<span className="font-medium">{m.INBOUND_AGENTS_ASSURANCE_LABELS[level]}</span>: {m.INBOUND_AGENTS_ASSURANCE_HINTS[level]}
						</li>
					))}
				<li>{m.INBOUND_AGENTS_MIN_ASSURANCE_NONE_HINT}</li>
			</ul>
			{toggle("requireOnBehalfOf", m.INBOUND_AGENTS_REQUIRE_OBO, m.INBOUND_AGENTS_REQUIRE_OBO_HINT)}
			{toggle("online", m.INBOUND_AGENTS_ONLINE, m.INBOUND_AGENTS_ONLINE_HINT)}
			<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				{m.INBOUND_AGENTS_OPERATORS}
				<textarea
					className={`${INPUT} h-24 py-1 font-mono`}
					value={operators}
					disabled={!canEdit}
					placeholder={m.INBOUND_AGENTS_OPERATORS_PLACEHOLDER}
					onChange={(e) => setOperators(e.target.value)}
				/>
				<span className={MUTED}>{m.INBOUND_AGENTS_OPERATORS_HINT(INBOUND_LIMITS.operators)}</span>
			</label>
			<div className="flex items-center gap-3">
				<Button size="sm" disabled={!canEdit || !changed || saving} onClick={save}>
					{saving ? m.INBOUND_AGENTS_SAVING : m.INBOUND_AGENTS_SAVE}
				</Button>
				{!canEdit && <span className={MUTED}>{m.INBOUND_AGENTS_READ_ONLY}</span>}
				{overview.updatedAt && <span className={MUTED}>{m.INBOUND_AGENTS_UPDATED(when(overview.updatedAt))}</span>}
			</div>
		</section>
	);
}

function OperatorsSeen({ overview }: { overview: Overview }) {
	const m = getMessage();
	return (
		<section className={SECTION_CLASSES} aria-labelledby="inbound-operators">
			<h3 id="inbound-operators" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.INBOUND_AGENTS_OPERATORS_SEEN(overview.summaryDays)}
			</h3>
			{!overview.operators.length ? (
				<p className={MUTED}>{m.INBOUND_AGENTS_OPERATORS_NONE}</p>
			) : (
				<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.INBOUND_AGENTS_COL_OPERATOR}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_DOMAIN}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_CHECKS}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_DENIED}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_ASSURANCE}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_LAST_SEEN}</th>
							</tr>
						</thead>
						<tbody>
							{overview.operators.map((o) => {
								const allowed = !overview.policy.operators.length || overview.policy.operators.includes(o.id) || (!!o.domain && overview.policy.operators.includes(o.domain));
								return (
									<tr key={o.id} className={ROW}>
										<td className={TD}>
											{o.name || o.id}
											<div className={`${MUTED} font-mono`}>{o.id}</div>
										</td>
										<td className={TD}>
											{o.domain || <span className={MUTED}>{m.INBOUND_AGENTS_NO_DOMAIN}</span>}
											{!allowed && (
												<div>
													<Chip tone="warn">{m.INBOUND_AGENTS_NOT_ALLOWED}</Chip>
												</div>
											)}
										</td>
										<td className={TD}>{o.checks}</td>
										<td className={TD}>{o.denied}</td>
										<td className={`${TD} whitespace-nowrap`}>{m.INBOUND_AGENTS_ASSURANCE_COUNTS(o.assurance.delegated, o.assurance.named, o.assurance.unverified)}</td>
										<td className={`${TD} whitespace-nowrap`}>{when(o.lastSeenAt)}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

const decisionTone = (r: InboundDecisionRow): "ok" | "warn" | "bad" => (r.blocked ? "bad" : r.decision === "deny" ? "warn" : "ok");
const assuranceTone = (a: string): "ok" | "warn" | "neutral" => (a === "delegated" ? "ok" : a === "unverified" ? "warn" : "neutral");
const statusTone = (s: string): "ok" | "bad" | "neutral" => (s === "verified" ? "ok" : s === "invalid" ? "bad" : "neutral");

function DecisionLog() {
	const m = getMessage();
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [page, setPage] = useState(1);
	const [data, setData] = useState<LogPage | null>(null);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setFailed(null);
		try {
			setData(await callAuthz<LogPage>(`/api/inbound-agents/log?${queryOf(filters, { page: String(page) })}`));
		} catch (e) {
			setFailed((e as Error).message || m.INBOUND_AGENTS_LOG_FAILED);
		} finally {
			setLoading(false);
		}
	}, [filters, page, m.INBOUND_AGENTS_LOG_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const set = (key: keyof Filters, value: string) => {
		setFilters((f) => ({ ...f, [key]: value }));
		setPage(1);
	};
	const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
	const filtered = useMemo(() => Object.values(filters).some(Boolean), [filters]);
	const invalidPeriod = !!filters.from && !!filters.to && filters.from > filters.to;
	const select = (key: keyof Filters, label: string, options: { value: string; label: string }[], width = "w-40") => (
		<label className={`flex ${width} flex-col gap-1 text-xs text-stone-600 dark:text-stone-300`}>
			{label}
			<select className={SELECT_CLASSES} value={filters[key]} onChange={(e) => set(key, e.target.value)}>
				<option value="">{m.INBOUND_AGENTS_FILTER_ANY}</option>
				{options.map((o) => (
					<option key={o.value} value={o.value}>
						{o.label}
					</option>
				))}
			</select>
		</label>
	);

	return (
		<section className={SECTION_CLASSES} aria-labelledby="inbound-log">
			<h3 id="inbound-log" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.INBOUND_AGENTS_LOG_TITLE}
			</h3>
			<p className={MUTED}>{m.INBOUND_AGENTS_LOG_HINT}</p>
			<div className="flex flex-wrap items-end gap-2">
				{select(
					"status",
					m.INBOUND_AGENTS_COL_STATUS,
					INBOUND_STATUSES.map((s) => ({ value: s, label: m.INBOUND_AGENTS_STATUS_LABELS[s] })),
					"w-32"
				)}
				{select(
					"decision",
					m.INBOUND_AGENTS_COL_DECISION,
					INBOUND_DECISIONS.map((d) => ({ value: d, label: m.INBOUND_AGENTS_DECISION_LABELS[d] })),
					"w-32"
				)}
				{select(
					"assurance",
					m.INBOUND_AGENTS_COL_ASSURANCE,
					ASSURANCE_LEVELS.map((a) => ({ value: a, label: m.INBOUND_AGENTS_ASSURANCE_LABELS[a] })),
					"w-32"
				)}
				{select("operator", m.INBOUND_AGENTS_COL_OPERATOR, (data?.operators ?? []).map((o) => ({ value: o.id, label: o.name })))}
				{select("agent", m.INBOUND_AGENTS_COL_AGENT, (data?.agents ?? []).map((a) => ({ value: a.id, label: a.name })))}
				<label className="flex w-40 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.INBOUND_AGENTS_FILTER_FROM}
					<Input type="date" className="h-9" value={filters.from} onChange={(e) => set("from", e.target.value)} />
				</label>
				<label className="flex w-40 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.INBOUND_AGENTS_FILTER_TO}
					<Input type="date" className="h-9" value={filters.to} onChange={(e) => set("to", e.target.value)} />
				</label>
				<Button
					size="sm"
					variant="ghost"
					disabled={!filtered}
					onClick={() => {
						setFilters(NO_FILTERS);
						setPage(1);
					}}
				>
					{m.INBOUND_AGENTS_FILTER_CLEAR}
				</Button>
				{data?.canExport && (
					<div className="ml-auto flex items-center gap-2" title={m.INBOUND_AGENTS_EXPORT_HINT(INBOUND_LIMITS.exportRecords)}>
						{(["csv", "json"] as const).map((format) => {
							const label = format === "csv" ? m.INBOUND_AGENTS_EXPORT_CSV : m.INBOUND_AGENTS_EXPORT_JSON;
							return invalidPeriod || !data.total ? (
								<Button key={format} size="sm" variant="outline" disabled>
									{label}
								</Button>
							) : (
								<Button key={format} size="sm" variant="outline" asChild>
									<a href={`/api/inbound-agents/log/export?${queryOf(filters, { format })}`} download>
										{label}
									</a>
								</Button>
							);
						})}
					</div>
				)}
			</div>
			{data?.canExport && data.total > INBOUND_LIMITS.exportRecords && <p className={MUTED}>{m.INBOUND_AGENTS_EXPORT_TRUNCATED(INBOUND_LIMITS.exportRecords)}</p>}

			{failed ? (
				<ErrorBox message={failed} onRetry={load} />
			) : !data ? (
				<p className={MUTED}>{m.INBOUND_AGENTS_LOADING}</p>
			) : !data.records.length ? (
				<p className={MUTED}>{filtered ? m.INBOUND_AGENTS_LOG_NO_MATCH : m.INBOUND_AGENTS_LOG_EMPTY}</p>
			) : (
				<div className={`overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800 ${loading ? "opacity-60" : ""}`}>
					<table className={TABLE}>
						<thead className={THEAD}>
							<tr>
								<th className={TH}>{m.INBOUND_AGENTS_COL_WHEN}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_STATUS}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_DECISION}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_AGENT}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_OPERATOR}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_ON_BEHALF_OF}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_SCOPES}</th>
								<th className={TH}>{m.INBOUND_AGENTS_COL_ROUTE}</th>
							</tr>
						</thead>
						<tbody>
							{data.records.map((r) => (
								<tr key={r.id} className={ROW}>
									<td className={`${TD} whitespace-nowrap`}>{when(r.checkedAt)}</td>
									<td className={TD}>
										<Chip tone={statusTone(r.status)}>{m.INBOUND_AGENTS_STATUS_LABELS[r.status] ?? r.status}</Chip>
									</td>
									<td className={TD}>
										<Chip tone={decisionTone(r)} title={r.reason}>
											{r.blocked ? m.INBOUND_AGENTS_BLOCKED : (m.INBOUND_AGENTS_DECISION_LABELS[r.decision] ?? r.decision)}
										</Chip>
										{r.reason && <div className={`mt-1 font-mono ${MUTED}`}>{r.reason}</div>}
									</td>
									<td className={TD}>
										{r.agentName || r.agentId || <span className={MUTED}>{m.INBOUND_AGENTS_NONE}</span>}
										{r.agentStatus && <div className={MUTED}>{m.INBOUND_AGENTS_AGENT_FACTS(m.INBOUND_AGENTS_AGENT_STATUS_LABELS[r.agentStatus] ?? r.agentStatus, r.agentRisk, r.agentEnvironment)}</div>}
										{r.agentOwnerDomain && <div className={MUTED}>{m.INBOUND_AGENTS_AGENT_OWNER(r.agentOwnerDomain)}</div>}
										{r.agentReviewedAt && <div className={MUTED}>{m.INBOUND_AGENTS_AGENT_REVIEWED(when(r.agentReviewedAt))}</div>}
										{r.passportId && <div className={`${MUTED} font-mono`}>{m.INBOUND_AGENTS_PASSPORT(r.passportId)}</div>}
										{r.via === "web-bot-auth" && (
											<div className="mt-1">
												<Chip tone="neutral" title={r.signatureAgent || undefined}>{m.INBOUND_AGENTS_VIA_WEB_BOT_AUTH}</Chip>
												{r.signatureKeyId && <div className={`${MUTED} font-mono`}>{m.INBOUND_AGENTS_SIGNATURE_KEY(r.signatureKeyId)}</div>}
											</div>
										)}
									</td>
									<td className={TD}>
										{r.operatorName || r.operatorId || <span className={MUTED}>{m.INBOUND_AGENTS_NONE}</span>}
										{r.operatorDomain && <div className={MUTED}>{r.operatorDomain}</div>}
									</td>
									<td className={TD}>
										{r.onBehalfOfId ? (
											<>
												{r.assurance && (
													<div>
														<Chip tone={assuranceTone(r.assurance)} title={m.INBOUND_AGENTS_ASSURANCE_HINTS[r.assurance]}>
															{m.INBOUND_AGENTS_ASSURANCE_LABELS[r.assurance]}
														</Chip>
													</div>
												)}
												<span className="font-mono">{r.onBehalfOfId}</span>
												{r.onBehalfOfDomain && <div className={MUTED}>{r.onBehalfOfDomain}</div>}
												{r.mandateId && <div className={`${MUTED} font-mono`}>{m.INBOUND_AGENTS_MANDATE(r.mandateId, r.mandateExpiresAt ? when(r.mandateExpiresAt) : "")}</div>}
											</>
										) : (
											<span className={MUTED}>{m.INBOUND_AGENTS_NONE}</span>
										)}
									</td>
									<td className={`${TD} max-w-xs font-mono`}>{r.scopes.length ? r.scopes.join(" ") : <span className={MUTED}>{m.INBOUND_AGENTS_NONE}</span>}</td>
									<td className={`${TD} font-mono`}>
										{r.method} {r.route}
										{r.receiver && <div className={MUTED}>{r.receiver}</div>}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			{data && data.total > 0 && (
				<div className="flex items-center justify-between gap-2">
					<span className={MUTED}>{m.INBOUND_AGENTS_PAGE(data.page, pages, data.total)}</span>
					<div className="flex gap-2">
						<Button size="sm" variant="outline" disabled={loading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
							{m.INBOUND_AGENTS_PREVIOUS}
						</Button>
						<Button size="sm" variant="outline" disabled={loading || page >= pages} onClick={() => setPage((p) => p + 1)}>
							{m.INBOUND_AGENTS_NEXT}
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}

function Setup() {
	const m = getMessage();
	const [origin, setOrigin] = useState("");
	useEffect(() => setOrigin(window.location.origin), []);
	const snippet = m.INBOUND_AGENTS_SETUP_SNIPPET(origin || "https://app.shield360.ai");
	return (
		<section className={SECTION_CLASSES} aria-labelledby="inbound-setup">
			<h3 id="inbound-setup" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.INBOUND_AGENTS_SETUP_TITLE}
			</h3>
			<p className={MUTED}>{m.INBOUND_AGENTS_SETUP_HINT}</p>
			<pre className="overflow-x-auto rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-800 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-100">
				<code>{snippet}</code>
			</pre>
			<div className="flex flex-wrap items-center gap-3 text-xs">
				<Button
					size="sm"
					variant="outline"
					onClick={() =>
						navigator.clipboard
							.writeText(snippet)
							.then(() => toast.success(m.INBOUND_AGENTS_SETUP_COPIED))
							.catch(() => toast.error(m.INBOUND_AGENTS_SETUP_COPY_FAILED))
					}
				>
					{m.INBOUND_AGENTS_SETUP_COPY}
				</Button>
				<a className="text-stone-700 underline underline-offset-2 dark:text-stone-200" href="/settings/api-keys">
					{m.INBOUND_AGENTS_SETUP_API_KEYS}
				</a>
				<a className="text-stone-700 underline underline-offset-2 dark:text-stone-200" href={docsPageUrl(DOCS_PAGE)} target="_blank" rel="noreferrer">
					{m.INBOUND_AGENTS_SETUP_DOCS}
				</a>
			</div>
		</section>
	);
}

export default function InboundAgents() {
	const m = getMessage();
	const demo = useDemoReadOnly();
	const [overview, setOverview] = useState<Overview | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setOverview(await callAuthz<Overview>("/api/inbound-agents"));
		} catch (e) {
			setFailed((e as Error).message || m.INBOUND_AGENTS_LOAD_FAILED);
		}
	}, [m.INBOUND_AGENTS_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) return <ErrorBox message={failed} onRetry={load} />;
	if (!overview) return <p className={MUTED}>{m.INBOUND_AGENTS_LOADING}</p>;

	const s = overview.summary;
	const chips: [string, number, "neutral" | "warn" | "bad"][] = [
		[m.INBOUND_AGENTS_SUMMARY_TOTAL, s.total, "neutral"],
		[m.INBOUND_AGENTS_STATUS_LABELS.verified, s.verified, "neutral"],
		[m.INBOUND_AGENTS_STATUS_LABELS.absent, s.absent, "neutral"],
		[m.INBOUND_AGENTS_STATUS_LABELS.invalid, s.invalid, s.invalid ? "warn" : "neutral"],
		[m.INBOUND_AGENTS_SUMMARY_DENIED, s.denied, s.denied ? "warn" : "neutral"],
		[m.INBOUND_AGENTS_BLOCKED, s.blocked, s.blocked ? "bad" : "neutral"],
	];

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-700 dark:text-stone-300">{m.INBOUND_AGENTS_INTRO}</p>
			<div className="flex flex-wrap items-center gap-2">
				<span className={MUTED}>{m.INBOUND_AGENTS_SUMMARY_WINDOW(overview.summaryDays)}</span>
				{chips.map(([label, n, tone]) => (
					<Chip key={label} tone={tone}>
						{label}: {n}
					</Chip>
				))}
			</div>
			{!s.total && <p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">{m.INBOUND_AGENTS_EMPTY}</p>}
			<PolicyEditor overview={overview} canEdit={overview.canManage && !demo} onSaved={load} />
			<OperatorsSeen overview={overview} />
			<DecisionLog />
			<Setup />
			<p className={MUTED}>{m.INBOUND_AGENTS_RETENTION(overview.retentionDays)}</p>
		</div>
	);
}
