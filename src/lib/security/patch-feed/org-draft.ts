import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { MAX_POC, type Draft } from "./draft";
import type { Exposure } from "./exposure";
import { checkPackRule, validateFeedBody } from "./validate";
import { BUNDLED_CATALOG } from "./effective";
import type { PatchFeedSample, SdkPatchRule } from "./types";

// SHIELD: virtual patching — a patch drafted on the Known CVEs screen and
// approved as the environment's own (not the global signed feed). Pure: the
// request shapes, the advisory text the model is given, the patch as it is
// delivered once approved, and the checks that keep it from clashing with
// the catalog. draft-store.ts runs and stores it; org-patches.ts reads the
// approved ones for exposure matching, Edge and the SDKs.
//
// What is delivered differs from the model's answer in three ways, all shown
// to the reviewer before approval:
//   ids    the Edge pack is org-<slug> and the SDK rule vp.org.<slug>, so an
//          environment's patch never takes the place of a catalog entry
//   Edge   the model writes report-only rules (pass); the delivered pack says
//          deny, like the bundled packs, so the route's WAF mode decides: it
//          reports where the WAF monitors and blocks only where it blocks.
//          The pack is on only once someone turns it on (Protect, which asks
//          to confirm where the app's routes block, or the Rules page)
//   SDK    the rule says monitor; only an app whose SDK patch was switched to
//          block from Known CVEs gets it as block (org-patches.ts)

export const DRAFT_STATUSES = ["draft", "approved", "rejected"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];
export const DRAFT_DECISIONS = ["approve", "reject"] as const;
export type DraftDecision = (typeof DRAFT_DECISIONS)[number];

/** Drafts kept per environment (rejected ones count too until deleted). */
export const MAX_DRAFTS_PER_ENVIRONMENT = 200;
/** Approved drafts per environment: each is a pack Edge compiles. */
export const MAX_APPROVED_PER_ENVIRONMENT = 50;

const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const DRAFT_ID = /^[a-z0-9]{20,40}$/;
const CVE = /^CVE-\d{4}-\d{4,7}$/;
export const SLUG = /^[0-9a-f]{8}$/;

export type DraftRequestError = "fields" | "advisory" | "poc";
export type DraftRequest = { advisory: string; poc?: string };

export function parseDraftRequest(raw: unknown): { ok: true; input: DraftRequest } | { ok: false; error: DraftRequestError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields" };
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => k !== "advisory" && k !== "poc")) return { ok: false, error: "fields" };
	if (typeof b.advisory !== "string" || !ADVISORY_ID.test(b.advisory)) return { ok: false, error: "advisory" };
	if (b.poc !== undefined && (typeof b.poc !== "string" || b.poc.length > MAX_POC)) return { ok: false, error: "poc" };
	const poc = typeof b.poc === "string" && b.poc.trim() ? b.poc : undefined;
	return { ok: true, input: { advisory: b.advisory, ...(poc ? { poc } : {}) } };
}

export type DecisionRequestError = "fields" | "id" | "decision";
export type DecisionRequest = { id: string; decision: DraftDecision; comment?: unknown };

export function parseDecisionRequest(raw: unknown): { ok: true; input: DecisionRequest } | { ok: false; error: DecisionRequestError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields" };
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => k !== "id" && k !== "decision" && k !== CHANGE_COMMENT_FIELD)) return { ok: false, error: "fields" };
	if (!isDraftId(b.id)) return { ok: false, error: "id" };
	if (!(DRAFT_DECISIONS as readonly unknown[]).includes(b.decision)) return { ok: false, error: "decision" };
	return { ok: true, input: { id: b.id, decision: b.decision as DraftDecision, comment: b[CHANGE_COMMENT_FIELD] } };
}

export const isDraftId = (v: unknown): v is string => typeof v === "string" && DRAFT_ID.test(v);

/** The CVE id a draft is written for: the advisory's own, else its first CVE alias; null when it has none. */
export function cveOf(exposure: Pick<Exposure, "advisory" | "aliases">): string | null {
	return [exposure.advisory, ...exposure.aliases].map((id) => id.toUpperCase()).find((id) => CVE.test(id)) ?? null;
}

