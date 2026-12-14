/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — WAF tuning and replay: false-positive exclusions,
 * missing blocks and virtual patches as rules-engine drafts; replay in plain
 * words; the bounded, cached reads; and that nothing is ever applied.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { buildEdgeReplayQuery, buildFalsePositiveQuery, buildRaspReplayQuery, READ_SETTINGS } from "@/lib/security/waf-tuning/queries";
import { categoryOfRaspType, exclusionProposals, patchProposals, toCandidates } from "@/lib/security/waf-tuning/proposals";
import { edgeReplay, raspReplay } from "@/lib/security/waf-tuning/replay";
import { decodeDraftRule, draftRuleHref, encodeDraftRule } from "@/lib/security/waf-tuning/draft";
import { MemoryJsonCache } from "@/lib/cache/shared-json-cache";
import { clearProposalCache, MAX_REPLAYS, readProposals, replayRule, type Readers } from "@/lib/security/waf-tuning/service";
import { parseRule, type SecurityRule } from "@/lib/security/rules/model";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const NOW = new Date("2026-11-19T12:00:00Z");
const candidate = (client: string, patch: Record<string, unknown> = {}) => ({ client, network: `${client.split(".").slice(0, 3).join(".")}.0/24`, country: "US", kind: "browser", flagged: 4, ok: 40, hours: 6, signed: 0, ourPerson: 0, hits: [["/checkout", "shop", "942100"], ["/checkout", "shop", "942100"]], ...patch });

describe("false-positive exclusions", () => {
	it("proposes disabling one managed rule on one path of one app when real-looking clients trip it", () => {
		const out = exclusionProposals(toCandidates([candidate("203.0.113.5"), candidate("198.51.100.9")]), []);
		expect(out).toHaveLength(1);
		const p = out[0];
		expect(p.kind).toBe("exclusion");
		expect(p.rule).toMatchObject({ threat: { kind: "managed_rule", ruleId: 942100 }, target: { apps: ["shop"], paths: ["/checkout"] }, action: { type: "disable" }, source: { kind: "any" } });
		expect(parseRule(p.rule).ok).toBe(true);
		expect(p.headline).toMatch(/flagged 2 clients on \/checkout of shop .*likely a false positive/);
		expect(p.draftHref).toContain("draftRule=");
	});

	it("needs two clients, or one of our own people or a signed-in client", () => {
		expect(exclusionProposals(toCandidates([candidate("203.0.113.5")]), [])).toHaveLength(0);
		expect(exclusionProposals(toCandidates([candidate("203.0.113.5", { ourPerson: 1, hits: [["/a", "shop", "942100"], ["/a", "shop", "942100"], ["/a", "shop", "942100"]] })]), [])).toHaveLength(1);
	});

	it("ignores unknown managed rules and what the rule set already excludes", () => {
		expect(exclusionProposals(toCandidates([candidate("1.2.3.4", { hits: [["/x", "shop", "999999999"]] }), candidate("1.2.3.5", { hits: [["/x", "shop", "999999999"]] })]), [])).toHaveLength(0);
		const existing = exclusionProposals(toCandidates([candidate("203.0.113.5"), candidate("198.51.100.9")]), [])[0].rule;
		expect(exclusionProposals(toCandidates([candidate("203.0.113.5"), candidate("198.51.100.9")]), [existing])).toHaveLength(0);
	});
});

describe("missing blocks and virtual patches", () => {
	const group = { app: "shop", route: "/api/orders", method: "POST", attack: "sql_injection", events: 12, blocked: 0, monitored: 12, lastSeen: "", latestEventId: "", rules: [], cve: "" };

	it("proposes blocking a category RASP only monitored, on that route", () => {
		const [p] = patchProposals([group], [], []);
		expect(p).toMatchObject({ kind: "attack_block", severity: "critical", rule: { threat: { kind: "attack", category: "sql_injection" }, target: { apps: ["shop"], paths: ["/api/orders"] }, action: { type: "block" } } });
		expect(parseRule(p.rule).ok).toBe(true);
		expect(categoryOfRaspType("code_injection")).toBe("code_injection");
	});

	it("proposes virtual patches for a vulnerable package with a patch, unless the rule set blocks them", () => {
		const vuln = { app: "shop", ecosystem: "npm", name: "lodash", version: "4.17.20", advisory: "GHSA-x", aliases: [], severity: "HIGH", title: "Prototype pollution", fixed: "4.17.21", references: [], virtualPatch: "vp.lodash" };
		const [p] = patchProposals([], [vuln], []);
		expect(p).toMatchObject({ kind: "virtual_patch", severity: "critical", rule: { threat: { kind: "attack", category: "virtual_patch" }, enforcedAt: "rasp" } });
		expect(p.reason).toContain("lodash 4.17.20 → 4.17.21");
		expect(patchProposals([], [vuln], [p.rule])).toHaveLength(0);
	});
});

