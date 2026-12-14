"use client";

/**
 * SHIELD: Compliance → Management review (ISO/IEC 42001 clause 9.3).
 *
 * The reviews in the current environment and when the next falls due; one
 * review: its period, meeting and attendees, the input pack the platform
 * generates for its period (read only, each part linking to where it comes
 * from), what the reviewers record, its decisions and actions, and the steps
 * to hold and sign it off. A signed-off review shows the pack kept at
 * sign-off and only its actions' status can change. The server checks the
 * permission on every change; a role without it sees everything and no forms.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import { FormField, dayFromNow } from "@/components/(playground)/compliance/finding-form";
import {
	ActionStatusBadge,
	Choice,
	ConclusionBadge,
	ErrorBox,
	ReadOnlyNote,
	Recorded,
	ReviewStatusBadge,
	memberName,
	showDay,
	showMoment,
} from "@/components/(playground)/compliance/management-system-parts";
import getMessage from "@/constants/messages";
import { findingHref } from "@/lib/platform/governance/findings/types";
import type { InputPack } from "@/lib/platform/governance/management-system/input-pack";
import {
	ACTION_CATEGORIES,
	ACTION_STATUSES,
	MS_LIMITS,
	auditHref,
	reviewHref,
	type ManagementReviewView,
	type ManagementSystemSettingsView,
	type ReviewActionView,
	type ReviewStep,
} from "@/lib/platform/governance/management-system/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

type Member = { id: string; name: string };
type ListData = { reviews: ManagementReviewView[]; settings: ManagementSystemSettingsView; canManage: boolean; members: Member[] };
type ReviewDetail = ManagementReviewView & {
	actions: ReviewActionView[];
	inputPack: InputPack;
	inputPackSnapshot: boolean;
	previousReview: { id: string; title: string; meetingDate: string; actions: ReviewActionView[] } | null;
};
type DetailData = { review: ReviewDetail; nextSteps: ReviewStep[]; canManage: boolean; members: Member[] };

const LINK = "text-sky-700 hover:underline dark:text-sky-400";
const splitNames = (value: string) => Array.from(new Set(value.split(/[,;\n]+/).map((v) => v.trim()).filter(Boolean)));

function usePatch(id: string, onDone: () => void) {
	const m = getMessage();
	const { fireRequest, isLoading } = useFetchWrapper<unknown>();
	const [err, setErr] = useState("");
	const send = (body: Record<string, unknown>, success = m.MS_SAVED) => {
		setErr("");
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/management-reviews/${encodeURIComponent(id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(success, { id: "review-change" });
				onDone();
			},
			failureCb: (message?: string) => {
				setErr(message || m.MS_SAVE_FAILED);
				toast.error(message || m.MS_SAVE_FAILED, { id: "review-change" });
			},
		});
	};
	return { send, isLoading, err };
}

function Attendees({ members, selected, onChange, disabled }: { members: Member[]; selected: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
	const m = getMessage();
	if (!members.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_NO_MEMBERS}</p>;
	return (
		<div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-700" role="group" aria-label={m.REVIEW_FIELD_ATTENDEES}>
			{members.map((u) => (
				<label key={u.id} className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
					<input
						type="checkbox"
						checked={selected.includes(u.id)}
						disabled={disabled || (!selected.includes(u.id) && selected.length >= MS_LIMITS.attendees)}
						onChange={(e) => onChange(e.target.checked ? [...selected, u.id] : selected.filter((x) => x !== u.id))}
					/>
					{u.name}
				</label>
			))}
		</div>
	);
}

type DetailsForm = { title: string; periodFrom: string; periodTo: string; meetingDate: string; attendeeUserIds: string[]; external: string };

function DetailsFields({ form, set, members, disabled }: { form: DetailsForm; set: <K extends keyof DetailsForm>(key: K, value: DetailsForm[K]) => void; members: Member[]; disabled: boolean }) {
	const m = getMessage();
	return (
		<div className="grid gap-3 md:grid-cols-2">
			<FormField id="review-title" label={m.REVIEW_FIELD_TITLE}>
				<Input id="review-title" className="h-8 text-sm" maxLength={MS_LIMITS.title} value={form.title} onChange={(e) => set("title", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="review-meeting" label={m.REVIEW_FIELD_MEETING}>
				<Input id="review-meeting" type="date" className="h-8 text-sm" value={form.meetingDate} onChange={(e) => set("meetingDate", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="review-from" label={m.REVIEW_FIELD_PERIOD_FROM}>
				<Input id="review-from" type="date" className="h-8 text-sm" value={form.periodFrom} onChange={(e) => set("periodFrom", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="review-to" label={m.REVIEW_FIELD_PERIOD_TO} hint={m.REVIEW_FIELD_PERIOD_HINT(MS_LIMITS.periodMaxDays)}>
				<Input id="review-to" type="date" className="h-8 text-sm" value={form.periodTo} onChange={(e) => set("periodTo", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="review-attendees" label={m.REVIEW_FIELD_ATTENDEES}>
				<Attendees members={members} selected={form.attendeeUserIds} onChange={(ids) => set("attendeeUserIds", ids)} disabled={disabled} />
			</FormField>
			<FormField id="review-external" label={m.REVIEW_FIELD_EXTERNAL} hint={m.REVIEW_FIELD_EXTERNAL_HINT(MS_LIMITS.externalAttendees)}>
				<Textarea id="review-external" rows={3} className="text-sm" value={form.external} onChange={(e) => set("external", e.target.value)} disabled={disabled} />
			</FormField>
		</div>
	);
}

const detailsBody = (form: DetailsForm) => ({
	title: form.title.trim(),
	periodFrom: form.periodFrom,
	periodTo: form.periodTo,
	meetingDate: form.meetingDate,
	attendeeUserIds: form.attendeeUserIds,
	externalAttendees: splitNames(form.external),
});

function NewReview({ members, onCreated, onCancel }: { members: Member[]; onCreated: (id: string) => void; onCancel: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<DetailsForm>(() => ({ title: "", periodFrom: dayFromNow(-365), periodTo: dayFromNow(-1), meetingDate: dayFromNow(14), attendeeUserIds: [], external: "" }));
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ review: ManagementReviewView }>();
	const set = <K extends keyof DetailsForm>(key: K, value: DetailsForm[K]) => setForm((f) => ({ ...f, [key]: value }));
	const submit = () => {
		setErr("");
		fireRequest({
			requestType: "POST",
			url: "/api/governance/management-reviews",
			responseDataKey: "data",
			body: JSON.stringify(detailsBody(form)),
			successCb: (data?: { review?: ManagementReviewView }) => {
				toast.success(m.REVIEW_CREATED, { id: "review-create" });
				if (data?.review) onCreated(data.review.id);
			},
			failureCb: (message?: string) => setErr(message || m.MS_SAVE_FAILED),
		});
	};
	return (
		<Panel title={m.REVIEW_NEW_TITLE}>
			<div className="flex flex-col gap-3" data-testid="review-new-form">
				<DetailsFields form={form} set={set} members={members} disabled={isLoading} />
				{err ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-400">
						{err}
					</p>
				) : null}
				<div className="flex gap-2">
					<Button size="sm" disabled={isLoading || !form.title.trim()} onClick={submit}>
						{m.REVIEW_CREATE}
					</Button>
					<Button size="sm" variant="outline" onClick={onCancel} disabled={isLoading}>
						{m.MS_CANCEL}
					</Button>
				</div>
			</div>
		</Panel>
	);
}

function Section({ title, link, linkLabel, children }: { title: string; link?: string; linkLabel?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1.5 border-t border-stone-100 pt-3 first:border-0 first:pt-0 dark:border-stone-800">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{title}</span>
				{link && linkLabel ? (
					<Link href={link} className={`text-xs ${LINK}`}>
						{linkLabel}
					</Link>
				) : null}
			</div>
			<div className="text-xs text-stone-700 dark:text-stone-300">{children}</div>
		</div>
	);
}

/** The generated input pack, read only, each part linking to where it comes from. */
export function InputPackView({ review }: { review: ReviewDetail }) {
	const m = getMessage();
	const p = review.inputPack;
	const none = <span className="text-stone-500 dark:text-stone-400">{m.REVIEW_PACK_UNAVAILABLE}</span>;
	return (
		<div className="flex flex-col gap-3" data-testid="review-input-pack">
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{review.inputPackSnapshot ? m.REVIEW_PACK_SNAPSHOT(showMoment(p.generatedAt)) : m.REVIEW_PACK_LIVE(showDay(p.period.from), showDay(p.period.to))}
			</p>
			{p.unavailable.length ? (
				<p className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
					<AlertTriangle className="h-3.5 w-3.5" />
					{m.REVIEW_PACK_PARTLY(p.unavailable.map((s) => m.REVIEW_PACK_SECTION_LABELS[s] || s).join(", "))}
				</p>
			) : null}

			<Section title={m.REVIEW_PACK_SECTION_LABELS.previousReview} link={p.previousReview ? reviewHref(p.previousReview.id) : undefined} linkLabel={m.REVIEW_PACK_OPEN_REVIEW}>
				{p.previousReview ? (
					<div className="flex flex-col gap-1">
						<span>{m.REVIEW_PACK_PREVIOUS(showDay(p.previousReview.meetingDate), p.previousReview.counts.total, p.previousReview.counts.done, p.previousReview.counts.overdue)}</span>
						<ul className="flex flex-col gap-0.5">
							{(review.previousReview?.actions ?? []).map((a) => (
								<li key={a.id} className="flex flex-wrap items-center gap-2">
									<ActionStatusBadge status={a.status} />
									<span>{a.description}</span>
									<span className="text-stone-500 dark:text-stone-400">{m.REVIEW_ACTION_DUE(showDay(a.dueDate))}</span>
									{a.overdue ? <span className="text-red-700 dark:text-red-400">{m.REVIEW_ACTION_OVERDUE}</span> : null}
								</li>
							))}
						</ul>
					</div>
				) : p.unavailable.includes("previousReview") ? (
					none
				) : (
					m.REVIEW_PACK_NO_PREVIOUS
				)}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.controls} link="/compliance/controls" linkLabel={m.REVIEW_PACK_OPEN_CONTROLS}>
				{!p.controls ? (
					none
				) : !p.controls.frameworks.length ? (
					m.REVIEW_PACK_NO_HISTORY
				) : (
					<ul className="flex flex-col gap-1">
						{p.controls.frameworks.map((f) => (
							<li key={f.framework}>
								<Link href={`/compliance/controls?framework=${encodeURIComponent(f.framework)}`} className={LINK}>
									{m.CONTROLS_FRAMEWORK_LABELS[f.framework] || f.framework}
								</Link>{" "}
								{m.REVIEW_PACK_CONTROLS_LINE(f.metPercent, f.gapDays, f.notRecordedDays)}
								{f.topGaps.length ? <span className="text-stone-500 dark:text-stone-400"> · {m.REVIEW_PACK_TOP_GAPS(f.topGaps.map((g) => `${g.controlId} (${g.gapDays})`).join(", "))}</span> : null}
							</li>
						))}
					</ul>
				)}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.findings} link="/compliance/findings" linkLabel={m.REVIEW_PACK_OPEN_FINDINGS}>
				{p.findings ? (
					<div className="flex flex-col gap-0.5">
						<span>{m.REVIEW_PACK_FINDINGS_LINE(p.findings.opened, p.findings.closed, p.findings.openAtEnd, p.findings.overdueAtEnd, p.findings.acceptedAtEnd)}</span>
						<span>{m.REVIEW_PACK_EFFECTIVENESS(p.findings.effectiveness.fromHistory, p.findings.effectiveness.manualEffective, p.findings.effectiveness.notEffective)}</span>
						{p.findings.overdueAtEnd ? (
							<Link href="/compliance/findings?overdue=1" className={LINK}>
								{m.REVIEW_PACK_OPEN_OVERDUE}
							</Link>
						) : null}
					</div>
				) : (
					none
				)}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.audits} link="/compliance/internal-audits" linkLabel={m.REVIEW_PACK_OPEN_AUDITS}>
				{p.audits ? (
					<div className="flex flex-col gap-1">
						<span>{m.REVIEW_PACK_AUDITS_LINE(p.audits.planned, p.audits.reported, p.audits.conclusions.major_nc, p.audits.conclusions.minor_nc, p.audits.conclusions.observation)}</span>
						<ul className="flex flex-col gap-0.5">
							{p.audits.audits.map((a) => (
								<li key={a.id} className="flex flex-wrap items-center gap-2">
									<Link href={auditHref(a.id)} className={LINK}>
										{m.REVIEW_PACK_AUDIT_ITEM(m.CONTROLS_FRAMEWORK_LABELS[a.framework] || a.framework, showDay(a.plannedDate))}
									</Link>
									{a.conclusions.major_nc ? <ConclusionBadge conclusion="major_nc" /> : null}
									{a.conclusions.minor_nc ? <ConclusionBadge conclusion="minor_nc" /> : null}
								</li>
							))}
						</ul>
					</div>
				) : (
					none
				)}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.risks} link="/compliance/risk-register" linkLabel={m.REVIEW_PACK_OPEN_RISKS}>
				{p.risks ? m.REVIEW_PACK_RISKS_LINE(p.risks.added, p.risks.scoreChanged, p.risks.scoreRaised, p.risks.scoreLowered, p.risks.treated) : none}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.inventory} link="/compliance/ai-inventory" linkLabel={m.REVIEW_PACK_OPEN_INVENTORY}>
				{p.inventory ? m.REVIEW_PACK_INVENTORY_LINE(p.inventory.firstSeen, p.inventory.retired, p.inventory.unowned, p.inventory.lapsedDecisions) : none}
			</Section>

			<Section title={m.REVIEW_PACK_SECTION_LABELS.soa} link="/compliance/controls" linkLabel={m.REVIEW_PACK_OPEN_SOA}>
				{p.soa ? (
					<div className="flex flex-col gap-0.5">
						<span>{m.REVIEW_PACK_SOA_LINE(p.soa.applicabilityChanged, p.soa.reviewsOverdue)}</span>
						{p.soa.changes.length ? (
							<span className="font-mono text-stone-600 dark:text-stone-400">{p.soa.changes.map((c) => `${c.controlId}: ${m.EVIDENCE_REPORT_APPLICABILITY[c.from] ?? c.from} → ${m.EVIDENCE_REPORT_APPLICABILITY[c.to] ?? c.to}`).join("; ")}</span>
						) : null}
					</div>
				) : (
					none
				)}
			</Section>
		</div>
	);
}

