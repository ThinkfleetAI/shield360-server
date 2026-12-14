/**
 * @jest-environment node
 *
 * SHIELD: AI system impact assessments — the overdue reassessment alert (once
 * per review date, without names or text), what ties assessments into the
 * rest of Shield360 (the permission and the roles that hold it, catalog and
 * migration; the alert kind; the Auditor allowlist, exact read paths only;
 * the data inventory), and the evidence package: impact-assessments.json and
 * .csv listed and hashed, the versions live in the period, a section of the
 * report, and the CSV keeping people's text out.
 */
type Row = Record<string, any>;
const mockStore: { assessments: Row[] } = { assessments: [] };
const mockDb = {
	impactAssessment: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.assessments.filter((r) => r.status === where.status && r.nextReviewDate.getTime() < where.nextReviewDate.lt.getTime())),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.assessments.find(
				(r) =>
					r.id === where.id &&
					r.status === where.status &&
					r.nextReviewDate.getTime() === where.nextReviewDate.getTime() &&
					(r.overdueAlertedFor?.getTime() ?? null) === (where.overdueAlertedFor?.getTime() ?? null)
			);
			if (!row) return { count: 0 };
			Object.assign(row, data);
			return { count: 1 };
		}),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { runImpactAssessmentOverdueAlerts } from "@/lib/platform/governance/impact/overdue";
import { assessmentsCsv, assessmentsForPeriod } from "@/lib/platform/governance/impact/report";
import type { AssessmentWithEvents } from "@/lib/platform/governance/impact/records";
import { EMPTY_SECTIONS } from "@/lib/platform/governance/impact/types";
import { alertKind } from "@/lib/alerts/kinds";
import { AUDITOR_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { auditorMayRequest, auditorMayRequestAfterEnd } from "@/lib/auditor/policy";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";
import { assemblePackage, type AssembledPackage, type EvidenceContext } from "@/lib/platform/governance/evidence-package/build";
import { zipBuffer } from "@/lib/platform/governance/evidence-package/zip";
import { fakeEvidence, unzip } from "../../../../../../test-support/evidence-package";

const NOW = new Date("2026-10-12T12:00:00.000Z");
const CLIENT = join(__dirname, "../../../../../..");
const MIGRATION_NAME = "20261015090000_impact_assessments";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");

const approved = (id: string, patch: Row = {}): Row => ({
	id,
	databaseConfigId: "cfg_a",
	assetType: "application",
	assetName: "Ana Lima's helper",
	purpose: "Ana Lima approves it",
	version: 3,
	status: "approved",
	nextReviewDate: new Date("2026-10-11T00:00:00Z"),
	overdueAlertedFor: null,
	databaseConfig: { projectId: "proj_a", project: { organisationId: "org_a" } },
	...patch,
});

describe("the overdue reassessment alert", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockStore.assessments = [
			approved("cimpact000000000000000001"),
			// Due today: not overdue until the day has ended.
			approved("cimpact000000000000000002", { nextReviewDate: new Date("2026-10-12T00:00:00Z") }),
			// Superseded: a later version replaced it.
			approved("cimpact000000000000000003", { status: "superseded" }),
		];
	});

	it("raises impact_assessment.overdue once per review date, without the asset's name or any text", async () => {
		const emit = jest.fn(async () => undefined);
		expect(await runImpactAssessmentOverdueAlerts(NOW, { emit })).toEqual({ overdue: 1, alerts: 1, failed: 0 });
		const [alert] = emit.mock.calls[0] as unknown as [Row];
		expect(alert).toEqual(
			expect.objectContaining({
				organisationId: "org_a",
				projectId: "proj_a",
				databaseConfigId: "cfg_a",
				kind: "impact_assessment.overdue",
				severity: "warning",
				// SHIELD: a name that is not plain (here, one naming a person) is left out; the date reads as a date.
				title: "Impact assessment overdue for review (AI application)",
				body: expect.stringContaining("Oct 11, 2026"),
				link: "/compliance/impact-assessments?assessment=cimpact000000000000000001",
				dedupeKey: "impact:overdue:cimpact000000000000000001:2026-10-11",
				attributes: { assetType: "application", version: 3, nextReviewDate: "2026-10-11" },
			})
		);
		expect(JSON.stringify(alert)).not.toContain("Ana");

		expect((await runImpactAssessmentOverdueAlerts(NOW, { emit })).alerts).toBe(0);
		// SHIELD: a plain system name (as the inventory found it) is in the title.
		mockStore.assessments[0].assetName = "analytics-copilot";
		// A new approval with a new review date that also passes raises it again.
		mockStore.assessments[0].nextReviewDate = new Date("2026-10-10T00:00:00Z");
		expect((await runImpactAssessmentOverdueAlerts(NOW, { emit })).alerts).toBe(1);
		expect((emit.mock.calls[1] as unknown as [Row])[0].title).toBe("Impact assessment of analytics-copilot overdue for review (AI application)");
	});

	it("is a registered event kind with a day's dedupe window", () => {
		expect(alertKind("impact_assessment.overdue")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 }));
	});
});

