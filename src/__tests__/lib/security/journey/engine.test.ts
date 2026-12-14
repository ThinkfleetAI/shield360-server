/**
 * SHIELD: security journey — the engine (lib/security/journey/engine.ts) and
 * the fact mappers (facts.ts): each recommendation's check from the facts,
 * "unknown" when a fact could not be read, dismissals, the documented scoring,
 * the tier rules and the milestones.
 */
import { buildJourney, categoryScores, evaluateRecommendation, type JourneyFacts } from "@/lib/security/journey/engine";
import { appFacts, assetBlocked, kevFacts, verifiedMonitoring } from "@/lib/security/journey/facts";
import { JOURNEY_DEFINITIONS, JOURNEY_RECOMMENDATION_IDS, journeyCsv, summarizeJourney } from "@/lib/security/journey/shared";

const NOW = new Date("2026-12-01T12:00:00Z");
const HOURS_AGO = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** An environment that does everything. */
function mature(): JourneyFacts {
	return {
		apps: [
			{ name: "shop", sdk: "blocking", edge: "behind", monitorRoutes: [] },
			{ name: "api", sdk: "blocking", edge: "behind", monitorRoutes: [] },
		],
		edgeInstances: 2,
		hosts: [{ name: "web-1", lastHeartbeatAt: HOURS_AGO(1) }],
		connectors: [{ kind: "siem", name: "Splunk", healthy: true }],
		alertChannels: [{ enabled: true, lastTestOk: true }],
		kev: [{ advisory: "CVE-2024-1", unprotected: [] }],
		patches: { active: 3, verifiedMonitoring: [] },
		thresholdRules: 4,
		threatIntelFeeds: [{ enabled: true, ok: true }],
		playbooks: [{ enabled: true, dryRun: false }],
		redTeam: { lastCompletedAt: HOURS_AGO(24 * 10) },
		sso: { samlEnabled: true, enforced: true },
		retention: { chosen: true },
		siem: [{ name: "Splunk", paused: false, failing: false }],
	};
}

/** A new environment: nothing set up, nothing known. */
function fresh(): JourneyFacts {
	return {
		apps: [],
		edgeInstances: 0,
		hosts: [],
		connectors: [],
		alertChannels: [],
		kev: [],
		patches: { active: 0, verifiedMonitoring: [] },
		thresholdRules: 0,
		threatIntelFeeds: [],
		playbooks: [],
		redTeam: { lastCompletedAt: null },
		sso: { samlEnabled: false, enforced: false },
		retention: { chosen: false },
		siem: [],
	};
}

describe("catalog", () => {
	it("defines every recommendation once, with a link into Shield360", () => {
		expect(JOURNEY_DEFINITIONS.map((d) => d.id).sort()).toEqual([...JOURNEY_RECOMMENDATION_IDS].sort());
		for (const d of JOURNEY_DEFINITIONS) expect(d.href.startsWith("/")).toBe(true);
	});
});

