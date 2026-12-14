/**
 * @jest-environment node
 *
 * SHIELD: governance wording found in the demo check, fixed for every
 * customer: readable times, people, environments and audit actions in
 * reports; vendors and tools by name; AI request timelines without internal
 * field keys; an agent sending traces judged as an agent; a vendor approved
 * with its tool; alert titles that name the asset (never typed text);
 * counts that pluralise; and the seed data the demo shows.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import getMessage from "@/constants/messages";
import { auditActionLabel, environmentName, personName, reportDay, reportTimestamp, shortId } from "@/lib/platform/governance/report-format";
import { alertSafeName, assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
import { shownChangedFields } from "@/lib/platform/governance/intake/types";
import { alertAssetName } from "@/lib/platform/governance/intake/alerts";
import { applyDecisionEffects, type EffectDeps } from "@/lib/platform/governance/intake/effects";
import { buildFacts, type FactInputs } from "@/lib/platform/governance/impact/facts";
import { factSummary } from "@/lib/platform/governance/impact/report";
import type { ImpactFact } from "@/lib/platform/governance/impact/types";
import type { IntakeView } from "@/lib/platform/governance/intake/types";

const m = getMessage();
const NOW = new Date("2026-10-12T12:00:00.000Z");

describe("report wording", () => {
	it("formats times and days in UTC, and leaves anything unparseable as it was", () => {
		expect(reportTimestamp("2026-10-12T21:40:25.570Z")).toBe("Oct 12, 2026, 21:40 UTC");
		expect(reportDay("2026-10-09")).toBe("Oct 9, 2026");
		expect(reportDay("2026-10-09T23:59:59.999Z")).toBe("Oct 9, 2026");
		expect(reportDay("")).toBe("");
		expect(reportTimestamp("not a date")).toBe("not a date");
	});

	it("names people and environments, never their ids", () => {
		expect(personName("user_1", { user_1: "Ben Kestrel" })).toBe("Ben Kestrel");
		expect(personName("user_2", {})).toBe(m.FINDING_PERSON_UNRESOLVED);
		expect(personName(null, {})).toBe("");
		expect(environmentName("Northwind Production", "production")).toBe("Northwind Production / production");
		expect(environmentName(null, "production")).toBe("production");
		expect(shortId("evp_9d4b39b7f51abeb09e7dab353532eb15")).toBe("532eb15".slice(1));
	});

	it("labels audit actions, and makes any other readable", () => {
		expect(auditActionLabel("impact_assessments.approve")).toBe("Approved an impact assessment");
		expect(auditActionLabel("alerting.rules.create")).toBe("Created an alert rule");
		expect(auditActionLabel("internal_audits.archive")).toBe("Internal audits › archive");
		expect(auditActionLabel("management_reviews.delete")).toBe(m.AUDIT_ACTION_FALLBACK("Management reviews", "deleted"));
		expect(auditActionLabel("")).toBe("");
	});
});

describe("inventory names", () => {
	it("shows vendors by name and tools as the product names itself", () => {
		expect(vendorName("openai")).toBe("OpenAI");
		expect(vendorName("vercel")).toBe("Vercel");
		expect(vendorName("aws")).toBe("AWS");
		expect(vendorName("local")).toBe(m.INVENTORY_VENDOR_LABELS.local);
		expect(vendorName("acmeai")).toBe("Acmeai");
		expect(vendorName("")).toBe("");
		expect(assetDisplayName({ type: "vendor", name: "granola" })).toBe("Granola");
		expect(assetDisplayName({ type: "tool", name: "Granola" })).toBe("Granola");
		expect(assetDisplayName({ key: "tool:grammarlydesktop" })).toBe("Grammarly Desktop");
		expect(assetDisplayName({ key: "model:gpt-4o" })).toBe("gpt-4o");
	});

	it("sends only plain names in alerts", () => {
		expect(alertSafeName("analytics-copilot")).toBe("analytics-copilot");
		expect(alertSafeName("Ana Lima's helper")).toBe("");
		expect(alertSafeName("<b>x</b>")).toBe("");
		expect(alertSafeName("x".repeat(61))).toBe("");
	});
});

describe("AI request timeline", () => {
	const labels = { infoQuestion: "Reviewer's question", infoAnswer: "Requester's answer", riskRating: "Risk rating", owner: "Owner", conditions: "Conditions", decisionExpiresAt: "Approval lapses on", rejectionReason: "Reason for rejecting" };

	it("lists what a step set by label, never internal fields or fields it only cleared", () => {
		expect(shownChangedFields("request_info", ["infoQuestion", "infoAnswer", "reviewerUserId"], labels)).toEqual(["Reviewer's question"]);
		expect(shownChangedFields("start_review", ["reviewerUserId"], labels)).toEqual([]);
		expect(shownChangedFields("approve", ["riskRating", "owner", "conditions", "decisionExpiresAt", "rejectionReason", "reviewerUserId", "decidedAt"], labels)).toEqual([
			"Risk rating",
			"Owner",
			"Conditions",
			"Approval lapses on",
		]);
		expect(shownChangedFields("reject", ["rejectionReason", "conditions", "decisionExpiresAt", "reviewerUserId", "decidedAt"], labels)).toEqual(["Reason for rejecting"]);
		// A key with no label is left out rather than shown raw.
		expect(shownChangedFields("update", ["somethingNew"], labels)).toEqual([]);
	});
});

describe("intake alerts name the inventory asset, never typed text", () => {
	it("uses the request's name only when it is that asset's plain name", () => {
		expect(alertAssetName({ assetKey: "tool:granola", assetType: "tool", name: "Granola" })).toBe("Granola");
		expect(alertAssetName({ assetKey: "tool:granola", assetType: "tool", name: "Granola for the whole sales team" })).toBe("Granola");
		expect(alertAssetName({ assetKey: "vendor:openai", assetType: "vendor", name: "our OpenAI deal" })).toBe("OpenAI");
		expect(alertAssetName({ assetKey: null, assetType: "tool", name: "Gamma" })).toBe("");
		expect(alertAssetName({ assetKey: "mcp:res1", assetType: "mcp_server", name: "Jira MCP" })).toBe("");
	});

	it("words the titles with the name and without it", () => {
		expect(m.INTAKE_ALERT_SUBMITTED_TITLE("AI tool", "Granola")).toBe("AI request for Granola waits for review (AI tool)");
		expect(m.INTAKE_ALERT_SUBMITTED_TITLE("AI tool")).toBe("AI request waits for review (AI tool)");
		expect(m.INTAKE_ALERT_EXPIRING_TITLE("AI tool", "Perplexity")).toBe("Approval of Perplexity lapses soon (AI tool)");
		expect(m.IMPACT_ALERT_OVERDUE_TITLE("Agent", "analytics-copilot")).toBe("Impact assessment of analytics-copilot overdue for review (Agent)");
	});
});

describe("approving a tool approves its vendor with it", () => {
	const view = (patch: Partial<IntakeView> = {}): IntakeView =>
		({
			id: "cintake000000000000000001",
			requesterUserId: "req",
			assetType: "tool",
			assetKey: "tool:perplexity",
			name: "Perplexity",
			vendor: "perplexity",
			purpose: "Research",
			useCase: "Research",
			dataCategories: [],
			users: "",
			justification: "x",
			requestedDays: 45,
			status: "approved",
			infoQuestion: "",
			infoAnswer: "",
			riskRating: "medium",
			owner: "Marketing lead",
			conditions: "Pilot",
			decisionExpiresAt: "2026-11-20T23:59:59.999Z",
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
		}) as IntakeView;
	const deps = (vendorRecord: Record<string, unknown> | null, providers: string[] = []) => {
		const saved: unknown[][] = [];
		const d: EffectDeps = {
			saveRecord: (async (...args: unknown[]) => {
				saved.push(args);
				return [null, { before: null, after: {}, changed: ["statusOverride"] }];
			}) as unknown as EffectDeps["saveRecord"],
			getPolicy: async () => ({ enabled: true, providers, models: [] }),
			updatePolicy: (async () => undefined) as unknown as EffectDeps["updatePolicy"],
			createRisk: (async () => ({ id: "r" })) as unknown as EffectDeps["createRisk"],
			getRecord: (async () => vendorRecord) as unknown as EffectDeps["getRecord"],
		};
		return { d, saved };
	};

	it("records the vendor as approved by exception, with the same expiry", async () => {
		const { d, saved } = deps(null);
		const result = await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, d);
		expect(result.effects).toEqual([
			{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
			{ kind: "inventory", outcome: "applied", code: "vendor_approved_by_exception" },
		]);
		const [, key, patch] = saved[1] as [string, string, Record<string, unknown>];
		expect(key).toBe("vendor:perplexity");
		expect(patch).toEqual(expect.objectContaining({ statusOverride: "exception", decisionExpiresAt: new Date("2026-11-20T23:59:59.999Z") }));
		expect(m.INTAKE_EFFECT_LABELS["inventory/vendor_approved_by_exception"]).toBeTruthy();
	});

	it("leaves a vendor with its own decision, or on the approved list, alone", async () => {
		const own = deps({ statusOverride: "rejected" });
		expect((await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, own.d)).effects).toHaveLength(1);
		expect(own.saved).toHaveLength(1);
		const listed = deps(null, ["perplexity"]);
		expect((await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, listed.d)).effects).toHaveLength(1);
		// A rejection never approves the vendor.
		const rejected = deps(null);
		await applyDecisionEffects("cfg_a", view({ status: "rejected" }), "rev", {}, NOW, rejected.d);
		expect(rejected.saved).toHaveLength(1);
	});
});

describe("impact assessment facts", () => {
	const agent = {
		key: "otel:abc",
		type: "agent",
		name: "analytics-copilot",
		vendor: "openai",
		active: true,
		firstSeen: null,
		lastSeen: null,
		usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 2100, calls: 0 },
		people: ["a", "b", "c", "d", "e"],
		machines: [],
		reportedUsers: 0,
		evidence: [],
		approval: "approved",
		approvalReason: "inside",
		outside: [],
		status: "approved",
		decisionExpired: false,
		record: null,
		findings: {},
		related: [],
		attributes: { tools: ["2"] },
	};
	const inputs = (): FactInputs => ({
		key: "otel:abc",
		periodDays: 30,
		now: NOW,
		assets: [agent] as never,
		departments: new Map(),
		guard: { outcomes: [], kinds: [] },
		injection: [],
		access: "not_applicable",
		evaluations: "not_applicable",
		risks: [],
		findings: [],
	});

	it("judges an agent sending traces by the tools it calls itself, not 'does not apply'", () => {
		const facts = buildFacts(inputs());
		const access = facts.facts.find((f) => f.id === "agent_access") as ImpactFact<"agent_access">;
		expect(access.data).toEqual(expect.objectContaining({ applicable: true, direct: true, tools: 2 }));
		expect(factSummary(access)).toBe(m.IMPACT_FACT_ACCESS_DIRECT(2));
		expect(factSummary(access)).not.toBe(m.IMPACT_FACT_NOT_APPLICABLE);
	});

	it("says nothing about machines for a system no watched computer runs", () => {
		const usage = buildFacts(inputs()).facts.find((f) => f.id === "usage")!;
		expect(factSummary(usage)).not.toMatch(/machine/);
		expect(m.IMPACT_FACT_USAGE(5, "", 3, 10, true)).toContain("on 3 machines");
	});
});

describe("counts that pluralise", () => {
	it("says one observation, one attested review, one gap day", () => {
		expect(m.REVIEW_PACK_AUDITS_LINE(1, 1, 0, 1, 1)).toBe("1 planned and 1 reported in the period: 0 major and 1 minor nonconformity, 1 observation.");
		expect(m.REVIEW_PACK_SOA_LINE(1, 1)).toBe("1 applicability change in the period; 1 attested review overdue now.");
		expect(m.REVIEW_PACK_SOA_LINE(4, 2)).toBe("4 applicability changes in the period; 2 attested reviews overdue now.");
		expect(m.REVIEW_PACK_CONTROLS_LINE(90, 1, 0)).toContain("1 gap day;");
		expect(m.EVIDENCE_REPORT_RISKS_SUMMARY(1, 1, 0, 0)).toMatch(/^1 risk,/);
		expect(m.EVIDENCE_REPORT_CONTROLS_SUMMARY(1, 1, 0, 0, 0)).toMatch(/^1 control at generation/);
		expect(m.IMPACT_REPORT_VERSIONS(1)).toBe("1 version of this system's assessment is kept.");
	});
});

describe("demo seed", () => {
	const { buildWorld, sitesFor } = require("../../../../../scripts/demo/lib/world");
	const { buildRecords } = require("../../../../../scripts/demo/lib/postgres");
	const { demoColleagues } = require("../../../../../scripts/demo/lib/colleagues");
	const world = buildWorld("northwind");
	const ids = { databaseConfigId: "demo_cfg_northwind", organisationId: "demo_org_northwind", projectId: "demo_proj_northwind", userId: "demo_user_northwind" };
	const records = buildRecords(world, ids, NOW.getTime());

	it("has v0, which was rejected, opened only by the few designers who trialled it", () => {
		const users = world.people.filter((p: { department: string }) => sitesFor(world, p).some((s: { service: string }) => s.service === "v0"));
		expect(users.length).toBeGreaterThan(0);
		expect(users.length).toBeLessThanOrEqual(5);
	});

	it("names who took each finding step", () => {
		const colleagues = new Set(demoColleagues(world).map((c: { id: string }) => c.id));
		expect(records.compliance.findingEvents.every((e: { actorUserId: string }) => colleagues.has(e.actorUserId))).toBe(true);
	});

	it("lists the analytics copilot as an agent that calls its tools itself", () => {
		const analytics = records.impact.assessments.find((a: { assetName: string }) => a.assetName === "analytics-copilot");
		expect(analytics.assetType).toBe("agent");
		const access = analytics.facts.facts.find((f: { id: string }) => f.id === "agent_access");
		expect(access.data).toEqual(expect.objectContaining({ applicable: true, direct: true }));
	});

	it("approves Perplexity's vendor with the tool, and says personal ChatGPT plans are not approved", () => {
		const vendor = records.inventory.find((r: { assetKey: string }) => r.assetKey === "vendor:perplexity");
		expect(vendor.statusOverride).toBe("exception");
		const chatgpt = records.inventory.find((r: { assetKey: string }) => r.assetKey === "tool:chatgpt");
		expect(chatgpt.notes).not.toMatch(/blocked/i);
		expect(chatgpt.notes).toMatch(/personal/i);
	});

	it("records the analyst checks' last run as raising the seeded findings and resolving none", () => {
		expect(records.analystCheckScan.summary).toEqual(expect.objectContaining({ resolved: 0 }));
		expect(records.analystCheckScan.summary.raised).toBeGreaterThan(0);
	});
});
