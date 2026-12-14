/**
 * @jest-environment node
 *
 * SHIELD: email safety — suspicious and malicious emails become alerts and
 * cases through the existing paths, grouped by campaign and ranked by
 * severity. Titles, bodies and attributes never carry a subject, a sender or
 * a recipient; a failure never stops the check.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["securityCase", "securityCaseEvidence", "securityCaseEvent", "emailThreat"]) mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/security/playbooks/hook", () => ({ playbooksOnCase: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/compliance/violations-feed", () => ({ readFeedRowsByIds: jest.fn(async () => []) }));
jest.mock("@/lib/platform/governance/findings/records", () => ({ createFinding: jest.fn() }));
jest.mock("@/lib/platform/analyst/case-investigation/queue", () => ({ queueCaseInvestigation: jest.fn(async () => undefined) }));

import type { AlertEventInput } from "@/lib/alerts/emit";
import { alertKinds } from "@/lib/alerts/kinds";
import { openCaseForEmailCampaign } from "@/lib/platform/cases/records";
import { CAMPAIGN_CASE_AT, CAMPAIGN_CRITICAL_AT, EMAIL_THREAT_ALERT, opensCase, raiseEmailThreat, severityOf, type RaiseDeps, type RaisedThreat } from "@/lib/security/email-safety/raise";

const NOW = new Date("2026-11-20T12:00:00Z");
const SCOPE = { organisationId: "org_a", databaseConfigId: "db_a" };
const threat = (over: Partial<RaisedThreat> = {}): RaisedThreat => ({ id: "t1", source: "addin_check", verdict: "suspicious", score: 40, headline: "A link points to login-micros0ft.example, a lookalike of microsoft.com.", campaignKey: "camp1", maliciousLink: false, ...over });

function deps(size = 1, over: Partial<RaiseDeps> = {}) {
	const alerts: AlertEventInput[] = [];
	const cases: { campaignKey: string; severity: string; title: string; threatId: string }[] = [];
	const links: [string, string][] = [];
	const d: RaiseDeps = {
		campaignSize: async () => size,
		projectOf: async () => "proj_a",
		emit: async (a) => void alerts.push(a),
		openCase: async (_db, input) => {
			cases.push(input);
			return "case_1";
		},
		linkCase: async (_db, id, caseId) => void links.push([id, caseId]),
		...over,
	};
	return { d, alerts, cases, links };
}

beforeEach(resetDb);

describe("severity and cases (pure)", () => {
	it("ranks likely social engineering, a malicious link or a large campaign as critical", () => {
		expect(severityOf({ verdict: "suspicious", maliciousLink: false }, 1)).toBe("warning");
		expect(severityOf({ verdict: "likely_social_engineering", maliciousLink: false }, 1)).toBe("critical");
		expect(severityOf({ verdict: "suspicious", maliciousLink: true }, 1)).toBe("critical");
		expect(severityOf({ verdict: "suspicious", maliciousLink: false }, CAMPAIGN_CRITICAL_AT)).toBe("critical");
	});
	it("opens a case for a critical email, a report, or a campaign that keeps coming", () => {
		expect(opensCase({ source: "addin_check" }, "warning", 1)).toBe(false);
		expect(opensCase({ source: "addin_check" }, "critical", 1)).toBe(true);
		expect(opensCase({ source: "addin_report" }, "warning", 1)).toBe(true);
		expect(opensCase({ source: "link_check" }, "warning", CAMPAIGN_CASE_AT)).toBe(true);
	});
});

describe("raiseEmailThreat", () => {
	it("a suspicious email: one warning alert for its campaign, no case, nothing about who", async () => {
		const { d, alerts, cases } = deps(1);
		expect(await raiseEmailThreat(SCOPE, threat(), NOW, d)).toEqual({ severity: "warning", caseId: null, campaignEmails: 1 });
		expect(cases).toHaveLength(0);
		expect(alerts).toHaveLength(1);
		expect(alerts[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", kind: EMAIL_THREAT_ALERT, severity: "warning", link: "/security/email-threats?id=t1", dedupeKey: "email-campaign:db_a:camp1:warning", attributes: { verdict: "suspicious", emails: 1 } });
		expect(alerts[0].body).toContain("lookalike of microsoft.com");
	});

	it("groups a campaign: the same key while it grows, a new critical alert when it gets worse, and its case", async () => {
		const small = deps(2);
		await raiseEmailThreat(SCOPE, threat({ id: "t2" }), NOW, small.d);
		const growing = deps(CAMPAIGN_CASE_AT);
		await raiseEmailThreat(SCOPE, threat({ id: "t3" }), NOW, growing.d);
		expect(growing.alerts[0].dedupeKey).toBe(small.alerts[0].dedupeKey);
		expect(growing.alerts[0].title).toContain(`${CAMPAIGN_CASE_AT} emails`);
		expect(growing.cases[0]).toMatchObject({ campaignKey: "camp1", severity: "medium", threatId: "t3" });
		expect(growing.links).toEqual([["t3", "case_1"]]);
		expect(growing.alerts[0].link).toBe("/cases?case=case_1");
		const worse = deps(CAMPAIGN_CRITICAL_AT);
		await raiseEmailThreat(SCOPE, threat({ id: "t4" }), NOW, worse.d);
		expect(worse.alerts[0]).toMatchObject({ severity: "critical", dedupeKey: "email-campaign:db_a:camp1:critical" });
		expect(worse.cases[0].severity).toBe("critical");
	});

	it("a malicious link or likely social engineering is critical and opens a case at once; a report always does", async () => {
		const bad = deps(1);
		await raiseEmailThreat(SCOPE, threat({ maliciousLink: true }), NOW, bad.d);
		expect(bad.alerts[0].severity).toBe("critical");
		expect(bad.cases).toHaveLength(1);
		const reported = deps(1);
		await raiseEmailThreat(SCOPE, threat({ source: "addin_report" }), NOW, reported.d);
		expect(reported.cases).toHaveLength(1);
		expect(reported.alerts[0].title).toMatch(/^Reported email/);
	});

	it("an email without a campaign is its own group", async () => {
		const { d, alerts } = deps(99);
		await raiseEmailThreat(SCOPE, threat({ campaignKey: null }), NOW, d);
		expect(alerts[0]).toMatchObject({ severity: "warning", dedupeKey: "email-campaign:db_a:threat:t1:warning", attributes: { emails: 1 } });
	});

	it("a safe email that was not reported raises nothing", async () => {
		const { d, alerts } = deps(1);
		expect(await raiseEmailThreat(SCOPE, threat({ verdict: "safe" }), NOW, d)).toBeNull();
		expect(alerts).toHaveLength(0);
	});

	it("never throws: a failing case still raises the alert, a failing count counts one", async () => {
		const { d, alerts } = deps(1, { openCase: async () => Promise.reject(new Error("db down")), campaignSize: async () => Promise.reject(new Error("db down")) });
		expect(await raiseEmailThreat(SCOPE, threat({ maliciousLink: true }), NOW, d)).toEqual({ severity: "critical", caseId: null, campaignEmails: 1 });
		expect(alerts).toHaveLength(1);
	});

	it("registers its alert kind with a day's dedupe window", () => {
		expect(alertKinds().find((k) => k.kind === EMAIL_THREAT_ALERT)).toMatchObject({ source: "event", dedupeWindowMinutes: 24 * 60 });
	});
});

describe("openCaseForEmailCampaign", () => {
	const input = (over: Record<string, unknown> = {}) => ({ campaignKey: "camp1", title: "Suspicious email campaign (3 emails)", severity: "medium" as const, threatId: "t1", facts: { category: "suspicious", count: 3 }, occurredAt: NOW, ...over });

	it("opens one case per campaign, adds each email as evidence, and raises its severity when the campaign gets worse", async () => {
		const id = await openCaseForEmailCampaign("db_a", input(), NOW);
		expect(mockDb.securityCase.rows).toHaveLength(1);
		expect(mockDb.securityCase.rows[0]).toMatchObject({ databaseConfigId: "db_a", autoKey: "email-campaign:camp1", severity: "medium", source: "detection", subjectHash: null });
		expect(await openCaseForEmailCampaign("db_a", input({ threatId: "t2" }), NOW)).toBe(id);
		expect(await openCaseForEmailCampaign("db_a", input({ threatId: "t3", severity: "critical", title: "Phishing campaign (10 emails)" }), NOW)).toBe(id);
		expect(mockDb.securityCase.rows).toHaveLength(1);
		expect(mockDb.securityCase.rows[0]).toMatchObject({ severity: "critical", title: "Phishing campaign (10 emails)" });
		expect(mockDb.securityCaseEvidence.rows.map((e: any) => e.ref)).toEqual(["email-threat:t1", "email-threat:t2", "email-threat:t3"]);
		// Never lowered.
		await openCaseForEmailCampaign("db_a", input({ threatId: "t4", severity: "medium" }), NOW);
		expect(mockDb.securityCase.rows[0].severity).toBe("critical");
	});

	it("keeps campaigns of different environments apart", async () => {
		const a = await openCaseForEmailCampaign("db_a", input(), NOW);
		const b = await openCaseForEmailCampaign("db_b", input(), NOW);
		expect(a).not.toBe(b);
	});
});