describe("replay in plain words", () => {
	const block: SecurityRule = { id: "r1", name: "b", enabled: true, threat: { kind: "attack", category: "sql_injection" }, source: { kind: "any" }, target: { apps: [], paths: [], methods: [] }, action: { type: "block" }, enforcedAt: "auto", note: "", changedAt: null, changedByUserId: null };

	it("says what a block would have done, split into attacks and likely real users", () => {
		const r = edgeReplay(block, { matched: 415, attacks: 412, realUsers: 3, realUserRequests: 3, samples: [["203.0.113.0/24", 1, "US"]] });
		expect(r.sentence).toBe("Over the last 24 hours this would have blocked 412 requests that look like attacks and 3 likely real users.");
		expect(r.realUserSamples).toEqual([{ client: "203.0.113.0/24", requests: 1, country: "US" }]);
	});

	it("says what an exclusion would have let through", () => {
		const r = edgeReplay({ ...block, threat: { kind: "managed_rule", ruleId: 942100 }, action: { type: "disable" } }, { matched: 20, attacks: 2, realUsers: 4, realUserRequests: 18, samples: [] });
		expect(r.sentence).toContain("let through 20 requests: 18 from 4 likely real users and 2 from other clients");
	});

	it("is honest that RASP cannot tell users apart", () => {
		expect(raspReplay(block, { matched: 7 }).sentence).toContain("cannot be told apart");
	});

	it("builds bounded queries from the rules engine's own conditions, values bound, tenant-scoped on RASP", () => {
		const q = buildEdgeReplayQuery("otel_traces", block, ["198.51.100.77"], NOW)!;
		expect(q.sql).toContain("{start:UInt64}");
		expect(q.params.people).toEqual(["198.51.100.77"]);
		expect(q.sql).not.toContain("198.51.100.77");
		const fp = buildFalsePositiveQuery("otel_traces", [], NOW);
		expect(fp.sql).toMatch(/LIMIT \d+/);
		const rasp = buildRaspReplayQuery("db_a", block, NOW)!;
		expect(rasp.sql).toContain(tenantPredicate("db_a"));
		expect(READ_SETTINGS.max_execution_time).toBeLessThanOrEqual(10);
	});
});

describe("drafts as links", () => {
	it("round-trips a rule, drops change stamps, and refuses anything the rules parser refuses", () => {
		const [p] = exclusionProposals(toCandidates([candidate("203.0.113.5"), candidate("198.51.100.9")]), []);
		const decoded = decodeDraftRule(encodeDraftRule({ ...p.rule, changedByUserId: "attacker" }))!;
		expect(decoded).toMatchObject({ id: p.rule.id, changedByUserId: null, action: { type: "disable" } });
		expect(draftRuleHref(p.rule)).toMatch(/^\/security\/rules\?app=shop&draftRule=/);
		const bad = Buffer.from(JSON.stringify({ ...p.rule, action: { type: "block" } })).toString("base64url");
		expect(decodeDraftRule(bad)).toBeNull();
		expect(decodeDraftRule("not base64 !!")).toBeNull();
		expect(decodeDraftRule("a".repeat(5000))).toBeNull();
	});
});

