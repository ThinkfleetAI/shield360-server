"use client";

/**
 * SHIELD: Compliance → Internal audits (ISO/IEC 42001 clause 9.2).
 *
 * The audit programme for a framework (audits per year, when each control was
 * last audited, those not audited within the audit frequency), the audits in
 * the current environment, and one audit: its plan, the lead auditor's
 * independence, the conclusion on each control in scope, and a finding raised
 * from each nonconformity. The server checks the permission on every change;
 * a role without it (an Auditor, say) sees everything and no forms.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { FormField, dayFromNow, parseControlList } from "@/components/(playground)/compliance/finding-form";
import { AuditStatusBadge, Choice, ConclusionBadge, ErrorBox, ReadOnlyNote, Recorded, memberName, showDay, showMoment } from "@/components/(playground)/compliance/management-system-parts";
import getMessage from "@/constants/messages";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { findingHref } from "@/lib/platform/governance/findings/types";
import {
	CONCLUSIONS,
	MS_LIMITS,
	NONCONFORMITIES,
	type AuditProgramme,
	type AuditStep,
	type Conclusion,
	type InternalAuditDetail,
	type InternalAuditView,
	type ManagementSystemSettingsView,
} from "@/lib/platform/governance/management-system/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

type Member = { id: string; name: string };
type ListData = { audits: InternalAuditView[]; programme: AuditProgramme | null; settings: ManagementSystemSettingsView; canManage: boolean; members: Member[] };
type DetailData = { audit: InternalAuditDetail; nextSteps: AuditStep[]; canManage: boolean; members: Member[] };

const EXTERNAL = "__external__";

type PlanForm = { title: string; framework: string; controls: string; scope: string; criteria: string; plannedDate: string; lead: string; leadName: string; overrideReason: string };

const planOf = (audit: InternalAuditView | null, framework: string): PlanForm => ({
	title: audit?.title ?? "",
	framework: audit?.framework ?? framework,
	controls: (audit?.controlIds ?? []).join(", "),
	scope: audit?.scope ?? "",
	criteria: audit?.criteria ?? "",
	plannedDate: audit?.plannedDate ?? dayFromNow(30),
	lead: audit ? audit.leadAuditorUserId ?? (audit.leadAuditorName ? EXTERNAL : "") : "",
	leadName: audit?.leadAuditorName ?? "",
	overrideReason: audit?.independenceOverrideReason ?? "",
});

/** SHIELD: drill-down (C13) — one control on the controls page, open. */
export const controlHref = (framework: string, controlId: string) => `/compliance/controls?${new URLSearchParams({ framework, control: controlId }).toString()}`;

function usePatch(id: string, onDone: () => void) {
	const m = getMessage();
	const { fireRequest, isLoading } = useFetchWrapper<unknown>();
	const [err, setErr] = useState("");
	const send = (body: Record<string, unknown>, success = m.MS_SAVED) => {
		setErr("");
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/internal-audits/${encodeURIComponent(id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: () => {
				toast.success(success, { id: "audit-change" });
				onDone();
			},
			failureCb: (message?: string) => {
				setErr(message || m.MS_SAVE_FAILED);
				toast.error(message || m.MS_SAVE_FAILED, { id: "audit-change" });
			},
		});
	};
	return { send, isLoading, err };
}