/** The reviewers' own sections: changes in issues, interested parties' needs, opportunities for improvement. */
function Notes({ review, editable, onDone }: { review: ReviewDetail; editable: boolean; onDone: () => void }) {
	const m = getMessage();
	const fields = [
		["issuesChanges", m.REVIEW_FIELD_ISSUES, m.REVIEW_FIELD_ISSUES_HINT],
		["interestedParties", m.REVIEW_FIELD_PARTIES, m.REVIEW_FIELD_PARTIES_HINT],
		["improvementOpportunities", m.REVIEW_FIELD_IMPROVEMENT, m.REVIEW_FIELD_IMPROVEMENT_HINT],
	] as const;
	const initial = () => ({ issuesChanges: review.issuesChanges, interestedParties: review.interestedParties, improvementOpportunities: review.improvementOpportunities });
	const [form, setForm] = useState(initial);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	useEffect(() => setForm(initial()), [review.id, review.updatedAt]);
	const { send, isLoading, err } = usePatch(review.id, onDone);
	if (!editable) {
		return (
			<div className="flex flex-col gap-2">
				{fields.map(([key, label]) => (
					<Recorded key={key} label={label} value={review[key]} />
				))}
			</div>
		);
	}
	const changed = fields.some(([key]) => form[key] !== review[key]);
	return (
		<div className="flex flex-col gap-2">
			{fields.map(([key, label, hint]) => (
				<FormField key={key} id={`review-${key}`} label={label} hint={hint}>
					<Textarea id={`review-${key}`} rows={3} className="text-sm" maxLength={MS_LIMITS.reviewText} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} disabled={isLoading} />
				</FormField>
			))}
			<Button size="sm" variant="outline" className="w-fit" disabled={isLoading || !changed} onClick={() => send({ action: "update", ...form })}>
				{m.REVIEW_SAVE_NOTES}
			</Button>
			{err ? (
				<p role="alert" className="text-xs text-red-700 dark:text-red-400">
					{err}
				</p>
			) : null}
		</div>
	);
}

