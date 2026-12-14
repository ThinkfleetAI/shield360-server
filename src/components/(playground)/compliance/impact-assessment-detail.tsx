"use client";

/**
 * SHIELD: one AI system impact assessment — the pre-filled facts (read-only),
 * the judgements a person makes, the next step (submit, return, approve), the
 * asset's other versions and every step taken. The server checks the
 * permission, and that nobody approves their own assessment, on every
 * change; a role without the permission (an Auditor, say) sees everything
 * and no forms.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Lock, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import { FormField, dayFromNow } from "@/components/(playground)/compliance/finding-form";
import { AssessmentStatusBadge, FactsPanel, OVERDUE_BADGE, ResidualBadge, changedSections, downloadAssessment, onDay, reviewDay } from "@/components/(playground)/compliance/impact-assessment-parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import {
	AFFECTED_GROUPS,
	ASSESSMENT_LIMITS,
	DECISIONS,
	GUARD_SETTINGS,
	HARM_CATEGORIES,
	HARM_SCALE,
	OVERSIGHT_MODES,
	PERIOD_DAYS,
	RESIDUAL_LEVELS,
	SOCIETAL_LEVELS,
	type AffectedGroup,
	type AssessmentAction,
	type AssessmentDetail,
	type Harm,
	type HarmCategory,
	type HumanSections,
	type Mitigation,
	type RisksFact,
	type SectionField,
} from "@/lib/platform/governance/impact/types";
import { formatDateTime } from "@/utils/date";
// SHIELD: EU AI Act Art. 27.
import { FUNDAMENTAL_RIGHTS } from "@/lib/platform/governance/eu-ai-act/types";
import { personName } from "@/lib/platform/governance/report-format";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type DetailData = {
	assessment: AssessmentDetail;
	nextActions: AssessmentAction[];
	missing: SectionField[];
	canManage: boolean;
	canApprove: boolean;
	/** SHIELD: who took each step, by user id; empty for an Auditor. */
	names?: Record<string, string>;
	/** SHIELD: the risks and findings linked to the asset now; null when they could not be read. */
	linkedNow?: { risks: RisksFact["risks"]; findings: RisksFact["findings"] } | null;
};

const NONE = "__none__";
const TOAST = "impact-assessment";
const ISO = "iso_42001";

function Recorded({ label, value }: { label: string; value: string }) {
	if (!value) return null;
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{value}</p>
		</div>
	);
}

function Choice<T extends string>({ id, label, value, options, labels, onChange, disabled }: { id: string; label: string; value: T | null; options: readonly T[]; labels: Record<string, string>; onChange: (v: T | null) => void; disabled: boolean }) {
	const m = getMessage();
	return (
		<FormField id={id} label={label}>
			<Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : (v as T))} disabled={disabled}>
				<SelectTrigger id={id} className="h-8 text-xs">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={NONE}>{m.IMPACT_NOT_CHOSEN}</SelectItem>
					{options.map((o) => (
						<SelectItem key={o} value={o}>
							{labels[o] || o}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</FormField>
	);
}

const controlRefs = (mitigations: Mitigation[]) =>
	mitigations
		.filter((x) => x.kind === "control")
		.map((x) => (x.ref.startsWith(`${ISO}/`) ? x.ref.slice(ISO.length + 1) : x.ref))
		.join(", ");
const policyRefs = (mitigations: Mitigation[]) =>
	mitigations
		.filter((x) => x.kind === "policy")
		.map((x) => x.ref)
		.join(", ");
const listOf = (value: string) => Array.from(new Set(value.split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean)));

