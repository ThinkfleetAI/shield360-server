import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { BUNDLED_CATALOG } from "./effective";
import { checkDelivered, deliveredRule, edgePackId, SLUG, type DeliveredPack } from "./org-draft";
import { checkPackRule, validateFeedBody } from "./validate";

// SHIELD: virtual patching — an Edge pack compiled from a public nuclei
// exploit template (cli/cmd/shield360-nucleicompile) added as one
// environment's own patch from Known CVEs. Pure: the request, the checks the
// pack must pass and the pack as it is delivered. draft-store.ts stores it
// as a draft, after the Coraza pack tests passed on this server; it is then
// approved (or rejected) like an AI draft, and turned on by Protect, monitor
// first.
//
// What the server accepts is only what it can check itself:
//   shape    the feed's own validation (validate.ts: one SecRule/SecAction
//            per string, ids in the pack range, no ctl/exec, hits and
//            misses), with at most COMPILED_MAX_RULES rules
//   report   every rule reports only (pass); the compiler never writes a
//            disruptive action, and one here means the pack was edited
//   CVE      the pack is for the exposure's CVE (its cve field)
//   ids      every rule is re-numbered into a free block of the org range
//            (88800000-88899999, the compiler's reserved org sub-range), so
//            a pasted pack never collides with the catalog or another patch
//   Coraza   the pack tests themselves (draft-tests.ts corazaRunner), never
//            the SecLang preview: without the pack test binary nothing is
//            stored
// Then, as for AI drafts, the delivered rules say deny so the route's WAF
// mode and the pack's mode decide (org-draft.ts deliveredRule).

export const COMPILED_MODEL = "nuclei-compiler";
export const COMPILED_ID_MIN = 88800000;
export const COMPILED_ID_MAX = 88899999;
export const COMPILED_ID_BLOCK = 10;
export const COMPILED_MAX_RULES = COMPILED_ID_BLOCK;
/** The pasted text's limit (a compiled pack with 20 hits and 20 misses is far smaller). */
export const MAX_COMPILED_BYTES = 256 * 1024;

const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const TEMPLATE_TAG = /tag:'nuclei\/([A-Za-z0-9._-]{1,64})'/;
/** A disruptive SecLang action (draft.ts uses the same list for AI drafts). */
const DISRUPTIVE = /(?:^|[,\s])(?:deny|drop|block|redirect(?::|\b)|proxy:|allow(?::|\b)|pause:)/i;

export type CompiledRequestError = "fields" | "advisory" | "pack";
export type CompiledRequest = { advisory: string; pack: Record<string, unknown> };

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

/** { advisory, pack }: the pack is one compiled pack, or the compiler's output holding exactly one. */
export function parseCompiledRequest(raw: unknown): { ok: true; input: CompiledRequest } | { ok: false; error: CompiledRequestError } {
	if (!isObject(raw)) return { ok: false, error: "fields" };
	if (Object.keys(raw).some((k) => k !== "advisory" && k !== "pack")) return { ok: false, error: "fields" };
	if (typeof raw.advisory !== "string" || !ADVISORY_ID.test(raw.advisory)) return { ok: false, error: "advisory" };
	let pack = raw.pack;
	if (isObject(pack) && Array.isArray(pack.edgePacks) && Object.keys(pack).length === 1) {
		if (pack.edgePacks.length !== 1) return { ok: false, error: "pack" };
		pack = pack.edgePacks[0];
	}
	if (!isObject(pack)) return { ok: false, error: "pack" };
	let size = 0;
	try {
		size = JSON.stringify(pack).length;
	} catch {
		return { ok: false, error: "pack" };
	}
	if (size > MAX_COMPILED_BYTES) return { ok: false, error: "pack" };
	return { ok: true, input: { advisory: raw.advisory, pack } };
}

/** The actions of a directive (its last quoted argument), without msg and tag text. */
export function ruleActions(rule: string): string {
	const end = rule.lastIndexOf('"');
	const start = end > 0 ? rule.lastIndexOf('"', end - 1) : -1;
	const actions = start >= 0 ? rule.slice(start + 1, end) : rule;
	return actions.replace(/(?:msg|tag|logdata):'(?:[^'\\]|\\.)*'/g, "");
}

export type CompiledCheck = { ok: true; pack: DeliveredPack; template: string | null } | { ok: false; error: string };

/**
 * The compiled pack as this environment's patch: checked, re-numbered into
 * a block no pack in `taken` uses, re-named org-<slug> and delivered.
 */
export function compiledCandidate(raw: Record<string, unknown>, cve: string, slug: string, taken: Pick<EdgeRulePack, "rules">[]): CompiledCheck {
	if (!SLUG.test(slug)) throw new Error("bad slug");
	const checked = validateFeedBody({ version: "compiled", publishedAt: "2026-01-01T00:00:00Z", advisories: [], edgePacks: [raw], sdkRules: [] }, BUNDLED_CATALOG);
	if (!checked.ok) return { ok: false, error: `${checked.field.replace(/^body\.edgePacks\[0\]/, "edge_pack")}.${checked.reason}` };
	const pack = checked.body.edgePacks[0] as DeliveredPack;
	if (pack.rules.length > COMPILED_MAX_RULES) return { ok: false, error: "edge_pack.rules.too_many" };
	if (pack.rules.some((r) => DISRUPTIVE.test(ruleActions(r)))) return { ok: false, error: "edge_pack.disruptive" };
	if (pack.cve !== cve) return { ok: false, error: "edge_pack.cve.other_advisory" };

	const used = new Set<number>();
	for (const p of taken) for (const r of p.rules) {
		try {
			used.add(checkPackRule(r, "rule"));
		} catch {
			// a rule that is not a directive takes no id
		}
	}
	let base = -1;
	for (let b = COMPILED_ID_MIN; b + COMPILED_ID_BLOCK - 1 <= COMPILED_ID_MAX; b += COMPILED_ID_BLOCK) {
		let free = true;
		for (let i = 0; i < COMPILED_ID_BLOCK && free; i++) free = !used.has(b + i);
		if (free) {
			base = b;
			break;
		}
	}
	if (base < 0) return { ok: false, error: "edge_pack.rules.no_free_ids" };

	const id = edgePackId(slug);
	const oldTag = `shield360-pack/${pack.id}`;
	const template = pack.rules.map((r) => TEMPLATE_TAG.exec(r)?.[1]).find((t): t is string => !!t) ?? null;
	const rules = pack.rules.map((r, i) =>
		deliveredRule(
			r
				.replace(/(^|[,"'\s])id:\d+/, `$1id:${base + i}`)
				.split(oldTag)
				.join(`shield360-pack/${id}`)
		)
	);
	const delivered = checkDelivered({ id, cve, rules, ...(pack.title ? { title: pack.title } : {}), ...(pack.description ? { description: pack.description } : {}), hits: pack.hits, misses: pack.misses }, null);
	if (!delivered.ok || !delivered.edgePack) return { ok: false, error: delivered.ok ? "edge_pack.missing" : delivered.error };
	return { ok: true, pack: delivered.edgePack, template };
}
