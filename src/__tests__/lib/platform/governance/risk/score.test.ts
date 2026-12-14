/**
 * @jest-environment node
 *
 * An AI asset's risk score: each factor's points and cap, that the breakdown
 * adds up to the score, the bands, and that each upward threshold crossing is
 * found once. And the register's own helpers: the plan a scan follows, the
 * summary, heat map and filters.
 */
import { DEFAULT_SCORE_THRESHOLD, scoreAsset, scoreLevel, thresholdCrossings, type ScoredAsset } from "@/lib/platform/governance/risk/score";
import { lapsedAcceptances, planAutoRisks, type StoredRisk } from "@/lib/platform/governance/risk/plan";
import type { RiskCandidate } from "@/lib/platform/governance/risk/rules";
import { filterRisks, heatMap, parseRiskFilters, risksByAsset, risksCsv, summariseRisks } from "@/lib/platform/governance/risk";
import { riskLevel, type AiRiskView } from "@/lib/platform/governance/risk/types";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

const base = (patch: Partial<ScoredAsset> = {}): ScoredAsset => ({
	key: "tool:codex",
	status: "approved",
	active: true,
	decisionExpired: false,
	record: { owner: "Platform", riskRating: "low" } as ScoredAsset["record"],
	findings: {},
	...patch,
});

const sum = (s: ReturnType<typeof scoreAsset>) => s.factors.reduce((t, f) => t + f.points, 0);

describe("scoreAsset", () => {
	it("scores an approved, owned, low-rated asset with nothing observed close to zero", () => {
		const s = scoreAsset(base());
		expect(s).toEqual({ score: 2, level: "low", factors: [{ id: "risk_rating", points: 2, detail: { rating: "low" } }] });
	});

	it("weighs the status: rejected and in use most, then outside the list, under review, not covered, exception", () => {
		const points = (status: string, active = true) => scoreAsset(base({ status: status as never, active })).factors.find((f) => f.id === "status")?.points ?? 0;
		expect(points("rejected")).toBe(30);
		expect(points("rejected", false)).toBe(10);
		expect(points("not_approved")).toBe(20);
		expect(points("under_review")).toBe(8);
		expect(points("not_covered")).toBe(4);
		expect(points("exception")).toBe(2);
		expect(points("approved")).toBe(0);
	});

	it("adds the worst live linked risk and two for each other, ignoring accepted and closed ones, up to 25", () => {
		const s = scoreAsset(base(), [
			{ likelihood: 4, impact: 5, status: "open" },
			{ likelihood: 2, impact: 2, status: "treating" },
			{ likelihood: 5, impact: 5, status: "accepted" },
			{ likelihood: 5, impact: 5, status: "closed" },
		]);
		expect(s.factors.find((f) => f.id === "linked_risks")).toEqual({ id: "linked_risks", points: 18, detail: { count: 2, worst: 20 } });
		const many = Array.from({ length: 6 }, () => ({ likelihood: 5, impact: 5, status: "open" as const }));
		expect(scoreAsset(base(), many).factors.find((f) => f.id === "linked_risks")?.points).toBe(25);
	});

	it("counts violations by severity up to 20", () => {
		expect(scoreAsset(base(), [], { critical: 1, warning: 2, info: 3 }).factors.find((f) => f.id === "violations")?.points).toBe(9);
		expect(scoreAsset(base(), [], { critical: 10, warning: 0, info: 0 }).factors.find((f) => f.id === "violations")?.points).toBe(20);
	});

	it("adds the rating, unused access, key issues, a lapsed decision and no owner", () => {
		const s = scoreAsset(
			base({
				record: { owner: "", riskRating: null, statusOverride: "exception" } as ScoredAsset["record"],
				decisionExpired: true,
				findings: { accessFindings: 3, keyIssues: ["owner-disabled", "stale"] },
			})
		);
		const by = Object.fromEntries(s.factors.map((f) => [f.id, f.points]));
		expect(by).toEqual({ risk_rating: 4, unused_access: 10, key_hygiene: 10, decision_lapsed: 8, no_owner: 5 });
		expect(s.score).toBe(sum(s));
		// Largest first, for the breakdown.
		expect(s.factors.map((f) => f.points)).toEqual([...s.factors.map((f) => f.points)].sort((a, b) => b - a));
	});

	it("caps the total at 100 and bands it against the threshold", () => {
		const s = scoreAsset(
			base({ status: "rejected", record: { owner: "", riskRating: "high" } as ScoredAsset["record"], findings: { accessFindings: 5, keyIssues: ["owner-disabled", "unowned"] }, decisionExpired: true }),
			[{ likelihood: 5, impact: 5, status: "open" }],
			{ critical: 10, warning: 0, info: 0 }
		);
		expect(sum(s)).toBeGreaterThan(100);
		expect(s.score).toBe(100);
		expect(s.level).toBe("high");
		expect([scoreLevel(39), scoreLevel(40), scoreLevel(69), scoreLevel(70)]).toEqual(["low", "medium", "medium", "high"]);
		expect(scoreLevel(55, 50)).toBe("high");
		expect(DEFAULT_SCORE_THRESHOLD).toBe(70);
	});
});