/** Whether the Known CVEs screen offers a draft: an open exposure with no virtual patch and a CVE id. */
export function canDraft(exposure: Pick<Exposure, "advisory" | "aliases" | "coverage" | "resolved">): boolean {
	return !exposure.resolved && exposure.coverage !== "patched" && cveOf(exposure) !== null;
}

/**
 * The advisory text the model is given: only what our own record holds (the
 * bundled or imported advisory as the exposure carries it, and the imported
 * OSV summaries), never anything the request supplies.
 */
export function advisoryText(exposure: Pick<Exposure, "advisory" | "aliases" | "title" | "severity" | "ecosystem" | "packages" | "ranges" | "references">, summaries: string[]): string {
	const ranges = exposure.ranges.slice(0, 20).map(([from, to]) => `>= ${from}${to ? ` and < ${to}` : ""}`);
	return [
		`Advisory: ${exposure.advisory}${exposure.aliases.length ? ` (also ${exposure.aliases.slice(0, 10).join(", ")})` : ""}`,
		`Title: ${exposure.title}`,
		`Severity: ${exposure.severity}`,
		`Ecosystem: ${exposure.ecosystem}; packages: ${exposure.packages.slice(0, 20).join(", ")}`,
		...(ranges.length ? [`Affected versions: ${ranges.join("; ")}`] : []),
		...Array.from(new Set(summaries.map((s) => s.trim()).filter(Boolean)))
			.slice(0, 5)
			.map((s) => `Summary: ${s.slice(0, 4000)}`),
		...(exposure.references.length ? ["References:", ...exposure.references.slice(0, 20)] : []),
	].join("\n");
}

/** The JSON object in an answer (a model may wrap it in a code fence); parseDraft still checks it strictly. */
export function answerJson(text: string): string {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

export const edgePackId = (slug: string) => `org-${slug}`;
export const sdkRuleId = (slug: string) => `vp.org.${slug}`;

/** One SecRule/SecAction with its report-only action made deny, so the route's WAF mode decides. */
export function deliveredRule(rule: string): string {
	const end = rule.lastIndexOf('"');
	const start = end > 0 ? rule.lastIndexOf('"', end - 1) : -1;
	if (start < 0 || end <= start) return rule;
	// The actions are the last quoted argument; commas inside msg:'…' are not separators.
	const actions: string[] = [];
	let cur = "";
	let inQuote = false;
	const text = rule.slice(start + 1, end);
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "\\" && inQuote && i + 1 < text.length) {
			cur += c + text[i + 1];
			i++;
			continue;
		}
		if (c === "'") inQuote = !inQuote;
		if (c === "," && !inQuote) {
			actions.push(cur);
			cur = "";
			continue;
		}
		cur += c;
	}
	actions.push(cur);
	const out: string[] = [];
	let replaced = false;
	for (const a of actions) {
		if (a.trim().toLowerCase() === "pass") {
			if (!replaced) out.push("deny", "status:403");
			replaced = true;
		} else if (!/^\s*status:/i.test(a)) out.push(a);
	}
	if (!replaced) out.push("deny", "status:403");
	return `${rule.slice(0, start + 1)}${out.join(",")}${rule.slice(end)}`;
}

export type DeliveredPack = EdgeRulePack & { hits: PatchFeedSample[]; misses: PatchFeedSample[] };

/** The draft as it is delivered once approved (see the header). */
export function deliverable(draft: Draft, slug: string): { edgePack: DeliveredPack | null; sdkRule: SdkPatchRule | null } {
	if (!SLUG.test(slug)) throw new Error("bad slug");
	let edgePack: DeliveredPack | null = null;
	if (draft.edgePack) {
		const id = edgePackId(slug);
		const oldTag = `shield360-pack/${draft.edgePack.id}`;
		edgePack = {
			id,
			cve: draft.cve,
			rules: draft.edgePack.rules.map((r) => deliveredRule(r.split(oldTag).join(`shield360-pack/${id}`))),
			...(draft.edgePack.title ? { title: draft.edgePack.title } : {}),
			...(draft.edgePack.description ? { description: draft.edgePack.description } : {}),
			hits: draft.edgePack.hits,
			misses: draft.edgePack.misses,
		};
	}
	const sdkRule: SdkPatchRule | null = draft.sdkRule ? { ...draft.sdkRule, id: sdkRuleId(slug), cves: [draft.cve], action: "monitor", example: false } : null;
	return { edgePack, sdkRule };
}

