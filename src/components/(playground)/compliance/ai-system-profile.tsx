"use client";

/**
 * SHIELD: NAIC AI system register — the profile panel on an AI inventory
 * asset's page: what the NAIC AI Risk Evaluation Supplement asks about the
 * system or model, the tiering questions, the inherent tier with its reasons
 * (worked out as you type, the same way the server does), the residual risk,
 * and an analyst's tier override. Saving is audited.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { computeInherentRisk, effectiveRisk } from "@/lib/platform/governance/ai-systems/tiering";
import {
	AUTONOMY_LEVELS,
	DATA_SENSITIVITY_LEVELS,
	DECISION_ROLES,
	DEVELOPMENT_SOURCES,
	MODEL_TYPES,
	OPERATION_AREAS,
	PRODUCTION_STATUSES,
	REVERSIBILITY_LEVELS,
	RISK_TIERS,
	SYSTEM_KINDS,
	TRAINING_SOURCES,
	VENDOR_DEPENDENCE_LEVELS,
	VOLUME_LEVELS,
	type RiskMethodology,
	type SystemProfile,
	type TierResult,
} from "@/lib/platform/governance/ai-systems/types";
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type AssetRef = { key: string; type: string; name: string; vendor: string };
type ProfileView = SystemProfile & { inherent: TierResult; effectiveRisk: SystemProfile["riskOverride"] };
type Payload = {
	asset: AssetRef | null;
	profile: ProfileView;
	recorded: boolean;
	methodology: RiskMethodology;
	canManage: boolean;
	options: { vendors: AssetRef[]; systems: AssetRef[] };
};

const NONE = "__none__";
const TOAST_ID = "ai-system-profile";

const TEXT_FIELDS = [
	"name",
	"description",
	"agenticObjectives",
	"agenticActions",
	"consumerImpactDetail",
	"financialImpactBasis",
	"financialStatementEffect",
	"version",
	"vendorName",
	"limitations",
	"modelRisks",
	"errorHandling",
	"residualRationale",
] as const;
const BOOL_FIELDS = ["directConsumerImpact", "materialFinancialImpact", "purchased", "builtForCompany", "modifiable", "humanInLoop"] as const;
const CHOICE_FIELDS = ["kind", "decisionRole", "productionStatus", "development", "training", "residualRisk", "parentKey", "vendorKey", "implementationDate"] as const;
const TIERING_FIELDS = ["autonomy", "reversibility", "volume", "dataSensitivity", "vendorDependence"] as const;

type Draft = Record<(typeof TEXT_FIELDS)[number] | (typeof BOOL_FIELDS)[number] | (typeof CHOICE_FIELDS)[number] | (typeof TIERING_FIELDS)[number] | "financialExposure" | "linesOfBusiness", string> & {
	operationAreas: string[];
	modelTypes: string[];
};

const boolText = (v: boolean | null) => (v === true ? "yes" : v === false ? "no" : "");
const textBool = (v: string) => (v === "yes" ? true : v === "no" ? false : null);

function draftOf(p: SystemProfile): Draft {
	const d = {} as Draft;
	for (const f of TEXT_FIELDS) d[f] = p[f] ?? "";
	for (const f of BOOL_FIELDS) d[f] = boolText(p[f]);
	for (const f of CHOICE_FIELDS) d[f] = (p[f] as string | null) ?? "";
	for (const f of TIERING_FIELDS) d[f] = p.tiering[f] ?? "";
	d.financialExposure = p.tiering.financialExposure === null ? "" : String(p.tiering.financialExposure);
	d.linesOfBusiness = p.linesOfBusiness.join(", ");
	d.operationAreas = [...p.operationAreas];
	d.modelTypes = [...p.modelTypes];
	return d;
}

/** The request body for a draft: every field, as the API takes it. */
export function bodyOf(d: Draft) {
	const exposure = d.financialExposure.trim() === "" ? null : Number(d.financialExposure.replace(/[,\s]/g, ""));
	return {
		...Object.fromEntries(TEXT_FIELDS.filter((f) => f !== "name" || d.name.trim()).map((f) => [f, d[f]])),
		...Object.fromEntries(BOOL_FIELDS.map((f) => [f, textBool(d[f])])),
		...Object.fromEntries(CHOICE_FIELDS.map((f) => [f, d[f] || null])),
		kind: d.kind || "system",
		linesOfBusiness: d.linesOfBusiness
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
		operationAreas: d.operationAreas,
		modelTypes: d.modelTypes,
		tiering: { ...Object.fromEntries(TIERING_FIELDS.map((f) => [f, d[f] || null])), financialExposure: exposure !== null && Number.isFinite(exposure) ? exposure : null },
	};
}

