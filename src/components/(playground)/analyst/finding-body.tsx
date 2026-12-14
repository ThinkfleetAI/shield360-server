"use client";

/**
 * One AI analyst finding: its summary (with a story's timeline, or the
 * dimensions a drift finding changed in), the evidence it rests on, how sure it
 * is, who it is about, the Useful / Noise feedback anyone who reads it may
 * give, and — for a viewer who may triage — the status actions. Shared by the Findings inbox and the
 * Investigation panel on an alert.
 */

import Link from "next/link";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { Ban, BadgeCheck, CheckCheck, CircleCheck, ExternalLink, EyeOff, Sparkles, ThumbsDown, ThumbsUp, Wand2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { applyHref } from "@/lib/platform/analyst/suggestions";
import { tidyAnalystSummary } from "@/lib/platform/analyst/summary-format";
import { AI_CATEGORIES, moneyRange, type AiCategory, type DriftDimensionView, type FindingFeedback, type FindingStatus, type FindingView } from "@/lib/platform/analyst/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi, SELECT_CLASSES } from "../alerts/parts";
import FindingResponse from "./finding-response";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { cn } from "@/lib/utils";

const CONFIDENCE_TONE: Record<string, string> = {
	high: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	medium: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	low: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

export function ConfidenceBadge({ confidence }: { confidence: string }) {
	const m = getMessage();
	return (
		<span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${CONFIDENCE_TONE[confidence] || CONFIDENCE_TONE.low}`}>
			{m.ANALYST_CONFIDENCE(m.ANALYST_CONFIDENCE_LABELS[confidence as keyof typeof m.ANALYST_CONFIDENCE_LABELS] || confidence)}
		</span>
	);
}

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
	const m = getMessage();
	return (
		<span className="inline-flex shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 ring-1 ring-inset ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700">
			{m.ANALYST_STATUS_LABELS[status]}
		</span>
	);
}

export function FindingSummary({ markdown }: { markdown: string }) {
	// SHIELD: AI analyst summaries, readable — sections spaced and ruled, no preamble or tables (summary-format.ts).
	return (
		<div className="prose prose-sm max-w-none prose-stone prose-headings:mb-1.5 prose-headings:mt-5 prose-headings:border-b prose-headings:border-stone-200 prose-headings:pb-1 prose-headings:text-[13px] prose-headings:font-semibold prose-headings:uppercase prose-headings:tracking-wide prose-headings:text-stone-500 first:prose-headings:mt-0 prose-p:my-1.5 prose-p:leading-6 prose-ul:my-1.5 prose-li:my-0.5 prose-li:leading-6 prose-code:rounded-sm prose-code:bg-stone-100 prose-code:px-1 prose-code:py-0.5 prose-code:text-[12px] prose-code:font-normal prose-code:before:content-none prose-code:after:content-none dark:prose-invert dark:prose-headings:border-stone-800 dark:prose-headings:text-stone-400 dark:prose-code:bg-stone-800">
			<ReactMarkdown>{tidyAnalystSummary(markdown)}</ReactMarkdown>
		</div>
	);
}

/** What a check's finding says to do, what its figure rests on, and where the check is documented. */
function CheckGuidance({ finding }: { finding: FindingView }) {
	const m = getMessage();
	const { check, estimate } = finding.evidence;
	if (!check) return null;
	return (
		<div className="space-y-2 text-sm text-stone-700 dark:text-stone-300">
			{estimate ? (
				<p className="font-medium text-emerald-800 dark:text-emerald-300">{m.ANALYST_ESTIMATE_PER_MONTH(moneyRange(estimate))}</p>
			) : null}
			{check.remediation ? (
				<div>
					<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_REMEDIATION}</p>
					<p>{check.remediation}</p>
				</div>
			) : null}
			{check.assumptions.length ? (
				<div>
					<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_ASSUMPTIONS}</p>
					<ul className="list-disc space-y-0.5 pl-5 text-xs">
						{check.assumptions.map((a) => (
							<li key={a}>{a}</li>
						))}
					</ul>
				</div>
			) : null}
			{check.autoResolved && finding.status === "resolved" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_AUTO_RESOLVED}</p> : null}
			{check.docs ? (
				<a href={check.docs} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.ANALYST_CHECK_DOCS}
					<ExternalLink className="h-3 w-3" aria-hidden />
				</a>
			) : null}
		</div>
	);
}

const TABLE = "w-full text-left text-xs text-stone-700 dark:text-stone-300";
const TH = "py-1 pr-3 font-medium text-stone-500 dark:text-stone-400";
const TD = "py-1 pr-3 align-top";

/** A story's timeline: each kind of signal, oldest first, with its counts, times and where to look. */
export function StoryTimeline({ finding }: { finding: FindingView }) {
	const m = getMessage();
	const story = finding.evidence.story;
	if (!story) return null;
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_STORY_VIEW_HEADING}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.ANALYST_STORY_SCORE_SUMMARY(story.score, story.floor, m.ANALYST_STORY_PATTERN_LABELS[story.pattern])} · {m.ANALYST_STORY_WEIGHT_NOTE(story.weight)}
				</p>
			</div>
			<div className="overflow-x-auto">
				<table className={TABLE}>
					<thead>
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th scope="col" className={TH}>{m.ANALYST_STORY_COLUMN_SIGNAL}</th>
							<th scope="col" className={TH}>{m.ANALYST_STORY_COLUMN_EVENTS}</th>
							<th scope="col" className={TH}>{m.ANALYST_STORY_COLUMN_FIRST}</th>
							<th scope="col" className={TH}>{m.ANALYST_STORY_COLUMN_LAST}</th>
							<th scope="col" className={TH}>{m.ANALYST_STORY_COLUMN_DESTINATIONS}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{story.timeline.map((event) => {
							const label = m.ANALYST_STORY_FAMILY_LABELS[event.family];
							return (
								<tr key={event.family}>
									<td className={TD}>
										<Link href={event.href} aria-label={m.ANALYST_STORY_OPEN(label)} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
											{label}
										</Link>
									</td>
									<td className={TD}>{event.count.toLocaleString("en-GB")}</td>
									<td className={TD}>{formatDateTime(event.firstAt)}</td>
									<td className={TD}>{formatDateTime(event.lastAt)}</td>
									<td className={TD}>{event.destinations ? event.destinations.toLocaleString("en-GB") : "—"}</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</div>
	);
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** A dimension's value as a reader reads it: shares and rates as percentages, counts as counts. */
export function driftValue(d: Pick<DriftDimensionView, "key">, value: number): string {
	if (d.key === "tool_mix" || d.key === "error_rate" || d.key === "retry_rate" || d.key === "permission_bypass") return percent(value);
	return Math.round(value).toLocaleString("en-GB");
}

/** A drift finding's dimensions: baseline against this week, the changed ones first. */
export function DriftTable({ finding }: { finding: FindingView }) {
	const m = getMessage();
	const drift = finding.evidence.drift;
	if (!drift) return null;
	const rows = [...drift.dimensions].sort((a, b) => Number(b.changed) - Number(a.changed) || b.change - a.change);
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_DRIFT_VIEW_HEADING}</p>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.ANALYST_DRIFT_WEEK(formatDateTime(drift.week.start), formatDateTime(drift.week.end))} · {m.ANALYST_DRIFT_SCORE_SUMMARY(drift.score, drift.threshold)}
				</p>
			</div>
			<div className="overflow-x-auto">
				<table className={TABLE}>
					<thead>
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th scope="col" className={TH}>{m.ANALYST_DRIFT_COLUMN_DIMENSION}</th>
							<th scope="col" className={TH}>{m.ANALYST_DRIFT_COLUMN_BEFORE}</th>
							<th scope="col" className={TH}>{m.ANALYST_DRIFT_COLUMN_AFTER}</th>
							<th scope="col" className={TH}>{m.ANALYST_DRIFT_COLUMN_CHANGE}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
						{rows.map((d) => (
							<tr key={d.key} className={d.changed ? "font-medium text-stone-900 dark:text-stone-100" : undefined}>
								<td className={TD}>
									{m.ANALYST_DRIFT_DIMENSION_LABELS[d.key]}
									{d.changed ? <span className="block font-normal text-stone-500 dark:text-stone-400">{m.ANALYST_DRIFT_LINE(d)}</span> : null}
								</td>
								<td className={TD}>{driftValue(d, d.before)}</td>
								<td className={TD}>{driftValue(d, d.after)}</td>
								<td className={TD}>{percent(d.change)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

/** A policy suggestion's options: each opens the screen that makes the change, filled in. Nothing is applied from here. */
function SuggestionOptions({ finding }: { finding: FindingView }) {
	const m = getMessage();
	// SHIELD: workspace isolation — the change screens are Security's; elsewhere the suggestion shows without them.
	const inWorkspace = useWorkspaceHref();
	const suggestion = finding.evidence.suggestion;
	// SHIELD: workspace detail drawers — outside Security each option still shows, as text, with who applies it.
	const options = (suggestion?.options || []).map((option) => ({ option, href: inWorkspace(applyHref(finding.id, option)) }));
	const elsewhere = options.some((entry) => !entry.href);
	if (!suggestion?.options.length || finding.status === "resolved" || finding.status === "dismissed") return null;
	return (
		<div className="space-y-2 rounded-md border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900 dark:bg-violet-950/30">
			<p className="text-xs font-medium text-violet-900 dark:text-violet-200">{m.ANALYST_SUGGESTION_TITLE}</p>
			<div className="flex flex-wrap items-center gap-2">
				{options.map(({ option, href }) =>
					href ? (
						<Button key={option.id} size="sm" variant="outline" asChild>
							<Link href={href}>
								<Wand2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
								{m.ANALYST_SUGGESTION_OPTION_LABELS[option.id] ?? option.id} · {m.ANALYST_SUGGESTION_APPLY}
							</Link>
						</Button>
					) : (
						<span key={option.id} className="rounded-md border border-violet-200 px-2 py-1 text-xs text-violet-900 dark:border-violet-900 dark:text-violet-200">
							{m.ANALYST_SUGGESTION_OPTION_LABELS[option.id] ?? option.id}
						</span>
					)
				)}
			</div>
			{suggestion.options.map((option) =>
				option.backtest ? (
					<p key={`${option.id}-backtest`} className="text-xs text-violet-900 dark:text-violet-200">
						{m.ANALYST_SUGGESTION_BACKTEST(option.backtest.before, option.backtest.after, option.backtest.days)}
					</p>
				) : null
			)}
			<p className="text-xs text-violet-800/80 dark:text-violet-300/80">{elsewhere ? m.ANALYST_SUGGESTION_APPLIED_IN_SECURITY : m.ANALYST_SUGGESTION_APPLY_HINT}</p>
		</div>
	);
}

/** An unknown-AI classification: approve it into the environment's catalogue, or reject it. */
function ClassificationDecision({ finding, canManage, onChange }: { finding: FindingView; canManage: boolean; onChange: (f: FindingView) => void }) {
	const m = getMessage();
	const c = finding.evidence.classification;
	const [vendor, setVendor] = useState(c?.vendor ?? "");
	const [category, setCategory] = useState<AiCategory>(c?.category ?? "other");
	const [busy, setBusy] = useState(false);
	if (!c) return null;
	if (c.decision) return <p className="text-xs text-stone-600 dark:text-stone-300">{m.ANALYST_CLASSIFY_DECIDED(c.decision)}</p>;
	if (!canManage) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_CLASSIFY_NEEDS_INVENTORY}</p>;
	// SHIELD: an application may be an AI tool or have AI built in.
	const isApp = c.subjectKind === "app" || c.subjectKind === "installed_app";
	const decide = async (decision: "approve" | "reject" | "built_in") => {
		setBusy(true);
		try {
			const body = decision === "reject" ? { decision } : { decision, ...(vendor.trim() ? { vendor: vendor.trim() } : {}), category };
			const { finding: saved } = await alertsApi<{ finding: FindingView }>(`/api/analyst/findings/${finding.id}/classification`, { method: "POST", body: JSON.stringify(body) });
			onChange(saved);
			toast.success(decision === "approve" ? m.ANALYST_CLASSIFY_APPROVED : decision === "built_in" ? m.ANALYST_CLASSIFY_BUILT_IN_DONE : m.ANALYST_CLASSIFY_REJECTED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-wrap items-end gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				{m.ANALYST_CLASSIFY_VENDOR}
				<input
					value={vendor}
					maxLength={64}
					onChange={(e) => setVendor(e.target.value)}
					className="h-9 w-40 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
				/>
			</label>
			<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
				{m.ANALYST_CLASSIFY_CATEGORY}
				<select className={cn(SELECT_CLASSES, "w-40")} value={category} onChange={(e) => setCategory(e.target.value as AiCategory)}>
					{AI_CATEGORIES.map((k) => (
						<option key={k} value={k}>
							{m.ANALYST_AI_CATEGORY_LABELS[k]}
						</option>
					))}
				</select>
			</label>
			<Button size="sm" disabled={busy} onClick={() => decide("approve")}>
				<BadgeCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.ANALYST_CLASSIFY_APPROVE}
			</Button>
			{isApp ? (
				<Button size="sm" variant="outline" disabled={busy} onClick={() => decide("built_in")} title={m.ANALYST_CLASSIFY_BUILT_IN_HINT}>
					<Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ANALYST_CLASSIFY_BUILT_IN}
				</Button>
			) : null}
			<Button size="sm" variant="outline" disabled={busy} onClick={() => decide("reject")}>
				<Ban className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.ANALYST_CLASSIFY_REJECT}
			</Button>
		</div>
	);
}

function Evidence({ finding }: { finding: FindingView }) {
	const m = getMessage();
	const { evidence } = finding;
	return (
		<div className="space-y-2 border-t border-stone-200 pt-3 text-xs text-stone-600 dark:border-stone-800 dark:text-stone-300">
			<p className="font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_EVIDENCE}</p>
			{evidence.counts.length ? (
				<p>
					{evidence.counts.map((c) => `${c.label}: ${c.value}`).join(" · ")}
				</p>
			) : null}
			{evidence.timeRange ? <p>{m.ANALYST_EVIDENCE_WINDOW(formatDateTime(evidence.timeRange.start), formatDateTime(evidence.timeRange.end))}</p> : null}
			{finding.subjects.length ? (
				<p>
					{m.ANALYST_SUBJECTS}:{" "}
					{finding.subjects.map((s) => (s.key && s.key !== s.alias ? `${s.key} (${s.alias})` : s.alias)).join(", ")}
				</p>
			) : null}
			{finding.subjects.length && !finding.revealed && finding.subjects.some((s) => !s.key) ? (
				<p className="text-stone-500 dark:text-stone-400">{m.ANALYST_PSEUDONYMISED_NOTE}</p>
			) : null}
			{evidence.links.length ? (
				<div className="flex flex-wrap gap-3">
					{evidence.links.map((link) => (
						<Link key={link.href + link.label} href={link.href} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
							{link.label}
						</Link>
					))}
				</div>
			) : null}
			<p className="text-stone-500 dark:text-stone-400">
				{[finding.model ? m.ANALYST_MODEL_USED(finding.model) : null, m.ANALYST_CREATED_AT(formatDateTime(finding.createdAt))].filter(Boolean).join(" · ")}
			</p>
		</div>
	);
}

/** Feedback (any reader) and status actions (a role that may triage). Calls `onChange` with the saved finding. */
export function FindingActions({ finding, canManage, onChange }: { finding: FindingView; canManage: boolean; onChange: (f: FindingView) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const save = async (body: { status?: FindingStatus; feedback?: FindingFeedback | null }) => {
		setBusy(true);
		try {
			const { finding: saved } = await alertsApi<{ finding: FindingView }>(`/api/analyst/findings/${finding.id}`, { method: "PATCH", body: JSON.stringify(body) });
			onChange(saved);
			toast.success(m.ANALYST_SAVED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const pressed = (value: FindingFeedback) => finding.feedback === value;
	return (
		<div className="flex flex-wrap items-center gap-2">
			<span className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_FEEDBACK_PROMPT}</span>
			<Button size="sm" variant={pressed("useful") ? "default" : "outline"} aria-pressed={pressed("useful")} disabled={busy} onClick={() => save({ feedback: pressed("useful") ? null : "useful" })}>
				<ThumbsUp className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.ANALYST_FEEDBACK_USEFUL}
			</Button>
			<Button size="sm" variant={pressed("noise") ? "default" : "outline"} aria-pressed={pressed("noise")} disabled={busy} onClick={() => save({ feedback: pressed("noise") ? null : "noise" })}>
				<ThumbsDown className="mr-1.5 h-3.5 w-3.5" aria-hidden />
				{m.ANALYST_FEEDBACK_NOISE}
			</Button>
			{finding.feedback && finding.feedbackByEmail ? (
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_FEEDBACK_GIVEN(m.ANALYST_FEEDBACK_LABELS[finding.feedback], finding.feedbackByEmail)}</span>
			) : null}
			{/* Status changes need a role that may triage; feedback does not. */}
			{canManage ? <span className="mx-1 h-4 w-px bg-stone-200 dark:bg-stone-800" aria-hidden /> : null}
			{canManage && finding.status === "new" ? (
				<Button size="sm" variant="outline" disabled={busy} onClick={() => save({ status: "acknowledged" })}>
					<CheckCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ANALYST_ACTION_ACKNOWLEDGE}
				</Button>
			) : null}
			{canManage && finding.status !== "resolved" ? (
				<Button size="sm" variant="outline" disabled={busy} onClick={() => save({ status: "resolved" })}>
					<CircleCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ANALYST_ACTION_RESOLVE}
				</Button>
			) : null}
			{canManage && finding.status !== "dismissed" ? (
				<Button size="sm" variant="outline" disabled={busy} onClick={() => save({ status: "dismissed" })}>
					<EyeOff className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ANALYST_ACTION_DISMISS}
				</Button>
			) : null}
			{canManage && (finding.status === "dismissed" || finding.status === "resolved") ? (
				<Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ status: "new" })}>
					<X className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.ANALYST_ACTION_REOPEN}
				</Button>
			) : null}
		</div>
	);
}

export default function FindingBody({ finding, canManage, onChange }: { finding: FindingView; canManage: boolean; onChange: (f: FindingView) => void }) {
	return (
		<div className="space-y-3">
			<FindingSummary markdown={finding.summary} />
			<FindingResponse finding={finding} />
			<StoryTimeline finding={finding} />
			<DriftTable finding={finding} />
			<SuggestionOptions finding={finding} />
			<ClassificationDecision finding={finding} canManage={canManage} onChange={onChange} />
			<CheckGuidance finding={finding} />
			<Evidence finding={finding} />
			<FindingActions finding={finding} canManage={canManage} onChange={onChange} />
		</div>
	);
}
