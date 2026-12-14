import { parseRule, randomRuleId, type SecurityRule } from "@/lib/security/rules/model";
import type { DraftRule } from "./results";

// SHIELD: red team — a proposed fix as a rules-engine rule. Always added
// turned off (a draft): the person reviews it in Rules and turns it on, and
// the save goes through the rule set's own guardrails and change control.

export function draftRule(draft: DraftRule, name: string, note: string, id: string = randomRuleId()): SecurityRule | null {
	const parsed = parseRule({
		id,
		name,
		enabled: false,
		threat: draft.threat,
		source: { kind: "any" },
		target: { apps: [], paths: draft.paths.slice(0, 10), methods: draft.methods },
		action: { type: draft.action },
		enforcedAt: "auto",
		note: note.slice(0, 200),
	});
	return parsed.ok ? parsed.rule : null;
}
