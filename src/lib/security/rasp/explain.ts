/**
 * SHIELD: RASP decisions in plain words — the title, "what happened" and
 * "what to do" for one decision-queue group, from its attack type and rule.
 * A rule the catalog does not know falls back to its attack type's words.
 */
import getMessage from "@/constants/messages";

type Group = { attack: string; rule: string; example: { cve: string } };
export type RaspExplanation = { title: string; what: string; fix: string };

export function explainRaspGroup(group: Group): RaspExplanation {
	const m = getMessage();
	const attackLabel = m.RASP_ATTACK_LABELS[group.attack] || group.attack;
	if (group.attack === "baseline") {
		const known = m.RASP_EXPLAIN_BASELINE[group.rule];
		if (known) return known;
	}
	if (group.attack === "virtual_patch") {
		return { title: group.example.cve ? `${attackLabel}: ${group.example.cve}` : attackLabel, what: m.RASP_EXPLAIN_VIRTUAL_PATCH_WHAT(group.example.cve), fix: m.RASP_EXPLAIN_VIRTUAL_PATCH_FIX };
	}
	const words = m.RASP_EXPLAIN_ATTACK[group.attack];
	return { title: attackLabel, what: words?.what ?? "", fix: words?.fix ?? "" };
}