function Actions({ review, canManage, onDone }: { review: ReviewDetail; canManage: boolean; onDone: () => void }) {
	const m = getMessage();
	const editable = canManage && review.status !== "signed_off";
	const [form, setForm] = useState({ category: "improvement", description: "", owner: "", dueDate: dayFromNow(90) });
	const { send, isLoading, err } = usePatch(review.id, () => {
		setForm((f) => ({ ...f, description: "", owner: "" }));
		onDone();
	});
	const categories = ACTION_CATEGORIES.map((c) => ({ value: c, label: m.REVIEW_ACTION_CATEGORY_LABELS[c] }));
	const statuses = ACTION_STATUSES.map((s) => ({ value: s, label: m.REVIEW_ACTION_STATUS_LABELS[s] }));
	return (
		<div className="flex flex-col gap-3" data-testid="review-actions">
			{!review.actions.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.REVIEW_NO_ACTIONS}</p> : null}
			<ul className="flex flex-col gap-2">
				{review.actions.map((a) => (
					<li key={a.id} className="flex flex-col gap-1 rounded-md border border-stone-200 p-2.5 dark:border-stone-800">
						<div className="flex flex-wrap items-center gap-2 text-xs">
							<span className="font-medium text-stone-500 dark:text-stone-400">{m.REVIEW_ACTION_CATEGORY_LABELS[a.category]}</span>
							<ActionStatusBadge status={a.status} />
							<span className="text-stone-500 dark:text-stone-400">{a.owner ? m.REVIEW_ACTION_OWNED_BY(a.owner) : ""}</span>
							<span className={a.overdue ? "font-medium text-red-700 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}>
								{a.overdue ? m.REVIEW_ACTION_OVERDUE_SINCE(showDay(a.dueDate)) : m.REVIEW_ACTION_DUE(showDay(a.dueDate))}
							</span>
							{a.findingId ? (
								<Link href={findingHref(a.findingId)} className={LINK}>
									{m.AUDIT_VIEW_FINDING}
								</Link>
							) : null}
						</div>
						<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{a.description}</p>
						{canManage ? (
							<div className="flex flex-wrap items-center gap-2">
								<Choice label={m.REVIEW_ACTION_STATUS} value={a.status} options={statuses} onChange={(status) => send({ action: "update_action", actionId: a.id, status })} disabled={isLoading} className="h-7 w-[150px] text-xs" />
								{!a.findingId && a.status !== "cancelled" ? (
									<DemoReadOnly>
										<Button size="sm" variant="outline" className="h-7 text-xs" disabled={isLoading} onClick={() => send({ action: "raise_finding", actionId: a.id }, m.REVIEW_FINDING_RAISED)}>
											{m.REVIEW_RAISE_FINDING}
										</Button>
									</DemoReadOnly>
								) : null}
								{editable ? (
									<Button size="sm" variant="ghost" className="h-7 text-xs" disabled={isLoading} onClick={() => send({ action: "remove_action", actionId: a.id })}>
										{m.REVIEW_REMOVE_ACTION}
									</Button>
								) : null}
							</div>
						) : null}
					</li>
				))}
			</ul>
			{editable ? (
				<div className="grid items-end gap-2 md:grid-cols-[150px_1fr_160px_140px_auto]">
					<FormField id="action-category" label={m.REVIEW_ACTION_CATEGORY}>
						<Choice id="action-category" label={m.REVIEW_ACTION_CATEGORY} value={form.category} options={categories} onChange={(category) => setForm((f) => ({ ...f, category }))} disabled={isLoading} className="h-8 w-full text-xs" />
					</FormField>
					<FormField id="action-description" label={m.REVIEW_ACTION_DESCRIPTION}>
						<Input id="action-description" className="h-8 text-sm" maxLength={MS_LIMITS.actionDescription} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} disabled={isLoading} />
					</FormField>
					<FormField id="action-owner" label={m.REVIEW_ACTION_OWNER}>
						<Input id="action-owner" className="h-8 text-sm" maxLength={MS_LIMITS.actionOwner} value={form.owner} onChange={(e) => setForm((f) => ({ ...f, owner: e.target.value }))} disabled={isLoading} />
					</FormField>
					<FormField id="action-due" label={m.REVIEW_ACTION_DUE_LABEL}>
						<Input id="action-due" type="date" className="h-8 text-sm" min={dayFromNow(0)} value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} disabled={isLoading} />
					</FormField>
					<Button size="sm" disabled={isLoading || !form.description.trim() || !form.owner.trim() || !form.dueDate} onClick={() => send({ action: "add_action", ...form, description: form.description.trim(), owner: form.owner.trim() })}>
						<Plus className="mr-1 h-3.5 w-3.5" />
						{m.REVIEW_ADD_ACTION}
					</Button>
				</div>
			) : null}
			{err ? (
				<p role="alert" className="text-xs text-red-700 dark:text-red-400">
					{err}
				</p>
			) : null}
		</div>
	);
}

