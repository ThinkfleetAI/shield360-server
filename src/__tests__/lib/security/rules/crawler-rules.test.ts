import { compileAll, compileEdge, crawlerRuleGapsOf, edgeCrawlerRulesOf } from "@/lib/security/rules/compile";
import { crawlerCategoriesOf, parseRule, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { edgeCondition } from "@/lib/security/rules/traffic";
import { evaluate } from "@/lib/security/rules/evaluate";
import { defaultCrawlerSettings, edgeCrawlersPolicy } from "@/lib/platform/edge/crawlers";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

// SHIELD: crawler rules — rules that match crawler categories, names and
// verification: the model, what Edge is sent (and only when it reads them),
// where they say they are not in force, and the requests they matched.

const rule = (over: Record<string, unknown> = {}, source: Record<string, unknown> = {}): SecurityRule => {
	const parsed = parseRule({ id: "no-training", name: "No AI training", threat: { kind: "any_request" }, source: { kind: "crawler", categories: ["ai_training_crawler"], names: [], verification: [], ...source }, action: { type: "block" }, ...over });
	if (!parsed.ok) throw new Error(`fixture: ${parsed.problem}`);
	return parsed.rule;
};
const set = (...rules: SecurityRule[]): SecurityRuleSet => ({ rules, groups: { packs: {}, crawlerVerify: null } });
const ctx = { settings: emptyEdgeWaf(), appRoutes: { shop: ["web"] }, ourPeople: [] };

describe("crawler rules: the model", () => {
	it("verification narrows the categories; neither given is every category", () => {
		expect(crawlerCategoriesOf({ categories: [], verification: ["spoofed"] })).toEqual(["fake_crawler"]);
		expect(crawlerCategoriesOf({ categories: ["ai_training_crawler", "fake_crawler"], verification: ["verified"] })).toEqual(["ai_training_crawler"]);
		expect(crawlerCategoriesOf({ categories: [], verification: [] })).toHaveLength(6);
	});

	it("names are Edge's crawler names or signed:<host>, lower case", () => {
		expect(rule({}, { names: ["GPTBot", "signed:chatgpt.com"] }).source).toMatchObject({ names: ["gptbot", "signed:chatgpt.com"] });
		expect(parseRule({ id: "x", name: "x", threat: { kind: "any_request" }, source: { kind: "crawler", names: ["nobot"] }, action: { type: "block" } })).toMatchObject({ ok: false, problem: "crawler" });
	});
});

describe("crawler rules: what Edge is sent", () => {
	it("compiles in rule order with categories, names, routes, paths and methods", () => {
		const a = rule({ target: { apps: ["shop"], paths: ["/blog"], methods: ["GET"] } }, { names: ["gptbot"] });
		const b = rule({ id: "spoofed", action: { type: "challenge" } }, { categories: [], verification: ["spoofed"] });
		expect(edgeCrawlerRulesOf(set(a, b), ctx.appRoutes)).toEqual([
			{ id: "no-training", action: "block", categories: ["ai_training_crawler"], names: ["gptbot"], routes: ["web"], paths: ["/blog"], methods: ["GET"] },
			{ id: "spoofed", action: "challenge", categories: ["fake_crawler"] },
		]);
		const off = rule({ enabled: false });
		expect(edgeCrawlerRulesOf(set(off), ctx.appRoutes)).toEqual([]);
		// Nothing else goes into the WAF settings for them.
		const { edge } = compileEdge(set(a), ctx);
		expect([edge.deny, edge.allow, edge.challenge, edge.geo]).toEqual([[], [], [], []]);
	});

	it("an app with no Edge route is not sent and says so", () => {
		const r = compileEdge(set(rule({ target: { apps: ["unknown-app"] } })), ctx);
		expect(r.edge.crawlerRules).toBeUndefined();
		expect(r.results["no-training"]).toMatchObject({ status: "not_enforced", notes: [{ code: "edge_no_route" }] });
	});

	it("the section is the same, byte for byte, without crawler rules; with them it carries them and a new version", () => {
		const before = edgeCrawlersPolicy(defaultCrawlerSettings(), []);
		expect(JSON.stringify(edgeCrawlersPolicy(defaultCrawlerSettings(), [], []))).toBe(JSON.stringify(before));
		const rules = edgeCrawlerRulesOf(set(rule()), {});
		const after = edgeCrawlersPolicy(defaultCrawlerSettings(), [], rules);
		expect(after.rules).toEqual([{ id: "no-training", action: "block", categories: ["ai_training_crawler"] }]);
		expect(after.version).not.toBe(before.version);
	});

	it("names the active instances that do not read crawler rules, and only those", () => {
		const gaps = crawlerRuleGapsOf([
			{ name: "edge-new", status: "active", capabilities: ["crawlers.rules"] },
			{ name: "edge-old", status: "active", capabilities: ["crawlers.v1"] },
			{ name: "edge-gone", status: "stale" },
		]);
		expect(gaps).toEqual(["edge-old"]);
		const all = compileAll(set(rule()), { ...ctx, crawlerRuleGaps: gaps }, []);
		expect(all.rules[0].edge).toMatchObject({ status: "enforced", notes: [{ code: "edge_crawler_rules_update", detail: "edge-old" }], outputs: [{ code: "edge_crawler_rule" }] });
		const monitor = compileAll(set(rule({ action: { type: "monitor" } })), { ...ctx, crawlerRuleGaps: [] }, []);
		expect(monitor.rules[0].edge.status).toBe("report_only");
		expect(monitor.rules[0].edge.notes).toEqual([]);
		// No other layer reads it as anyone.
		expect(all.rules[0].defend?.status ?? "not_applicable").toBe("not_applicable");
		expect(all.rules[0].rasp).toEqual([]);
	});
});

describe("crawler rules: the requests they matched", () => {
	it("count and drill down by the category and name Edge recorded", () => {
		const params: Record<string, unknown> = {};
		const sql = edgeCondition(rule({ target: { paths: ["/blog/x"] } }, { names: ["gptbot"] }), "s", params);
		expect(sql).toContain("SpanAttributes['shield360.edge.crawler.category'] IN {scc:Array(String)}");
		expect(sql).toContain("SpanAttributes['shield360.edge.crawler.name'] IN {scn:Array(String)}");
		expect(params).toMatchObject({ scc: ["ai_training_crawler"], scn: ["gptbot"], ss: ["/blog"] });
	});

	it("evaluate matches a sample by its crawler category and name", () => {
		const r = rule({}, { names: ["gptbot"] });
		const base = { app: "shop", path: "/", method: "GET", ip: null };
		expect(evaluate([r], { ...base, crawlerCategory: "ai_training_crawler", crawlerName: "gptbot" }).rule?.id).toBe("no-training");
		expect(evaluate([r], { ...base, crawlerCategory: "ai_training_crawler", crawlerName: "claudebot" }).rule).toBeNull();
		expect(evaluate([r], base).rule).toBeNull();
	});
});