describe("the permission", () => {
	const holders = (permission: string) =>
		SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "auditor" && r.permissions.includes(permission))
			.map((r) => r.key)
			.sort();

	it("is declared in dot form under Compliance, project-level, and changes things", () => {
		expect(isDeclared("compliance.impact.manage")).toBe(true);
		expect(PERMISSIONS.find((p) => p.key === "compliance.impact.manage")?.group).toBe("Compliance");
		expect(isOrganisationLevel("compliance.impact.manage")).toBe(false);
		expect(isReadAccessKey("compliance.impact.manage")).toBe(false);
		expect(AUDITOR_PERMISSIONS).not.toContain("compliance.impact.manage");
	});

	it("is held by administrators and compliance officers, and written into the stored system roles", () => {
		expect(holders("compliance.impact.manage")).toEqual(["admin", "compliance"]);
		const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", 'compliance.impact.manage')`))!;
		const keys = (/"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "").split(",").map((k) => k.trim().replace(/'/g, "")).sort();
		expect(keys).toEqual(["admin", "compliance"]);
		expect(MIGRATION).toContain(`NOT ('compliance.impact.manage' = ANY("permissions"))`);
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		expect(migrations[migrations.length - 1] === MIGRATION_NAME || migrations.indexOf(MIGRATION_NAME) > migrations.indexOf("20261014090000_internal_audit_and_management_review")).toBe(true);
	});
});

describe("the Auditor allowlist", () => {
	const ID = "clx0abc123def456ghi789jkl";

	it("lets an Auditor read the list, one assessment and its export", () => {
		expect(auditorMayRequest("/api/governance/impact-assessments", "GET")).toBe(true);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}`, "GET")).toBe(true);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}/export`, "GET")).toBe(true);
	});

	it("refuses every change and anything else under the path", () => {
		expect(auditorMayRequest("/api/governance/impact-assessments", "POST")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}`, "PATCH")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}`, "DELETE")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}/events`, "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}/export`, "POST")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID}/../../risks`, "GET")).toBe(false);
		expect(auditorMayRequest("/api/governance/impact-assessmentsx", "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/impact-assessments/${ID.toUpperCase()}`, "GET")).toBe(false);
		expect(auditorMayRequestAfterEnd("/api/governance/impact-assessments", "GET")).toBe(false);
	});
});

describe("the data inventory", () => {
	it("exports assessments and their steps per environment, cascades with it, and says the judgements may name a person", () => {
		expect(POSTGRES_MODELS.ImpactAssessment.export).toEqual(expect.objectContaining({ include: true, set: "impact_assessments", scope: "config" }));
		expect(POSTGRES_MODELS.ImpactAssessment.deletion).toEqual({ kind: "cascade", via: ["databaseConfig"] });
		expect(POSTGRES_MODELS.ImpactAssessment.person).toEqual(expect.objectContaining({ holds: true, erasure: "field-cleared" }));
		expect(POSTGRES_MODELS.ImpactAssessmentEvent.export).toEqual(expect.objectContaining({ include: true, set: "impact_assessment_events", scope: "config" }));
		expect(POSTGRES_MODELS.ImpactAssessmentEvent.deletion).toEqual({ kind: "cascade", via: ["assessment", "databaseConfig"] });
		expect(POSTGRES_MODELS.ImpactAssessmentEvent.person.holds).toBe(false);
	});
});

// ---------------------------------------------------------------- evidence packages

