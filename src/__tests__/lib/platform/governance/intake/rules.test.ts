/**
 * @jest-environment node
 *
 * SHIELD: AI intake — the pure rules: the workflow and who may take each
 * step, reading request bodies, what a decision does to the approved-model
 * list and the inventory, the pre-filled risk view, and the evidence-package
 * period and CSV.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { applyStep, nextActions, suggestedExpiry, TRANSITIONS, type Actor } from "@/lib/platform/governance/intake/workflow";
import { parseIntakeCreate, parseIntakeFilters, parseRequesterChange, parseReviewStep } from "@/lib/platform/governance/intake/input";
import { applyDecisionEffects, assetKeyFor, planApprovedList, type EffectDeps } from "@/lib/platform/governance/intake/effects";
import { buildRiskView } from "@/lib/platform/governance/intake/risk-view";
import { intakeCsv, intakeForPeriod } from "@/lib/platform/governance/intake/period";
import { readEffects, summariseIntake, toIntakeView, type IntakeRow } from "@/lib/platform/governance/intake/view";
import { INTAKE_STATUSES, isIntakeId, type IntakeDetail, type IntakeStatus, type IntakeView } from "@/lib/platform/governance/intake/types";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

const NOW = new Date("2026-10-12T12:00:00.000Z");
const DAY = 86_400_000;
const day = (offset: number) => new Date(NOW.getTime() + offset * DAY).toISOString().slice(0, 10);
const reviewer: Actor = { userId: "rev", canReview: true };
const requester: Actor = { userId: "req", canReview: false };
const state = (status: IntakeStatus) => ({ status, requesterUserId: "req" });

describe("workflow", () => {
	it("moves only along the drawn transitions; every final status is final", () => {
		const legal: [string, IntakeStatus, IntakeStatus | null][] = Object.entries(TRANSITIONS).flatMap(([action, t]) => t.from.map((from) => [action, from, t.to] as [string, IntakeStatus, IntakeStatus | null]));
		for (const status of ["approved", "rejected", "withdrawn"] as IntakeStatus[]) expect(legal.filter(([, from]) => from === status)).toEqual([]);
		expect(legal).toEqual(
			expect.arrayContaining([
				["start_review", "submitted", "in_review"],
				["request_info", "in_review", "more_info"],
				["respond", "more_info", "submitted"],
				["approve", "in_review", "approved"],
				["reject", "more_info", "rejected"],
				["withdraw", "more_info", "withdrawn"],
			])
		);
	});

	it("refuses every illegal step with 409", () => {
		const cases: [IntakeStatus, Parameters<typeof applyStep>[1], Actor][] = [
			["approved", { action: "reject", reason: "Too late to reject now" }, reviewer],
			["rejected", { action: "approve", riskRating: "low", owner: "x", expiresOn: day(10) }, reviewer],
			["withdrawn", { action: "start_review" }, reviewer],
			["more_info", { action: "approve", riskRating: "low", owner: "x", expiresOn: day(10) }, reviewer],
			["in_review", { action: "start_review" }, reviewer],
			["submitted", { action: "respond", answer: "x" }, requester],
			["approved", { action: "withdraw" }, requester],
		];
		for (const [status, input, actor] of cases) {
			const [refusal, step] = applyStep(state(status), input, actor, NOW);
			expect([status, input.action, refusal?.status, step]).toEqual([status, input.action, 409, null]);
		}
	});

	it("never lets anyone decide their own request, whatever their permissions", () => {
		const self: Actor = { userId: "req", canReview: true };
		for (const input of [{ action: "approve" as const, riskRating: "low" as const, owner: "x", expiresOn: day(10) }, { action: "reject" as const, reason: "I changed my mind" }, { action: "start_review" as const }, { action: "request_info" as const, question: "?" }]) {
			const [refusal] = applyStep(state("submitted"), input, self, NOW);
			expect(refusal).toEqual({ err: expect.stringMatching(/your own request/), status: 403 });
		}
		expect(nextActions("submitted", "req", self)).toEqual(["withdraw", "update"]);
		expect(nextActions("submitted", "req", reviewer)).toEqual(["start_review", "request_info", "approve", "reject"]);
		expect(nextActions("more_info", "req", requester)).toEqual(["respond", "withdraw", "update"]);
		expect(nextActions("submitted", "req", { userId: "other", canReview: false })).toEqual([]);
		expect(nextActions("approved", "req", reviewer)).toEqual([]);
	});

	it("refuses review steps without the permission and requester steps to anyone else", () => {
		expect(applyStep(state("submitted"), { action: "start_review" }, { userId: "x", canReview: false }, NOW)[0]?.status).toBe(403);
		expect(applyStep(state("submitted"), { action: "withdraw" }, reviewer, NOW)[0]?.status).toBe(403);
	});

	it("needs a rating, an owner and an expiry after today within two years to approve, and stamps the reviewer", () => {
		const base = { action: "approve" as const, riskRating: "medium" as const, owner: "Platform", expiresOn: day(30) };
		expect(applyStep(state("in_review"), { ...base, riskRating: undefined }, reviewer, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("in_review"), { ...base, owner: "  " }, reviewer, NOW)[0]?.status).toBe(400);
		for (const expiresOn of [day(-1), day(800), "2026-02-30", "soon"]) expect(applyStep(state("in_review"), { ...base, expiresOn }, reviewer, NOW)[0]?.status).toBe(400);
		const [, step] = applyStep(state("in_review"), { ...base, conditions: " No customer data " }, reviewer, NOW);
		expect(step).toEqual({
			to: "approved",
			patch: expect.objectContaining({ status: "approved", riskRating: "medium", owner: "Platform", conditions: "No customer data", reviewerUserId: "rev", decidedAt: NOW }),
			changed: expect.arrayContaining(["riskRating", "owner", "decisionExpiresAt"]),
		});
		expect(step!.patch.decisionExpiresAt!.toISOString()).toBe(`${day(30)}T23:59:59.999Z`);
	});

	it("needs a reason of at least ten characters to reject, a question to ask, an answer to respond", () => {
		expect(applyStep(state("submitted"), { action: "reject", reason: "no" }, reviewer, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("submitted"), { action: "request_info", question: "" }, reviewer, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("more_info"), { action: "respond", answer: " " }, requester, NOW)[0]?.status).toBe(400);
		expect(applyStep(state("more_info"), { action: "reject", reason: "Unvetted vendor, no DPA" }, reviewer, NOW)[1]?.to).toBe("rejected");
	});

	it("suggests the requested duration as the expiry, within bounds", () => {
		expect(suggestedExpiry(30, NOW)).toBe(day(30));
		expect(suggestedExpiry(5000, NOW)).toBe(day(366));
	});
});

describe("reading bodies", () => {
	// SHIELD: EU AI Act Art. 5 — every request answers the screening.
	const clear = { manipulation: false, exploiting_vulnerabilities: false, social_scoring: false, crime_prediction: false, facial_scraping: false, emotion_workplace_education: false, biometric_categorisation: false, realtime_remote_biometric_id: false };
	const ok = { assetType: "tool", name: "Cursor", purpose: "Code", justification: "Speed", prohibitedScreening: clear };

	it("accepts a minimal request and defaults the duration", () => {
		expect(parseIntakeCreate(ok)).toEqual([null, expect.objectContaining({ assetType: "tool", assetKey: null, name: "Cursor", requestedDays: 90, dataCategories: [] })]);
	});

	it("SHIELD: keeps the Art. 5 screening's answers and the practices it flagged", () => {
		expect(parseIntakeCreate(ok)[1]?.prohibitedScreening).toEqual({ answers: clear, flagged: [] });
		expect(parseIntakeCreate({ ...ok, prohibitedScreening: { ...clear, social_scoring: true, facial_scraping: true } })[1]?.prohibitedScreening?.flagged).toEqual(["social_scoring", "facial_scraping"]);
	});

	it("refuses anything else, with a reason", () => {
		for (const body of [
			null,
			[],
			"x",
			{ ...ok, assetType: "api_key" },
			{ ...ok, name: "a\nb" },
			{ ...ok, name: "x".repeat(121) },
			{ ...ok, purpose: "" },
			{ ...ok, justification: undefined },
			{ ...ok, assetKey: "nope" },
			{ ...ok, assetKey: "vendor:openai" },
			{ ...ok, dataCategories: "email" },
			{ ...ok, dataCategories: ["email", "genome"] },
			{ ...ok, requestedDays: 1.5 },
			{ ...ok, requestedDays: 367 },
			{ ...ok, assetType: "model" },
			{ ...ok, vendor: "open ai!" },
			// SHIELD: EU AI Act Art. 5 — the screening is required, complete and boolean.
			{ ...ok, prohibitedScreening: undefined },
			{ ...ok, prohibitedScreening: { ...clear, social_scoring: undefined } },
			{ ...ok, prohibitedScreening: { ...clear, social_scoring: "no" } },
			{ ...ok, prohibitedScreening: { ...clear, made_up: false } },
		]) {
			const [err, value] = parseIntakeCreate(body);
			expect([body, typeof err, value]).toEqual([body, "string", null]);
		}
	});

	it("reads requester and reviewer steps, and refuses unknown ones", () => {
		expect(parseRequesterChange({ action: "respond", answer: " yes " })).toEqual([null, { action: "respond", answer: "yes" }]);
		expect(parseRequesterChange({ action: "update", purpose: "New" })).toEqual([null, { action: "update", patch: { purpose: "New" } }]);
		expect(parseRequesterChange({ action: "update" })[0]).toBeTruthy();
		expect(parseRequesterChange({ action: "approve" })[0]).toBeTruthy();
		expect(parseReviewStep({ action: "withdraw" })[0]).toBeTruthy();
		expect(parseReviewStep({ action: "approve", riskRating: "extreme" })[0]).toBeTruthy();
		expect(parseReviewStep({ action: "approve", raiseRisk: "yes" })[0]).toBeTruthy();
		expect(parseReviewStep({ action: "approve", riskRating: "high", owner: "A", expiresOn: day(5), raiseRisk: true })).toEqual([
			null,
			{ action: "approve", riskRating: "high", owner: "A", expiresOn: day(5), raiseRisk: true },
		]);
		expect(parseIntakeFilters(new URLSearchParams("status=open&mine=1&type=model"))).toEqual([null, { status: "open", mine: true, type: "model" }]);
		expect(parseIntakeFilters(new URLSearchParams("mine=yes"))[0]).toBeTruthy();
		expect(isIntakeId("cintake000000000000000001")).toBe(true);
		expect(isIntakeId("../etc")).toBe(false);
	});
});

const view = (patch: Partial<IntakeView> = {}): IntakeView => ({
	id: "cintake000000000000000001",
	requesterUserId: "req",
	assetType: "model",
	assetKey: null,
	name: "claude-sonnet-4",
	vendor: "anthropic",
	purpose: "Summaries",
	useCase: "Support",
	dataCategories: [],
	users: "",
	justification: "x",
	requestedDays: 90,
	status: "approved",
	infoQuestion: "",
	infoAnswer: "",
	riskRating: "medium",
	owner: "Support lead",
	conditions: "",
	decisionExpiresAt: `${day(90)}T23:59:59.999Z`,
	rejectionReason: "",
	reviewerUserId: "rev",
	decidedAt: NOW.toISOString(),
	effects: [],
	riskId: null,
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
	expired: false,
	reviewOverdue: false,
	...patch,
});

describe("the approved list", () => {
	const listed = { enabled: true, providers: ["openai"], models: ["gpt-4o"] };

	it("adds a model only to a list that names models, adding its provider when needed", () => {
		expect(planApprovedList(listed, "openai", "gpt-4.1")).toEqual(expect.objectContaining({ outcome: "applied", code: "model_added", next: { enabled: true, providers: ["openai"], models: ["gpt-4o", "gpt-4.1"] } }));
		expect(planApprovedList(listed, "Anthropic", "claude-sonnet-4")).toEqual(
			expect.objectContaining({ outcome: "applied", code: "provider_and_model_added", next: { enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o", "claude-sonnet-4"] } })
		);
	});

	it("changes nothing when the list is off, already covers it, lists providers only, or the name cannot be listed", () => {
		expect(planApprovedList({ ...listed, enabled: false }, "openai", "gpt-4.1")).toEqual({ outcome: "skipped", code: "list_off" });
		expect(planApprovedList(listed, "openai", "gpt-4o")).toEqual({ outcome: "unchanged", code: "already_listed" });
		expect(planApprovedList({ enabled: true, providers: ["openai"], models: [] }, "anthropic", "claude-sonnet-4")).toEqual({ outcome: "skipped", code: "needs_list_edit" });
		expect(planApprovedList(listed, "openai", "gpt 4 (beta)")).toEqual({ outcome: "skipped", code: "invalid_model_name" });
	});

	it("derives inventory keys for tools, models and vendors, and none for an unseen MCP server", () => {
		expect(assetKeyFor({ assetKey: null, assetType: "tool", name: "Claude Code", vendor: "" })).toBe("tool:claudecode");
		expect(assetKeyFor({ assetKey: null, assetType: "model", name: "GPT-4o", vendor: "openai" })).toBe("model:gpt-4o");
		expect(assetKeyFor({ assetKey: null, assetType: "vendor", name: "OpenAI", vendor: "openai" })).toBe("vendor:openai");
		expect(assetKeyFor({ assetKey: null, assetType: "mcp_server", name: "Jira", vendor: "" })).toBeNull();
		expect(assetKeyFor({ assetKey: "mcp:res1", assetType: "mcp_server", name: "Jira", vendor: "" })).toBe("mcp:res1");
	});
});

describe("decision effects", () => {
	const deps = (): EffectDeps & { calls: Record<string, unknown[][]> } => {
		const calls: Record<string, unknown[][]> = { saveRecord: [], updatePolicy: [], createRisk: [] };
		return {
			calls,
			saveRecord: (async (...args: unknown[]) => {
				calls.saveRecord.push(args);
				return [null, { before: null, after: {}, changed: ["statusOverride"] }];
			}) as unknown as EffectDeps["saveRecord"],
			getPolicy: async () => ({ enabled: true, providers: ["anthropic"], models: ["claude-3-5-*"] }),
			updatePolicy: (async (...args: unknown[]) => {
				calls.updatePolicy.push(args);
				return args[1];
			}) as unknown as EffectDeps["updatePolicy"],
			createRisk: (async (...args: unknown[]) => {
				calls.createRisk.push(args);
				return { id: "crisk000000000000000000001" };
			}) as unknown as EffectDeps["createRisk"],
		};
	};

	it("approving a model records the inventory decision and lists the model", async () => {
		const d = deps();
		const result = await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, d);
		expect(result.effects).toEqual([
			{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
			{ kind: "approved_models", outcome: "applied", code: "model_added" },
		]);
		const [tenant, key, patch, user] = d.calls.saveRecord[0] as [string, string, Record<string, unknown>, string];
		expect([tenant, key, user]).toEqual(["cfg_a", "model:claude-sonnet-4", "rev"]);
		expect(patch).toEqual(expect.objectContaining({ statusOverride: "exception", owner: "Support lead", purpose: "Summaries", useCase: "Support", riskRating: "medium", reviewedAt: NOW }));
		expect((patch.riskRationale as string).length).toBeGreaterThan(0);
		expect(d.calls.updatePolicy[0][1]).toEqual({ enabled: true, providers: ["anthropic"], models: ["claude-3-5-*", "claude-sonnet-4"] });
		expect(d.calls.createRisk).toEqual([]);
	});

	it("rejecting records the rejection and never touches the list", async () => {
		const d = deps();
		const result = await applyDecisionEffects("cfg_a", view({ status: "rejected", assetType: "tool", name: "v0", vendor: "", assetKey: "tool:v0" }), "rev", {}, NOW, d);
		expect(result.effects).toEqual([{ kind: "inventory", outcome: "applied", code: "rejected" }]);
		expect(d.calls.saveRecord[0][2]).toEqual(expect.objectContaining({ statusOverride: "rejected", decisionExpiresAt: null }));
		expect(d.calls.updatePolicy).toEqual([]);
	});

	it("keeps going when one effect fails, and records it as failed", async () => {
		const d = deps();
		d.saveRecord = (async () => {
			throw new Error("db down");
		}) as unknown as EffectDeps["saveRecord"];
		const result = await applyDecisionEffects("cfg_a", view({ riskRating: "high" }), "rev", { raiseRisk: true }, NOW, d);
		expect(result.effects).toEqual([
			{ kind: "inventory", outcome: "failed", code: "error" },
			{ kind: "approved_models", outcome: "applied", code: "model_added" },
			{ kind: "risk", outcome: "applied", code: "risk_raised" },
		]);
		expect(result.riskId).toBe("crisk000000000000000000001");
	});

	it("does nothing for a request that is not decided, and nothing to the inventory without an asset", async () => {
		expect((await applyDecisionEffects("cfg_a", view({ status: "in_review" }), "rev", {}, NOW, deps())).effects).toEqual([]);
		const r = await applyDecisionEffects("cfg_a", view({ assetType: "mcp_server", name: "Jira", vendor: "" }), "rev", {}, NOW, deps());
		expect(r.effects).toEqual([{ kind: "inventory", outcome: "skipped", code: "no_asset" }]);
	});
});

describe("the risk view", () => {
	const asset = (patch: Partial<InventoryAsset> = {}): InventoryAsset =>
		({
			key: "tool:cursor",
			type: "tool",
			name: "Cursor",
			vendor: "anysphere",
			active: true,
			firstSeen: "2026-09-01T00:00:00.000Z",
			lastSeen: "2026-10-11T00:00:00.000Z",
			usage: { responses: 10, tokens: 100, seconds: 0, samples: 0, requests: 0, calls: 0 },
			people: ["ana@acme.test", "bo@acme.test", "cy@acme.test"],
			machines: ["ana-mbp", "bo-mbp"],
			reportedUsers: 0,
			evidence: [],
			approval: "not_approved",
			approvalReason: "outside",
			outside: [],
			status: "not_approved",
			decisionExpired: false,
			record: null,
			findings: {},
			related: [],
			...patch,
		}) as InventoryAsset;
	const report = (assets: InventoryAsset[]) => ({ lookbackDays: 90, policyEnabled: true, assets }) as unknown as InventoryReport;
	const signal = (category: string, tool: string, count: number, outcome = "blocked") => ({ category, outcome, severity: "warning", tool, model: "", count, people: 2, first: "", last: "" }) as never;

	it("counts what was observed about the asset, never who", () => {
		const v = buildRiskView({ assetKey: "tool:cursor", assetType: "tool", name: "Cursor", vendor: "", dataCategories: [] }, report([asset()]), [signal("sensitive_data", "Cursor", 3), signal("prompt_injection", "Cursor", 1), signal("sensitive_data", "Cursor", 9, "allowed"), signal("sensitive_data", "Windsurf", 7)], null);
		expect(v).toEqual(expect.objectContaining({ known: true, inUse: true, people: 3, machines: 2, sensitiveDataEvents: 3, injectionEvents: 1, status: "not_approved", suggestedRating: "medium" }));
		expect(v.reasons).toEqual(expect.arrayContaining(["outside_approved_list", "sensitive_data_events", "injection_events"]));
		expect(JSON.stringify(v)).not.toMatch(/ana|bo-mbp/);
	});

	it("suggests high for a rejected asset or credentials with sensitive-data events, low for an unseen one with nothing declared", () => {
		expect(buildRiskView({ assetKey: "tool:cursor", assetType: "tool", name: "Cursor", vendor: "", dataCategories: [] }, report([asset({ status: "rejected" })]), [], null).suggestedRating).toBe("high");
		expect(buildRiskView({ assetKey: "tool:cursor", assetType: "tool", name: "Cursor", vendor: "", dataCategories: ["api_key"] }, report([asset()]), [signal("sensitive_data", "Cursor", 1)], null).suggestedRating).toBe("high");
		const unseen = buildRiskView({ assetKey: null, assetType: "mcp_server", name: "Jira", vendor: "", dataCategories: [] }, report([]), [], null);
		expect(unseen).toEqual(expect.objectContaining({ known: false, people: 0, suggestedRating: "low", reasons: ["not_seen"] }));
		expect(buildRiskView({ assetKey: null, assetType: "mcp_server", name: "Jira", vendor: "", dataCategories: ["email"] }, null, null, null, ["inventory"]).suggestedRating).toBe("medium");
	});
});

describe("views, summary, period and CSV", () => {
	const row = (patch: Partial<IntakeRow> = {}): IntakeRow => ({
		...(view() as unknown as IntakeRow),
		decisionExpiresAt: new Date(`${day(10)}T23:59:59.999Z`),
		decidedAt: NOW,
		createdAt: new Date(NOW.getTime() - 30 * DAY),
		updatedAt: NOW,
		effects: [{ kind: "inventory", outcome: "applied", code: "approved_by_exception" }, { kind: "bogus", outcome: "x" }],
		...patch,
	});

	it("reads stored rows, keeping only well-formed effects, and counts them", () => {
		const approved = toIntakeView(row(), NOW);
		expect(approved.effects).toEqual([{ kind: "inventory", outcome: "applied", code: "approved_by_exception" }]);
		const waiting = toIntakeView(row({ status: "submitted", decisionExpiresAt: null }), NOW);
		expect(waiting.reviewOverdue).toBe(true);
		expect(readEffects("x")).toEqual([]);
		expect(summariseIntake([approved, waiting], NOW)).toEqual({ total: 2, awaitingReview: 1, moreInfo: 0, approved: 1, rejected: 0, withdrawn: 0, reviewOverdue: 1, expiringSoon: 1 });
	});

	const detail = (id: string, createdDaysAgo: number, steps: [string, IntakeStatus, number][], patch: Partial<IntakeView> = {}): IntakeDetail => ({
		...view({ id, createdAt: new Date(NOW.getTime() - createdDaysAgo * DAY).toISOString(), ...patch }),
		events: [["submit", "submitted", createdDaysAgo] as [string, IntakeStatus, number], ...steps].map(([action, to, ago], i) => ({
			id: `e${id}${i}`,
			action: action as never,
			fromStatus: null,
			toStatus: to,
			changed: [],
			actorUserId: "u",
			at: new Date(NOW.getTime() - ago * DAY).toISOString(),
		})),
	});

	it("says what was open, decided and overdue at the period's end, whatever happened since", () => {
		const period = intakeForPeriod(
			[
				detail("a", 60, [["approve", "approved", 50]]),
				detail("b", 40, [["reject", "rejected", 5]], { status: "rejected" }),
				detail("c", 20, []),
				detail("d", 200, [["withdraw", "withdrawn", 150]]),
			],
			day(-45),
			day(-10)
		);
		expect(period.requests.map((r) => [r.id, r.statusAtEnd])).toEqual([
			["b", "submitted"],
			["c", "submitted"],
		]);
		expect(period.summary).toEqual({ submitted: 2, approved: 0, rejected: 0, withdrawn: 0, openAtEnd: 2, overdueAtEnd: 1 });
		expect(INTAKE_STATUSES).toContain(period.requests[0].status);
	});

	it("defuses formulas a person typed and keeps one row per request", () => {
		const csv = intakeCsv(intakeForPeriod([detail("a", 5, [], { name: "=HYPERLINK(\"x\")", purpose: "@SUM(1)", owner: "+cmd" })], day(-30), day(0)));
		expect(csv.startsWith("﻿request_id,")).toBe(true);
		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
		expect(csv).toContain("'@SUM(1)");
		expect(csv).toContain("'+cmd");
		expect(csv.trim().split("\r\n")).toHaveLength(2);
	});
});