function ReviewDetailView({ id, reloadKey, onChanged }: { id: string; reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<DetailData>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/management-reviews/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => load(), [load, reloadKey]);
	const detail = data as DetailData | null;
	const changed = () => {
		load();
		onChanged();
	};
	const [form, setForm] = useState<DetailsForm | null>(null);
	useEffect(() => {
		const r = detail?.review;
		setForm(r ? { title: r.title, periodFrom: r.periodFrom, periodTo: r.periodTo, meetingDate: r.meetingDate, attendeeUserIds: r.attendeeUserIds, external: r.externalAttendees.join(", ") } : null);
	}, [detail]);
	const { send, isLoading: saving, err } = usePatch(id, changed);

	if (error && !detail) return <ErrorBox message={typeof error === "string" ? error : m.REVIEWS_LOAD_FAILED} onRetry={load} />;
	if (!detail || detail.review.id !== id || !form) return isLoading ? <IntermediateState type="loading" /> : null;
	const r = detail.review;
	const editable = detail.canManage && r.status !== "signed_off";
	const set = <K extends keyof DetailsForm>(key: K, value: DetailsForm[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
	const attendees = [...r.attendeeUserIds.map((u) => memberName(detail.members, u)), ...r.externalAttendees];

	return (
		<Panel title={r.title} actions={<ReviewStatusBadge status={r.status} />}>
			<div className="flex flex-col gap-4" data-testid="review-detail">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
					<span>{m.REVIEW_MEETING_ON(showDay(r.meetingDate))}</span>
					<span>{m.REVIEW_PERIOD(showDay(r.periodFrom), showDay(r.periodTo))}</span>
					<span>{attendees.length ? m.REVIEW_ATTENDED_BY(attendees.join(", ")) : m.REVIEW_NO_ATTENDEES}</span>
					{r.heldAt ? <span>{m.REVIEW_HELD_ON(showMoment(r.heldAt))}</span> : null}
					{r.signedOffAt ? <span>{m.REVIEW_SIGNED_OFF_BY(memberName(detail.members, r.signedOffByUserId) || "", showMoment(r.signedOffAt))}</span> : null}
				</div>
				{r.status === "signed_off" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_SIGNED_OFF_NOTE}</p> : null}

				{editable ? (
					<details className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
						<summary className="cursor-pointer text-xs font-medium text-stone-700 dark:text-stone-300">{m.REVIEW_EDIT_DETAILS}</summary>
						<div className="mt-3 flex flex-col gap-3">
							<DetailsFields form={form} set={set} members={detail.members} disabled={saving} />
							<Button size="sm" variant="outline" className="w-fit" disabled={saving || !form.title.trim()} onClick={() => send({ action: "update", ...detailsBody(form) })}>
								{m.MS_SAVE_DETAILS}
							</Button>
						</div>
					</details>
				) : null}

				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.REVIEW_PACK_TITLE}</span>
					<InputPackView review={r} />
				</div>
				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.REVIEW_NOTES_TITLE}</span>
					<Notes review={r} editable={editable} onDone={changed} />
				</div>
				<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.REVIEW_ACTIONS_TITLE}</span>
					<Actions review={r} canManage={detail.canManage} onDone={changed} />
				</div>

				{detail.canManage && detail.nextSteps.length ? (
					<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800">
						<p className="text-xs text-stone-500 dark:text-stone-400">{detail.nextSteps.includes("sign_off") ? m.REVIEW_SIGN_OFF_HINT : m.REVIEW_HOLD_HINT}</p>
						<div className="flex gap-2">
							{detail.nextSteps.map((s) => (
								<Button key={s} size="sm" disabled={saving} onClick={() => send({ action: s })}>
									{m.REVIEW_STEP_LABELS[s]}
								</Button>
							))}
						</div>
						{err ? (
							<p role="alert" className="text-xs text-red-700 dark:text-red-400">
								{err}
							</p>
						) : null}
					</div>
				) : null}
				{!detail.canManage ? <ReadOnlyNote /> : null}
			</div>
		</Panel>
	);
}

