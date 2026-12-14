// SHIELD: findings — what the platform suggests raising. Suggested, never
// created: a person reads the suggestion and raises the finding (or not).
//
// Two kinds, for the framework on the Controls page:
//
//   control_gap          the control's latest recorded day (within the last
//                        few days) in the daily history is a gap. `since` is
//                        the first day of that run of gap days.
//   attestation_overdue  an applicable control of an attestable framework
//                        whose Statement of Applicability review is overdue.
//
// One suggestion per control (a gap before an overdue attestation), and none
// while a finding that is not closed covers the control. Pre-filled from the
// control id, its title, the ids of the checks behind the gap and dates:
// never telemetry, prompts or anything a person typed.

import getMessage from "@/constants/messages";
import { POLICY_PACKS, type PolicyPack } from "@/lib/platform/governance/policy-packs";
import { addDays, dayKey, previousUtcDay, type ControlHistory } from "@/lib/platform/governance/controls/history-model";
import type { SoaEntry } from "@/lib/platform/governance/controls/types";
import { FINDING_LIMITS, type FindingSuggestion } from "./types";

/** How far back the history is read to find where a gap began. */
export const SUGGESTION_LOOKBACK_DAYS = 90;
/** A gap recorded longer ago than this is stale: the history job has not run since, and the control's state is unknown. */
export const SUGGESTION_FRESH_DAYS = 3;
/** Due dates the raise form starts with. */
export const SUGGESTED_DUE_DAYS = 30;

export type SuggestionInput = {
	pack: PolicyPack;
	/** The framework's controls over the lookback, from the daily history. */
	history: ControlHistory[];
	/** The framework's Statement of Applicability entries; empty when it has none. */
	soa: SoaEntry[];
	/** "framework:controlId" a finding that is not closed covers. */
	covered: Set<string>;
	now: Date;
};

export const suggestionKey = (source: FindingSuggestion["source"], framework: string, controlId: string) => `${source}:${framework}:${controlId}`;

/** The first day of the run of gap days that ends with the latest recorded day, when that day is a fresh gap. */
export function currentGap(history: ControlHistory | undefined, now: Date): { since: string; reasons: string[] } | null {
	const days = [...(history?.days ?? [])].sort((a, b) => a.day.localeCompare(b.day));
	const last = days[days.length - 1];
	if (!last || last.status !== "gap") return null;
	if (last.day < dayKey(addDays(previousUtcDay(now), -(SUGGESTION_FRESH_DAYS - 1)))) return null;
	let since = last.day;
	for (let i = days.length - 2; i >= 0; i--) {
		// A day not recorded between two gap days does not end the run: nothing says it was met.
		if (days[i].status !== "gap") break;
		since = days[i].day;
	}
	return { since, reasons: last.reasons };
}

export function buildSuggestions(input: SuggestionInput): FindingSuggestion[] {
	const m = getMessage();
	const { pack, now } = input;
	const byControl = new Map(input.history.map((h) => [h.controlId, h]));
	const soa = new Map(input.soa.map((e) => [e.controlId, e]));
	const due = dayKey(addDays(now, SUGGESTED_DUE_DAYS));
	const out: FindingSuggestion[] = [];
	for (const control of pack.controls) {
		if (input.covered.has(`${pack.framework}:${control.control_id}`)) continue;
		const prefill = (source: FindingSuggestion["source"], title: string, description: string, severity: "low" | "medium") => {
			const key = suggestionKey(source, pack.framework, control.control_id);
			return {
				title: title.slice(0, FINDING_LIMITS.title),
				description: description.slice(0, FINDING_LIMITS.description),
				severity,
				source,
				framework: pack.framework,
				controlIds: [control.control_id],
				dueDate: due,
				suggestionKey: key,
			};
		};
		const gap = currentGap(byControl.get(control.control_id), now);
		if (gap) {
			const checks = gap.reasons.map((id) => m.CONTROLS_CHECK_TITLES[id] || id);
			out.push({
				key: suggestionKey("control_gap", pack.framework, control.control_id),
				source: "control_gap",
				framework: pack.framework,
				controlId: control.control_id,
				controlTitle: control.title,
				since: gap.since,
				reasons: gap.reasons,
				prefill: prefill("control_gap", m.FINDING_SUGGEST_GAP_TITLE(control.control_id, control.title), m.FINDING_SUGGEST_GAP_DESCRIPTION(control.control_id, gap.since, checks.join(", ")), "medium"),
			});
			continue;
		}
		const entry = soa.get(control.control_id);
		if (entry?.applicability === "applicable" && entry.reviewDueAt && Date.parse(entry.reviewDueAt) < now.getTime()) {
			const since = entry.reviewDueAt.slice(0, 10);
			out.push({
				key: suggestionKey("attestation_overdue", pack.framework, control.control_id),
				source: "attestation_overdue",
				framework: pack.framework,
				controlId: control.control_id,
				controlTitle: control.title,
				since,
				reasons: [],
				prefill: prefill("attestation_overdue", m.FINDING_SUGGEST_ATTESTATION_TITLE(control.control_id, control.title), m.FINDING_SUGGEST_ATTESTATION_DESCRIPTION(control.control_id, since), "low"),
			});
		}
	}
	return out;
}

/** The history range the suggestions read: the lookback, ending with the last full UTC day. */
export function suggestionRange(now: Date): { from: string; to: string } {
	const to = previousUtcDay(now);
	return { from: dayKey(addDays(to, -(SUGGESTION_LOOKBACK_DAYS - 1))), to: dayKey(to) };
}

export const packFor = (framework: string, packs: PolicyPack[] = POLICY_PACKS) => packs.find((p) => p.framework === framework) ?? null;