describe("checks", () => {
	it("a mature environment passes every check", () => {
		for (const id of JOURNEY_RECOMMENDATION_IDS) expect([id, evaluateRecommendation(id, mature(), NOW).check]).toEqual([id, "done"]);
	});

	it("a fact that could not be read makes its recommendations unknown, never done", () => {
		const facts = { ...mature(), apps: null, kev: null, sso: null };
		for (const id of ["visibility.first_app", "visibility.sdk_all_apps", "protection.edge_all_apps", "protection.waf_block", "protection.sdk_block", "protection.kev_protected", "governance.sso_enforced"] as const) {
			expect(evaluateRecommendation(id, facts, NOW).check).toBe("unknown");
		}
		// One app whose part could not be read is enough.
		const partly = { ...mature(), apps: [{ name: "a", sdk: null, edge: null, monitorRoutes: [] }] };
		expect(evaluateRecommendation("visibility.sdk_all_apps", partly, NOW).check).toBe("unknown");
		expect(evaluateRecommendation("protection.edge_all_apps", partly, NOW).check).toBe("unknown");
	});

	it("counts apps without the SDK or Edge, and lists them", () => {
		const facts = {
			...mature(),
			apps: [
				{ name: "shop", sdk: "not_reporting" as const, edge: "none" as const, monitorRoutes: [] },
				{ name: "api", sdk: "monitoring" as const, edge: "behind" as const, monitorRoutes: ["/login", "/pay"] },
			],
		};
		expect(evaluateRecommendation("visibility.sdk_all_apps", facts, NOW)).toEqual({ check: "in_progress", subjects: ["shop"], progress: { done: 1, total: 2 } });
		expect(evaluateRecommendation("protection.edge_all_apps", facts, NOW)).toMatchObject({ check: "in_progress", subjects: ["shop"] });
		expect(evaluateRecommendation("protection.waf_block", facts, NOW)).toMatchObject({ check: "todo", subjects: ["api /login", "api /pay"], progress: { done: 0, total: 1 } });
		expect(evaluateRecommendation("protection.sdk_block", facts, NOW)).toMatchObject({ check: "todo", subjects: ["api"] });
	});

	it("a new environment has things to do and nothing claimed", () => {
		const j = buildJourney(fresh(), [], NOW);
		const of = (id: string) => j.recommendations.find((r) => r.id === id)!;
		expect(of("visibility.first_app").check).toBe("todo");
		expect(of("protection.edge_deployed").check).toBe("todo");
		expect(of("visibility.sdk_all_apps").check).toBe("not_applicable");
		expect(of("protection.kev_protected").check).toBe("not_applicable");
		expect(of("detection.red_team").check).toBe("todo");
		expect(j.tier).toBe("starter");
	});

	it("hosts, channels, feeds, playbooks, red team, SSO and SIEM are partly done in between", () => {
		const facts = {
			...mature(),
			hosts: [
				{ name: "web-1", lastHeartbeatAt: HOURS_AGO(1) },
				{ name: "db-1", lastHeartbeatAt: HOURS_AGO(30) },
			],
			alertChannels: [{ enabled: true, lastTestOk: false }],
			threatIntelFeeds: [{ enabled: true, ok: false }],
			playbooks: [{ enabled: true, dryRun: true }],
			redTeam: { lastCompletedAt: HOURS_AGO(24 * 200) },
			sso: { samlEnabled: true, enforced: false },
			siem: [{ name: "Sentinel", paused: false, failing: true }],
		};
		expect(evaluateRecommendation("visibility.host_agent", facts, NOW)).toMatchObject({ check: "in_progress", subjects: ["db-1"] });
		for (const id of ["detection.alert_channel", "detection.threat_intel", "detection.playbook", "detection.red_team", "governance.sso_enforced", "governance.siem_export"] as const) {
			expect([id, evaluateRecommendation(id, facts, NOW).check]).toEqual([id, "in_progress"]);
		}
	});

	it("KEV CVEs and verified patches list what is open", () => {
		const facts = { ...mature(), kev: [{ advisory: "CVE-1", unprotected: ["shop"] }, { advisory: "CVE-2", unprotected: [] }], patches: { active: 2, verifiedMonitoring: [{ advisory: "CVE-3", asset: "api", layer: "edge" }] } };
		expect(evaluateRecommendation("protection.kev_protected", facts, NOW)).toMatchObject({ check: "in_progress", subjects: ["CVE-1"] });
		expect(evaluateRecommendation("protection.promote_verified_patches", facts, NOW)).toMatchObject({ check: "todo", subjects: ["CVE-3 api (edge)"] });
	});
});