/** The delivered patch, checked again by the feed validation (stored rows are re-read through here). */
export function checkDelivered(edgePack: unknown, sdkRule: unknown): { ok: true; edgePack: DeliveredPack | null; sdkRule: SdkPatchRule | null } | { ok: false; error: string } {
	const checked = validateFeedBody({ version: "org", publishedAt: "2026-01-01T00:00:00Z", advisories: [], edgePacks: edgePack ? [edgePack] : [], sdkRules: sdkRule ? [sdkRule] : [] }, BUNDLED_CATALOG);
	if (!checked.ok) return { ok: false, error: `${checked.field.replace(/^body\./, "")}.${checked.reason}` };
	return { ok: true, edgePack: (checked.body.edgePacks[0] as DeliveredPack | undefined) ?? null, sdkRule: (checked.body.sdkRules[0] as SdkPatchRule | undefined) ?? null };
}

export type Conflict = "pack_id" | "rule_id" | "sdk_rule_id";

/** Whether a pack or rule clashes with what is in force (the catalog and the environment's other approved patches). */
export function conflictOf(edgePack: Pick<EdgeRulePack, "id" | "rules"> | null, sdkRule: Pick<SdkPatchRule, "id"> | null, packs: Pick<EdgeRulePack, "id" | "rules">[], rules: Pick<SdkPatchRule, "id">[]): Conflict | null {
	if (edgePack) {
		if (packs.some((p) => p.id === edgePack.id)) return "pack_id";
		const taken = new Set<number>();
		for (const p of packs) for (const r of p.rules) taken.add(ruleIdOf(r));
		if (edgePack.rules.some((r) => taken.has(ruleIdOf(r)))) return "rule_id";
	}
	if (sdkRule && rules.some((r) => r.id === sdkRule.id)) return "sdk_rule_id";
	return null;
}

function ruleIdOf(rule: string): number {
	try {
		return checkPackRule(rule, "rule");
	} catch {
		return -1;
	}
}

/** An approved patch of the environment, with the advisory it was approved for. */
export type EnvironmentPatch = { draftId: string; advisory: string; pack: EdgeRulePack | null; rule: SdkPatchRule | null };

/**
 * The approved patches that may be delivered: each checked again, and any
 * that clashes with the catalog in force or with an earlier one left out
 * (Coraza refuses a duplicate rule id and would drop the route's WAF update).
 */
export function deliverablePatches(rows: { id: string; advisory: string; edgePack: unknown; sdkRule: unknown }[], catalog: { packs: Pick<EdgeRulePack, "id" | "rules">[]; sdkRules: Pick<SdkPatchRule, "id">[] }): EnvironmentPatch[] {
	const packs = [...catalog.packs];
	const rules = [...catalog.sdkRules];
	const out: EnvironmentPatch[] = [];
	for (const row of rows) {
		const checked = checkDelivered(row.edgePack, row.sdkRule);
		if (!checked.ok) continue;
		if (conflictOf(checked.edgePack, checked.sdkRule, packs, rules)) continue;
		const pack = checked.edgePack ? { id: checked.edgePack.id, cve: checked.edgePack.cve, rules: checked.edgePack.rules, ...(checked.edgePack.title ? { title: checked.edgePack.title } : {}) } : null;
		if (pack) packs.push(pack);
		if (checked.sdkRule) rules.push(checked.sdkRule);
		out.push({ draftId: row.id, advisory: row.advisory, pack, rule: checked.sdkRule });
	}
	return out;
}

/** The SDK rules one app gets: monitor, or block where its SDK patch for that advisory was switched to block from Known CVEs. */
export function sdkRulesForApp(patches: EnvironmentPatch[], blockAdvisories: Set<string>): SdkPatchRule[] {
	return patches.filter((p) => p.rule).map((p) => ({ ...(p.rule as SdkPatchRule), action: blockAdvisories.has(p.advisory) ? "block" : "monitor" }));
}
