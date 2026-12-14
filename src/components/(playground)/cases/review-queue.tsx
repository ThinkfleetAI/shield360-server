"use client";

/**
 * SHIELD: Security → Cases → Review queue.
 *
 * The reviewer inbox (sampled AI interactions and guard decisions awaiting a
 * review, and the open cases given to the reviewer or nobody — breached
 * first, then riskiest), the sampling policies that fill it, and what reviews
 * teach about each policy and detection rule. An interaction's content opens
 * only where the organisation stores content and the reviewer may read
 * requests; otherwise the review is of its metadata. Every content read and
 * reveal is recorded on the server.
 */

import Link from "next/link";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Lock, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import {
	REVIEW_LIMITS,
	REVIEW_OUTCOMES,
	type CaseFlags,
	type ContentResult,
	type QueueEntry,
	type ReviewItemView,
	type ReviewOutcome,
	type ReviewSource,
	type SamplingPolicyView,
	type TuningRow,
} from "@/lib/platform/cases/types";
import { formatDateTime } from "@/utils/date";
import { CaseSeverityBadge, CaseStatusBadge, DueText, SubjectReveal, casesApi } from "./parts";
import { cn } from "@/lib/utils";

type QueueData = CaseFlags & { queue: QueueEntry[] };
type PolicyData = CaseFlags & { policies: SamplingPolicyView[]; storesContent: boolean };
type StatsData = { tuning: TuningRow[]; reviewed: ReviewItemView[] };

const TABS = ["inbox", "policies", "tuning"] as const;
type Tab = (typeof TABS)[number];

function Facts({ item }: { item: ReviewItemView }) {
	const m = getMessage();
	const f = item.facts;
	const parts = [
		f.model,
		f.service,
		f.tool,
		f.category ? m.CASE_CATEGORY_LABELS[f.category] || f.category : "",
		f.outcome ? m.REVIEW_GUARD_OUTCOME_LABELS[f.outcome] || f.outcome : "",
		f.kinds?.length ? f.kinds.join(", ") : "",
		f.inputTokens || f.outputTokens ? m.REVIEW_TOKENS(f.inputTokens ?? 0, f.outputTokens ?? 0) : "",
	].filter(Boolean);
	return <span className="text-xs text-stone-600 dark:text-stone-300">{parts.join(" · ")}</span>;
}

function ContentView({ item, canRead }: { item: ReviewItemView; canRead: boolean }) {
	const m = getMessage();
	const [content, setContent] = useState<ContentResult | null>(null);
	const [busy, setBusy] = useState(false);
	if (item.source !== "interactions") return <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_METADATA_ONLY_GUARD}</p>;
	if (!item.contentStored) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_METADATA_ONLY}</p>;
	if (!canRead) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_CONTENT_NOT_ALLOWED}</p>;
	if (!content) {
		return (
			<Button
				size="sm"
				variant="outline"
				className="w-fit"
				disabled={busy}
				onClick={async () => {
					setBusy(true);
					try {
						setContent(await casesApi<ContentResult>(`/api/cases/review/items/${encodeURIComponent(item.id)}/content`));
					} catch (err) {
						toast.error(err instanceof Error ? err.message : m.REVIEW_CONTENT_FAILED, { id: "review-content" });
					} finally {
						setBusy(false);
					}
				}}
			>
				{m.REVIEW_SHOW_CONTENT}
			</Button>
		);
	}
	if (!content.available) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_CONTENT_REASON[content.reason ?? "not_found"]}</p>;
	return (
		<div className="flex flex-col gap-2" data-testid="review-content">
			{content.fields.map((f) => (
				<div key={f.key} className="flex flex-col gap-0.5">
					<span className="font-mono text-xs text-stone-500 dark:text-stone-400">{f.key}</span>
					<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-stone-200 bg-stone-50 p-2 text-xs text-stone-800 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200">{f.text}</pre>
				</div>
			))}
		</div>
	);
}

