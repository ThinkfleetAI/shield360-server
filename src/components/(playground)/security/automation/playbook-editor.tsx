"use client";

/**
 * SHIELD: SOAR playbooks — the editor: the trigger, then the steps in order,
 * each with an optional condition and its own options. The same pure parse
 * the route runs checks the playbook before it is sent, so a destructive step
 * without an approval step before it is caught here first; the route checks
 * again, and what only the server knows (the channel, the organisation's
 * auto-containment setting) comes back as its error.
 */

import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { ENTITY_TYPES, type EntityType } from "@/lib/security/risk/score";
import {
	CASE_SEVERITIES,
	CHANNEL_STEPS,
	CONDITION_FIELDS,
	FIELD_OPS,
	isDestructive,
	parsePlaybookInput,
	PLAYBOOK_LIMITS,
	PLAYBOOK_TRIGGERS,
	RESPONSE_TRIGGER_KEYS,
	SEVERITIES,
	STEP_TYPES,
	TICKET_CHANNEL_TYPES,
	type ChannelOption,
	type Condition,
	type ConditionField,
	type ConditionOp,
	type PlaybookInput,
	type PlaybookStep,
	type PlaybookTriggerType,
	type StepType,
} from "@/lib/security/playbooks/shared";
import { FIELD, LABEL, Note, Panel, Pill } from "./parts";

type Props = {
	initial: PlaybookInput;
	channels: ChannelOption[];
	allowAutoContain: boolean;
	fourEyes: boolean;
	canApprove: boolean;
	saving: boolean;
	serverError: string | null;
	onSave: (input: PlaybookInput) => void;
	onCancel: () => void;
	/** SHIELD: best-practice playbooks — the review of a template: its own title and a note above the form. */
	title?: string;
	intro?: ReactNode;
};

const nextId = (steps: PlaybookStep[]) => {
	let n = steps.length + 1;
	while (steps.some((s) => s.id === `s${n}`)) n++;
	return `s${n}`;
};

function defaultCondition(field: ConditionField): Condition {
	const op = FIELD_OPS[field][0];
	switch (field) {
		case "severity":
			return { field, op, value: "critical" };
		case "kind":
			return { field, op, value: "detection.match" };
		case "intel_matched":
			return { field, op, value: true };
		case "intel_confidence":
		case "risk_score":
			return { field, op, value: 70 };
		case "country":
			return { field, op, value: ["US"] };
		case "asn":
			return { field, op, value: ["13335"] };
	}
}

function ConditionEditor({ value, onChange, disabled }: { value: Condition | undefined; onChange: (c: Condition | undefined) => void; disabled: boolean }) {
	const m = getMessage();
	if (!value) {
		return (
			<Button size="xs" color="link-gray" isDisabled={disabled} onPress={() => onChange(defaultCondition("severity"))}>
				{m.PB_ADD_CONDITION}
			</Button>
		);
	}
	const listValue = Array.isArray(value.value) ? value.value.join(", ") : String(value.value);
	const setValue = (raw: string) => {
		if (value.field === "intel_matched") return onChange({ ...value, value: raw === "true" });
		if (value.field === "intel_confidence" || value.field === "risk_score") return onChange({ ...value, value: Number(raw) });
		if (value.field === "country" || value.field === "asn" || ((value.op === "in" || value.op === "not_in") && value.field === "kind")) {
			return onChange({ ...value, value: raw.split(",").map((s) => s.trim()).filter(Boolean) });
		}
		onChange({ ...value, value: raw });
	};
	return (
		<div className="flex flex-wrap items-end gap-2">
			<span className="pb-2 text-xs text-tertiary">{m.PB_CONDITION_IF}</span>
			<label className={LABEL}>
				<span className="sr-only">{m.PB_CONDITION_FIELD}</span>
				<select className={FIELD} disabled={disabled} value={value.field} onChange={(e) => onChange(defaultCondition(e.target.value as ConditionField))}>
					{CONDITION_FIELDS.map((f) => (
						<option key={f} value={f}>
							{m.PB_CONDITION_FIELD_LABELS[f]}
						</option>
					))}
				</select>
			</label>
			<label className={LABEL}>
				<span className="sr-only">{m.PB_CONDITION_OP}</span>
				<select className={FIELD} disabled={disabled} value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as ConditionOp })}>
					{FIELD_OPS[value.field].map((op) => (
						<option key={op} value={op}>
							{m.PB_OP_LABELS[op]}
						</option>
					))}
				</select>
			</label>
			<label className={LABEL}>
				<span className="sr-only">{m.PB_CONDITION_VALUE}</span>
				{value.field === "severity" ? (
					<select className={FIELD} disabled={disabled} value={String(value.value)} onChange={(e) => setValue(e.target.value)}>
						{SEVERITIES.map((s) => (
							<option key={s} value={s}>
								{m.PB_SEVERITY_LABELS[s]}
							</option>
						))}
					</select>
				) : value.field === "intel_matched" ? (
					<select className={FIELD} disabled={disabled} value={String(value.value)} onChange={(e) => setValue(e.target.value)}>
						<option value="true">{m.PB_YES}</option>
						<option value="false">{m.PB_NO}</option>
					</select>
				) : (
					<input className={FIELD} disabled={disabled} value={listValue} onChange={(e) => setValue(e.target.value)} inputMode={value.field === "intel_confidence" || value.field === "risk_score" ? "numeric" : undefined} />
				)}
			</label>
			<Button size="xs" color="tertiary" isDisabled={disabled} onPress={() => onChange(undefined)}>
				{m.PB_REMOVE_CONDITION}
			</Button>
		</div>
	);
}