function Settings({ settings, onDone }: { settings: ManagementSystemSettingsView; onDone: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState({ review: String(settings.reviewIntervalMonths), audit: String(settings.auditFrequencyMonths) });
	useEffect(() => setForm({ review: String(settings.reviewIntervalMonths), audit: String(settings.auditFrequencyMonths) }), [settings.reviewIntervalMonths, settings.auditFrequencyMonths]);
	const { fireRequest, isLoading } = useFetchWrapper<unknown>();
	const ok = (v: string) => Number.isInteger(Number(v)) && Number(v) >= MS_LIMITS.intervalMinMonths && Number(v) <= MS_LIMITS.intervalMaxMonths;
	const save = () =>
		fireRequest({
			requestType: "PUT",
			url: "/api/governance/management-system/settings",
			responseDataKey: "data",
			body: JSON.stringify({ reviewIntervalMonths: Number(form.review), auditFrequencyMonths: Number(form.audit) }),
			successCb: () => {
				toast.success(m.MS_SAVED, { id: "ms-settings" });
				onDone();
			},
			failureCb: (message?: string) => toast.error(message || m.MS_SAVE_FAILED, { id: "ms-settings" }),
		});
	return (
		<details className="rounded-md border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
			<summary className="cursor-pointer text-xs font-medium text-stone-700 dark:text-stone-300">{m.MS_SETTINGS_TITLE}</summary>
			<div className="mt-3 flex flex-wrap items-end gap-3">
				<FormField id="ms-review-interval" label={m.MS_SETTINGS_REVIEW_INTERVAL}>
					<Input id="ms-review-interval" type="number" min={MS_LIMITS.intervalMinMonths} max={MS_LIMITS.intervalMaxMonths} className="h-8 w-28 text-sm" value={form.review} onChange={(e) => setForm((f) => ({ ...f, review: e.target.value }))} disabled={isLoading} />
				</FormField>
				<FormField id="ms-audit-frequency" label={m.MS_SETTINGS_AUDIT_FREQUENCY}>
					<Input id="ms-audit-frequency" type="number" min={MS_LIMITS.intervalMinMonths} max={MS_LIMITS.intervalMaxMonths} className="h-8 w-28 text-sm" value={form.audit} onChange={(e) => setForm((f) => ({ ...f, audit: e.target.value }))} disabled={isLoading} />
				</FormField>
				<Button size="sm" variant="outline" disabled={isLoading || !ok(form.review) || !ok(form.audit)} onClick={save}>
					{m.MS_SAVE_DETAILS}
				</Button>
			</div>
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.MS_SETTINGS_HINT(MS_LIMITS.intervalMinMonths, MS_LIMITS.intervalMaxMonths)}</p>
		</details>
	);
}