/** The plan: what is audited, against what, when and by whom. Used to plan an audit and to change one still planned. */
function PlanFields({ form, set, members, disabled }: { form: PlanForm; set: (key: keyof PlanForm, value: string) => void; members: Member[]; disabled: boolean }) {
	const m = getMessage();
	const frameworks = POLICY_PACKS.map((p) => ({ value: p.framework as string, label: m.CONTROLS_FRAMEWORK_LABELS[p.framework] || p.framework }));
	return (
		<div className="grid gap-3 md:grid-cols-2">
			<FormField id="audit-title" label={m.AUDIT_FIELD_TITLE}>
				<Input id="audit-title" className="h-8 text-sm" maxLength={MS_LIMITS.title} value={form.title} onChange={(e) => set("title", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="audit-planned" label={m.AUDIT_FIELD_PLANNED}>
				<Input id="audit-planned" type="date" className="h-8 text-sm" value={form.plannedDate} onChange={(e) => set("plannedDate", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="audit-framework" label={m.AUDIT_FIELD_FRAMEWORK}>
				<Choice id="audit-framework" label={m.AUDIT_FIELD_FRAMEWORK} value={form.framework} options={frameworks} onChange={(v) => set("framework", v)} disabled={disabled} className="h-8 w-full text-xs" />
			</FormField>
			<FormField id="audit-controls" label={m.AUDIT_FIELD_CONTROLS} hint={m.AUDIT_FIELD_CONTROLS_HINT}>
				<Input id="audit-controls" className="h-8 font-mono text-xs" value={form.controls} onChange={(e) => set("controls", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="audit-scope" label={m.AUDIT_FIELD_SCOPE}>
				<Textarea id="audit-scope" rows={2} className="text-sm" maxLength={MS_LIMITS.scope} value={form.scope} onChange={(e) => set("scope", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="audit-criteria" label={m.AUDIT_FIELD_CRITERIA} hint={m.AUDIT_FIELD_CRITERIA_HINT}>
				<Textarea id="audit-criteria" rows={2} className="text-sm" maxLength={MS_LIMITS.criteria} value={form.criteria} onChange={(e) => set("criteria", e.target.value)} disabled={disabled} />
			</FormField>
			<FormField id="audit-lead" label={m.AUDIT_FIELD_LEAD} hint={m.AUDIT_FIELD_LEAD_HINT}>
				<Choice
					id="audit-lead"
					label={m.AUDIT_FIELD_LEAD}
					value={form.lead || "__none__"}
					options={[{ value: "__none__", label: m.AUDIT_LEAD_NONE }, ...members.map((u) => ({ value: u.id, label: u.name })), { value: EXTERNAL, label: m.AUDIT_LEAD_EXTERNAL }]}
					onChange={(v) => set("lead", v === "__none__" ? "" : v)}
					disabled={disabled}
					className="h-8 w-full text-xs"
				/>
			</FormField>
			{form.lead === EXTERNAL ? (
				<FormField id="audit-lead-name" label={m.AUDIT_FIELD_LEAD_NAME}>
					<Input id="audit-lead-name" className="h-8 text-sm" maxLength={MS_LIMITS.leadAuditorName} value={form.leadName} onChange={(e) => set("leadName", e.target.value)} disabled={disabled} />
				</FormField>
			) : null}
			<div className="md:col-span-2">
				<FormField id="audit-override" label={m.AUDIT_FIELD_OVERRIDE} hint={m.AUDIT_FIELD_OVERRIDE_HINT(MS_LIMITS.overrideReasonMin)}>
					<Textarea id="audit-override" rows={2} className="text-sm" maxLength={MS_LIMITS.overrideReason} value={form.overrideReason} onChange={(e) => set("overrideReason", e.target.value)} disabled={disabled} />
				</FormField>
			</div>
		</div>
	);
}

const planBody = (form: PlanForm) => ({
	title: form.title.trim(),
	framework: form.framework,
	controlIds: parseControlList(form.controls),
	scope: form.scope.trim(),
	criteria: form.criteria.trim(),
	plannedDate: form.plannedDate,
	leadAuditorUserId: form.lead && form.lead !== EXTERNAL ? form.lead : null,
	leadAuditorName: form.lead === EXTERNAL ? form.leadName.trim() : "",
	overrideReason: form.overrideReason.trim(),
});

function PlanAudit({ members, framework, onPlanned, onCancel }: { members: Member[]; framework: string; onPlanned: (id: string) => void; onCancel: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<PlanForm>(() => planOf(null, framework));
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ audit: InternalAuditView }>();
	const set = (key: keyof PlanForm, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const submit = () => {
		setErr("");
		fireRequest({
			requestType: "POST",
			url: "/api/governance/internal-audits",
			responseDataKey: "data",
			body: JSON.stringify(planBody(form)),
			successCb: (data?: { audit?: InternalAuditView }) => {
				toast.success(m.AUDIT_PLANNED, { id: "audit-plan" });
				if (data?.audit) onPlanned(data.audit.id);
			},
			failureCb: (message?: string) => setErr(message || m.MS_SAVE_FAILED),
		});
	};
	return (
		<Panel title={m.AUDIT_PLAN_TITLE}>
			<div className="flex flex-col gap-3" data-testid="audit-plan-form">
				<PlanFields form={form} set={set} members={members} disabled={isLoading} />
				{err ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-400">
						{err}
					</p>
				) : null}
				<div className="flex gap-2">
					<Button size="sm" disabled={isLoading || !form.title.trim() || !form.plannedDate} onClick={submit}>
						{m.AUDIT_PLAN_SUBMIT}
					</Button>
					<Button size="sm" variant="outline" onClick={onCancel} disabled={isLoading}>
						{m.MS_CANCEL}
					</Button>
				</div>
			</div>
		</Panel>
	);
}

/** The conclusion on each control in scope; editable while the audit is in progress. */
function Conclusions({ detail, onDone }: { detail: DetailData; onDone: () => void }) {
	const m = getMessage();
	const a = detail.audit;
	const editable = detail.canManage && a.status === "in_progress";
	const recorded = useMemo(() => new Map(a.conclusions.map((c) => [c.controlId, c])), [a.conclusions]);
	const [draft, setDraft] = useState<Record<string, { conclusion: string; note: string }>>({});
	const [summary, setSummary] = useState(a.summary);
	const { send, isLoading, err } = usePatch(a.id, onDone);
	useEffect(() => {
		setDraft({});
		setSummary(a.summary);
	}, [a.id, a.updatedAt, a.summary]);

	const value = (controlId: string) => draft[controlId] ?? { conclusion: recorded.get(controlId)?.conclusion ?? "", note: recorded.get(controlId)?.note ?? "" };
	const changed = Object.entries(draft).filter(([id, d]) => d.conclusion && (d.conclusion !== recorded.get(id)?.conclusion || d.note !== (recorded.get(id)?.note ?? "")));
	const options = CONCLUSIONS.map((c) => ({ value: c, label: m.CONCLUSION_LABELS[c] }));
	const raise = (controlId: string) => send({ action: "raise_finding", controlId }, m.AUDIT_FINDING_RAISED);

	return (
		<div className="flex flex-col gap-3">
			<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AUDIT_CONCLUSIONS_TITLE(a.conclusions.length, a.controls.length)}</span>
			<div className="overflow-x-auto">
				<table className="w-full text-left text-xs" data-testid="audit-conclusions">
					<thead className="text-stone-500 dark:text-stone-400">
						<tr>
							<th className="py-1.5 pr-3 font-medium">{m.AUDIT_COL_CONTROL}</th>
							<th className="py-1.5 pr-3 font-medium">{m.AUDIT_COL_CONCLUSION}</th>
							<th className="py-1.5 pr-3 font-medium">{m.AUDIT_COL_NOTE}</th>
							<th className="py-1.5 font-medium">{m.AUDIT_COL_FINDING}</th>
						</tr>
					</thead>
					<tbody>
						{a.controls.map((c) => {
							const v = value(c.controlId);
							const saved = recorded.get(c.controlId);
							const nc = !!saved && NONCONFORMITIES.includes(saved.conclusion);
							return (
								<tr key={c.controlId} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="py-1.5 pr-3">
										{/* SHIELD: drill-down (C13) — the control itself, with its checks and evidence. */}
										<Link href={controlHref(a.framework, c.controlId)} className="font-mono text-sky-700 hover:underline dark:text-sky-400">
											{c.controlId}
										</Link>
										<span className="block text-stone-500 dark:text-stone-400">{c.title}</span>
									</td>
									<td className="py-1.5 pr-3">
										{editable ? (
											<Choice
												label={m.AUDIT_COL_CONCLUSION}
												value={v.conclusion || "__unset__"}
												options={[{ value: "__unset__", label: m.AUDIT_CONCLUSION_UNSET }, ...options]}
												onChange={(next) => setDraft((d) => ({ ...d, [c.controlId]: { ...v, conclusion: next === "__unset__" ? "" : next } }))}
												disabled={isLoading}
												className="h-7 w-[170px] text-xs"
											/>
										) : saved ? (
											<ConclusionBadge conclusion={saved.conclusion} />
										) : (
											<span className="text-stone-400 dark:text-stone-500">{m.AUDIT_CONCLUSION_UNSET}</span>
										)}
									</td>
									<td className="py-1.5 pr-3">
										{editable ? (
											<Input
												className="h-7 text-xs"
												aria-label={m.AUDIT_COL_NOTE}
												maxLength={MS_LIMITS.note}
												value={v.note}
												onChange={(e) => setDraft((d) => ({ ...d, [c.controlId]: { ...v, note: e.target.value } }))}
												disabled={isLoading}
											/>
										) : (
											<span className="whitespace-pre-wrap text-stone-700 dark:text-stone-300">{saved?.note}</span>
										)}
									</td>
									<td className="py-1.5">
										{saved?.findingId ? (
											<Link href={findingHref(saved.findingId)} className="text-sky-700 hover:underline dark:text-sky-400">
												{m.AUDIT_VIEW_FINDING}
											</Link>
										) : nc && detail.canManage && a.status !== "planned" ? (
											<DemoReadOnly>
												<Button size="sm" variant="outline" className="h-7 text-xs" disabled={isLoading} onClick={() => raise(c.controlId)}>
													{m.AUDIT_RAISE_FINDING}
												</Button>
											</DemoReadOnly>
										) : null}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			{editable ? (
				<div className="flex flex-col gap-2">
					<FormField id="audit-summary" label={m.AUDIT_FIELD_SUMMARY} hint={m.AUDIT_FIELD_SUMMARY_HINT}>
						<Textarea id="audit-summary" rows={4} className="text-sm" maxLength={MS_LIMITS.summary} value={summary} onChange={(e) => setSummary(e.target.value)} disabled={isLoading} />
					</FormField>
					<div className="flex flex-wrap gap-2">
						<Button
							size="sm"
							variant="outline"
							disabled={isLoading || (!changed.length && summary === a.summary)}
							onClick={() =>
								send({
									action: "conclude",
									conclusions: changed.map(([controlId, d]) => ({ controlId, conclusion: d.conclusion as Conclusion, note: d.note })),
									...(summary !== a.summary ? { summary } : {}),
								})
							}
						>
							{m.AUDIT_SAVE_CONCLUSIONS}
						</Button>
						{detail.nextSteps.includes("report") ? (
							<Button size="sm" disabled={isLoading || !!changed.length || summary !== a.summary || !a.summary.trim() || a.conclusions.length < a.controls.length} onClick={() => send({ action: "report" })}>
								{m.AUDIT_STEP_LABELS.report}
							</Button>
						) : null}
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUDIT_REPORT_HINT}</p>
				</div>
			) : (
				<Recorded label={m.AUDIT_FIELD_SUMMARY} value={a.summary} />
			)}
			{err ? (
				<p role="alert" className="text-xs text-red-700 dark:text-red-400">
					{err}
				</p>
			) : null}
		</div>
	);
}

function AuditDetailView({ id, reloadKey, onChanged }: { id: string; reloadKey: string; onChanged: () => void }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<DetailData>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/internal-audits/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => load(), [load, reloadKey]);
	const detail = data as DetailData | null;
	const changed = () => {
		load();
		onChanged();
	};
	const [form, setForm] = useState<PlanForm | null>(null);
	useEffect(() => setForm(detail ? planOf(detail.audit, detail.audit.framework) : null), [detail]);
	const { send, isLoading: saving, err } = usePatch(id, changed);

	if (error && !detail) return <ErrorBox message={typeof error === "string" ? error : m.AUDITS_LOAD_FAILED} onRetry={load} />;
	if (!detail || detail.audit.id !== id || !form) return isLoading ? <IntermediateState type="loading" /> : null;
	const a = detail.audit;
	const lead = a.leadAuditorUserId ? memberName(detail.members, a.leadAuditorUserId) : a.leadAuditorName;
	const set = (key: keyof PlanForm, value: string) => setForm((f) => (f ? { ...f, [key]: value } : f));

	return (
		<Panel title={a.title} actions={<AuditStatusBadge status={a.status} />}>
			<div className="flex flex-col gap-4" data-testid="audit-detail">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
					<span>{m.CONTROLS_FRAMEWORK_LABELS[a.framework] || a.framework}</span>
					<span>{a.controlIds.length ? m.AUDIT_SCOPE_CONTROLS(a.controlsInScope) : m.AUDIT_SCOPE_ALL(a.controlsInScope)}</span>
					<span>{m.AUDIT_PLANNED_FOR(showDay(a.plannedDate))}</span>
					{a.overdue ? (
						<span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							{m.AUDIT_OVERDUE}
						</span>
					) : null}
					<span>{lead ? m.AUDIT_LED_BY(lead) : m.AUDIT_NO_LEAD}</span>
					{a.startedAt ? <span>{m.AUDIT_STARTED_ON(showMoment(a.startedAt))}</span> : null}
					{a.reportedAt ? <span>{m.AUDIT_REPORTED_ON(showMoment(a.reportedAt))}</span> : null}
				</div>
				<Recorded label={m.AUDIT_FIELD_SCOPE} value={a.scope} />
				<Recorded label={m.AUDIT_FIELD_CRITERIA} value={a.criteria} />
				{a.independenceConflicts.length ? (
					<div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300" data-testid="audit-independence">
						<p className="font-medium">{m.AUDIT_INDEPENDENCE_WARNING(a.independenceConflicts.length)}</p>
						<p className="mt-1 font-mono">{a.independenceConflicts.join(", ")}</p>
						{a.independenceOverrideReason ? <p className="mt-1 whitespace-pre-wrap">{m.AUDIT_INDEPENDENCE_REASON(a.independenceOverrideReason)}</p> : null}
					</div>
				) : null}

				{detail.canManage && a.status === "planned" ? (
					<div className="flex flex-col gap-3 border-t border-stone-100 pt-3 dark:border-stone-800">
						<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AUDIT_EDIT_PLAN}</span>
						<PlanFields form={form} set={set} members={detail.members} disabled={saving} />
						<div className="flex flex-wrap gap-2">
							<Button size="sm" variant="outline" disabled={saving || !form.title.trim()} onClick={() => send({ action: "update", ...planBody(form) })}>
								{m.MS_SAVE_DETAILS}
							</Button>
							<Button size="sm" disabled={saving || (!a.leadAuditorUserId && !a.leadAuditorName)} onClick={() => send({ action: "start", ...(form.overrideReason.trim() ? { overrideReason: form.overrideReason.trim() } : {}) })}>
								{m.AUDIT_STEP_LABELS.start}
							</Button>
						</div>
						{err ? (
							<p role="alert" className="text-xs text-red-700 dark:text-red-400">
								{err}
							</p>
						) : null}
					</div>
				) : null}

				{a.status !== "planned" ? (
					<div className="border-t border-stone-100 pt-3 dark:border-stone-800">
						<Conclusions detail={detail} onDone={changed} />
					</div>
				) : null}
				{!detail.canManage ? <ReadOnlyNote /> : null}
			</div>
		</Panel>
	);
}

function Programme({ programme, settings }: { programme: AuditProgramme; settings: ManagementSystemSettingsView }) {
	const m = getMessage();
	return (
		<Panel id="audit-programme" title={m.AUDIT_PROGRAMME_TITLE(m.CONTROLS_FRAMEWORK_LABELS[programme.framework] || programme.framework)}>
			<div className="flex flex-col gap-3" data-testid="audit-programme">
				<p className="text-xs text-stone-600 dark:text-stone-300">{m.AUDIT_PROGRAMME_INTRO(settings.auditFrequencyMonths, programme.due, programme.controls.length)}</p>
				{programme.years.length ? (
					<div className="flex flex-wrap gap-3 text-xs text-stone-700 dark:text-stone-300">
						{programme.years.map((y) => (
							<span key={y.year} className="rounded-md border border-stone-200 px-2 py-1 dark:border-stone-700">
								{m.AUDIT_PROGRAMME_YEAR(y.year, y.planned, y.reported)}
							</span>
						))}
					</div>
				) : null}
				<div className="max-h-80 overflow-auto">
					<table className="w-full text-left text-xs">
						<thead className="sticky top-0 bg-white text-stone-500 dark:bg-stone-900 dark:text-stone-400">
							<tr>
								<th className="py-1.5 pr-3 font-medium">{m.AUDIT_COL_CONTROL}</th>
								<th className="py-1.5 pr-3 font-medium">{m.AUDIT_COL_LAST_AUDITED}</th>
								<th className="py-1.5 font-medium">{m.AUDIT_COL_LAST_CONCLUSION}</th>
							</tr>
						</thead>
						<tbody>
							{programme.controls.map((c) => (
								<tr key={c.controlId} className={`border-t border-stone-100 dark:border-stone-800 ${c.due ? "bg-amber-50/70 dark:bg-amber-950/20" : ""}`}>
									<td className="py-1.5 pr-3">
										<Link href={controlHref(programme.framework, c.controlId)} className="font-mono text-sky-700 hover:underline dark:text-sky-400">
											{c.controlId}
										</Link>{" "}
										<span className="text-stone-500 dark:text-stone-400">{c.title}</span>
									</td>
									<td className={`py-1.5 pr-3 ${c.due ? "font-medium text-amber-800 dark:text-amber-300" : "text-stone-700 dark:text-stone-300"}`}>
										{c.notApplicable && !c.lastAudited ? m.AUDIT_PROGRAMME_NOT_APPLICABLE : c.lastAudited ? showMoment(c.lastAudited) : m.AUDIT_NEVER_AUDITED}
										{c.due ? ` · ${m.AUDIT_DUE}` : ""}
									</td>
									<td className="py-1.5">{c.lastConclusion ? <ConclusionBadge conclusion={c.lastConclusion} /> : null}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</Panel>
	);
}

export default function InternalAudits() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<ListData>();
	const [framework, setFramework] = useState(() => searchParams.get("framework") || "iso_42001");
	const [selected, setSelected] = useState(() => searchParams.get("audit") || "");
	const [planning, setPlanning] = useState(false);
	const [version, setVersion] = useState(0);
	const [view, setView] = useState("");

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/internal-audits?framework=${encodeURIComponent(framework)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [framework]);

	// Another project or environment never shows the previous one's audits.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("audit") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const select = (id: string) => {
		setSelected(id);
		router.replace(id ? `/compliance/internal-audits?audit=${encodeURIComponent(id)}` : "/compliance/internal-audits", { scroll: false });
	};

	const list = data as ListData | null;
	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) return <ErrorBox message={typeof error === "string" ? error : m.AUDITS_LOAD_FAILED} onRetry={load} />;
	if (!list) return <IntermediateState type="loading" />;
	const count = (status: string) => list.audits.filter((a) => a.status === status).length;
	const toggleView = (next: string) => setView((cur) => (cur === next ? "" : next));
	const frameworks = POLICY_PACKS.map((p) => ({ value: p.framework as string, label: m.CONTROLS_FRAMEWORK_LABELS[p.framework] || p.framework }));

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.AUDITS_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				{/* SHIELD: drill-down (C13) — each tile narrows the list to the audits it counts; Due opens the programme. */}
				<Tile onClick={() => toggleView("planned")} pressed={view === "planned"} label={m.AUDITS_TILE_PLANNED} value={count("planned")} />
				<Tile onClick={() => toggleView("in_progress")} pressed={view === "in_progress"} label={m.AUDITS_TILE_IN_PROGRESS} value={count("in_progress")} />
				<Tile onClick={() => toggleView("reported")} pressed={view === "reported"} label={m.AUDITS_TILE_REPORTED} value={count("reported")} />
				<Tile onClick={() => toggleView("overdue")} pressed={view === "overdue"} label={m.AUDITS_TILE_OVERDUE} value={list.audits.filter((a) => a.overdue).length} tone={list.audits.some((a) => a.overdue) ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile href="#audit-programme" label={m.AUDITS_TILE_DUE} value={list.programme?.due ?? 0} tone={list.programme?.due ? "text-amber-600 dark:text-amber-400" : undefined} />
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<Choice label={m.AUDIT_FIELD_FRAMEWORK} value={framework} options={frameworks} onChange={setFramework} />
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}
				<div className="ml-auto">
					<Button size="sm" disabled={!list.canManage} title={list.canManage ? undefined : m.MS_READ_ONLY} onClick={() => setPlanning(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.AUDIT_PLAN_TITLE}
					</Button>
				</div>
			</div>

			{planning && list.canManage ? (
				<PlanAudit
					members={list.members}
					framework={framework}
					onCancel={() => setPlanning(false)}
					onPlanned={(id) => {
						setPlanning(false);
						setVersion((v) => v + 1);
						select(id);
					}}
				/>
			) : null}

			<Panel title={m.AUDITS_PANEL_TITLE(list.audits.length)}>
				{!list.audits.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="audits-empty">
						{m.AUDITS_EMPTY}
					</p>
				) : (
					<ul data-testid="audits-list">
						{list.audits.filter((a) => !view || (view === "overdue" ? a.overdue : a.status === view)).map((a) => (
							<li key={a.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<button
									type="button"
									onClick={() => select(a.id === selected ? "" : a.id)}
									aria-expanded={a.id === selected}
									className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40 ${a.id === selected ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
								>
									<ChevronRight className="h-4 w-4 shrink-0 text-stone-400 dark:text-stone-500" />
									<span className="min-w-0 flex-1 text-sm font-medium text-stone-900 dark:text-stone-100">{a.title}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_FRAMEWORK_LABELS[a.framework] || a.framework}</span>
									<span className={`text-xs ${a.overdue ? "font-medium text-red-700 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>{m.AUDIT_PLANNED_FOR(showDay(a.plannedDate))}</span>
									{a.conclusionCounts.major_nc + a.conclusionCounts.minor_nc ? (
										<span className="text-xs text-amber-700 dark:text-amber-400">{m.AUDIT_NONCONFORMITIES(a.conclusionCounts.major_nc, a.conclusionCounts.minor_nc)}</span>
									) : null}
									<AuditStatusBadge status={a.status} />
								</button>
							</li>
						))}
					</ul>
				)}
			</Panel>

			{selected ? <AuditDetailView id={selected} reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={() => setVersion((v) => v + 1)} /> : null}

			{list.programme ? <Programme programme={list.programme} settings={list.settings} /> : null}
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MS_NOT_CERTIFICATION}</p>
		</div>
	);
}