/** The profile a draft describes, for working out its tier as it is typed. */
function profileOf(d: Draft, base: SystemProfile): SystemProfile {
	const body = bodyOf(d);
	return { ...base, ...(body as unknown as Partial<SystemProfile>), tiering: body.tiering as SystemProfile["tiering"] };
}

export function TierBadge({ tier }: { tier: string | null | undefined }) {
	const m = getMessage();
	if (!tier) return <span className="text-xs text-stone-400 dark:text-stone-500">{m.NAIC_UNTIERED}</span>;
	const tone =
		tier === "high"
			? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
			: tier === "moderate"
				? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
				: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300";
	return <span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${tone}`}>{m.NAIC_TIER_BADGE(tier)}</span>;
}

function Choice({ id, label, value, options, onChange, disabled, hint }: { id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; disabled: boolean; hint?: string }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			<Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)} disabled={disabled}>
				<SelectTrigger id={id} aria-label={label}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={NONE}>{m.AI_SYSTEM_ANSWER_NONE}</SelectItem>
					{options.map((o) => (
						<SelectItem key={o.value} value={o.value}>
							{o.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{hint ? <p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p> : null}
		</div>
	);
}

function TextArea({ id, label, value, onChange, disabled, max = 4000 }: { id: string; label: string; value: string; onChange: (v: string) => void; disabled: boolean; max?: number }) {
	return (
		<div className="flex flex-col gap-1.5 md:col-span-2">
			<Label htmlFor={id}>{label}</Label>
			<Textarea id={id} rows={2} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} maxLength={max} />
		</div>
	);
}

function Checks({ label, values, options, onChange, disabled, hints }: { label: string; values: string[]; options: { value: string; label: string }[]; onChange: (v: string[]) => void; disabled: boolean; hints?: Record<string, string> }) {
	return (
		<fieldset className="flex flex-col gap-1.5 md:col-span-2">
			<legend className="mb-1 text-sm font-medium text-stone-900 dark:text-stone-100">{label}</legend>
			<div className="grid gap-1.5 sm:grid-cols-2">
				{options.map((o) => (
					<label key={o.value} className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200" title={hints?.[o.value]}>
						<Checkbox
							checked={values.includes(o.value)}
							onCheckedChange={(checked) => onChange(checked ? [...values, o.value] : values.filter((v) => v !== o.value))}
							disabled={disabled}
							className="mt-0.5"
						/>
						<span>{o.label}</span>
					</label>
				))}
			</div>
		</fieldset>
	);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div className="border-t border-stone-200 pt-4 first:border-0 first:pt-0 dark:border-stone-800">
			<h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			<div className="grid gap-4 md:grid-cols-2">{children}</div>
		</div>
	);
}

export function TierReasons({ result }: { result: TierResult }) {
	const m = getMessage();
	const label = (f: string) => m.NAIC_TIERING_QUESTION_LABELS[f] || f;
	return (
		<div className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-400">
			{result.missing.length ? <p className="text-amber-700 dark:text-amber-400">{m.NAIC_TIER_MISSING(result.missing.map(label).join(", "))}</p> : null}
			{result.reasons.length ? (
				<ul className="list-disc pl-4">
					{result.reasons.map((r) => (
						<li key={r.code}>
							{m.NAIC_TIER_REASON_LABELS[r.code] || r.code}
							{r.points ? ` · ${m.NAIC_TIER_POINTS(r.points)}` : ` · ${m.NAIC_TIER_TRIGGER}`}
						</li>
					))}
				</ul>
			) : null}
			{result.material.basis ? <p>{m.NAIC_TIER_MATERIAL_BASIS[result.material.basis]}</p> : null}
			{result.unanswered.length ? <p>{m.NAIC_TIER_UNANSWERED(result.unanswered.map(label).join(", "))}</p> : null}
		</div>
	);
}

function OverrideForm({ assetKey, profile, canManage, onSaved }: { assetKey: string; profile: ProfileView; canManage: boolean; onSaved: (p: ProfileView) => void }) {
	const m = getMessage();
	const [risk, setRisk] = useState(profile.riskOverride ?? "");
	const [reason, setReason] = useState(profile.riskOverrideReason);
	const { fireRequest, isLoading } = useFetchWrapper<{ profile: ProfileView }>();
	useEffect(() => {
		setRisk(profile.riskOverride ?? "");
		setReason(profile.riskOverrideReason);
	}, [profile.riskOverride, profile.riskOverrideReason]);
	const send = (value: string | null) => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		fireRequest({
			requestType: "PUT",
			url: "/api/governance/ai-systems/override",
			responseDataKey: "data",
			body: JSON.stringify({ key: assetKey, risk: value, reason: value ? reason : "" }),
			successCb: (res?: { profile: ProfileView }) => {
				if (res?.profile) onSaved(res.profile);
				toast.success(m.AI_SYSTEM_OVERRIDE_SAVED, { id: TOAST_ID });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};
	const disabled = !canManage || isLoading;
	return (
		<div className="rounded-sm border border-stone-200 p-3 dark:border-stone-800">
			<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AI_SYSTEM_OVERRIDE_TITLE}</p>
			<p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_OVERRIDE_HINT}</p>
			{profile.riskOverride && profile.riskOverrideAt ? (
				<p className="mb-2 text-xs text-stone-600 dark:text-stone-300">{m.AI_SYSTEM_OVERRIDDEN(m.NAIC_TIER_LABELS[profile.riskOverride], formatDateTime(profile.riskOverrideAt, { dateStyle: "medium" }))}</p>
			) : null}
			<div className="grid gap-3 md:grid-cols-[10rem_1fr]">
				<Choice id="ai-system-override" label={m.AI_SYSTEM_OVERRIDE_TIER} value={risk} options={RISK_TIERS.map((t) => ({ value: t, label: m.NAIC_TIER_LABELS[t] }))} onChange={setRisk} disabled={disabled} />
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="ai-system-override-reason">{m.AI_SYSTEM_OVERRIDE_REASON}</Label>
					<Input id="ai-system-override-reason" value={reason} onChange={(e) => setReason(e.target.value)} disabled={disabled} maxLength={2000} />
				</div>
			</div>
			{canManage ? (
				<DemoReadOnly>
					<div className="mt-3 flex flex-wrap gap-2">
						<Button size="sm" variant="outline" onClick={() => send(risk)} disabled={disabled || !risk || !reason.trim()}>
							{m.AI_SYSTEM_OVERRIDE_SAVE}
						</Button>
						{profile.riskOverride ? (
							<Button size="sm" variant="ghost" onClick={() => send(null)} disabled={disabled}>
								{m.AI_SYSTEM_OVERRIDE_CLEAR}
							</Button>
						) : null}
					</div>
				</DemoReadOnly>
			) : null}
		</div>
	);
}

export default function AiSystemProfilePanel({ assetKey, reloadKey }: { assetKey: string; reloadKey: string }) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Payload>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ profile: ProfileView }>();
	const [profile, setProfile] = useState<ProfileView | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/ai-systems/profile?key=${encodeURIComponent(assetKey)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [assetKey]);
	useEffect(() => load(), [load, reloadKey]);

	const payload = data as Payload | null;
	useEffect(() => {
		if (payload?.profile) {
			setProfile(payload.profile);
			setDraft(draftOf(payload.profile));
		}
	}, [payload]);

	const live = useMemo(() => (draft && profile ? computeInherentRisk(profileOf(draft, profile), payload?.methodology ?? null) : null), [draft, profile, payload?.methodology]);

	if (!isFetched && isLoading) return <IntermediateState type="loading" />;
	if (error || !payload || !draft || !profile || !live) {
		return error ? (
			<Panel title={m.AI_SYSTEM_PANEL_TITLE}>
				<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" ? error : m.AI_SYSTEM_LOAD_FAILED}</p>
			</Panel>
		) : null;
	}

	const canManage = payload.canManage;
	const disabled = !canManage || saving;
	const set = (key: keyof Draft, value: string | string[]) => setDraft((d) => (d ? { ...d, [key]: value } : d));
	const options = (values: readonly string[], labels: Record<string, string>) => values.map((v) => ({ value: v, label: labels[v] || v }));
	const yesNo = [
		{ value: "yes", label: m.AI_SYSTEM_YES },
		{ value: "no", label: m.AI_SYSTEM_NO },
	];
	const needsResidualRationale = !!draft.residualRisk && !draft.residualRationale.trim();
	const isAgentic = draft.modelTypes.includes("agentic");
	const currency = payload.methodology.materialityCurrency || "USD";

	const submit = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/governance/ai-systems/profile",
			responseDataKey: "data",
			body: JSON.stringify({ key: assetKey, ...bodyOf(draft) }),
			successCb: (res?: { profile: ProfileView }) => {
				if (res?.profile) {
					setProfile(res.profile);
					setDraft(draftOf(res.profile));
				}
				toast.success(m.AI_SYSTEM_SAVED, { id: TOAST_ID });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	const tier = live.tier;
	const reported = effectiveRisk(profile, tier);

	return (
		<Panel
			title={m.AI_SYSTEM_PANEL_TITLE}
			actions={
				<div className="flex items-center gap-2">
					{profile.registered ? <span className="rounded-sm bg-sky-50 px-1.5 py-0.5 text-xs font-medium text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">{m.AI_SYSTEM_REGISTERED_BADGE}</span> : null}
					<TierBadge tier={reported} />
				</div>
			}
		>
			<p className="mb-4 text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_PANEL_HINT}</p>
			{!canManage ? (
				<p className="mb-3 flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
					<Lock className="h-3.5 w-3.5" />
					{m.AI_SYSTEM_READ_ONLY}
				</p>
			) : null}
			<div className="flex flex-col gap-4">
				<Section title={m.AI_SYSTEM_SECTION_CLASSIFICATION}>
					<Choice
						id="ai-system-kind"
						label={m.AI_SYSTEM_FIELD_KIND}
						value={draft.kind}
						options={options(SYSTEM_KINDS, m.NAIC_KIND_LABELS)}
						onChange={(v) => set("kind", v || "system")}
						disabled={disabled}
						hint={m.NAIC_KIND_HINTS[draft.kind || "system"]}
					/>
					{draft.kind === "model" ? (
						<Choice
							id="ai-system-parent"
							label={m.AI_SYSTEM_FIELD_PARENT}
							value={draft.parentKey}
							options={payload.options.systems.filter((s) => s.key !== assetKey).map((s) => ({ value: s.key, label: assetDisplayName(s) }))}
							onChange={(v) => set("parentKey", v)}
							disabled={disabled}
							hint={m.AI_SYSTEM_PARENT_NONE}
						/>
					) : (
						<div />
					)}
					{profile.registered ? (
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="ai-system-name">{m.AI_SYSTEM_FIELD_NAME}</Label>
							<Input id="ai-system-name" value={draft.name} onChange={(e) => set("name", e.target.value)} disabled={disabled} maxLength={200} />
						</div>
					) : null}
					<TextArea id="ai-system-description" label={m.AI_SYSTEM_FIELD_DESCRIPTION} value={draft.description} onChange={(v) => set("description", v)} disabled={disabled} max={2000} />
					<Checks
						label={m.AI_SYSTEM_FIELD_AREAS}
						values={draft.operationAreas}
						options={options(OPERATION_AREAS, m.NAIC_OPERATION_AREA_LABELS)}
						hints={m.NAIC_OPERATION_AREA_HINTS}
						onChange={(v) => set("operationAreas", v)}
						disabled={disabled}
					/>
					<div className="flex flex-col gap-1.5 md:col-span-2">
						<Label htmlFor="ai-system-lines">{m.AI_SYSTEM_FIELD_LINES}</Label>
						<Input id="ai-system-lines" value={draft.linesOfBusiness} onChange={(e) => set("linesOfBusiness", e.target.value)} disabled={disabled} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_FIELD_LINES_HINT}</p>
					</div>
					<Checks label={m.AI_SYSTEM_FIELD_MODEL_TYPES} values={draft.modelTypes} options={options(MODEL_TYPES, m.NAIC_MODEL_TYPE_LABELS)} onChange={(v) => set("modelTypes", v)} disabled={disabled} />
					{isAgentic ? (
						<>
							<TextArea id="ai-system-objectives" label={m.AI_SYSTEM_FIELD_AGENTIC_OBJECTIVES} value={draft.agenticObjectives} onChange={(v) => set("agenticObjectives", v)} disabled={disabled} />
							<TextArea id="ai-system-actions" label={m.AI_SYSTEM_FIELD_AGENTIC_ACTIONS} value={draft.agenticActions} onChange={(v) => set("agenticActions", v)} disabled={disabled} />
						</>
					) : null}
				</Section>

				<Section title={m.AI_SYSTEM_SECTION_IMPACT}>
					<Choice
						id="ai-system-role"
						label={m.AI_SYSTEM_FIELD_DECISION_ROLE}
						value={draft.decisionRole}
						options={options(DECISION_ROLES, m.NAIC_DECISION_ROLE_LABELS)}
						onChange={(v) => set("decisionRole", v)}
						disabled={disabled}
						hint={draft.decisionRole ? m.NAIC_DECISION_ROLE_HINTS[draft.decisionRole] : undefined}
					/>
					<Choice id="ai-system-consumer" label={m.AI_SYSTEM_FIELD_CONSUMER_IMPACT} value={draft.directConsumerImpact} options={yesNo} onChange={(v) => set("directConsumerImpact", v)} disabled={disabled} hint={m.AI_SYSTEM_FIELD_CONSUMER_IMPACT_HINT} />
					<TextArea id="ai-system-consumer-detail" label={m.AI_SYSTEM_FIELD_CONSUMER_DETAIL} value={draft.consumerImpactDetail} onChange={(v) => set("consumerImpactDetail", v)} disabled={disabled} />
					<Choice id="ai-system-financial" label={m.AI_SYSTEM_FIELD_FINANCIAL_IMPACT} value={draft.materialFinancialImpact} options={yesNo} onChange={(v) => set("materialFinancialImpact", v)} disabled={disabled} />
					<div />
					<TextArea id="ai-system-financial-basis" label={m.AI_SYSTEM_FIELD_FINANCIAL_BASIS} value={draft.financialImpactBasis} onChange={(v) => set("financialImpactBasis", v)} disabled={disabled} />
					<TextArea id="ai-system-statements" label={m.AI_SYSTEM_FIELD_STATEMENTS} value={draft.financialStatementEffect} onChange={(v) => set("financialStatementEffect", v)} disabled={disabled} />
				</Section>

				<Section title={m.AI_SYSTEM_SECTION_LIFECYCLE}>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ai-system-version">{m.AI_SYSTEM_FIELD_VERSION}</Label>
						<Input id="ai-system-version" value={draft.version} onChange={(e) => set("version", e.target.value)} disabled={disabled} maxLength={100} />
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ai-system-implemented">{m.AI_SYSTEM_FIELD_IMPLEMENTED}</Label>
						<Input id="ai-system-implemented" type="date" value={draft.implementationDate} onChange={(e) => set("implementationDate", e.target.value)} disabled={disabled} />
					</div>
					<Choice id="ai-system-status" label={m.AI_SYSTEM_FIELD_STATUS} value={draft.productionStatus} options={options(PRODUCTION_STATUSES, m.NAIC_PRODUCTION_STATUS_LABELS)} onChange={(v) => set("productionStatus", v)} disabled={disabled} />
				</Section>

				<Section title={m.AI_SYSTEM_SECTION_DEVELOPMENT}>
					<Choice id="ai-system-development" label={m.AI_SYSTEM_FIELD_DEVELOPMENT} value={draft.development} options={options(DEVELOPMENT_SOURCES, m.NAIC_DEVELOPMENT_LABELS)} onChange={(v) => set("development", v)} disabled={disabled} />
					<Choice id="ai-system-training" label={m.AI_SYSTEM_FIELD_TRAINING} value={draft.training} options={options(TRAINING_SOURCES, m.NAIC_TRAINING_LABELS)} onChange={(v) => set("training", v)} disabled={disabled} />
					<Choice
						id="ai-system-vendor"
						label={m.AI_SYSTEM_FIELD_VENDOR}
						value={draft.vendorKey}
						options={payload.options.vendors.map((v) => ({ value: v.key, label: vendorName(v.name) || v.name }))}
						onChange={(v) => set("vendorKey", v)}
						disabled={disabled}
					/>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ai-system-vendor-name">{m.AI_SYSTEM_FIELD_VENDOR_NAME}</Label>
						<Input id="ai-system-vendor-name" value={draft.vendorName} onChange={(e) => set("vendorName", e.target.value)} disabled={disabled || !!draft.vendorKey} maxLength={200} />
					</div>
					<Choice id="ai-system-purchased" label={m.AI_SYSTEM_FIELD_PURCHASED} value={draft.purchased} options={yesNo} onChange={(v) => set("purchased", v)} disabled={disabled} />
					<Choice id="ai-system-built" label={m.AI_SYSTEM_FIELD_BUILT_FOR} value={draft.builtForCompany} options={yesNo} onChange={(v) => set("builtForCompany", v)} disabled={disabled} />
					<Choice id="ai-system-modifiable" label={m.AI_SYSTEM_FIELD_MODIFIABLE} value={draft.modifiable} options={yesNo} onChange={(v) => set("modifiable", v)} disabled={disabled} />
				</Section>

				<Section title={m.AI_SYSTEM_SECTION_RISKS}>
					<TextArea id="ai-system-limitations" label={m.AI_SYSTEM_FIELD_LIMITATIONS} value={draft.limitations} onChange={(v) => set("limitations", v)} disabled={disabled} />
					<TextArea id="ai-system-risks" label={m.AI_SYSTEM_FIELD_MODEL_RISKS} value={draft.modelRisks} onChange={(v) => set("modelRisks", v)} disabled={disabled} />
					<Choice id="ai-system-human" label={m.AI_SYSTEM_FIELD_HUMAN} value={draft.humanInLoop} options={yesNo} onChange={(v) => set("humanInLoop", v)} disabled={disabled} />
					<div />
					<TextArea id="ai-system-errors" label={m.AI_SYSTEM_FIELD_ERRORS} value={draft.errorHandling} onChange={(v) => set("errorHandling", v)} disabled={disabled} />
				</Section>

				<Section title={m.AI_SYSTEM_SECTION_TIERING}>
					<Choice id="ai-system-autonomy" label={m.NAIC_TIERING_QUESTION_LABELS.autonomy} value={draft.autonomy} options={options(AUTONOMY_LEVELS, m.NAIC_TIERING_OPTION_LABELS.autonomy)} onChange={(v) => set("autonomy", v)} disabled={disabled} />
					<Choice id="ai-system-reversibility" label={m.NAIC_TIERING_QUESTION_LABELS.reversibility} value={draft.reversibility} options={options(REVERSIBILITY_LEVELS, m.NAIC_TIERING_OPTION_LABELS.reversibility)} onChange={(v) => set("reversibility", v)} disabled={disabled} />
					<Choice id="ai-system-volume" label={m.NAIC_TIERING_QUESTION_LABELS.volume} value={draft.volume} options={options(VOLUME_LEVELS, m.NAIC_TIERING_OPTION_LABELS.volume)} onChange={(v) => set("volume", v)} disabled={disabled} />
					<Choice id="ai-system-data" label={m.NAIC_TIERING_QUESTION_LABELS.dataSensitivity} value={draft.dataSensitivity} options={options(DATA_SENSITIVITY_LEVELS, m.NAIC_TIERING_OPTION_LABELS.dataSensitivity)} onChange={(v) => set("dataSensitivity", v)} disabled={disabled} />
					<Choice id="ai-system-vendor-dependence" label={m.NAIC_TIERING_QUESTION_LABELS.vendorDependence} value={draft.vendorDependence} options={options(VENDOR_DEPENDENCE_LEVELS, m.NAIC_TIERING_OPTION_LABELS.vendorDependence)} onChange={(v) => set("vendorDependence", v)} disabled={disabled} />
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="ai-system-exposure">{m.NAIC_TIERING_QUESTION_LABELS.financialExposure}</Label>
						<Input id="ai-system-exposure" inputMode="decimal" value={draft.financialExposure} onChange={(e) => set("financialExposure", e.target.value)} disabled={disabled} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_FIELD_EXPOSURE_HINT(currency)}</p>
					</div>
					<div className="flex flex-col gap-2 rounded-sm border border-stone-200 p-3 md:col-span-2 dark:border-stone-800">
						<div className="flex items-center gap-2">
							<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AI_SYSTEM_INHERENT}</span>
							<TierBadge tier={tier} />
						</div>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_INHERENT_HINT}</p>
						<TierReasons result={live} />
					</div>
					<Choice id="ai-system-residual" label={m.AI_SYSTEM_FIELD_RESIDUAL} value={draft.residualRisk} options={options(RISK_TIERS, m.NAIC_TIER_LABELS)} onChange={(v) => set("residualRisk", v)} disabled={disabled} />
					<div />
					<TextArea id="ai-system-residual-rationale" label={m.AI_SYSTEM_FIELD_RESIDUAL_RATIONALE} value={draft.residualRationale} onChange={(v) => set("residualRationale", v)} disabled={disabled} />
					{needsResidualRationale && canManage ? <p className="text-xs text-amber-700 dark:text-amber-400 md:col-span-2">{m.AI_SYSTEM_RESIDUAL_NEEDS_RATIONALE}</p> : null}
				</Section>

				<div className="flex items-center justify-between gap-2">
					<p className="text-xs text-stone-500 dark:text-stone-400">{profile.updatedAt ? m.INVENTORY_LAST_UPDATED(formatDateTime(profile.updatedAt)) : m.INVENTORY_NEVER_UPDATED}</p>
					{canManage ? (
						<DemoReadOnly>
							<Button size="sm" onClick={submit} disabled={disabled || needsResidualRationale}>
								{saving ? m.SAVING : m.AI_SYSTEM_SAVE}
							</Button>
						</DemoReadOnly>
					) : null}
				</div>

				<OverrideForm assetKey={assetKey} profile={profile} canManage={canManage} onSaved={setProfile} />
			</div>
		</Panel>
	);
}