const view = (id: string, patch: Partial<AssessmentWithEvents> = {}): AssessmentWithEvents => ({
	...EMPTY_SECTIONS(),
	id,
	assetKey: "otel:support",
	assetName: "support-assistant",
	assetType: "application",
	version: 1,
	status: "approved",
	periodDays: 30,
	facts: null,
	factsAt: "2026-07-01T00:00:00.000Z",
	factsFrozenAt: "2026-07-10T00:00:00.000Z",
	purpose: "=HYPERLINK(\"http://x\") drafts replies",
	context: "Ana Lima reviews them",
	affectedGroups: ["customers"],
	harms: [{ category: "privacy", likelihood: 3, severity: 4, residual: "medium", notes: "Ask Ana" }],
	mitigations: [{ kind: "guard", ref: "sensitive_data" }],
	residualRisk: "medium",
	oversight: "human_in_the_loop",
	societalImpact: "limited",
	decision: "proceed",
	createdByUserId: "user_a",
	submittedByUserId: "user_a",
	submittedAt: "2026-07-08T00:00:00.000Z",
	approvedByUserId: "user_b",
	approvedAt: "2026-07-10T00:00:00.000Z",
	nextReviewDate: "2027-07-10",
	supersededAt: null,
	supersededById: null,
	riskIds: [],
	createdAt: "2026-07-01T00:00:00.000Z",
	updatedAt: "2026-07-10T00:00:00.000Z",
	overdue: false,
	events: [{ id: "e1", action: "approve", fromStatus: "in_review", toStatus: "approved", changed: ["approvedAt"], actorUserId: "user_b", at: "2026-07-10T00:00:00.000Z" }],
	...patch,
});

describe("assessments over a period", () => {
	it("keeps every version live during the period: started by its end and not superseded before it began", () => {
		const rows = [
			view("cimpactlive00000000000001"),
			view("cimpactold000000000000001", { status: "superseded", supersededAt: "2026-06-01T00:00:00.000Z" }),
			view("cimpactlate00000000000001", { createdAt: "2026-10-01T00:00:00.000Z" }),
			view("cimpactsup000000000000001", { version: 2, status: "superseded", supersededAt: "2026-08-01T00:00:00.000Z" }),
		];
		expect(assessmentsForPeriod(rows, "2026-07-01", "2026-09-29", null).assessments.map((a) => a.id)).toEqual(["cimpactlive00000000000001", "cimpactsup000000000000001"]);
	});

	it("writes the CSV with choices, not people's text, and defuses a leading = + - @", () => {
		const csv = assessmentsCsv(assessmentsForPeriod([view("cimpactlive00000000000001", { assetName: "=cmd" })], "2026-07-01", "2026-09-29", null));
		const [header, row] = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(header.split(",")).toEqual(expect.arrayContaining(["assessment_id", "asset_key", "status", "harms", "residual_risk", "decision", "approved_by_user_id", "next_review_date", "steps"]));
		expect(row).toContain("'=cmd");
		expect(row).toContain("privacy L3 S4 medium");
		expect(csv).not.toContain("Ana");
		expect(csv).not.toContain("drafts replies");
	});
});

describe("the evidence package", () => {
	const ctx: EvidenceContext = { tenantId: "cfg_a", organisationId: "org_a", userId: "user_a", environment: { projectId: "proj_a", name: "production", projectName: "Payments" } };
	const query = { framework: "iso_42001" as const, from: "2026-07-01", to: "2026-09-29" };
	const summary = { inScope: 3, assessed: 1, overdue: 1, missing: 1, inReview: 0, drafts: 0 };
	const evidence = { ...fakeEvidence(), impactAssessments: assessmentsForPeriod([view("cimpactlive00000000000001"), view("cimpactdue000000000000001", { assetName: "analytics-copilot", overdue: true })], query.from, query.to, summary) };
	let pkg: AssembledPackage;
	let files: Map<string, Buffer>;
	beforeAll(async () => {
		pkg = await assemblePackage(ctx, query, evidence as never, null, NOW, "evp_test_impact");
		files = unzip(zipBuffer(pkg.entries, NOW));
	});
	const text = (path: string) => Buffer.from(files.get(path)!).toString("utf8");

	it("lists and hashes impact-assessments.json and .csv, and notes them in the README", () => {
		const listed = pkg.manifest.files.map((f) => f.path);
		expect(listed).toEqual(expect.arrayContaining(["impact-assessments.json", "impact-assessments.csv"]));
		expect(text("README.txt")).toContain("impact-assessments.csv");
		const json = JSON.parse(text("impact-assessments.json"));
		expect(json.period).toEqual({ from: "2026-07-01", to: "2026-09-29" });
		expect(json.coverage).toEqual(summary);
		expect(json.assessments.map((a: Row) => a.id)).toEqual(["cimpactlive00000000000001", "cimpactdue000000000000001"]);
	});

	it("has an impact assessments section in report.html with today's coverage and each version", () => {
		const html = text("report.html");
		expect(html).toContain("AI impact assessments");
		expect(html).toContain("3 AI systems in scope today: 1 with a current approved assessment, 1 overdue for review, 1 never approved, 0 in review.");
		expect(html).toContain("analytics-copilot");
		expect(html).toContain("Approved (Overdue)");
	});
});