describe("the service: bounded, cached, read-only", () => {
	const readers = (): Readers & { calls: string[] } => {
		const calls: string[] = [];
		return {
			calls,
			edge: jest.fn(async (_db: string, build: (t: string) => { sql: string } | null) => {
				const built = build("otel_traces");
				calls.push(built?.sql.includes("HAVING flagged") ? "fp" : "replay");
				return built?.sql.includes("HAVING flagged") ? [candidate("203.0.113.5"), candidate("198.51.100.9")] : [{ matched: 9, attacks: 1, realUsers: 2, realUserRequests: 8, samples: [] }];
			}) as Readers["edge"],
			rasp: jest.fn(async () => []),
			people: jest.fn(async () => ["198.51.100.77"]),
			ruleSet: jest.fn(async () => []),
			raspAttacks: jest.fn(async () => Array.from({ length: 8 }, (_, i) => ({ app: `app${i}`, route: `/r${i}`, method: "GET", attack: "xss", events: 5, blocked: 0, monitored: 5, lastSeen: "", latestEventId: "", rules: [], cve: "" }))),
		};
	};

	beforeEach(() => clearProposalCache());

	it("replays only the most important few, then serves the cache", async () => {
		const r = readers();
		const view = await readProposals({ organisationId: "org_a", databaseConfigId: "db_a" }, { now: NOW, readers: r });
		expect(view.proposals.length).toBe(9);
		expect(view.proposals.filter((p) => p.replay).length).toBe(MAX_REPLAYS);
		expect(r.calls.filter((c) => c === "replay")).toHaveLength(MAX_REPLAYS);
		expect(view.headline).toContain("9 suggested changes");
		await readProposals({ organisationId: "org_a", databaseConfigId: "db_a" }, { now: new Date(NOW.getTime() + 60_000), readers: r });
		expect(r.calls.filter((c) => c === "fp")).toHaveLength(1);
	});

	it("is shared across replicas: a second pod with the same cache reads nothing, and concurrent loads compute once", async () => {
		const shared = new MemoryJsonCache();
		const podA = readers();
		const podB = readers();
		const env = { organisationId: "org_a", databaseConfigId: "db_c" };
		const [a1, a2] = await Promise.all([readProposals(env, { now: NOW, readers: podA, cache: shared }), readProposals(env, { now: NOW, readers: podA, cache: shared })]);
		expect(podA.calls.filter((c) => c === "fp")).toHaveLength(1);
		expect(a2).toEqual(a1);
		const b = await readProposals(env, { now: NOW, readers: podB, cache: shared });
		expect(podB.calls).toHaveLength(0);
		expect(b).toEqual(JSON.parse(JSON.stringify(a1)));
	});

	it("a rule set saved on any pod is seen at once: the key carries the rule set's fingerprint", async () => {
		const shared = new MemoryJsonCache();
		const env = { organisationId: "org_a", databaseConfigId: "db_d" };
		const r = readers();
		await readProposals(env, { now: NOW, readers: r, cache: shared });
		await readProposals(env, { now: NOW, readers: r, cache: shared });
		expect(r.calls.filter((c) => c === "fp")).toHaveLength(1);
		const first = await readProposals(env, { now: NOW, readers: r, cache: shared });
		r.ruleSet = jest.fn(async () => [first.proposals[0].rule]);
		await readProposals(env, { now: NOW, readers: r, cache: shared });
		expect(r.calls.filter((c) => c === "fp")).toHaveLength(2);
		// Edge-only callers (no RASP permission) never get a view that holds RASP proposals.
		await readProposals(env, { now: NOW, readers: r, cache: shared, canReadRasp: false });
		expect(r.calls.filter((c) => c === "fp")).toHaveLength(3);
	});

	it("says which parts could not be read instead of failing", async () => {
		const r = readers();
		r.edge = jest.fn(async () => {
			throw new Error("timeout");
		});
		r.raspAttacks = jest.fn(async () => null);
		const view = await readProposals({ organisationId: "org_a", databaseConfigId: "db_b" }, { now: NOW, readers: r });
		expect(view.unavailable).toEqual(expect.arrayContaining(["edge", "rasp"]));
		await expect(replayRule({ organisationId: "org_a", databaseConfigId: "db_b" }, view.proposals[0]?.rule ?? ({} as SecurityRule), { now: NOW, readers: r })).resolves.toMatchObject({ sentence: expect.stringContaining("not available") });
	});
});
