import getMessage from "@/constants/messages";
import type { ResponseRuleInput } from "@/lib/platform/response-rules/shared";
import { randomRuleId, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { responseRuleAsRule } from "@/lib/security/rules/threshold-map";
import { api } from "./rule-text";

// SHIELD: one rules engine — a threshold rule (a response rule, moved into the
// rule set) changed from a screen that edits one rule at a time: the rule set
// is read, the one rule added, changed or removed, and saved over the hash it
// was read at (PUT /api/security/rules), so a save never writes over newer
// work. The route authorizes and validates; this only shows and edits.

export type ThresholdChange = { op: "save"; id: string | null; input: ResponseRuleInput } | { op: "delete"; id: string };
export type ThresholdSaved = { ok: true; submittedForApproval: boolean; id: string | null } | { ok: false; err: string };

type View = { set: SecurityRuleSet; hash: string };

export async function saveThresholdChange(change: ThresholdChange): Promise<ThresholdSaved> {
	const read = await api<View>("GET", "/api/security/rules");
	if (!read.ok) return { ok: false, err: read.err };
	const { set, hash } = read.data;
	let rules: SecurityRule[];
	let id: string | null = null;
	if (change.op === "delete") {
		if (!set.rules.some((r) => r.id === change.id)) return { ok: false, err: getMessage().RESPONSE_NOT_FOUND };
		rules = set.rules.filter((r) => r.id !== change.id);
	} else {
		id = change.id ?? randomRuleId();
		const before = set.rules.find((r) => r.id === id);
		const rule = responseRuleAsRule({ ...change.input, id, updatedAt: new Date().toISOString() });
		if (!rule) return { ok: false, err: getMessage().OPERATION_FAILED };
		// The AI judge setting and the app and path scope a rule already had are kept: this screen does not show them.
		const next: SecurityRule = before?.trigger ? { ...rule, note: before.note, target: before.target, trigger: { ...rule.trigger!, aiJudge: before.trigger.aiJudge } } : rule;
		if (change.id && !before) return { ok: false, err: getMessage().RESPONSE_NOT_FOUND };
		rules = before ? set.rules.map((r) => (r.id === id ? next : r)) : [...set.rules, next];
	}
	const res = await api<{ submittedForApproval?: boolean }>("PUT", "/api/security/rules", { rules, groups: set.groups, baseHash: hash });
	if (!res.ok) return { ok: false, err: res.err };
	return { ok: true, submittedForApproval: !!res.data?.submittedForApproval, id };
}
