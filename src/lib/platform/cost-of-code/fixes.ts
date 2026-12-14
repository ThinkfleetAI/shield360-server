// SHIELD: code cost — how to fix each costly code pattern, and the ticket a
// finding becomes. Shield360 never holds the code (shield360 scan sends only
// the rule, file and line), so the fix is guidance with a worked example in
// the finding's language, not a patch. Pure: safe in the browser and the
// server, so the copied ticket and the one sent to a channel are the same.

import getMessage from "@/constants/messages";
import type { CostPattern } from "./patterns";

export type CostFix = { why: string; how: string; before: string | null; after: string | null; language: "javascript" | "python" };

type Messages = ReturnType<typeof getMessage>;

/** The rule without its language prefix: py.cost.select-star → select-star. */
export function baseRule(ruleId: string): string {
	return ruleId.replace(/^(py\.)?cost\./, "");
}

/** The message key stem of a rule: select-star → SELECT_STAR. */
const stem = (base: string) => base.replace(/-/g, "_").toUpperCase();

/** The fix for a finding, or null for a rule this version does not know. */
export function fixFor(finding: Pick<CostPattern, "ruleId" | "file">): CostFix | null {
	const m = getMessage() as unknown as Record<string, unknown>;
	const key = `COST_FIX_${stem(baseRule(finding.ruleId))}`;
	const why = m[`${key}_WHY`];
	const how = m[`${key}_HOW`];
	if (typeof why !== "string" || typeof how !== "string") return null;
	const python = finding.ruleId.startsWith("py.") || /\.py$/i.test(finding.file);
	const has = (lang: "JS" | "PY") => typeof m[`${key}_BEFORE_${lang}`] === "string";
	// The finding's own language when the rule has an example in it, else the one it has.
	const lang: "JS" | "PY" | null = has(python ? "PY" : "JS") ? (python ? "PY" : "JS") : has(python ? "JS" : "PY") ? (python ? "JS" : "PY") : null;
	const text = (part: "BEFORE" | "AFTER") => (lang ? (m[`${key}_${part}_${lang}`] as string) : null);
	return { why, how, before: text("BEFORE"), after: text("AFTER"), language: lang === "PY" ? "python" : "javascript" };
}

const money = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: v >= 100 ? 0 : 2 });

/** Where a finding is, as people write it. */
export const placeOf = (f: Pick<CostPattern, "file" | "line">) => (f.line ? `${f.file}:${f.line}` : f.file);

/** The finding as a ticket: a title and a Markdown body any tracker takes. */
export function ticketOf(f: CostPattern, link: string | null, m: Messages = getMessage()): { title: string; body: string } {
	const fix = fixFor(f);
	const lines: string[] = [m.COST_FIX_TICKET_FOUND(f.app, f.target, f.commit ? f.commit.slice(0, 12) : "")];
	lines.push(
		f.runtime
			? m.COST_FIX_TICKET_RUNTIME(f.runtime.calls.toLocaleString("en-US"), money(f.runtime.cost), money(f.runtime.monthly))
			: m.COST_FIX_TICKET_NOT_SEEN
	);
	if (fix) {
		lines.push("", `**${m.COST_FIX_WHY}**`, fix.why, "", `**${m.COST_FIX_HOW}**`, fix.how);
		const fence = fix.language === "python" ? "python" : "ts";
		if (fix.before) lines.push("", `${m.COST_FIX_BEFORE}:`, "```" + fence, fix.before, "```");
		if (fix.after) lines.push("", `${m.COST_FIX_AFTER}:`, "```" + fence, fix.after, "```");
	}
	if (link) lines.push("", m.COST_FIX_TICKET_LINK(link));
	return { title: m.COST_FIX_TICKET_TITLE(f.title, placeOf(f)), body: lines.join("\n") };
}
