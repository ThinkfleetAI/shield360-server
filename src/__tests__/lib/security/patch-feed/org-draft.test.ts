/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — drafting a patch as an environment's own: the
 * request shapes, the advisory text, the patch as delivered (ids, deny so the
 * route's WAF mode decides, SDK in monitor), the reuse of the feed's parser
 * and validation, the clash checks, the per-app SDK action, the SecLang
 * preview (checked against the bundled packs' own Coraza-tested samples) and
 * the draft tests.
 */
import catalogue from "@/lib/platform/edge/rule-packs.json";
import { parseDraft } from "@/lib/security/patch-feed/draft";
import { clauseMatches, runDraftTests, sdkRuleMatches, testSdkRule } from "@/lib/security/patch-feed/draft-tests";
import {
	advisoryText,
	canDraft,
	checkDelivered,
	conflictOf,
	cveOf,
	deliverable,
	deliverablePatches,
	deliveredRule,
	parseDecisionRequest,
	parseDraftRequest,
	sdkRulesForApp,
} from "@/lib/security/patch-feed/org-draft";
import { parseRule, previewPack, previewRule, sampleVariables } from "@/lib/security/patch-feed/secrule-preview";

const CVE = "CVE-2026-12345";
const RULE = `SecRule REQUEST_HEADERS:x-evil "@rx ^1$" "id:88990001,phase:1,pass,log,msg:'${CVE} evil header, probe',tag:'shield360-pack/evil-header'"`;
const ANSWER = {
	notes: "The exploit sends x-evil: 1.",
	requestShaped: true,
	edgePack: {
		id: "evil-header",
		title: "Evil header",
		description: "Blocks the evil header probe.",
		rules: [RULE],
		hits: [{ path: "/api", headers: { "X-Evil": "1" } }],
		misses: [{ path: "/api", headers: { "X-Evil": "0" } }],
	},
	sdkRule: { id: "vp.evil", title: "Evil header", severity: "high", match: [{ target: "header:x-evil", op: "equals", values: ["1"] }] },
};

const parsed = () => {
	const res = parseDraft(JSON.stringify(ANSWER), CVE);
	if (!res.ok) throw new Error(res.error);
	return res.draft;
};

describe("requests", () => {
	it("takes an advisory and an optional PoC, nothing else", () => {
		expect(parseDraftRequest({ advisory: CVE })).toEqual({ ok: true, input: { advisory: CVE } });
		expect(parseDraftRequest({ advisory: CVE, poc: "GET / HTTP/1.1" })).toEqual({ ok: true, input: { advisory: CVE, poc: "GET / HTTP/1.1" } });
		expect(parseDraftRequest({ advisory: CVE, poc: "  " })).toEqual({ ok: true, input: { advisory: CVE } });
		expect(parseDraftRequest({ advisory: CVE, description: "x" })).toEqual({ ok: false, error: "fields" });
		expect(parseDraftRequest({ advisory: "../x" })).toEqual({ ok: false, error: "advisory" });
		expect(parseDraftRequest({ advisory: CVE, poc: "x".repeat(20_001) })).toEqual({ ok: false, error: "poc" });
		expect(parseDraftRequest({ advisory: CVE, poc: 3 })).toEqual({ ok: false, error: "poc" });
		expect(parseDraftRequest([])).toEqual({ ok: false, error: "fields" });
	});

	it("takes a draft id and a decision", () => {
		expect(parseDecisionRequest({ id: "ckabcdefghijklmnopqrstuvw", decision: "approve" })).toMatchObject({ ok: true, input: { decision: "approve" } });
		expect(parseDecisionRequest({ id: "ckabcdefghijklmnopqrstuvw", decision: "ship" })).toEqual({ ok: false, error: "decision" });
		expect(parseDecisionRequest({ id: "x", decision: "approve" })).toEqual({ ok: false, error: "id" });
		expect(parseDecisionRequest({ id: "ckabcdefghijklmnopqrstuvw", decision: "approve", extra: 1 })).toEqual({ ok: false, error: "fields" });
	});
});

describe("which advisories may be drafted, and with what text", () => {
	const exposure = { advisory: "GHSA-aaaa-bbbb-cccc", aliases: ["cve-2026-12345"], coverage: "upgrade" as const, resolved: false };
	it("needs an open exposure with no virtual patch and a CVE id", () => {
		expect(cveOf(exposure)).toBe(CVE);
		expect(canDraft(exposure)).toBe(true);
		expect(canDraft({ ...exposure, coverage: "patched" })).toBe(false);
		expect(canDraft({ ...exposure, resolved: true })).toBe(false);
		expect(canDraft({ ...exposure, aliases: [] })).toBe(false);
	});

	it("is only our own record of the advisory", () => {
		const text = advisoryText(
			{ ...exposure, title: "Evil header RCE", severity: "high", ecosystem: "npm", packages: ["evil"], ranges: [["1.0.0", "1.2.3"]], references: ["https://example.com/a"] },
			["OSV summary", "OSV summary"]
		);
		expect(text).toContain("Evil header RCE");
		expect(text).toContain(">= 1.0.0 and < 1.2.3");
		expect(text.match(/OSV summary/g)).toHaveLength(1);
		expect(text).toContain("https://example.com/a");
	});
});

describe("the patch as delivered", () => {
	it("reuses the feed's parser and validation (monitor-first answers only)", () => {
		expect(parseDraft(JSON.stringify({ ...ANSWER, edgePack: { ...ANSWER.edgePack, rules: [RULE.replace("pass,log", "deny,log")] } }), CVE)).toEqual({ ok: false, error: "edge_pack.disruptive" });
		expect(parseDraft("not json", CVE)).toEqual({ ok: false, error: "not_json" });
	});

	it("renames the patch into the environment's namespace, says deny and keeps the SDK rule in monitor", () => {
		const out = deliverable(parsed(), "0a1b2c3d");
		expect(out.edgePack?.id).toBe("org-0a1b2c3d");
		expect(out.edgePack?.cve).toBe(CVE);
		expect(out.edgePack?.rules[0]).toContain("tag:'shield360-pack/org-0a1b2c3d'");
		expect(out.edgePack?.rules[0]).toContain(",deny,status:403,log,");
		expect(out.edgePack?.rules[0]).not.toMatch(/,pass,/);
		// The comma inside the message is not an action separator.
		expect(out.edgePack?.rules[0]).toContain(`msg:'${CVE} evil header, probe'`);
		expect(out.sdkRule).toMatchObject({ id: "vp.org.0a1b2c3d", cves: [CVE], action: "monitor", example: false });
		expect(checkDelivered(out.edgePack, out.sdkRule).ok).toBe(true);
		expect(() => deliverable(parsed(), "nope")).toThrow();
	});

	it("adds deny where a rule has no disruptive action, and drops a stray status", () => {
		expect(deliveredRule(`SecRule ARGS "@contains x" "id:88990002,phase:2,log,status:200"`)).toBe(`SecRule ARGS "@contains x" "id:88990002,phase:2,log,deny,status:403"`);
	});

	it("refuses what clashes with the catalog or another approved patch", () => {
		const { edgePack, sdkRule } = deliverable(parsed(), "0a1b2c3d");
		expect(conflictOf(edgePack, sdkRule, [], [])).toBeNull();
		expect(conflictOf(edgePack, sdkRule, [{ id: "org-0a1b2c3d", rules: [] }], [])).toBe("pack_id");
		expect(conflictOf(edgePack, sdkRule, [{ id: "other", rules: [RULE.replace("evil-header", "other")] }], [])).toBe("rule_id");
		expect(conflictOf(edgePack, sdkRule, [], [{ id: "vp.org.0a1b2c3d" }])).toBe("sdk_rule_id");
		// A stored row that clashes, or no longer validates, is not delivered.
		const rows = [
			{ id: "d1", advisory: "A1", edgePack, sdkRule },
			{ id: "d2", advisory: "A2", edgePack: { ...edgePack, id: "org-11111111" }, sdkRule: null },
			{ id: "d3", advisory: "A3", edgePack: { id: "org-22222222", rules: ["SecRule ARGS x"] }, sdkRule: null },
		];
		expect(deliverablePatches(rows, { packs: [], sdkRules: [] }).map((p) => p.draftId)).toEqual(["d1"]);
	});

	it("gives an app the SDK rule as block only where its SDK patch was switched to block", () => {
		const { sdkRule } = deliverable(parsed(), "0a1b2c3d");
		const patches = [{ draftId: "d1", advisory: "A1", pack: null, rule: sdkRule }];
		expect(sdkRulesForApp(patches, new Set())[0].action).toBe("monitor");
		expect(sdkRulesForApp(patches, new Set(["A1"]))[0].action).toBe("block");
		expect(sdkRulesForApp([{ draftId: "d2", advisory: "A2", pack: null, rule: null }], new Set())).toEqual([]);
	});
});

describe("SecLang preview", () => {
	it("agrees with every bundled pack's Coraza-tested hits and misses", () => {
		for (const pack of catalogue.packs as { id: string; rules: string[]; hits: { path: string }[]; misses: { path: string }[] }[]) {
			for (const hit of pack.hits) expect([pack.id, previewPack(pack.rules, hit)]).toEqual([pack.id, { matched: true }]);
			for (const miss of pack.misses) expect([pack.id, previewPack(pack.rules, miss)]).toEqual([pack.id, { matched: false }]);
		}
	});

	it("reads variables, selectors, exclusions, counts, operators and transformations", () => {
		const vars = sampleVariables({ path: "/a/b.php?x=%3Cscript%3E&y=2", method: "POST", headers: { "Content-Type": "application/json", Cookie: "s=1; t=2" }, body: '{"cmd":{"run":"id"}}' });
		const rule = (v: string, op: string, actions = "") => previewRule(`SecRule ${v} "${op}" "id:88990010,phase:2,pass${actions}"`, vars);
		expect(rule("ARGS:x", "@contains <script>")).toEqual({ matched: true });
		expect(rule("ARGS_GET:x", "@rx %3c", ",t:lowercase")).toEqual({ matched: false });
		expect(rule("QUERY_STRING", "@rx %3c", ",t:lowercase")).toEqual({ matched: true });
		expect(rule("ARGS_POST:json.cmd.run", "@streq id")).toEqual({ matched: true });
		expect(rule("ARGS|!ARGS:x", "@contains <script>")).toEqual({ matched: false });
		expect(rule("&REQUEST_COOKIES", "@eq 2")).toEqual({ matched: true });
		expect(rule("REQUEST_BASENAME", "@endsWith .php")).toEqual({ matched: true });
		expect(rule("REQUEST_METHOD", "!@within GET HEAD")).toEqual({ matched: true });
		expect(rule("REQUEST_HEADERS:/^content-/", "@pm JSON xml")).toEqual({ matched: true });
		expect(rule("REQUEST_FILENAME", "(?i)/A/B")).toEqual({ matched: true });
		expect(rule("ARGS", "@detectSQLi")).toEqual({ unsupported: "operator @detectsqli" });
		expect(rule("TX:score", "@gt 1")).toEqual({ unsupported: "variable TX" });
		expect(rule("ARGS", "@rx x", ",t:jsDecode")).toEqual({ unsupported: "transformation jsdecode" });
		expect(rule("ARGS", "@rx x", ",chain")).toEqual({ unsupported: "action chain" });
		expect(rule("ARGS", "@rx %{tx.x}")).toEqual({ unsupported: "macro" });
		expect(parseRule(`SecAction "id:88990011,pass"`)).toEqual({ variables: "", operator: null, actions: ["id:88990011", "pass"] });
	});

	it("never counts an unsupported rule as a pass", () => {
		expect(previewPack([`SecRule ARGS "@detectXSS" "id:88990012,pass"`], { path: "/" })).toEqual({ unsupported: "operator @detectxss" });
		expect(previewPack([`SecRule ARGS "@detectXSS" "id:88990012,pass"`, `SecRule REQUEST_URI "@contains /" "id:88990013,pass"`], { path: "/" })).toEqual({ matched: true });
	});
});

describe("draft tests", () => {
	const { edgePack, sdkRule } = deliverable(parsed(), "0a1b2c3d");

	it("reads SDK conditions as the SDKs do", () => {
		const req = { method: "POST", path: "/x", query: "a=1", headers: { "next-action": "1" }, cookie: "", body: "Resolved_Model" };
		expect(clauseMatches(req, { target: "header:next-action", op: "present" })).toBe(true);
		expect(clauseMatches(req, { target: "method", op: "equals", values: ["post"] })).toBe(true);
		expect(clauseMatches(req, { target: "body", op: "contains_any", values: ["resolved_model"] })).toBe(false);
		expect(clauseMatches(req, { target: "body", op: "contains_any", values: ["resolved_model"], ignoreCase: true })).toBe(true);
		expect(clauseMatches(req, { target: "request", op: "regex", value: "^/x\\?a=1" })).toBe(true);
		expect(clauseMatches(req, { target: "body", op: "regex", value: "(?=x)" })).toBe(false);
		expect(sdkRuleMatches({ match: [] }, { path: "/" })).toBe(false);
	});

	it("passes when every hit matches and no miss does, at both layers", async () => {
		const tests = await runDraftTests({ edgePack, sdkRule }, null, new Date("2026-11-24T00:00:00Z"));
		expect(tests).toMatchObject({ engine: "preview", passed: true, edge: { ok: true }, sdk: { ok: true } });
		expect(tests.edge?.samples).toEqual([
			{ kind: "hit", index: 0, matched: true, ok: true },
			{ kind: "miss", index: 0, matched: false, ok: true },
		]);
	});

	it("fails on a miss that matches, and on an SDK rule that misses its hits", async () => {
		const loose = { ...edgePack!, rules: [edgePack!.rules[0].replace('"@rx ^1$"', '"@rx ."')] };
		expect((await runDraftTests({ edgePack: loose, sdkRule }, null)).passed).toBe(false);
		expect(testSdkRule({ match: [{ target: "header:x-evil", op: "equals", values: ["2"] }] }, { hits: edgePack!.hits, misses: edgePack!.misses }).ok).toBe(false);
	});

	it("takes Coraza's verdict when the pack tests can run, and has nothing to test without samples", async () => {
		const coraza = jest.fn(async () => ({ ok: false, errors: ["hit 0 did not match"] }));
		const tests = await runDraftTests({ edgePack, sdkRule }, coraza);
		expect(coraza).toHaveBeenCalledWith(edgePack);
		expect(tests).toMatchObject({ engine: "coraza", passed: false, edge: { ok: false, errors: ["hit 0 did not match"] } });
		expect(await runDraftTests({ edgePack: null, sdkRule }, coraza)).toMatchObject({ engine: "none", passed: false, edge: null, sdk: null });
		// The binary could not run: the preview stands.
		expect((await runDraftTests({ edgePack, sdkRule }, async () => null)).engine).toBe("preview");
	});
});
