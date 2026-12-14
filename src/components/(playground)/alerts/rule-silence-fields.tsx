"use client";

/**
 * SHIELD: the rule form's hysteresis, flap-detection and escalation fields.
 * Hysteresis and flap detection apply to threshold rules; escalation to every
 * rule.
 */

import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { ChannelView, RuleView } from "@/lib/alerts/shared";
import { Field } from "./parts";

export type SilenceForm = {
	fireAfter: string;
	resolveAfter: string;
	flap: boolean;
	flapThreshold: string;
	flapWindowMinutes: string;
	escalate: boolean;
	escalateAfterMinutes: string;
	escalationChannelIds: string[];
	escalationRepeatMinutes: string;
};

export function newSilenceForm(): SilenceForm {
	return {
		fireAfter: "1",
		resolveAfter: "1",
		flap: false,
		flapThreshold: "4",
		flapWindowMinutes: "60",
		escalate: false,
		escalateAfterMinutes: "30",
		escalationChannelIds: [],
		escalationRepeatMinutes: "",
	};
}

export function silenceFormOf(rule: RuleView): SilenceForm {
	const base = newSilenceForm();
	return {
		fireAfter: String(rule.fireAfter ?? 1),
		resolveAfter: String(rule.resolveAfter ?? 1),
		flap: rule.flapThreshold != null,
		flapThreshold: rule.flapThreshold != null ? String(rule.flapThreshold) : base.flapThreshold,
		flapWindowMinutes: String(rule.flapWindowMinutes ?? 60),
		escalate: rule.escalateAfterMinutes != null,
		escalateAfterMinutes: rule.escalateAfterMinutes != null ? String(rule.escalateAfterMinutes) : base.escalateAfterMinutes,
		escalationChannelIds: rule.escalationChannelIds ?? [],
		escalationRepeatMinutes: rule.escalationRepeatMinutes != null ? String(rule.escalationRepeatMinutes) : "",
	};
}

// SHIELD: span rules act on each match, without hysteresis.
const isThreshold = (type: string) => type !== "event" && type !== "first_seen" && type !== "span_match";

export function silenceBody(form: SilenceForm, type: string) {
	return {
		...(isThreshold(type)
			? {
					fireAfter: Number(form.fireAfter),
					resolveAfter: Number(form.resolveAfter),
					flapThreshold: form.flap ? Number(form.flapThreshold) : null,
					flapWindowMinutes: Number(form.flapWindowMinutes),
				}
			: {}),
		escalateAfterMinutes: form.escalate ? Number(form.escalateAfterMinutes) : null,
		escalationChannelIds: form.escalate ? form.escalationChannelIds : [],
		escalationRepeatMinutes: form.escalate && form.escalationRepeatMinutes.trim() ? Number(form.escalationRepeatMinutes) : null,
	};
}

export default function RuleSilenceFields({
	form,
	type,
	channels,
	onChange,
}: {
	form: SilenceForm;
	type: string;
	channels: ChannelView[];
	onChange: (form: SilenceForm) => void;
}) {
	const m = getMessage();
	const set = (patch: Partial<SilenceForm>) => onChange({ ...form, ...patch });
	return (
		<div className="space-y-3 border-t border-stone-200 pt-3 dark:border-stone-800">
			{isThreshold(type) ? (
				<>
					<div className="grid grid-cols-2 gap-2">
						<Field label={m.ALERTS_FIELD_FIRE_AFTER} help={m.ALERTS_FIELD_FIRE_AFTER_HELP}>
							<Input type="number" min={1} max={20} value={form.fireAfter} onChange={(e) => set({ fireAfter: e.target.value })} />
						</Field>
						<Field label={m.ALERTS_FIELD_RESOLVE_AFTER} help={m.ALERTS_FIELD_RESOLVE_AFTER_HELP}>
							<Input type="number" min={1} max={20} value={form.resolveAfter} onChange={(e) => set({ resolveAfter: e.target.value })} />
						</Field>
					</div>
					<div className="space-y-2 text-sm">
						<label className="flex items-center gap-2 font-medium text-stone-800 dark:text-stone-200">
							<Switch checked={form.flap} onCheckedChange={(flap) => set({ flap })} aria-label={m.ALERTS_FIELD_FLAP} />
							{m.ALERTS_FIELD_FLAP}
						</label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_FLAP_HELP}</p>
						{form.flap ? (
							<div className="grid grid-cols-2 gap-2">
								<Field label={m.ALERTS_FIELD_FLAP_THRESHOLD}>
									<Input type="number" min={2} max={50} value={form.flapThreshold} onChange={(e) => set({ flapThreshold: e.target.value })} />
								</Field>
								<Field label={m.ALERTS_FIELD_FLAP_WINDOW}>
									<Input type="number" min={10} max={1440} value={form.flapWindowMinutes} onChange={(e) => set({ flapWindowMinutes: e.target.value })} />
								</Field>
							</div>
						) : null}
					</div>
				</>
			) : null}
			<div className="space-y-2 text-sm">
				<label className="flex items-center gap-2 font-medium text-stone-800 dark:text-stone-200">
					<Switch checked={form.escalate} onCheckedChange={(escalate) => set({ escalate })} aria-label={m.ALERTS_FIELD_ESCALATE} />
					{m.ALERTS_FIELD_ESCALATE}
				</label>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_ESCALATE_HELP}</p>
				{form.escalate ? (
					<>
						<div className="grid grid-cols-2 gap-2">
							<Field label={m.ALERTS_FIELD_ESCALATE_AFTER}>
								<Input type="number" min={5} value={form.escalateAfterMinutes} onChange={(e) => set({ escalateAfterMinutes: e.target.value })} />
							</Field>
							<Field label={m.ALERTS_FIELD_ESCALATE_REPEAT} help={m.ALERTS_FIELD_ESCALATE_REPEAT_HELP}>
								<Input type="number" min={5} value={form.escalationRepeatMinutes} onChange={(e) => set({ escalationRepeatMinutes: e.target.value })} />
							</Field>
						</div>
						<fieldset className="space-y-1">
							<legend className="font-medium text-stone-800 dark:text-stone-200">{m.ALERTS_FIELD_ESCALATE_CHANNELS}</legend>
							{channels.length ? (
								channels.map((c) => (
									<label key={c.id} className="flex items-center gap-2">
										<input
											type="checkbox"
											checked={form.escalationChannelIds.includes(c.id)}
											onChange={() =>
												set({
													escalationChannelIds: form.escalationChannelIds.includes(c.id)
														? form.escalationChannelIds.filter((id) => id !== c.id)
														: [...form.escalationChannelIds, c.id],
												})
											}
										/>
										{c.name}
									</label>
								))
							) : (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_FIELD_NO_CHANNELS}</p>
							)}
						</fieldset>
					</>
				) : null}
			</div>
		</div>
	);
}