describe("thresholdCrossings", () => {
	it("finds the assets that rose to the threshold since the last scan, once each", () => {
		const scores = new Map([
			["a", 80],
			["b", 70],
			["c", 30],
		]);
		expect(thresholdCrossings(scores, [], 70)).toEqual({ above: ["a", "b"], crossed: ["a", "b"] });
		expect(thresholdCrossings(scores, ["a", "b"], 70)).toEqual({ above: ["a", "b"], crossed: [] });
		// Dropped below and rose again: a new crossing.
		expect(thresholdCrossings(new Map([["a", 90]]), [], 70).crossed).toEqual(["a"]);
	});
});

describe("planAutoRisks", () => {
	const candidate = (autoKey: string, last = "2026-09-29T00:00:00.000Z") => ({ autoKey, evidenceLastAt: new Date(last) }) as RiskCandidate;
	const stored = (autoKey: string, patch: Partial<StoredRisk>): StoredRisk => ({ id: `id-${autoKey}`, autoKey, status: "open", closedAt: null, acceptanceExpiresAt: null, ...patch });

	it("creates new findings, refreshes open and treated risks, and leaves accepted ones alone", () => {
		const plan = planAutoRisks(
			[stored("b", { status: "open" }), stored("c", { status: "treating" }), stored("d", { status: "accepted", acceptanceExpiresAt: new Date("2027-01-01") })],
			[candidate("a"), candidate("b"), candidate("c"), candidate("d")]
		);
		expect(plan.create.map((c) => c.autoKey)).toEqual(["a"]);
		expect(plan.refresh.map((r) => r.id)).toEqual(["id-b", "id-c"]);
		expect(plan.reopen).toEqual([]);
		expect(plan.unchanged).toBe(1);
	});

	it("reopens a closed risk only on evidence observed after it was closed", () => {
		const closedAt = new Date("2026-09-28T00:00:00.000Z");
		const plan = planAutoRisks(
			[stored("old", { status: "closed", closedAt }), stored("new", { status: "closed", closedAt })],
			[candidate("old", "2026-09-27T23:59:59.000Z"), candidate("new", "2026-09-28T00:00:01.000Z")]
		);
		expect(plan.reopen.map((r) => r.id)).toEqual(["id-new"]);
		expect(plan.unchanged).toBe(1);
	});

	it("finds accepted risks whose acceptance has run out", () => {
		const now = new Date("2026-09-30T00:00:00.000Z");
		const risks = [
			stored("a", { status: "accepted", acceptanceExpiresAt: new Date("2026-09-29") }),
			stored("b", { status: "accepted", acceptanceExpiresAt: new Date("2026-10-29") }),
			stored("c", { status: "open", acceptanceExpiresAt: new Date("2026-09-01") }),
			stored("d", { status: "accepted", acceptanceExpiresAt: null }),
		];
		expect(lapsedAcceptances(risks, now).map((r) => r.autoKey)).toEqual(["a", "d"]);
	});
});