function StepOptions({ step, onChange, channels, disabled, allowAuto }: { step: PlaybookStep; onChange: (s: PlaybookStep) => void; channels: ChannelOption[]; disabled: boolean; allowAuto: boolean }) {
	const m = getMessage();
	if (CHANNEL_STEPS.includes(step.type)) {
		const usable = channels.filter((c) => step.type !== "ticket" || (TICKET_CHANNEL_TYPES as readonly string[]).includes(c.type));
		return (
			<label className={LABEL}>
				{m.PB_CHANNEL}
				<select className={FIELD} disabled={disabled} value={step.channelId ?? ""} onChange={(e) => onChange({ ...step, channelId: e.target.value || undefined })}>
					<option value="">{usable.length ? m.PB_CHOOSE_CHANNEL : m.PB_NO_CHANNELS}</option>
					{usable.map((c) => (
						<option key={c.id} value={c.id}>
							{`${c.name} (${c.type})${c.enabled ? "" : ` — ${m.PB_CHANNEL_OFF}`}`}
						</option>
					))}
				</select>
			</label>
		);
	}
	if (step.type === "contain_block" || step.type === "contain_challenge") {
		return (
			<div className="flex flex-wrap items-end gap-3">
				<label className={LABEL}>
					{m.PB_TTL_MINUTES}
					<input
						className={FIELD}
						type="number"
						min={PLAYBOOK_LIMITS.ttlMinutes.min}
						max={PLAYBOOK_LIMITS.ttlMinutes.max}
						disabled={disabled}
						value={step.ttlMinutes ?? PLAYBOOK_LIMITS.ttlMinutes.default}
						onChange={(e) => onChange({ ...step, ttlMinutes: Number(e.target.value) })}
					/>
				</label>
				<AutoToggle step={step} onChange={onChange} disabled={disabled || !allowAuto} />
			</div>
		);
	}
	if (isDestructive(step.type)) return <AutoToggle step={step} onChange={onChange} disabled={disabled || !allowAuto} />;
	if (step.type === "case") {
		return (
			<div className="flex flex-wrap items-end gap-3">
				<label className={LABEL}>
					{m.PB_CASE_ACTION}
					<select className={FIELD} disabled={disabled} value={step.caseAction ?? "open"} onChange={(e) => onChange({ ...step, caseAction: e.target.value as "open" | "attach" })}>
						<option value="open">{m.PB_CASE_OPEN}</option>
						<option value="attach">{m.PB_CASE_ATTACH}</option>
					</select>
				</label>
				<label className={LABEL}>
					{m.PB_CASE_SEVERITY}
					<select className={FIELD} disabled={disabled} value={step.caseSeverity ?? ""} onChange={(e) => onChange({ ...step, caseSeverity: (e.target.value || undefined) as PlaybookStep["caseSeverity"] })}>
						<option value="">{m.PB_CASE_SEVERITY_AUTO}</option>
						{CASE_SEVERITIES.map((s) => (
							<option key={s} value={s}>
								{m.PB_CASE_SEVERITY_LABELS[s]}
							</option>
						))}
					</select>
				</label>
				<label className={LABEL}>
					{m.PB_ASSIGNEE_ID}
					<input className={FIELD} disabled={disabled} value={step.assigneeUserId ?? ""} onChange={(e) => onChange({ ...step, assigneeUserId: e.target.value.trim() || undefined })} placeholder={m.PB_ASSIGNEE_HINT} />
				</label>
			</div>
		);
	}
	if (step.type === "approval") {
		return (
			<label className={LABEL}>
				{m.PB_APPROVAL_NOTE}
				<input className={FIELD} maxLength={PLAYBOOK_LIMITS.note} disabled={disabled} value={step.note ?? ""} onChange={(e) => onChange({ ...step, note: e.target.value })} />
			</label>
		);
	}
	return null;
}

