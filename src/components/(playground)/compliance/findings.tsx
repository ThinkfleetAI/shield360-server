"use client";

/**
 * SHIELD: Compliance → Findings.
 *
 * Nonconformities and their corrective actions (ISO/IEC 42001 clause 10.2)
 * in the current environment: the list with filters, and one finding with
 * what was recorded at each step, every step taken (who and when), and the
 * next step. The effectiveness review shows what the control history says.
 * The server checks the permission on every change; a role without it (an
 * Auditor, say) sees everything and no forms.
 */

import Link from "next/link";
import { SourceCaseLink } from "@/components/(playground)/workspaces/drawers/governance-records";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { FindingStatusBadge, FormField, RaiseFindingDialog, SeverityBadge, dayFromNow } from "@/components/(playground)/compliance/finding-form";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import {
	FINDING_LIMITS,
	FINDING_SEVERITIES,
	FINDING_STATUSES,
	type EffectivenessCheck,
	type FindingAction,
	type FindingDetail,
	type FindingSeverity,
	type FindingStatus,
	type FindingView,
	type FindingsSummary,
} from "@/lib/platform/governance/findings/types";
import { auditHref, reviewHref } from "@/lib/platform/governance/management-system/types";
import { personName } from "@/lib/platform/governance/report-format";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime, formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const ALL = "__all__";

type ListData = { findings: FindingView[]; summary: FindingsSummary; owners: string[]; canManage: boolean };
type DetailData = { finding: FindingDetail; nextActions: FindingAction[]; canManage: boolean; names?: Record<string, string> };