function ItemPanel({ item, flags, onDone }: { item: ReviewItemView; flags: CaseFlags; onDone: () => void }) {
	const m = getMessage();
	const [outcome, setOutcome] = useState<ReviewOutcome | "">("");
	const [note, setNote] = useState("");
	const [openCase, setOpenCase] = useState(false);
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			const data = await casesApi<{ caseId: string | null }>(`/api/cases/review/items/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify({ outcome, note, openCase: outcome === "violation" && openCase }) });
			toast.success(data.caseId ? m.REVIEW_SAVED_WITH_CASE : m.REVIEW_SAVED, { id: "review" });
			onDone();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_SAVE_FAILED, { id: "review" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<Panel title={m.REVIEW_ITEM_PANEL_TITLE}>
			<div className="flex flex-col gap-3" data-testid="review-item">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
					<span className="text-xs tabular-nums text-stone-600 dark:text-stone-300">{formatDateTime(item.occurredAt)}</span>
					<Facts item={item} />
					<SubjectReveal target="review_item" id={item.id} alias={item.subjectAlias} subjectType={item.subjectType} canReveal={flags.canReveal} />
					<DueText dueAt={item.dueAt} breached={item.breached} />
				</div>
				<ContentView item={item} canRead={flags.canReadContent} />
				<div role="radiogroup" aria-label={m.REVIEW_OUTCOME} className="flex flex-wrap gap-1">
					{REVIEW_OUTCOMES.map((o) => (
						<button
							key={o}
							type="button"
							role="radio"
							aria-checked={outcome === o}
							disabled={busy}
							onClick={() => setOutcome(o)}
							className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
								outcome === o
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.REVIEW_OUTCOME_LABELS[o]}
						</button>
					))}
				</div>
				<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
					{m.CASE_FIELD_NOTE}
					<Textarea rows={2} className="text-sm" maxLength={REVIEW_LIMITS.note} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
				</label>
				{outcome === "violation" ? (
					<label className={`flex items-center gap-1.5 text-xs ${flags.canManage ? "text-stone-700 dark:text-stone-300" : "text-stone-400 dark:text-stone-500"}`}>
						<input type="checkbox" checked={openCase} disabled={!flags.canManage} onChange={(e) => setOpenCase(e.target.checked)} />
						{m.REVIEW_OPEN_CASE}
					</label>
				) : null}
				<DemoReadOnly>
					<Button size="sm" className="w-fit" disabled={busy || !outcome} onClick={save}>
						{m.REVIEW_RECORD}
					</Button>
				</DemoReadOnly>
			</div>
		</Panel>
	);
}

function Inbox({ selected, onSelect }: { selected: string; onSelect: (id: string) => void }) {
	const m = getMessage();
	const [load, reload] = useAlertsData<QueueData>("/api/cases/queue");
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { queue, ...flags } = load.data;
	const current = queue.find((e) => e.type === "review" && e.id === selected);
	return (
		<div className="flex flex-col gap-4">
			<Panel title={m.REVIEW_INBOX_TITLE(queue.length)}>
				{!queue.length ? (
					<Empty>{m.REVIEW_INBOX_EMPTY}</Empty>
				) : (
					<ul data-testid="review-inbox">
						{queue.map((e) => (
							<li key={`${e.type}:${e.id}`} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								{e.type === "case" ? (
									<Link href={`/cases?case=${encodeURIComponent(e.id)}`} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 hover:bg-stone-50 dark:hover:bg-stone-800/40">
										<span className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">{m.REVIEW_ENTRY_CASE}</span>
										<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{e.title}</span>
										<DueText dueAt={e.dueAt} breached={e.breached} />
										<CaseSeverityBadge severity={e.severity} />
										<CaseStatusBadge status={e.case.status} />
									</Link>
								) : (
									<button
										type="button"
										onClick={() => onSelect(e.id === selected ? "" : e.id)}
										aria-expanded={e.id === selected}
										className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${e.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
									>
										<span className="rounded-sm bg-sky-50 px-1.5 py-0.5 text-xs text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">{m.REVIEW_ENTRY_SAMPLE}</span>
										<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{e.title}</span>
										{e.subjectAlias ? <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{m.CASE_SUBJECT_ALIAS(m.CASE_SUBJECT_PERSON, e.subjectAlias)}</span> : null}
										<DueText dueAt={e.dueAt} breached={e.breached} />
										<CaseSeverityBadge severity={e.severity} />
									</button>
								)}
							</li>
						))}
					</ul>
				)}
			</Panel>
			{current && current.type === "review" ? (
				<ItemPanel
					key={current.id}
					item={current.item}
					flags={flags}
					onDone={() => {
						onSelect("");
						reload();
					}}
				/>
			) : null}
		</div>
	);
}

const EMPTY_POLICY = { name: "", source: "interactions" as ReviewSource, percent: "1", maxPerRun: "20", slaHours: "72", model: "", service: "", category: "", outcome: "", tool: "" };

function Policies() {
	const m = getMessage();
	const [load, reload] = useAlertsData<PolicyData>("/api/cases/review/policies");
	const [form, setForm] = useState(EMPTY_POLICY);
	const [busy, setBusy] = useState(false);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { policies, storesContent, canConfigure } = load.data;

	const act = async (url: string, init: RequestInit, done: string) => {
		setBusy(true);
		try {
			const data = await casesApi<{ created?: number }>(url, init);
			toast.success(typeof data?.created === "number" ? m.REVIEW_SAMPLED(data.created) : done, { id: "review-policy" });
			reload();
			return true;
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_SAVE_FAILED, { id: "review-policy" });
			return false;
		} finally {
			setBusy(false);
		}
	};
	const rate = Math.round(Number(form.percent) * 100);
	const filters = form.source === "interactions" ? { model: form.model, service: form.service } : { category: form.category, outcome: form.outcome, tool: form.tool };
	const create = async () => {
		const body = { name: form.name, source: form.source, ratePerTenThousand: rate, maxPerRun: Number(form.maxPerRun), slaHours: Number(form.slaHours), filters, enabled: true };
		if (await act("/api/cases/review/policies", { method: "POST", body: JSON.stringify(body) }, m.REVIEW_POLICY_SAVED)) setForm(EMPTY_POLICY);
	};
	const field = (key: keyof typeof EMPTY_POLICY, label: string, extra: Record<string, unknown> = {}) => (
		<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
			{label}
			<Input className="h-8 text-sm" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} {...extra} />
		</label>
	);

	return (
		<div className="flex flex-col gap-4">
			<p className={`rounded-md border p-3 text-xs ${storesContent ? "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-300" : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"}`}>
				{storesContent ? m.REVIEW_CONTENT_STORED_NOTE : m.REVIEW_CONTENT_NOT_STORED_NOTE}
			</p>
			<Panel title={m.REVIEW_POLICIES_TITLE(policies.length)}>
				{!policies.length ? (
					<Empty>{m.REVIEW_POLICIES_EMPTY}</Empty>
				) : (
					<ul className="divide-y divide-stone-100 dark:divide-stone-800" data-testid="review-policies">
						{policies.map((p) => (
							<li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
								<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{p.name}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_SOURCE_LABELS[p.source]}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_POLICY_RATE(p.ratePerTenThousand / 100, p.maxPerRun)}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">{p.lastRunAt ? m.REVIEW_POLICY_LAST_RUN(formatDateTime(p.lastRunAt)) : m.REVIEW_POLICY_NEVER_RUN}</span>
								{canConfigure ? (
									<DemoReadOnly>
										<div className="flex items-center gap-1">
											<label className="flex items-center gap-1 text-xs text-stone-700 dark:text-stone-300">
												<input type="checkbox" checked={p.enabled} disabled={busy} onChange={(e) => act(`/api/cases/review/policies/${encodeURIComponent(p.id)}`, { method: "PATCH", body: JSON.stringify({ enabled: e.target.checked }) }, m.REVIEW_POLICY_SAVED)} />
												{m.REVIEW_POLICY_ON}
											</label>
											<Button size="sm" variant="ghost" className="h-7 px-2" disabled={busy} title={m.REVIEW_POLICY_RUN} onClick={() => act(`/api/cases/review/policies/${encodeURIComponent(p.id)}/run`, { method: "POST" }, m.REVIEW_POLICY_SAVED)}>
												<Play className="h-3.5 w-3.5" aria-hidden />
												<span className="sr-only">{m.REVIEW_POLICY_RUN}</span>
											</Button>
											<Button size="sm" variant="ghost" className="h-7 px-2" disabled={busy} title={m.REVIEW_POLICY_DELETE} onClick={() => act(`/api/cases/review/policies/${encodeURIComponent(p.id)}`, { method: "DELETE" }, m.REVIEW_POLICY_DELETED)}>
												<Trash2 className="h-3.5 w-3.5" aria-hidden />
												<span className="sr-only">{m.REVIEW_POLICY_DELETE}</span>
											</Button>
										</div>
									</DemoReadOnly>
								) : (
									<span className="text-xs text-stone-500 dark:text-stone-400">{p.enabled ? m.REVIEW_POLICY_ON : m.REVIEW_POLICY_OFF}</span>
								)}
							</li>
						))}
					</ul>
				)}
			</Panel>
			{canConfigure ? (
				<Panel title={m.REVIEW_POLICY_NEW}>
					<div className="grid gap-3 sm:grid-cols-3" data-testid="review-policy-form">
						{field("name", m.REVIEW_POLICY_FIELD_NAME, { maxLength: REVIEW_LIMITS.name })}
						<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
							{m.REVIEW_POLICY_FIELD_SOURCE}
							<select className={cn(SELECT_CLASSES, "h-8 text-xs")} value={form.source} onChange={(e) => setForm((f) => ({ ...f, source: e.target.value as ReviewSource }))}>
								<option value="interactions">{m.REVIEW_SOURCE_LABELS.interactions}</option>
								<option value="guard_decisions">{m.REVIEW_SOURCE_LABELS.guard_decisions}</option>
							</select>
						</label>
						{field("percent", m.REVIEW_POLICY_FIELD_PERCENT, { type: "number", min: 0.01, max: 100, step: 0.01 })}
						{field("maxPerRun", m.REVIEW_POLICY_FIELD_MAX, { type: "number", min: REVIEW_LIMITS.perRunMin, max: REVIEW_LIMITS.perRunMax })}
						{field("slaHours", m.REVIEW_POLICY_FIELD_SLA, { type: "number", min: REVIEW_LIMITS.slaHoursMin, max: REVIEW_LIMITS.slaHoursMax })}
						{form.source === "interactions" ? (
							<>
								{field("model", m.REVIEW_POLICY_FIELD_MODEL)}
								{field("service", m.REVIEW_POLICY_FIELD_SERVICE)}
							</>
						) : (
							<>
								{field("category", m.REVIEW_POLICY_FIELD_CATEGORY)}
								{field("outcome", m.REVIEW_POLICY_FIELD_OUTCOME)}
								{field("tool", m.REVIEW_POLICY_FIELD_TOOL)}
							</>
						)}
						<div className="sm:col-span-3">
							<DemoReadOnly>
								<Button size="sm" disabled={busy || !form.name.trim() || !(rate >= REVIEW_LIMITS.rateMin && rate <= REVIEW_LIMITS.rateMax)} onClick={create}>
									{m.REVIEW_POLICY_ADD}
								</Button>
							</DemoReadOnly>
						</div>
					</div>
				</Panel>
			) : (
				<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
					<Lock className="h-3.5 w-3.5" />
					{m.REVIEW_POLICY_READ_ONLY}
				</p>
			)}
		</div>
	);
}