describe("the register's summary, heat map, filters and export", () => {
	const view = (patch: Partial<AiRiskView>): AiRiskView => {
		const likelihood = patch.likelihood ?? 3;
		const impact = patch.impact ?? 3;
		return {
			id: "r1",
			title: "Risk",
			description: "",
			category: "data_leakage",
			likelihood,
			impact,
			score: likelihood * impact,
			level: riskLevel(likelihood * impact),
			status: "open",
			treatment: null,
			treatmentPlan: "",
			owner: "",
			reviewDate: null,
			assetKeys: [],
			source: "manual",
			autoKey: null,
			evidence: null,
			evidenceLastAt: null,
			acceptedByUserId: null,
			acceptedAt: null,
			acceptanceExpiresAt: null,
			acceptanceRationale: "",
			acceptanceLapsed: false,
			createdByUserId: null,
			updatedByUserId: null,
			createdAt: "2026-09-01T00:00:00.000Z",
			updatedAt: "2026-09-01T00:00:00.000Z",
			closedAt: null,
			...patch,
		};
	};
	const now = new Date("2026-09-30T00:00:00.000Z");
	const risks = [
		view({ id: "a", likelihood: 5, impact: 5, source: "sensitive_data", assetKeys: ["tool:cursor"] }),
		view({ id: "b", status: "treating", owner: "Sec team", reviewDate: "2026-09-01T00:00:00.000Z" }),
		view({ id: "c", status: "accepted", acceptanceExpiresAt: "2026-10-10T00:00:00.000Z", likelihood: 5, impact: 5 }),
		view({ id: "d", status: "closed", title: "=cmd()" }),
	];

	it("summarizes, counting only live risks as needing attention", () => {
		expect(summariseRisks(risks, now)).toEqual({
			total: 4,
			open: 1,
			treating: 1,
			accepted: 1,
			closed: 1,
			highOrCritical: 1,
			unowned: 1,
			overdueReview: 1,
			acceptanceExpiringSoon: 1,
			observed: 1,
		});
	});

	it("puts live risks on the grid by likelihood and impact", () => {
		const grid = heatMap(risks);
		expect(grid[4][4]).toBe(1);
		expect(grid[2][2]).toBe(1);
		expect(grid.flat().reduce((a, b) => a + b, 0)).toBe(2);
	});

	it("filters, and refuses a filter value it does not know", () => {
		const [, live] = parseRiskFilters(new URLSearchParams("status=live"));
		expect(filterRisks(risks, live!).map((r) => r.id)).toEqual(["a", "b"]);
		const [, auto] = parseRiskFilters(new URLSearchParams("source=auto&asset=tool%3Acursor"));
		expect(filterRisks(risks, auto!).map((r) => r.id)).toEqual(["a"]);
		const [, unowned] = parseRiskFilters(new URLSearchParams("owner=unassigned&level=critical"));
		expect(filterRisks(risks, unowned!).map((r) => r.id)).toEqual(["a", "c"]);
		for (const bad of ["status=gone", "category=x", "level=extreme", "source=robot", "asset=nonsense", `q=${"x".repeat(201)}`]) {
			expect(parseRiskFilters(new URLSearchParams(bad))[0]).toEqual(expect.any(String));
		}
	});

	it("links only live risks to assets for scoring", () => {
		const linked = risksByAsset([...risks, view({ id: "e", status: "closed", assetKeys: ["tool:cursor"] })]);
		expect(linked.get("tool:cursor")).toEqual([{ likelihood: 5, impact: 5, status: "open" }]);
	});

	it("exports one CSV row per risk with formulas defused", () => {
		const csv = risksCsv(risks);
		const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(lines[0]).toMatch(/^risk_id,title,category,likelihood,impact,score,level,status,/);
		expect(lines).toHaveLength(5);
		expect(csv).toContain("'=cmd()");
	});
});