export default function ManagementReviews() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<ListData>();
	const [selected, setSelected] = useState(() => searchParams.get("review") || "");
	const [creating, setCreating] = useState(false);
	const [version, setVersion] = useState(0);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/management-reviews", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Another project or environment never shows the previous one's reviews.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("review") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const select = (id: string) => {
		setSelected(id);
		router.replace(id ? `/compliance/management-review?review=${encodeURIComponent(id)}` : "/compliance/management-review", { scroll: false });
	};

	const list = data as ListData | null;
	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) return <ErrorBox message={typeof error === "string" ? error : m.REVIEWS_LOAD_FAILED} onRetry={load} />;
	if (!list) return <IntermediateState type="loading" />;
	const s = list.settings;
	const openActions = list.reviews.reduce((n, r) => n + r.actionCounts.open, 0);
	const overdueActions = list.reviews.reduce((n, r) => n + r.actionCounts.overdue, 0);

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.REVIEWS_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile label={m.REVIEWS_TILE_TOTAL} value={list.reviews.length} />
				<ValueTile
					label={m.REVIEWS_TILE_NEXT_DUE}
					value={s.nextReviewDue ? showDay(s.nextReviewDue) : m.REVIEWS_NOT_SCHEDULED}
					hint={m.REVIEWS_INTERVAL_HINT(s.reviewIntervalMonths)}
					tone={s.reviewOverdue ? "text-red-600 dark:text-red-400" : undefined}
				/>
				<Tile label={m.REVIEWS_TILE_OPEN_ACTIONS} value={openActions} />
				<Tile label={m.REVIEWS_TILE_OVERDUE_ACTIONS} value={overdueActions} tone={overdueActions ? "text-red-600 dark:text-red-400" : undefined} />
			</div>
			{s.reviewOverdue ? (
				<p className="flex items-center gap-1.5 text-sm text-red-700 dark:text-red-400" role="status">
					<AlertTriangle className="h-4 w-4" />
					{m.REVIEWS_OVERDUE(showDay(s.nextReviewDue))}
				</p>
			) : null}

			<div className="flex flex-wrap items-center gap-2">
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}
				<div className="ml-auto">
					<Button size="sm" disabled={!list.canManage} title={list.canManage ? undefined : m.MS_READ_ONLY} onClick={() => setCreating(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.REVIEW_NEW_TITLE}
					</Button>
				</div>
			</div>
			{list.canManage ? <Settings settings={s} onDone={() => setVersion((v) => v + 1)} /> : null}

			{creating && list.canManage ? (
				<NewReview
					members={list.members}
					onCancel={() => setCreating(false)}
					onCreated={(id) => {
						setCreating(false);
						setVersion((v) => v + 1);
						select(id);
					}}
				/>
			) : null}

			<Panel title={m.REVIEWS_PANEL_TITLE(list.reviews.length)}>
				{!list.reviews.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="reviews-empty">
						{m.REVIEWS_EMPTY}
					</p>
				) : (
					<ul data-testid="reviews-list">
						{list.reviews.map((r) => (
							<li key={r.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<button
									type="button"
									onClick={() => select(r.id === selected ? "" : r.id)}
									aria-expanded={r.id === selected}
									className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${r.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
								>
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
									<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{r.title}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_MEETING_ON(showDay(r.meetingDate))}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.REVIEW_ACTIONS_COUNT(r.actionCounts.total, r.actionCounts.open)}</span>
									<ReviewStatusBadge status={r.status} />
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? <ReviewDetailView id={selected} reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={() => setVersion((v) => v + 1)} /> : null}
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MS_NOT_CERTIFICATION}</p>
		</div>
	);
}