function Tuning() {
	const m = getMessage();
	const [load, reload] = useAlertsData<StatsData>("/api/cases/review/stats");
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { tuning } = load.data;
	return (
		<Panel title={m.REVIEW_TUNING_TITLE}>
			<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_TUNING_INTRO}</p>
			{!tuning.length ? (
				<Empty>{m.REVIEW_TUNING_EMPTY}</Empty>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm" data-testid="review-tuning">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="py-2 pr-3 font-medium">{m.REVIEW_TUNING_COL_WHAT}</th>
								<th className="py-2 pr-3 font-medium">{m.REVIEW_TUNING_COL_REVIEWED}</th>
								<th className="py-2 pr-3 font-medium">{m.REVIEW_OUTCOME_LABELS.compliant}</th>
								<th className="py-2 pr-3 font-medium">{m.REVIEW_OUTCOME_LABELS.violation}</th>
								<th className="py-2 pr-3 font-medium">{m.REVIEW_OUTCOME_LABELS.false_positive}</th>
								<th className="py-2 pr-3 font-medium">{m.REVIEW_TUNING_COL_SUGGESTION}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{tuning.map((r) => (
								<tr key={r.key} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
									<td className="py-2 pr-3">
										<span className="font-medium">{r.label}</span>
										<span className="ml-2 text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_TUNING_KIND_LABELS[r.kind]}</span>
									</td>
									<td className="py-2 pr-3 tabular-nums">{r.reviewed}</td>
									<td className="py-2 pr-3 tabular-nums">{r.compliant}</td>
									<td className="py-2 pr-3 tabular-nums">{r.violation}</td>
									<td className="py-2 pr-3 tabular-nums">
										{r.falsePositive}
										{r.falsePositiveRate !== null ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({Math.round(r.falsePositiveRate * 100)}%)</span> : null}
									</td>
									<td className="py-2 pr-3 text-xs">{m.REVIEW_TUNING_SUGGESTION_LABELS[r.suggestion]}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Panel>
	);
}

export default function ReviewQueue() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [tab, setTab] = useState<Tab>(() => (TABS as readonly string[]).includes(searchParams.get("tab") || "") ? (searchParams.get("tab") as Tab) : "inbox");
	const [selected, setSelected] = useState(() => searchParams.get("item") || "");
	const go = (next: Tab, item = "") => {
		setTab(next);
		setSelected(item);
		const q = new URLSearchParams(Object.entries({ tab: next === "inbox" ? "" : next, item }).filter(([, v]) => v)).toString();
		router.replace(q ? `/cases/review?${q}` : "/cases/review", { scroll: false });
	};
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.REVIEW_INTRO}</p>
			<div role="tablist" aria-label={m.SIDEBAR_REVIEW_QUEUE} className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				{TABS.map((t) => (
					<button
						key={t}
						type="button"
						role="tab"
						aria-selected={tab === t}
						onClick={() => go(t)}
						className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === t ? "border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
					>
						{m.REVIEW_TAB_LABELS[t]}
					</button>
				))}
			</div>
			{tab === "inbox" ? <Inbox selected={selected} onSelect={(id) => go("inbox", id)} /> : tab === "policies" ? <Policies /> : <Tuning />}
		</div>
	);
}