const day = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");
const dueDay = (value: string) => formatDateTime(`${value}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" } as Intl.DateTimeFormatOptions);

function query(params: Record<string, string>) {
	return new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
}

type FindingEvent = FindingDetail["events"][number];

/** SHIELD: a step as done, and by whom when it is known: "Contained by Ben Kestrel". */
export function eventHeadline(e: FindingEvent, names: Record<string, string> | undefined): string {
	const m = getMessage();
	const notEffective = e.action === "verify_effectiveness" && e.basis === "manual" && e.toStatus === "action_planned";
	const done = notEffective ? m.FINDING_EVENT_NOT_EFFECTIVE : m.FINDING_EVENT_DONE[e.action] || m.FINDING_EVENT_LABELS[e.action] || e.action;
	return e.actorUserId ? m.FINDING_EVENT_DONE_BY(done, personName(e.actorUserId, names)) : done;
}

/** SHIELD: how effectiveness was judged: from the control history, or by a named reviewer. */
export function effectivenessText(f: FindingDetail, names: Record<string, string> | undefined): string {
	const m = getMessage();
	if (f.effectivenessBasis !== "manual") return m.FINDING_EFFECTIVENESS_BASIS_LABELS[f.effectivenessBasis ?? ""] ?? "";
	const judged = [...f.events].reverse().find((e) => e.action === "verify_effectiveness" && e.basis === "manual");
	if (!judged?.actorUserId) return m.FINDING_EFFECTIVENESS_BASIS_LABELS.manual;
	return m.FINDING_EFFECTIVENESS_JUDGED_BY(personName(judged.actorUserId, names), judged.toStatus !== "action_planned");
}

function Recorded({ label, value }: { label: string; value: string }) {
	if (!value) return null;
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{value}</p>
		</div>
	);
}

/** The effectiveness review: when it is due, and each linked control over the period so far. */
function EffectivenessPanel({ check }: { check: EffectivenessCheck }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="finding-effectiveness">
			<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.FINDING_EFFECTIVENESS_TITLE}</span>
			{check.reviewAt ? (
				<p className="text-xs text-stone-600 dark:text-stone-300">
					{check.from && check.to ? m.FINDING_EFFECTIVENESS_PERIOD(dueDay(check.from), dueDay(check.to), formatDay(check.reviewAt)) : null}
				</p>
			) : null}
			<p className={`text-xs ${check.blocked ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"}`}>
				{check.blocked ? m.FINDING_EFFECTIVENESS_BLOCKED[check.blocked] : m.FINDING_EFFECTIVENESS_READY}
			</p>
			{check.controls.length ? (
				<ul className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{check.controls.map((c) => (
						<li key={c.controlId} className="flex flex-wrap gap-x-2">
							<span className="font-mono">{c.controlId}</span>
							<span>{m.FINDING_EFFECTIVENESS_CONTROL(c.met, c.days, c.gap, c.notRecorded)}</span>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

/** The next step's form: what it records, and the button. */
function ActionForm({ finding, actions, onDone }: { finding: FindingDetail; actions: FindingAction[]; onDone: () => void }) {
	const m = getMessage();
	const [text, setText] = useState<Record<string, string>>({});
	const [reviewDays, setReviewDays] = useState(String(FINDING_LIMITS.reviewDaysDefault));
	const [effective, setEffective] = useState<"" | "yes" | "no">("");
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ finding: FindingView }>();

	useEffect(() => {
		setText({});
		setEffective("");
		setErr("");
	}, [finding.id, finding.status]);

	const send = (body: Record<string, unknown>) => {
		setErr("");
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/findings/${encodeURIComponent(finding.id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(m.FINDING_SAVED, { id: "finding-step" });
				onDone();
			},
			failureCb: (message?: string) => {
				setErr(message || m.FINDING_SAVE_FAILED);
				toast.error(message || m.FINDING_SAVE_FAILED, { id: "finding-step" });
			},
		});
	};

	const area = (key: string, label: string, max: number) => (
		<FormField id={`finding-${key}`} label={label}>
			<Textarea id={`finding-${key}`} rows={3} className="text-sm" maxLength={max} value={text[key] ?? ""} onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))} disabled={isLoading} />
		</FormField>
	);
	const filled = (key: string) => !!(text[key] ?? "").trim();
	const days = Number(reviewDays);
	const daysOk = Number.isInteger(days) && days >= FINDING_LIMITS.reviewDaysMin && days <= FINDING_LIMITS.reviewDaysMax;
	const reasonOk = (text.reason ?? "").trim().length >= FINDING_LIMITS.reasonMinLength;

	return (
		<div className="flex flex-col gap-3" data-testid="finding-actions">
			{actions.includes("contain") ? (
				<div className="flex flex-col gap-2">
					{area("containment", m.FINDING_FIELD_CONTAINMENT, FINDING_LIMITS.containment)}
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={isLoading || !filled("containment")} onClick={() => send({ action: "contain", containment: text.containment })}>
							{m.FINDING_ACTION_LABELS.contain}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("record_root_cause") ? (
				<div className="flex flex-col gap-2">
					{area("rootCause", m.FINDING_FIELD_ROOT_CAUSE, FINDING_LIMITS.rootCause)}
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={isLoading || !filled("rootCause")} onClick={() => send({ action: "record_root_cause", rootCause: text.rootCause })}>
							{m.FINDING_ACTION_LABELS.record_root_cause}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("plan_action") ? (
				<div className="flex flex-col gap-2">
					{area("actionPlan", m.FINDING_FIELD_ACTION_PLAN, FINDING_LIMITS.actionPlan)}
					{!finding.owner ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.FINDING_OWNER_REQUIRED}</p> : null}
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={isLoading || !filled("actionPlan") || !finding.owner} onClick={() => send({ action: "plan_action", actionPlan: text.actionPlan })}>
							{m.FINDING_ACTION_LABELS.plan_action}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("complete_action") ? (
				<div className="flex flex-wrap items-end gap-2">
					<FormField id="finding-review-days" label={m.FINDING_FIELD_REVIEW_DAYS} hint={m.FINDING_FIELD_REVIEW_DAYS_HINT}>
						<Input
							id="finding-review-days"
							type="number"
							min={FINDING_LIMITS.reviewDaysMin}
							max={FINDING_LIMITS.reviewDaysMax}
							className="h-8 w-28 text-sm"
							value={reviewDays}
							onChange={(e) => setReviewDays(e.target.value)}
							disabled={isLoading}
						/>
					</FormField>
					<DemoReadOnly>
						<Button size="sm" disabled={isLoading || !daysOk} onClick={() => send({ action: "complete_action", reviewDays: days })}>
							{m.FINDING_ACTION_LABELS.complete_action}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("verify_effectiveness") ? (
				<div className="flex flex-col gap-2">
					<DemoReadOnly>
						<Button
							size="sm"
							className="w-fit"
							disabled={isLoading || !finding.effectiveness || !!finding.effectiveness.blocked}
							onClick={() => send({ action: "verify_effectiveness", basis: "history" })}
						>
							{m.FINDING_VERIFY_FROM_HISTORY}
						</Button>
					</DemoReadOnly>
					<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.FINDING_VERIFY_MANUAL}</span>
					<div role="radiogroup" aria-label={m.FINDING_VERIFY_MANUAL} className="flex gap-1">
						{(["yes", "no"] as const).map((v) => (
							<button
								key={v}
								type="button"
								role="radio"
								aria-checked={effective === v}
								disabled={isLoading}
								onClick={() => setEffective(v)}
								className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
									effective === v
										? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
										: "border-stone-200 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
								}`}
							>
								{v === "yes" ? m.FINDING_EFFECTIVE_YES : m.FINDING_EFFECTIVE_NO}
							</button>
						))}
					</div>
					{area("reason", m.FINDING_FIELD_EFFECTIVENESS_REASON, FINDING_LIMITS.effectivenessReason)}
					<DemoReadOnly>
						<Button
							size="sm"
							variant="outline"
							className="w-fit"
							disabled={isLoading || !effective || !reasonOk}
							onClick={() => send({ action: "verify_effectiveness", basis: "manual", effective: effective === "yes", reason: text.reason })}
						>
							{m.FINDING_RECORD_JUDGEMENT}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{actions.includes("close") ? (
				<DemoReadOnly>
					<Button size="sm" className="w-fit" disabled={isLoading} onClick={() => send({ action: "close" })}>
						{m.FINDING_ACTION_LABELS.close}
					</Button>
				</DemoReadOnly>
			) : null}
			{actions.includes("accept") ? (
				<details className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<summary className="cursor-pointer text-xs font-medium text-stone-700 dark:text-stone-300">{m.FINDING_ACCEPT_SUMMARY}</summary>
					<div className="mt-2 flex flex-col gap-2">
						{area("justification", m.FINDING_FIELD_JUSTIFICATION, FINDING_LIMITS.acceptanceJustification)}
						<FormField id="finding-approver" label={m.FINDING_FIELD_APPROVER}>
							<Input
								id="finding-approver"
								className="h-8 text-sm"
								maxLength={FINDING_LIMITS.acceptanceApprover}
								value={text.approver ?? ""}
								onChange={(e) => setText((t) => ({ ...t, approver: e.target.value }))}
								disabled={isLoading}
							/>
						</FormField>
						<DemoReadOnly>
							<Button
								size="sm"
								variant="outline"
								className="w-fit"
								disabled={isLoading || !filled("justification") || !filled("approver")}
								onClick={() => send({ action: "accept", justification: text.justification, approver: text.approver })}
							>
								{m.FINDING_ACTION_LABELS.accept}
							</Button>
						</DemoReadOnly>
					</div>
				</details>
			) : null}
			{actions.includes("reopen") ? (
				<DemoReadOnly>
					<Button size="sm" variant="outline" className="w-fit" disabled={isLoading} onClick={() => send({ action: "reopen" })}>
						{m.FINDING_ACTION_LABELS.reopen}
					</Button>
				</DemoReadOnly>
			) : null}
			{err ? (
				<p role="alert" className="text-xs text-red-700 dark:text-red-400">
					{err}
				</p>
			) : null}
		</div>
	);
}

/** The details that may change while a finding is not closed. */
function DetailsForm({ finding, onDone }: { finding: FindingDetail; onDone: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState({ severity: finding.severity, owner: finding.owner, dueDate: finding.dueDate });
	const { fireRequest, isLoading } = useFetchWrapper<{ finding: FindingView }>();
	useEffect(() => setForm({ severity: finding.severity, owner: finding.owner, dueDate: finding.dueDate }), [finding.severity, finding.owner, finding.dueDate]);
	const body: Record<string, unknown> = { action: "update" };
	if (form.severity !== finding.severity) body.severity = form.severity;
	if (form.owner.trim() !== finding.owner) body.owner = form.owner.trim();
	if (form.dueDate !== finding.dueDate) body.dueDate = form.dueDate;
	const unchanged = Object.keys(body).length === 1;
	const save = () =>
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/findings/${encodeURIComponent(finding.id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(m.FINDING_SAVED, { id: "finding-details" });
				onDone();
			},
			failureCb: (message?: string) => toast.error(message || m.FINDING_SAVE_FAILED, { id: "finding-details" }),
		});
	return (
		<div className="grid items-end gap-2 sm:grid-cols-4">
			<FormField id="finding-edit-severity" label={m.FINDING_FIELD_SEVERITY}>
				<Select value={form.severity} onValueChange={(v) => setForm((f) => ({ ...f, severity: v as FindingSeverity }))} disabled={isLoading}>
					<SelectTrigger id="finding-edit-severity" className="h-8 text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{FINDING_SEVERITIES.map((s) => (
							<SelectItem key={s} value={s}>
								{m.FINDING_SEVERITY_LABELS[s]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</FormField>
			<FormField id="finding-edit-owner" label={m.FINDING_FIELD_OWNER}>
				<Input id="finding-edit-owner" className="h-8 text-sm" maxLength={FINDING_LIMITS.owner} value={form.owner} onChange={(e) => setForm((f) => ({ ...f, owner: e.target.value }))} disabled={isLoading} />
			</FormField>
			<FormField id="finding-edit-due" label={m.FINDING_FIELD_DUE}>
				<Input id="finding-edit-due" type="date" className="h-8 text-sm" min={dayFromNow(0)} value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} disabled={isLoading} />
			</FormField>
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={isLoading || unchanged} onClick={save}>
					{m.FINDING_SAVE_DETAILS}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

function FindingDetailView({ id, reloadKey, onChanged }: { id: string; reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<DetailData>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/findings/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => load(), [load, reloadKey]);
	const detail = data as DetailData | null;

	if (error && !detail) {
		return (
			<Panel title={m.FINDING_DETAIL_TITLE}>
				<p className="text-sm text-red-700 dark:text-red-300">{typeof error === "string" ? error : m.FINDINGS_LOAD_FAILED}</p>
			</Panel>
		);
	}
	if (!detail || detail.finding.id !== id) return isLoading ? <IntermediateState type="loading" /> : null;
	const f = detail.finding;
	const changed = () => {
		load();
		onChanged();
	};

	return (
		<Panel title={f.title} actions={<FindingStatusBadge status={f.status} />}>
			<div className="flex flex-col gap-4" data-testid="finding-detail">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
					<SeverityBadge severity={f.severity} />
					{/* SHIELD: a finding raised from an internal audit or a management review links back to it. */}
					{f.sourceRecordId && (f.source === "internal_audit" || f.source === "management_review") ? (
						<Link href={f.source === "internal_audit" ? auditHref(f.sourceRecordId) : reviewHref(f.sourceRecordId)} className="text-sky-700 hover:underline dark:text-sky-400" data-testid="finding-source-link">
							{m.FINDING_SOURCE_LABELS[f.source]}
						</Link>
					) : f.sourceRecordId && f.source === "security_case" ? (
						// SHIELD: workspace isolation — a security case is Security's page; its source opens the case's summary panel here.
						<SourceCaseLink findingId={f.id}>{m.FINDING_SOURCE_LABELS[f.source]}</SourceCaseLink>
					) : (
						<span>{m.FINDING_SOURCE_LABELS[f.source]}</span>
					)}
					<span>{m.FINDING_DUE(dueDay(f.dueDate))}</span>
					{f.overdue ? (
						<span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							{m.FINDING_OVERDUE}
						</span>
					) : null}
					<span>{f.owner ? m.FINDING_OWNED_BY(f.owner) : m.FINDING_NO_OWNER}</span>
					{f.controlIds.length ? (
						<span className="flex flex-wrap gap-1">
							{f.controlIds.map((c) => (
								<Link key={c} href={`/compliance/controls?${new URLSearchParams({ framework: f.framework, control: c }).toString()}`} className="font-mono text-sky-700 hover:underline dark:text-sky-400">
									{c}
								</Link>
							))}
						</span>
					) : null}
					{f.riskId ? (
						<Link href={`/compliance/risk-register?risk=${encodeURIComponent(f.riskId)}`} className="text-sky-700 hover:underline dark:text-sky-400">
							{m.FINDING_LINKED_RISK}
						</Link>
					) : null}
				</div>
				<Recorded label={m.FINDING_FIELD_DESCRIPTION} value={f.description} />
				<Recorded label={m.FINDING_FIELD_CONTAINMENT} value={f.containment} />
				<Recorded label={m.FINDING_FIELD_ROOT_CAUSE} value={f.rootCause} />
				<Recorded label={m.FINDING_FIELD_ACTION_PLAN} value={f.actionPlan} />
				{f.actionDoneAt ? <p className="text-xs text-stone-600 dark:text-stone-300">{m.FINDING_ACTION_DONE_ON(day(f.actionDoneAt), formatDay(f.effectivenessReviewAt))}</p> : null}
				{f.effectivenessBasis ? (
					<div className="flex flex-col gap-0.5">
						<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.FINDING_EFFECTIVENESS_TITLE}</span>
						<p className="text-sm text-stone-800 dark:text-stone-200">{effectivenessText(f, detail.names)}</p>
						{f.effectivenessReason ? <p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{f.effectivenessReason}</p> : null}
					</div>
				) : null}
				{f.effectiveness ? <EffectivenessPanel check={f.effectiveness} /> : null}
				<Recorded label={m.FINDING_FIELD_JUSTIFICATION} value={f.acceptanceJustification} />
				<Recorded label={m.FINDING_FIELD_APPROVER} value={f.acceptanceApprover} />

				{detail.canManage && f.status !== "closed" ? (
					<div className="flex flex-col gap-3 border-t border-stone-100 pt-3 dark:border-stone-800">
						<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.FINDING_NEXT_STEP}</span>
						<ActionForm finding={f} actions={detail.nextActions} onDone={changed} />
						<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.FINDING_DETAILS}</span>
						<DetailsForm finding={f} onDone={changed} />
					</div>
				) : !detail.canManage ? (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Lock className="h-3.5 w-3.5" />
						{m.FINDING_READ_ONLY}
					</p>
				) : null}

				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.FINDING_TIMELINE}</span>
					<ol className="flex flex-col gap-2" data-testid="finding-timeline">
						{f.events.map((e) => (
							<li key={e.id} className="flex flex-col border-l-2 border-stone-200 pl-3 text-xs dark:border-stone-700">
								{/* SHIELD: each step as done and by whom ("Contained by Ben Kestrel"); only an edit lists what it changed. */}
								<span className="font-medium text-stone-800 dark:text-stone-200">{eventHeadline(e, detail.names)}</span>
								<span className="text-stone-500 dark:text-stone-400">
									{formatDateTime(e.at)}
									{e.basis === "history" ? ` · ${m.FINDING_EFFECTIVENESS_BASIS_LABELS.history}` : ""}
									{e.action === "update" && e.changed.length ? ` · ${m.FINDING_EVENT_CHANGED_FIELDS(e.changed.map((c) => m.FINDING_FIELD_NAMES[c] || c).join(", "))}` : ""}
								</span>
							</li>
						))}
					</ol>
				</div>
			</div>
		</Panel>
	);
}

export default function Findings() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<ListData>();
	const [status, setStatus] = useState(() => searchParams.get("status") || "");
	const [severity, setSeverity] = useState(() => searchParams.get("severity") || "");
	const [owner, setOwner] = useState(() => searchParams.get("owner") || "");
	const [control, setControl] = useState(() => searchParams.get("control") || "");
	const [overdue, setOverdue] = useState(() => searchParams.get("overdue") === "1");
	// SHIELD: page standard — a tile shows exactly the findings it counts: its one filter, the others cleared.
	// SHIELD: drill-down (C14) — stage: the open findings (neither accepted nor closed) or those awaiting the effectiveness review.
	const [stage, setStage] = useState(() => (["live", "review_due"].includes(searchParams.get("stage") || "") ? searchParams.get("stage")! : ""));
	const showOnly = (next: { status?: string; overdue?: boolean; stage?: string }) => () => {
		setStatus(next.status ?? "");
		setOverdue(Boolean(next.overdue));
		setStage(next.stage ?? "");
		setSeverity("");
		setOwner("");
		setControl("");
	};
	const othersClear = () => !severity && !owner && !control;
	const [selected, setSelected] = useState(() => searchParams.get("finding") || "");
	const [raising, setRaising] = useState(false);
	const [version, setVersion] = useState(0);

	const load = useCallback(() => {
		fireRequest({
			requestType: "GET",
			url: `/api/governance/findings?${query({ status, severity, owner, control, overdue: overdue ? "1" : "", stage })}`,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status, severity, owner, control, overdue, stage]);

	// Another project or environment never shows the previous one's findings.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("finding") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const select = (id: string) => {
		setSelected(id);
		router.replace(id ? `/compliance/findings?finding=${encodeURIComponent(id)}` : "/compliance/findings", { scroll: false });
	};

	const list = data as ListData | null;
	const frameworks = useMemo(() => POLICY_PACKS.map((p) => ({ id: p.framework as string, name: m.CONTROLS_FRAMEWORK_LABELS[p.framework] || p.framework })), [m]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.FINDINGS_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!list) return <IntermediateState type="loading" />;
	const s = list.summary;
	const filtered = !!(status || severity || owner || control || overdue || stage);

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.FINDINGS_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Tile onClick={showOnly({ stage: "live" })} pressed={stage === "live" && !status && !overdue && othersClear()} label={m.FINDINGS_TILE_OPEN} value={s.open} />
				<Tile onClick={showOnly({ overdue: true })} pressed={overdue && !status && othersClear()} label={m.FINDINGS_TILE_OVERDUE} value={s.overdue} tone={s.overdue ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={showOnly({ stage: "review_due" })} pressed={stage === "review_due" && !status && !overdue && othersClear()} label={m.FINDINGS_TILE_REVIEW_DUE} value={s.reviewDue} tone={s.reviewDue ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={showOnly({ status: "accepted" })} pressed={status === "accepted" && !overdue && othersClear()} label={m.FINDINGS_TILE_ACCEPTED} value={s.accepted} />
				<Tile onClick={showOnly({ status: "closed" })} pressed={status === "closed" && !overdue && othersClear()} label={m.FINDINGS_TILE_CLOSED} value={s.closed} />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<Select value={status || ALL} onValueChange={(v) => setStatus(v === ALL ? "" : v)}>
					<SelectTrigger className="h-8 w-[190px] text-xs" aria-label={m.FINDINGS_FILTER_STATUS}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>{m.FINDINGS_FILTER_ANY_STATUS}</SelectItem>
						{FINDING_STATUSES.map((st) => (
							<SelectItem key={st} value={st}>
								{m.FINDING_STATUS_LABELS[st]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={severity || ALL} onValueChange={(v) => setSeverity(v === ALL ? "" : v)}>
					<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.FINDINGS_FILTER_SEVERITY}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>{m.FINDINGS_FILTER_ANY_SEVERITY}</SelectItem>
						{FINDING_SEVERITIES.map((sv) => (
							<SelectItem key={sv} value={sv}>
								{m.FINDING_SEVERITY_LABELS[sv]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={owner || ALL} onValueChange={(v) => setOwner(v === ALL ? "" : v)} disabled={!list.owners.length}>
					<SelectTrigger className="h-8 w-[170px] text-xs" aria-label={m.FINDINGS_FILTER_OWNER}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>{m.FINDINGS_FILTER_ANY_OWNER}</SelectItem>
						{list.owners.map((o) => (
							<SelectItem key={o} value={o}>
								{o}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Input
					className="h-8 w-[150px] font-mono text-xs"
					placeholder={m.FINDINGS_FILTER_CONTROL}
					aria-label={m.FINDINGS_FILTER_CONTROL}
					value={control}
					maxLength={40}
					onChange={(e) => setControl(e.target.value.trim())}
				/>
				<label className="flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300">
					<input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
					{m.FINDINGS_FILTER_OVERDUE}
				</label>
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}
				<div className="ml-auto">
					{list.canManage ? (
						<DemoReadOnly>
							<Button size="sm" onClick={() => setRaising(true)}>
								<Plus className="mr-1.5 h-3.5 w-3.5" />
								{m.FINDING_RAISE_TITLE}
							</Button>
						</DemoReadOnly>
					) : (
						<Button size="sm" disabled title={m.FINDING_READ_ONLY}>
							<Lock className="mr-1.5 h-3.5 w-3.5" />
							{m.FINDING_RAISE_TITLE}
						</Button>
					)}
				</div>
			</div>

			<Panel title={m.FINDINGS_PANEL_TITLE(list.findings.length)}>
				{!s.total ? (
					<div className="flex flex-col gap-1 text-sm text-stone-500 dark:text-stone-400">
						<p>{m.FINDINGS_EMPTY}</p>
						<Link href="/compliance/controls" className="w-fit text-sky-700 hover:underline dark:text-sky-400">
							{m.FINDINGS_EMPTY_LINK}
						</Link>
					</div>
				) : !list.findings.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{filtered ? m.FINDINGS_NO_MATCHES : m.FINDINGS_EMPTY}</p>
				) : (
					<ul data-testid="findings-list">
						{list.findings.map((f) => (
							<li key={f.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<button
									type="button"
									onClick={() => select(f.id === selected ? "" : f.id)}
									aria-expanded={f.id === selected}
									className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${f.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
								>
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
									<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{f.title}</span>
									<span className="font-mono text-xs text-stone-500 dark:text-stone-400">{f.controlIds.join(", ")}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{f.owner || m.FINDING_NO_OWNER}</span>
									<span className={`text-xs ${f.overdue ? "font-medium text-red-700 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
										{f.overdue ? m.FINDING_OVERDUE_SINCE(dueDay(f.dueDate)) : m.FINDING_DUE(dueDay(f.dueDate))}
									</span>
									<SeverityBadge severity={f.severity} />
									<FindingStatusBadge status={f.status as FindingStatus} />
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? <FindingDetailView id={selected} reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={() => setVersion((v) => v + 1)} /> : null}

			<RaiseFindingDialog
				open={raising}
				prefill={null}
				frameworks={frameworks}
				defaultFramework={frameworks.some((f) => f.id === "iso_42001") ? "iso_42001" : frameworks[0]?.id ?? ""}
				onClose={() => setRaising(false)}
				onRaised={(finding) => {
					setRaising(false);
					setVersion((v) => v + 1);
					select(finding.id);
				}}
			/>
		</div>
	);
}