/** The judgements: editable while a draft, by someone who may manage assessments. */
function SectionsForm({ assessment, editable, onSaved }: { assessment: AssessmentDetail; editable: boolean; onSaved: () => void }) {
	const m = getMessage();
	const initial = useMemo<HumanSections>(
		() => ({
			purpose: assessment.purpose,
			context: assessment.context,
			affectedGroups: assessment.affectedGroups,
			affectedNotes: assessment.affectedNotes,
			harms: assessment.harms,
			mitigations: assessment.mitigations,
			mitigationNotes: assessment.mitigationNotes,
			residualRisk: assessment.residualRisk,
			residualNotes: assessment.residualNotes,
			oversight: assessment.oversight,
			oversightNotes: assessment.oversightNotes,
			societalImpact: assessment.societalImpact,
			societalNotes: assessment.societalNotes,
			decision: assessment.decision,
			decisionNotes: assessment.decisionNotes,
			// SHIELD: EU AI Act Art. 27.
			fundamentalRights: assessment.fundamentalRights ?? [],
			friaUsage: assessment.friaUsage ?? "",
			friaGovernance: assessment.friaGovernance ?? "",
			friaNotification: assessment.friaNotification ?? "",
		}),
		[assessment]
	);
	const [form, setForm] = useState<HumanSections>(initial);
	const [controls, setControls] = useState(controlRefs(initial.mitigations));
	const [policies, setPolicies] = useState(policyRefs(initial.mitigations));
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper();
	useEffect(() => {
		setForm(initial);
		setControls(controlRefs(initial.mitigations));
		setPolicies(policyRefs(initial.mitigations));
		setErr("");
	}, [initial]);
	const disabled = !editable || isLoading;
	const set = <K extends keyof HumanSections>(key: K, value: HumanSections[K]) => setForm((f) => ({ ...f, [key]: value }));
	const harmOf = (category: HarmCategory) => form.harms.find((h) => h.category === category) ?? null;
	const setHarm = (category: HarmCategory, harm: Harm | null) =>
		set(
			"harms",
			HARM_CATEGORIES.map((c) => (c === category ? harm : harmOf(c))).filter((h): h is Harm => !!h)
		);
	const guards = form.mitigations.filter((x) => x.kind === "guard").map((x) => x.ref);

	const save = () => {
		setErr("");
		const mitigations: Mitigation[] = [
			...listOf(controls).map((c) => ({ kind: "control" as const, ref: c.includes("/") ? c : `${ISO}/${c}` })),
			...listOf(policies).map((p) => ({ kind: "policy" as const, ref: p })),
			...guards.map((g) => ({ kind: "guard" as const, ref: g })),
		];
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/impact-assessments/${encodeURIComponent(assessment.id)}`,
			responseDataKey: "data",
			body: JSON.stringify({ action: "update", ...form, mitigations }),
			successCb: () => {
				toast.success(m.IMPACT_SAVED, { id: TOAST });
				onSaved();
			},
			failureCb: (message?: string) => {
				setErr(message || m.IMPACT_SAVE_FAILED);
				toast.error(message || m.IMPACT_SAVE_FAILED, { id: TOAST });
			},
		});
	};

	const area = (key: "purpose" | "context" | "affectedNotes" | "mitigationNotes" | "residualNotes" | "oversightNotes" | "societalNotes" | "decisionNotes" | "friaUsage" | "friaGovernance" | "friaNotification", label: string, rows = 3) =>
		editable ? (
			<FormField id={`impact-${key}`} label={label}>
				<Textarea id={`impact-${key}`} rows={rows} className="text-sm" maxLength={ASSESSMENT_LIMITS[key]} value={form[key]} onChange={(e) => set(key, e.target.value)} disabled={disabled} />
			</FormField>
		) : (
			<Recorded label={label} value={form[key]} />
		);

	return (
		<div className="flex flex-col gap-5" data-testid="impact-sections">
			<section className="flex flex-col gap-3">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.IMPACT_SECTION_PURPOSE}</h3>
				{area("purpose", m.IMPACT_FIELD_PURPOSE, 3)}
				{area("context", m.IMPACT_FIELD_CONTEXT, 3)}
				{!editable && !form.purpose && !form.context ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.IMPACT_REPORT_NOT_RECORDED}</p> : null}
			</section>

			<section className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.IMPACT_SECTION_AFFECTED}</h3>
				<div className="flex flex-wrap gap-x-4 gap-y-1.5">
					{AFFECTED_GROUPS.map((g) => (
						<label key={g} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
							<input
								type="checkbox"
								checked={form.affectedGroups.includes(g)}
								disabled={disabled}
								onChange={(e) => set("affectedGroups", e.target.checked ? [...form.affectedGroups, g] : form.affectedGroups.filter((x: AffectedGroup) => x !== g))}
							/>
							{m.IMPACT_AFFECTED_LABELS[g]}
						</label>
					))}
				</div>
				{area("affectedNotes", m.IMPACT_FIELD_AFFECTED_NOTES, 2)}
			</section>

			<section className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.IMPACT_SECTION_HARMS}</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_HARMS_HINT}</p>
				<div className="overflow-x-auto">
					<table className="w-full text-sm" data-testid="impact-harms">
						<thead>
							<tr className="border-b border-stone-200 text-left text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
								{m.IMPACT_HARM_COLUMNS.map((h) => (
									<th key={h} className="px-2 py-1.5 font-medium">
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{HARM_CATEGORIES.map((c) => {
								const harm = harmOf(c);
								if (!editable && !harm) return null;
								const scale = (key: "likelihood" | "severity") => (
									<select
										aria-label={`${m.IMPACT_HARM_LABELS[c]} ${key}`}
										className="h-7 rounded-sm border border-stone-200 bg-white px-1 text-xs dark:border-stone-700 dark:bg-stone-900"
										value={harm?.[key] ?? ""}
										disabled={disabled || !harm}
										onChange={(e) => harm && setHarm(c, { ...harm, [key]: Number(e.target.value) })}
									>
										{HARM_SCALE.map((n) => (
											<option key={n} value={n}>
												{n}
											</option>
										))}
									</select>
								);
								return (
									<tr key={c} className="border-b border-stone-100 align-top dark:border-stone-800/60">
										<td className="px-2 py-1.5">
											<label className="flex items-start gap-1.5">
												{editable ? (
													<input type="checkbox" checked={!!harm} disabled={disabled} onChange={(e) => setHarm(c, e.target.checked ? { category: c, likelihood: 2, severity: 2, residual: "low", notes: "" } : null)} />
												) : null}
												<span className="flex flex-col">
													<span className="font-medium text-stone-800 dark:text-stone-200">{m.IMPACT_HARM_LABELS[c]}</span>
													<span className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_HARM_DESCRIPTIONS[c]}</span>
												</span>
											</label>
										</td>
										<td className="px-2 py-1.5">{editable ? scale("likelihood") : harm?.likelihood}</td>
										<td className="px-2 py-1.5">{editable ? scale("severity") : harm?.severity}</td>
										<td className="px-2 py-1.5">
											{editable ? (
												<select
													aria-label={`${m.IMPACT_HARM_LABELS[c]} residual`}
													className="h-7 rounded-sm border border-stone-200 bg-white px-1 text-xs dark:border-stone-700 dark:bg-stone-900"
													value={harm?.residual ?? ""}
													disabled={disabled || !harm}
													onChange={(e) => harm && setHarm(c, { ...harm, residual: e.target.value as Harm["residual"] })}
												>
													{RESIDUAL_LEVELS.map((r) => (
														<option key={r} value={r}>
															{m.IMPACT_RESIDUAL_LABELS[r]}
														</option>
													))}
												</select>
											) : harm ? (
												<ResidualBadge level={harm.residual} />
											) : null}
										</td>
										<td className="px-2 py-1.5">
											{editable ? (
												<Input className="h-7 text-xs" maxLength={ASSESSMENT_LIMITS.harmNotes} value={harm?.notes ?? ""} disabled={disabled || !harm} onChange={(e) => harm && setHarm(c, { ...harm, notes: e.target.value })} />
											) : (
												<span className="whitespace-pre-wrap text-xs text-stone-700 dark:text-stone-300">{harm?.notes}</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
				{!editable && !form.harms.length ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.IMPACT_REPORT_NOT_RECORDED}</p> : null}
			</section>

			<section className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.IMPACT_SECTION_MITIGATIONS}</h3>
				<div className="flex flex-wrap gap-x-4 gap-y-1.5">
					{GUARD_SETTINGS.filter((g) => editable || guards.includes(g)).map((g) => (
						<label key={g} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
							{editable ? (
								<input
									type="checkbox"
									checked={guards.includes(g)}
									disabled={disabled}
									onChange={(e) =>
										set("mitigations", e.target.checked ? [...form.mitigations, { kind: "guard", ref: g }] : form.mitigations.filter((x) => !(x.kind === "guard" && x.ref === g)))
									}
								/>
							) : null}
							{m.IMPACT_GUARD_LABELS[g]}
						</label>
					))}
				</div>
				{editable ? (
					<div className="grid gap-3 md:grid-cols-2">
						<FormField id="impact-controls" label={m.IMPACT_FIELD_CONTROLS} hint={m.IMPACT_FIELD_CONTROLS_HINT}>
							<Input id="impact-controls" className="h-8 font-mono text-xs" value={controls} disabled={disabled} onChange={(e) => setControls(e.target.value)} />
						</FormField>
						<FormField id="impact-policies" label={m.IMPACT_FIELD_POLICIES} hint={m.IMPACT_FIELD_POLICIES_HINT}>
							<Input id="impact-policies" className="h-8 font-mono text-xs" value={policies} disabled={disabled} onChange={(e) => setPolicies(e.target.value)} />
						</FormField>
					</div>
				) : (
					<>
						{controls ? (
							<p className="text-sm text-stone-700 dark:text-stone-300">
								{m.IMPACT_FIELD_CONTROLS}:{" "}
								<Link href={`/compliance/controls?framework=${ISO}`} className="font-mono text-xs text-sky-700 hover:underline dark:text-sky-400">
									{controls}
								</Link>
							</p>
						) : null}
						{policies ? (
							<p className="text-sm text-stone-700 dark:text-stone-300">
								{m.IMPACT_FIELD_POLICIES}: <span className="font-mono text-xs">{policies}</span>
							</p>
						) : null}
					</>
				)}
				{area("mitigationNotes", m.IMPACT_FIELD_MITIGATION_NOTES, 3)}
			</section>

			<section className="grid gap-4 md:grid-cols-2">
				<div className="flex flex-col gap-2">
					<Choice id="impact-residual" label={m.IMPACT_SECTION_NAMES.residualRisk} value={form.residualRisk} options={RESIDUAL_LEVELS} labels={m.IMPACT_RESIDUAL_LABELS} onChange={(v) => set("residualRisk", v)} disabled={disabled} />
					{area("residualNotes", m.IMPACT_FIELD_NOTES, 2)}
				</div>
				<div className="flex flex-col gap-2">
					<Choice id="impact-oversight" label={m.IMPACT_SECTION_NAMES.oversight} value={form.oversight} options={OVERSIGHT_MODES} labels={m.IMPACT_OVERSIGHT_LABELS} onChange={(v) => set("oversight", v)} disabled={disabled} />
					{area("oversightNotes", m.IMPACT_FIELD_NOTES, 2)}
				</div>
				<div className="flex flex-col gap-2">
					<Choice id="impact-societal" label={m.IMPACT_SECTION_NAMES.societalImpact} value={form.societalImpact} options={SOCIETAL_LEVELS} labels={m.IMPACT_SOCIETAL_LABELS} onChange={(v) => set("societalImpact", v)} disabled={disabled} />
					{area("societalNotes", m.IMPACT_FIELD_NOTES, 2)}
				</div>
				<div className="flex flex-col gap-2">
					<Choice id="impact-decision" label={m.IMPACT_SECTION_NAMES.decision} value={form.decision} options={DECISIONS} labels={m.IMPACT_DECISION_LABELS} onChange={(v) => set("decision", v)} disabled={disabled} />
					{area("decisionNotes", m.IMPACT_FIELD_DECISION_NOTES, 2)}
				</div>
			</section>

			{/* SHIELD: EU AI Act Art. 27 — the fundamental rights impact assessment's own sections. */}
			<section className="flex flex-col gap-3" data-testid="impact-fria">
				<div className="flex flex-col gap-0.5">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.IMPACT_SECTION_FRIA}</h3>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_FRIA_HINT}</p>
				</div>
				<div className="flex flex-wrap gap-x-4 gap-y-1.5" role="group" aria-label={m.IMPACT_FIELD_FUNDAMENTAL_RIGHTS}>
					{FUNDAMENTAL_RIGHTS.map((r) => (
						<label key={r} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
							<input
								type="checkbox"
								checked={form.fundamentalRights.includes(r)}
								disabled={disabled}
								onChange={(e) => set("fundamentalRights", e.target.checked ? [...form.fundamentalRights, r] : form.fundamentalRights.filter((x) => x !== r))}
							/>
							{m.EU_FUNDAMENTAL_RIGHT_LABELS[r] || r}
						</label>
					))}
				</div>
				{area("friaUsage", m.IMPACT_FIELD_FRIA_USAGE, 2)}
				{area("friaGovernance", m.IMPACT_FIELD_FRIA_GOVERNANCE, 3)}
				{area("friaNotification", m.IMPACT_FIELD_FRIA_NOTIFICATION, 2)}
			</section>

			{editable ? (
				<div className="flex items-center gap-3">
					<DemoReadOnly>
						<Button size="sm" onClick={save} disabled={disabled}>
							{isLoading ? m.IMPACT_SAVING : m.IMPACT_SAVE}
						</Button>
					</DemoReadOnly>
					{err ? <span className="text-xs text-red-600 dark:text-red-400">{err}</span> : null}
				</div>
			) : null}
		</div>
	);
}

/** The next step: refresh and submit a draft, return or approve one in review. */
function WorkflowPanel({ detail, onDone }: { detail: DetailData; onDone: () => void }) {
	const m = getMessage();
	const a = detail.assessment;
	const [period, setPeriod] = useState(String(a.periodDays));
	const [nextReview, setNextReview] = useState(dayFromNow(365));
	const [createRisks, setCreateRisks] = useState(true);
	const [err, setErr] = useState("");
	const { fireRequest, isLoading } = useFetchWrapper<{ assessment: AssessmentDetail; effects?: { failed: string[]; risksCreated: string[] } | null }>();
	useEffect(() => setErr(""), [a.id, a.status]);
	const send = (body: Record<string, unknown>, done: string) => {
		setErr("");
		fireRequest({
			requestType: "PATCH",
			url: `/api/governance/impact-assessments/${encodeURIComponent(a.id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: (data) => {
				const failed = (data as { effects?: { failed: string[] } | null } | undefined)?.effects?.failed ?? [];
				if (failed.length) toast.warning(m.IMPACT_EFFECTS_FAILED, { id: TOAST });
				else toast.success(done, { id: TOAST });
				onDone();
			},
			failureCb: (message?: string) => {
				setErr(message || m.IMPACT_SAVE_FAILED);
				toast.error(message || m.IMPACT_SAVE_FAILED, { id: TOAST });
			},
		});
	};
	const highHarms = a.harms.filter((h) => h.residual === "high").length;
	const can = (action: AssessmentAction) => detail.nextActions.includes(action);

	return (
		<div className="flex flex-col gap-3" data-testid="impact-workflow">
			{can("refresh_facts") ? (
				<div className="flex flex-wrap items-end gap-2">
					<FormField id="impact-period" label={m.IMPACT_PERIOD_LABEL}>
						<Select value={period} onValueChange={setPeriod} disabled={isLoading}>
							<SelectTrigger id="impact-period" className="h-8 w-[150px] text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PERIOD_DAYS.map((d) => (
									<SelectItem key={d} value={String(d)}>
										{m.IMPACT_PERIOD_OPTION(d)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</FormField>
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={isLoading} onClick={() => send({ action: "refresh_facts", periodDays: Number(period) }, m.IMPACT_FACTS_REFRESHED)}>
							<RefreshCw className="mr-1.5 h-3.5 w-3.5" />
							{m.IMPACT_REFRESH_FACTS}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{can("submit") ? (
				<div className="flex flex-col gap-1.5">
					{detail.missing.length ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.IMPACT_INCOMPLETE(detail.missing.map((f) => m.IMPACT_SECTION_NAMES[f] || f).join(", "))}</p> : null}
					<DemoReadOnly>
						<Button size="sm" className="w-fit" disabled={isLoading || detail.missing.length > 0} onClick={() => send({ action: "submit" }, m.IMPACT_SUBMITTED)}>
							{m.IMPACT_SUBMIT}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
			{can("approve") ? (
				detail.canApprove ? (
					<div className="flex flex-col gap-2">
						<FormField id="impact-next-review" label={m.IMPACT_NEXT_REVIEW_LABEL} hint={m.IMPACT_NEXT_REVIEW_HINT}>
							<Input id="impact-next-review" type="date" className="h-8 w-[170px] text-xs" value={nextReview} min={dayFromNow(1)} max={dayFromNow(ASSESSMENT_LIMITS.nextReviewMaxDays)} onChange={(e) => setNextReview(e.target.value)} disabled={isLoading} />
						</FormField>
						{highHarms ? (
							<label className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
								<input type="checkbox" checked={createRisks} disabled={isLoading} onChange={(e) => setCreateRisks(e.target.checked)} />
								{m.IMPACT_CREATE_RISKS(highHarms)}
							</label>
						) : null}
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_APPROVE_EFFECTS(a.residualRisk ? m.IMPACT_RESIDUAL_LABELS[a.residualRisk] : "")}</p>
						<div className="flex flex-wrap gap-2">
							<DemoReadOnly>
								<Button size="sm" disabled={isLoading || !nextReview} onClick={() => send({ action: "approve", nextReviewDate: nextReview, createRisks: highHarms > 0 && createRisks }, m.IMPACT_APPROVED)}>
									{m.IMPACT_APPROVE}
								</Button>
							</DemoReadOnly>
							<DemoReadOnly>
								<Button size="sm" variant="outline" disabled={isLoading} onClick={() => send({ action: "return" }, m.IMPACT_RETURNED)}>
									{m.IMPACT_RETURN}
								</Button>
							</DemoReadOnly>
						</div>
					</div>
				) : (
					<div className="flex flex-col gap-2">
						<p className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
							<Lock className="h-3.5 w-3.5" />
							{m.IMPACT_CANNOT_APPROVE_OWN}
						</p>
						<DemoReadOnly>
							<Button size="sm" variant="outline" className="w-fit" disabled={isLoading} onClick={() => send({ action: "return" }, m.IMPACT_RETURNED)}>
								{m.IMPACT_RETURN}
							</Button>
						</DemoReadOnly>
					</div>
				)
			) : null}
			{err ? <p className="text-xs text-red-600 dark:text-red-400">{err}</p> : null}
		</div>
	);
}

export default function ImpactAssessmentDetail({
	id,
	reloadKey,
	onChanged,
	onSelect,
	liveTypes,
}: {
	id: string;
	reloadKey: string;
	onChanged: () => void;
	onSelect: (id: string) => void;
	/** SHIELD: each asset's kind as the inventory sees it now, so the header and the list agree. */
	liveTypes?: Record<string, string>;
}) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<DetailData>();
	const [version, setVersion] = useState(0);
	const [exporting, setExporting] = useState<"" | "pdf" | "html">("");
	const starter = useFetchWrapper<{ assessment: { id: string } }>();

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/impact-assessments/${encodeURIComponent(id)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [id]);
	useEffect(() => {
		load();
	}, [load, reloadKey, version]);

	const changed = () => {
		setVersion((v) => v + 1);
		onChanged();
	};

	const detail = data as DetailData | null;
	if (!isFetched && isLoading) return <IntermediateState type="loading" />;
	if (error && !detail) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.IMPACT_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!detail || detail.assessment.id !== id) return <IntermediateState type="loading" />;
	const a = detail.assessment;
	const assetType = liveTypes?.[a.assetKey] || a.assetType;
	const editable = detail.canManage && a.status === "draft";

	const exportAs = async (format: "pdf" | "html") => {
		setExporting(format);
		const err = await downloadAssessment(a.id, format);
		setExporting("");
		if (err) toast.error(err, { id: TOAST });
	};
	const startVersion = () =>
		starter.fireRequest({
			requestType: "POST",
			url: "/api/governance/impact-assessments",
			responseDataKey: "data",
			body: JSON.stringify({ assetKey: a.assetKey, periodDays: a.periodDays }),
			successCb: (res) => {
				toast.success(m.IMPACT_STARTED, { id: TOAST });
				onChanged();
				const next = (res as { assessment?: { id: string } } | undefined)?.assessment?.id;
				if (next) onSelect(next);
			},
			failureCb: (message?: string) => toast.error(message || m.IMPACT_SAVE_FAILED, { id: TOAST }),
		});
	const hasOpen = a.versions.some((v) => v.status === "draft" || v.status === "in_review");

	return (
		<div className="flex flex-col gap-4" data-testid="impact-detail">
			<section className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<div className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_VERSION_OF(a.version, m.INVENTORY_TYPE_LABELS[assetType] || assetType)}</div>
						<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">
							{/* SHIELD: the asset by name; its inventory key is on hover, not in the header. */}
							<Link href={`/compliance/ai-inventory/asset?key=${encodeURIComponent(a.assetKey)}`} className="hover:underline" title={a.assetKey}>
								{a.assetName || a.assetKey}
							</Link>
						</h2>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<AssessmentStatusBadge status={a.status} />
						{a.overdue ? <span className={OVERDUE_BADGE}>{m.IMPACT_OVERDUE}</span> : null}
						<ResidualBadge level={a.residualRisk} />
						<Button size="sm" variant="outline" disabled={!!exporting} onClick={() => exportAs("pdf")}>
							<Download className="mr-1.5 h-3.5 w-3.5" />
							{exporting === "pdf" ? m.IMPACT_EXPORTING : m.IMPACT_EXPORT_PDF}
						</Button>
						<Button size="sm" variant="outline" disabled={!!exporting} onClick={() => exportAs("html")}>
							{exporting === "html" ? m.IMPACT_EXPORTING : m.IMPACT_EXPORT_HTML}
						</Button>
					</div>
				</div>
				<dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_STARTED_ON}</dt>
						<dd className="text-stone-800 dark:text-stone-200">{onDay(a.createdAt)}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_SUBMITTED_ON}</dt>
						<dd className="text-stone-800 dark:text-stone-200">{onDay(a.submittedAt) || "—"}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_APPROVED_ON}</dt>
						<dd className="text-stone-800 dark:text-stone-200">{onDay(a.approvedAt) || "—"}</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_REPORT_NEXT_REVIEW}</dt>
						<dd className={a.overdue ? "font-medium text-red-700 dark:text-red-400" : "text-stone-800 dark:text-stone-200"}>{reviewDay(a.nextReviewDate) || "—"}</dd>
					</div>
				</dl>
				{a.status === "superseded" ? <p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_SUPERSEDED_NOTE(onDay(a.supersededAt))}</p> : null}
				{a.riskIds.length ? (
					<p className="mt-2 text-xs text-stone-600 dark:text-stone-300">
						{m.IMPACT_RISKS_CREATED(a.riskIds.length)}{" "}
						{a.riskIds.map((r) => (
							<Link key={r} href={`/compliance/risk-register?risk=${encodeURIComponent(r)}`} className="mr-2 text-sky-700 hover:underline dark:text-sky-400">
								{m.IMPACT_OPEN_RISK}
							</Link>
						))}
					</p>
				) : null}
			</section>

			<div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
				<Panel title={m.IMPACT_SECTION_FACTS}>
					<FactsPanel facts={a.facts} frozenAt={a.factsFrozenAt} linkedNow={detail.linkedNow ?? null} />
				</Panel>
				<Panel title={m.IMPACT_JUDGEMENT_TITLE}>
					{!detail.canManage ? (
						<p className="mb-3 flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.IMPACT_READ_ONLY}
						</p>
					) : a.status !== "draft" ? (
						<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_LOCKED_NOTE}</p>
					) : null}
					<SectionsForm assessment={a} editable={editable} onSaved={changed} />
				</Panel>
			</div>

			{detail.canManage && (detail.nextActions.length || (!hasOpen && (a.status === "approved" || a.status === "superseded"))) ? (
				<Panel title={m.IMPACT_NEXT_STEP}>
					{detail.nextActions.length ? <WorkflowPanel detail={detail} onDone={changed} /> : null}
					{!hasOpen && (a.status === "approved" || a.status === "superseded") ? (
						<div className="flex flex-col gap-1.5">
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_NEW_VERSION_HINT}</p>
							<DemoReadOnly>
								<Button size="sm" className="w-fit" disabled={starter.isLoading} onClick={startVersion}>
									{m.IMPACT_START_NEW_VERSION}
								</Button>
							</DemoReadOnly>
						</div>
					) : null}
				</Panel>
			) : null}

			<div className="grid gap-4 lg:grid-cols-2">
				<Panel title={m.IMPACT_VERSIONS_TITLE(a.versions.length)}>
					<ul className="flex flex-col gap-1.5" data-testid="impact-versions">
						{a.versions.map((v) => (
							<li key={v.id} className="flex flex-wrap items-center gap-2 text-sm">
								<button type="button" className={`text-left hover:underline ${v.id === a.id ? "font-semibold text-stone-900 dark:text-stone-100" : "text-sky-700 dark:text-sky-400"}`} onClick={() => onSelect(v.id)}>
									{m.IMPACT_VERSION_LABEL(v.version)}
								</button>
								<AssessmentStatusBadge status={v.status} />
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{v.approvedAt ? m.IMPACT_APPROVED_DAY(onDay(v.approvedAt)) : m.IMPACT_STARTED_DAY(onDay(v.createdAt))}
									{v.supersededAt ? ` · ${m.IMPACT_SUPERSEDED_DAY(onDay(v.supersededAt))}` : ""}
								</span>
							</li>
						))}
					</ul>
				</Panel>
				<Panel title={m.IMPACT_SECTION_HISTORY}>
					<ol className="flex flex-col gap-2" data-testid="impact-timeline">
						{a.events.map((e) => (
							<li key={e.id} className="flex flex-col border-l-2 border-stone-200 pl-3 text-xs dark:border-stone-700">
								<span className="font-medium text-stone-800 dark:text-stone-200">
									{m.IMPACT_EVENT_LABELS[e.action] || e.action}
									{e.fromStatus && e.fromStatus !== e.toStatus ? ` · ${m.IMPACT_STATUS_LABELS[e.fromStatus]} → ${m.IMPACT_STATUS_LABELS[e.toStatus]}` : ""}
								</span>
								<span className="text-stone-500 dark:text-stone-400">
									{formatDateTime(e.at)}
									{e.actorUserId ? ` · ${m.FINDING_EVENT_BY(personName(e.actorUserId, detail.names))}` : ""}
									{changedSections(e.action, e.changed).length ? ` · ${m.FINDING_EVENT_CHANGED(changedSections(e.action, e.changed).join(", "))}` : ""}
								</span>
							</li>
						))}
					</ol>
				</Panel>
			</div>
		</div>
	);
}