function AutoToggle({ step, onChange, disabled }: { step: PlaybookStep; onChange: (s: PlaybookStep) => void; disabled: boolean }) {
	const m = getMessage();
	return (
		<label className="flex items-center gap-2 pb-2 text-xs text-tertiary">
			<input type="checkbox" checked={step.auto === true} disabled={disabled} onChange={(e) => onChange({ ...step, auto: e.target.checked })} />
			{m.PB_AUTO_STEP}
		</label>
	);
}

export default function PlaybookEditor({ initial, channels, allowAutoContain, fourEyes, canApprove, saving, serverError, onSave, onCancel, title, intro }: Props) {
	const m = getMessage();
	const [draft, setDraft] = useState<PlaybookInput>(initial);
	const [addType, setAddType] = useState<StepType>("enrich_intel");
	const parsed = useMemo(() => parsePlaybookInput(draft), [draft]);
	const allowAuto = allowAutoContain && !fourEyes && canApprove;
	const t = draft.trigger;
	const setTrigger = (patch: Partial<PlaybookInput["trigger"]>) => setDraft((d) => ({ ...d, trigger: { ...d.trigger, ...patch } }));
	const setStep = (i: number, s: PlaybookStep) => setDraft((d) => ({ ...d, steps: d.steps.map((x, j) => (j === i ? s : x)) }));
	const move = (i: number, by: number) =>
		setDraft((d) => {
			const steps = [...d.steps];
			const j = i + by;
			if (j < 0 || j >= steps.length) return d;
			[steps[i], steps[j]] = [steps[j], steps[i]];
			return { ...d, steps };
		});
	const remove = (i: number) => setDraft((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }));
	const add = () => setDraft((d) => (d.steps.length >= PLAYBOOK_LIMITS.steps ? d : { ...d, steps: [...d.steps, { id: nextId(d.steps), type: addType, ...(addType === "stop" ? { condition: defaultCondition("severity") } : {}) }] }));
	const problem = parsed.ok ? null : parsed.step ? m.PB_INVALID_STEP(parsed.step, m.PB_FIELD_LABELS[parsed.field] ?? parsed.field) : m.PB_INVALID_FIELD(m.PB_FIELD_LABELS[parsed.field] ?? parsed.field);

	return (
		<div className="flex flex-col gap-4">
			<Panel title={title ?? (initial.name ? m.PB_EDIT_TITLE : m.PB_NEW_TITLE)}>
				{intro ? <div className="mb-3">{intro}</div> : null}
				<div className="grid gap-3 sm:grid-cols-2">
					<label className={LABEL}>
						{m.PB_NAME}
						<input className={FIELD} maxLength={PLAYBOOK_LIMITS.name} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
					</label>
					<label className={LABEL}>
						{m.PB_DESCRIPTION}
						<input className={FIELD} maxLength={PLAYBOOK_LIMITS.description} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
					</label>
					<label className="flex items-center gap-2 text-sm text-text-secondary">
						<input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
						{m.PB_ENABLED}
					</label>
					<label className="flex items-center gap-2 text-sm text-text-secondary">
						<input type="checkbox" checked={draft.dryRun} onChange={(e) => setDraft({ ...draft, dryRun: e.target.checked })} />
						{m.PB_DRY_RUN_HINT}
					</label>
					<label className={LABEL}>
						{m.PB_MAX_RUNS}
						<input className={FIELD} type="number" min={PLAYBOOK_LIMITS.runsPerHour.min} max={PLAYBOOK_LIMITS.runsPerHour.max} value={draft.maxRunsPerHour} onChange={(e) => setDraft({ ...draft, maxRunsPerHour: Number(e.target.value) })} />
					</label>
					<label className={LABEL}>
						{m.PB_MAX_CONTAINMENTS}
						<input
							className={FIELD}
							type="number"
							min={PLAYBOOK_LIMITS.containmentsPerHour.min}
							max={PLAYBOOK_LIMITS.containmentsPerHour.max}
							value={draft.containmentsPerHour}
							onChange={(e) => setDraft({ ...draft, containmentsPerHour: Number(e.target.value) })}
						/>
					</label>
				</div>
			</Panel>

			<Panel title={m.PB_TRIGGER}>
				<div className="grid gap-3 sm:grid-cols-2">
					<label className={LABEL}>
						{m.PB_TRIGGER_TYPE}
						<select className={FIELD} value={t.type} onChange={(e) => setTrigger({ type: e.target.value as PlaybookTriggerType })}>
							{PLAYBOOK_TRIGGERS.map((k) => (
								<option key={k} value={k}>
									{m.PB_TRIGGER_LABELS[k]}
								</option>
							))}
						</select>
					</label>
					{t.type !== "risk_threshold" ? (
						<label className={LABEL}>
							{m.PB_MIN_SEVERITY}
							<select className={FIELD} value={t.minSeverity} onChange={(e) => setTrigger({ minSeverity: e.target.value as PlaybookInput["trigger"]["minSeverity"] })}>
								{SEVERITIES.map((s) => (
									<option key={s} value={s}>
										{m.PB_SEVERITY_LABELS[s]}
									</option>
								))}
							</select>
						</label>
					) : null}
					{t.type === "detection" ? (
						<label className={LABEL}>
							{m.PB_KINDS}
							<input className={FIELD} value={t.kinds.join(", ")} placeholder={m.PB_KINDS_HINT} onChange={(e) => setTrigger({ kinds: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
						</label>
					) : null}
					{t.type === "response_rule" ? (
						<fieldset className="flex flex-wrap gap-3 sm:col-span-2">
							<legend className="mb-1 text-xs font-medium text-tertiary">{m.PB_RESPONSE_TRIGGERS}</legend>
							{RESPONSE_TRIGGER_KEYS.map((k) => (
								<label key={k} className="flex items-center gap-2 text-sm text-text-secondary">
									<input
										type="checkbox"
										checked={t.responseTriggers.includes(k)}
										onChange={(e) => setTrigger({ responseTriggers: e.target.checked ? [...t.responseTriggers, k] : t.responseTriggers.filter((x) => x !== k) })}
									/>
									{m.RESPONSE_TRIGGER_LABELS[k]}
								</label>
							))}
						</fieldset>
					) : null}
					{t.type === "ioc_match" ? (
						<label className={LABEL}>
							{m.PB_MIN_CONFIDENCE}
							<input className={FIELD} type="number" min={0} max={100} value={t.minConfidence} onChange={(e) => setTrigger({ minConfidence: Number(e.target.value) })} />
						</label>
					) : null}
					{t.type === "risk_threshold" ? (
						<>
							<label className={LABEL}>
								{m.PB_THRESHOLD}
								<input className={FIELD} type="number" min={1} max={100} value={t.threshold} onChange={(e) => setTrigger({ threshold: Number(e.target.value) })} />
							</label>
							<fieldset className="flex flex-wrap gap-3">
								<legend className="mb-1 text-xs font-medium text-tertiary">{m.PB_ENTITY_TYPES}</legend>
								{ENTITY_TYPES.map((k: EntityType) => (
									<label key={k} className="flex items-center gap-2 text-sm text-text-secondary">
										<input type="checkbox" checked={t.entityTypes.includes(k)} onChange={(e) => setTrigger({ entityTypes: e.target.checked ? [...t.entityTypes, k] : t.entityTypes.filter((x) => x !== k) })} />
										{m.RISK_ENTITY_LABELS[k]}
									</label>
								))}
							</fieldset>
						</>
					) : null}
				</div>
			</Panel>

			<Panel title={m.PB_STEPS}>
				<ol className="flex flex-col gap-3">
					{draft.steps.map((step, i) => (
						<li key={step.id} className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3 ring-1 ring-border-secondary">
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-xs font-semibold text-tertiary">{i + 1}</span>
								<select
									className={`${FIELD} sm:w-64`}
									aria-label={m.PB_STEP_TYPE}
									value={step.type}
									onChange={(e) => setStep(i, { id: step.id, type: e.target.value as StepType, ...(step.condition ? { condition: step.condition } : {}) })}
								>
									{STEP_TYPES.map((k) => (
										<option key={k} value={k}>
											{m.PB_STEP_LABELS[k]}
										</option>
									))}
								</select>
								{isDestructive(step.type) ? <Pill tone="danger">{m.PB_DESTRUCTIVE}</Pill> : null}
								<div className="ml-auto flex items-center gap-1">
									<Button size="xs" color="tertiary" iconLeading={ArrowUp} aria-label={m.PB_MOVE_UP} isDisabled={i === 0} onPress={() => move(i, -1)} />
									<Button size="xs" color="tertiary" iconLeading={ArrowDown} aria-label={m.PB_MOVE_DOWN} isDisabled={i === draft.steps.length - 1} onPress={() => move(i, 1)} />
									<Button size="xs" color="tertiary-destructive" iconLeading={Trash2} aria-label={m.PB_REMOVE_STEP} onPress={() => remove(i)} />
								</div>
							</div>
							<p className="text-xs text-tertiary">{m.PB_STEP_HELP[step.type]}</p>
							<ConditionEditor value={step.condition} onChange={(c) => setStep(i, { ...step, condition: c })} disabled={false} />
							<StepOptions step={step} onChange={(s) => setStep(i, s)} channels={channels} disabled={false} allowAuto={allowAuto} />
						</li>
					))}
				</ol>
				<div className="mt-3 flex flex-wrap items-end gap-2">
					<label className={LABEL}>
						{m.PB_ADD_STEP}
						<select className={FIELD} value={addType} onChange={(e) => setAddType(e.target.value as StepType)}>
							{STEP_TYPES.map((k) => (
								<option key={k} value={k}>
									{m.PB_STEP_LABELS[k]}
								</option>
							))}
						</select>
					</label>
					<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={draft.steps.length >= PLAYBOOK_LIMITS.steps} onPress={add}>
						{m.PB_ADD}
					</Button>
				</div>
				<p className="mt-3 text-xs text-tertiary">{allowAuto ? m.PB_AUTO_ALLOWED_HINT : fourEyes ? m.PB_AUTO_FOUR_EYES : m.PB_APPROVAL_RULE_HINT}</p>
			</Panel>

			{problem ? <Note>{problem}</Note> : null}
			{serverError ? <Note tone="error">{serverError}</Note> : null}
			<div className="flex flex-wrap gap-2">
				<Button size="sm" color="primary" isLoading={saving} isDisabled={!parsed.ok || saving} onPress={() => parsed.ok && onSave(parsed.value)}>
					{m.PB_SAVE}
				</Button>
				<Button size="sm" color="secondary" onPress={onCancel}>
					{m.PB_CANCEL}
				</Button>
			</div>
		</div>
	);
}