describe("scoring and tiers", () => {
	it("a mature environment is Gold with 100 everywhere", () => {
		const j = buildJourney(mature(), [], NOW);
		expect(j.tier).toBe("gold");
		expect(j.score).toBe(100);
		expect(j.next).toBeNull();
		expect(j.milestones.map((m) => m.state)).toEqual(["delivered", "delivered", "delivered"]);
	});

	it("scores weigh impact (3/2/1) and leave out not applicable and dismissed", () => {
		const scores = categoryScores([
			{ category: "governance", impact: "low", check: "done", status: "done" },
			{ category: "governance", impact: "high", check: "todo", status: "todo" },
			{ category: "governance", impact: "medium", check: "todo", status: "dismissed" },
			{ category: "governance", impact: "high", check: "not_applicable", status: "not_applicable" },
			{ category: "governance", impact: "medium", check: "unknown", status: "unknown" },
		]);
		const g = scores.find((s) => s.category === "governance")!;
		expect(g).toMatchObject({ weightDone: 1, weightApplicable: 1 + 3 + 2, score: 17, done: 1, applicable: 3 });
		expect(scores.find((s) => s.category === "visibility")!.score).toBeNull();
	});

	it("Bronze needs every Bronze recommendation resolved; a dismissal resolves it but never scores", () => {
		const facts = { ...mature(), retention: { chosen: false } };
		const open = buildJourney(facts, [], NOW);
		expect(open.tier).toBe("starter");
		expect(open.next).toMatchObject({ tier: "bronze", open: ["governance.retention_reviewed"] });
		expect(open.milestones[0].state).toBe("in_progress");

		const dismissed = buildJourney(facts, [{ recommendationId: "governance.retention_reviewed", dismissedAt: NOW, dismissedReason: "Legal owns it", dismissedByUserId: "u1", assigneeUserId: null, assignedAt: null }], NOW);
		const r = dismissed.recommendations.find((x) => x.id === "governance.retention_reviewed")!;
		expect(r.status).toBe("dismissed");
		expect(r.dismissed).toMatchObject({ reason: "Legal owns it" });
		expect(dismissed.tier).toBe("gold");
		expect(dismissed.counts.dismissed).toBe(1);
		// Governance's score now ignores it rather than counting it done.
		expect(dismissed.categories.find((c) => c.category === "governance")).toMatchObject({ weightApplicable: 5, weightDone: 5 });
	});

	it("a dismissal of a recommendation whose check passes shows as done", () => {
		const j = buildJourney(mature(), [{ recommendationId: "detection.red_team", dismissedAt: NOW, dismissedReason: "x", dismissedByUserId: null, assigneeUserId: null, assignedAt: null }], NOW);
		expect(j.recommendations.find((r) => r.id === "detection.red_team")!.status).toBe("done");
	});

	it("a category under the floor holds a tier back even when its recommendations are resolved", () => {
		// Every Bronze recommendation is done, but Protection scores 3 of 14.
		const facts = {
			...mature(),
			apps: [{ name: "shop", sdk: "monitoring" as const, edge: "not_reporting" as const, monitorRoutes: [] }],
			kev: [{ advisory: "CVE-1", unprotected: ["shop"] }],
			patches: { active: 1, verifiedMonitoring: [{ advisory: "CVE-1", asset: "shop", layer: "edge" }] },
		};
		const j = buildJourney(facts, [], NOW);
		expect(j.categories.find((c) => c.category === "protection")).toMatchObject({ weightDone: 3, weightApplicable: 14, score: 21 });
		expect(j.tier).toBe("starter");
		expect(j.next).toMatchObject({ tier: "bronze", open: [], categoriesBelowFloor: ["protection"] });
		expect(j.milestones[0].state).toBe("delivered");

		// Dismissed recommendations are resolved and out of the score, so Gold can stand.
		const dismissed = buildJourney(
			{ ...mature(), playbooks: null, threatIntelFeeds: null },
			["detection.playbook", "detection.threat_intel"].map((id) => ({ recommendationId: id, dismissedAt: NOW, dismissedReason: "later", dismissedByUserId: null, assigneeUserId: null, assignedAt: null })),
			NOW
		);
		expect(dismissed.tier).toBe("gold");
	});

	it("an assignment moves an upcoming milestone to in progress and names the owner", () => {
		const facts = { ...fresh(), apps: [{ name: "shop", sdk: "not_reporting" as const, edge: "none" as const, monitorRoutes: [] }] };
		const before = buildJourney(facts, [], NOW);
		const gold = before.milestones.find((m) => m.level === "gold")!;
		expect(gold.state).toBe("upcoming");
		const after = buildJourney(facts, [{ recommendationId: "detection.red_team", dismissedAt: null, dismissedReason: null, dismissedByUserId: null, assigneeUserId: "u7", assignedAt: NOW }], NOW, {
			names: new Map([["u7", "Ana"]]),
			comments: new Map([["detection.red_team", 2]]),
		});
		const r = after.recommendations.find((x) => x.id === "detection.red_team")!;
		expect(r.assignee).toMatchObject({ userId: "u7", name: "Ana" });
		expect(r.comments).toBe(2);
		expect(after.milestones.find((m) => m.level === "gold")!.state).toBe("in_progress");
	});

	it("subjects are bounded", () => {
		const apps = Array.from({ length: 40 }, (_, i) => ({ name: `app${i}`, sdk: "not_reporting" as const, edge: "behind" as const, monitorRoutes: [] }));
		const r = buildJourney({ ...mature(), apps }, [], NOW).recommendations.find((x) => x.id === "visibility.sdk_all_apps")!;
		expect(r.subjects).toHaveLength(25);
		expect(r.moreSubjects).toBe(15);
	});

	it("summarizes for reports: tier, scores and the open ones that matter most", () => {
		const s = summarizeJourney(buildJourney({ ...mature(), alertChannels: [], retention: { chosen: false } }, [], NOW));
		expect(s).toMatchObject({ tier: "starter", nextTier: "bronze", open: 2 });
		expect(s.topOpen[0].id).toBe("detection.alert_channel");
	});
});

describe("facts", () => {
	it("maps the protection overview's WAF status to behind / not reporting / none", () => {
		const route = (mode: "monitor" | "block", reporting = true) => ({ route: `/${mode}`, mode, configured: null, reported: null, reporting, lastSeen: null });
		const apps = appFacts(
			[
				{ app: "a", runtime: { status: "blocking", lastSeen: null }, waf: { status: "mixed", routes: [route("monitor"), route("block"), { ...route("monitor", false), route: "/old" }] } },
				{ app: "b", runtime: null, waf: { status: "none", routes: [] } },
				{ app: "c", runtime: { status: "not_reporting", lastSeen: null }, waf: { status: "not_reporting", routes: [route("monitor")] } },
			],
			{ runtime: false, waf: false }
		);
		expect(apps).toEqual([
			{ name: "a", sdk: "blocking", edge: "behind", monitorRoutes: ["/monitor"] },
			{ name: "b", sdk: null, edge: "none", monitorRoutes: [] },
			{ name: "c", sdk: "not_reporting", edge: "not_reporting", monitorRoutes: [] },
		]);
		expect(appFacts([{ app: "a", runtime: { status: "blocking", lastSeen: null }, waf: null }], { runtime: true, waf: true })[0]).toMatchObject({ sdk: null, edge: null });
	});

	it("a KEV exposure is protected on an asset only where something blocks", () => {
		const layer = (mode: "off" | "monitor" | "block") => ({ available: true, mode, viaFlow: false });
		const asset = (name: string, edge: "off" | "monitor" | "block", status = "affected") => ({ name, status, edge: layer(edge), sdk: layer("off") }) as never;
		expect(assetBlocked({ edge: layer("monitor"), sdk: layer("off") } as never)).toBe(false);
		expect(assetBlocked({ edge: layer("off"), sdk: layer("off"), guard: { ...layer("block"), guards: [] } } as never)).toBe(true);
		const k = kevFacts([
			{ advisory: "GHSA-x", aliases: ["CVE-2024-9"], kev: { dateAdded: null }, resolved: false, assets: [asset("shop", "block"), asset("api", "monitor"), asset("old", "off", "fixed")] },
			{ advisory: "GHSA-y", aliases: [], kev: null, resolved: false, assets: [asset("shop", "off")] },
			{ advisory: "GHSA-z", aliases: [], kev: { dateAdded: null }, resolved: true, assets: [asset("shop", "off")] },
		]);
		expect(k).toEqual([{ advisory: "CVE-2024-9", unprotected: ["api"] }]);
	});

	it("verified patches still in monitor are the ones to promote", () => {
		const active = [
			{ advisory: "A", asset: "shop", layer: "edge", mode: "monitor" },
			{ advisory: "B", asset: "shop", layer: "edge", mode: "block" },
			{ advisory: "C", asset: "shop", layer: "sdk", mode: "monitor" },
		];
		const verified = [
			{ advisory: "A", asset: "shop", layer: "edge", status: "verified" },
			{ advisory: "B", asset: "shop", layer: "edge", status: "verified" },
			{ advisory: "C", asset: "shop", layer: "sdk", status: "failed" },
		];
		expect(verifiedMonitoring(active, verified)).toEqual([{ advisory: "A", asset: "shop", layer: "edge" }]);
	});
});

describe("export", () => {
	it("neutralises spreadsheet formulas and quotes separators", () => {
		const csv = journeyCsv(["a", "b"], [["=HYPERLINK(1)", "x, y"]]);
		expect(csv).toBe('﻿a,b\r\n\'=HYPERLINK(1),"x, y"\r\n');
	});
});
