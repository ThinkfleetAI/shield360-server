/**
 * @jest-environment node
 *
 * SHIELD: internal audits and management reviews — the overdue reminders
 * (once per date, through the alert channels, without the text people typed)
 * and what ties them into the rest of Shield360: the permission and the roles
 * that hold it (catalog and migration), the alert kinds, the Auditor
 * allowlist (exact read paths only), the data inventory, and the person
 * export and erasure.
 */
type Row = Record<string, any>;
const mockStore: { audits: Row[]; reviews: Row[]; settings: Row[]; configs: Row[] } = { audits: [], reviews: [], settings: [], configs: [] };
const sameDay = (a: Date | null | undefined, b: Date | null | undefined) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const mockDb = {
	internalAudit: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.audits.filter((r) => r.status === where.status && r.plannedDate.getTime() < where.plannedDate.lt.getTime())),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.audits.find((r) => r.id === where.id && r.status === where.status && sameDay(r.plannedDate, where.plannedDate) && sameDay(r.overdueAlertedFor, where.overdueAlertedFor));
			if (!row) return { count: 0 };
			Object.assign(row, data);
			return { count: 1 };
		}),
		update: jest.fn(async () => ({})),
	},
	managementReview: {
		groupBy: jest.fn(async () => {
			const out = new Map<string, Date>();
			for (const r of mockStore.reviews.filter((r) => r.status === "held" || r.status === "signed_off")) {
				const seen = out.get(r.databaseConfigId);
				if (!seen || seen < r.meetingDate) out.set(r.databaseConfigId, r.meetingDate);
			}
			return Array.from(out.entries()).map(([databaseConfigId, meetingDate]) => ({ databaseConfigId, _max: { meetingDate } }));
		}),
		findMany: jest.fn(async () => mockStore.reviews),
		update: jest.fn(async () => ({})),
	},
	managementSystemSettings: {
		findMany: jest.fn(async () => mockStore.settings),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.settings.find((s) => s.databaseConfigId === where.databaseConfigId && sameDay(s.reviewOverdueAlertedFor, where.reviewOverdueAlertedFor));
			if (!row) return { count: 0 };
			Object.assign(row, data);
			return { count: 1 };
		}),
		create: jest.fn(async ({ data }: Row) => {
			if (mockStore.settings.some((s) => s.databaseConfigId === data.databaseConfigId)) throw new Error("Unique constraint");
			const row = { reviewIntervalMonths: 12, createdAt: new Date(), ...data };
			mockStore.settings.push(row);
			return row;
		}),
	},
	databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => mockStore.configs.find((c) => c.id === where.id) ?? null) },
	internalAuditConclusion: { findMany: jest.fn(async () => []), update: jest.fn(async () => ({})) },
	managementReviewAction: { findMany: jest.fn(async () => []), update: jest.fn(async () => ({})) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { runManagementSystemReminders } from "@/lib/platform/governance/management-system/reminders";
import { eraseManagementSystemNamingPerson, managementReviewsNamingPerson } from "@/lib/platform/governance/management-system/people";
import { alertKind } from "@/lib/alerts/kinds";
import { AUDITOR_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { auditorMayRequest, auditorMayRequestAfterEnd } from "@/lib/auditor/policy";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const CLIENT = join(__dirname, "../../../../../..");
const MIGRATION_NAME = "20261014090000_internal_audit_and_management_review";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");
const PLACE = { databaseConfig: { projectId: "proj_a", project: { organisationId: "org_a" } } };

describe("the overdue reminders", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockStore.audits = [
			{ id: "caudit000000000000000001", databaseConfigId: "cfg_a", framework: "iso_42001", controlIds: ["A.2.2"], plannedDate: new Date("2026-10-09T00:00:00Z"), status: "planned", overdueAlertedFor: null, title: "Ana Lima's audit", ...PLACE },
			// Planned for today: not overdue until the day has ended.
			{ id: "caudit000000000000000002", databaseConfigId: "cfg_a", framework: "iso_42001", controlIds: [], plannedDate: new Date("2026-10-10T00:00:00Z"), status: "planned", overdueAlertedFor: null, ...PLACE },
			// Started: not overdue.
			{ id: "caudit000000000000000003", databaseConfigId: "cfg_a", framework: "iso_42001", controlIds: [], plannedDate: new Date("2026-09-01T00:00:00Z"), status: "in_progress", overdueAlertedFor: null, ...PLACE },
		];
		mockStore.reviews = [
			{ databaseConfigId: "cfg_a", status: "signed_off", meetingDate: new Date("2025-10-01T00:00:00Z") },
			{ databaseConfigId: "cfg_b", status: "held", meetingDate: new Date("2026-06-01T00:00:00Z") },
			{ databaseConfigId: "cfg_c", status: "draft", meetingDate: new Date("2024-01-01T00:00:00Z") },
		];
		mockStore.settings = [{ databaseConfigId: "cfg_d", reviewIntervalMonths: 1, reviewOverdueAlertedFor: null, createdAt: new Date("2026-08-01T00:00:00Z") }];
		mockStore.configs = ["cfg_a", "cfg_b", "cfg_d"].map((id) => ({ id, projectId: "proj_a", project: { organisationId: "org_a" } }));
	});

	it("raises internal_audit.overdue once per planned date, and management_review.overdue once per due date, without typed text", async () => {
		const emit = jest.fn(async () => undefined);
		const first = await runManagementSystemReminders(NOW, { emit });
		expect(first.audits).toEqual({ overdue: 1, alerts: 1, failed: 0 });
		// cfg_a: last review 2025-10-01 + 12 months; cfg_d: settings saved 2026-08-01 + 1 month. cfg_b is not due; a draft is no review.
		expect(first.reviews).toEqual({ overdue: 2, alerts: 2, failed: 0 });
		const calls = (emit.mock.calls as unknown as [Row][]).map(([a]) => a);
		expect(calls[0]).toEqual(
			expect.objectContaining({
				organisationId: "org_a",
				projectId: "proj_a",
				databaseConfigId: "cfg_a",
				kind: "internal_audit.overdue",
				link: "/compliance/internal-audits?audit=caudit000000000000000001",
				dedupeKey: "internal_audit:overdue:caudit000000000000000001:2026-10-09",
			})
		);
		expect(calls.slice(1).map((c) => [c.kind, c.databaseConfigId, c.dedupeKey])).toEqual([
			["management_review.overdue", "cfg_a", "management_review:overdue:cfg_a:2026-10-01"],
			["management_review.overdue", "cfg_d", "management_review:overdue:cfg_d:2026-09-01"],
		]);
		expect(JSON.stringify(calls)).not.toContain("Ana Lima");
		// The settings row is made to remember the alert for cfg_a.
		expect(mockStore.settings.find((s) => s.databaseConfigId === "cfg_a")?.reviewOverdueAlertedFor).toEqual(new Date("2026-10-01T00:00:00Z"));

		const again = await runManagementSystemReminders(NOW, { emit });
		expect(again.audits.alerts + again.reviews.alerts).toBe(0);
		expect(emit).toHaveBeenCalledTimes(3);

		// A new planned date that also passes raises it again.
		mockStore.audits[0].plannedDate = new Date("2026-10-08T00:00:00Z");
		expect((await runManagementSystemReminders(NOW, { emit })).audits.alerts).toBe(1);
	});

	it("are registered event kinds with a day's dedupe window", () => {
		for (const kind of ["internal_audit.overdue", "management_review.overdue"]) {
			expect(alertKind(kind)).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 }));
		}
	});
});

describe("the permission", () => {
	const holders = (permission: string) =>
		SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "auditor" && r.permissions.includes(permission))
			.map((r) => r.key)
			.sort();

	it("is declared in dot form under Compliance, project-level, and changes things", () => {
		expect(isDeclared("compliance.reviews.manage")).toBe(true);
		expect(PERMISSIONS.find((p) => p.key === "compliance.reviews.manage")?.group).toBe("Compliance");
		expect(isOrganisationLevel("compliance.reviews.manage")).toBe(false);
		expect(isReadAccessKey("compliance.reviews.manage")).toBe(false);
		expect(AUDITOR_PERMISSIONS).not.toContain("compliance.reviews.manage");
	});

	it("is held by the roles that manage findings, and written into the stored system roles", () => {
		expect(holders("compliance.reviews.manage")).toEqual(holders("compliance.findings.manage"));
		expect(holders("compliance.reviews.manage")).toEqual(["admin", "compliance"]);
		const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", 'compliance.reviews.manage')`))!;
		const keys = (/"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "").split(",").map((k) => k.trim().replace(/'/g, "")).sort();
		expect(keys).toEqual(["admin", "compliance"]);
		expect(MIGRATION).toContain(`NOT ('compliance.reviews.manage' = ANY("permissions"))`);
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		// After the findings it links to.
		expect(migrations.indexOf(MIGRATION_NAME)).toBeGreaterThan(migrations.indexOf("20261013090000_compliance_findings"));
	});
});

describe("the Auditor allowlist", () => {
	const ID = "clx0abc123def456ghi789jkl";

	it("lets an Auditor read the lists and one audit or review", () => {
		for (const base of ["/api/governance/internal-audits", "/api/governance/management-reviews"]) {
			expect(auditorMayRequest(base, "GET")).toBe(true);
			expect(auditorMayRequest(`${base}/${ID}`, "GET")).toBe(true);
		}
	});

	it("refuses every change, the settings, and anything else under the paths", () => {
		for (const base of ["/api/governance/internal-audits", "/api/governance/management-reviews"]) {
			expect(auditorMayRequest(base, "POST")).toBe(false);
			expect(auditorMayRequest(`${base}/${ID}`, "PATCH")).toBe(false);
			expect(auditorMayRequest(`${base}/${ID}`, "DELETE")).toBe(false);
			expect(auditorMayRequest(`${base}/${ID}/actions`, "GET")).toBe(false);
			expect(auditorMayRequest(`${base}/${ID}/../../risks`, "GET")).toBe(false);
			expect(auditorMayRequest(`${base}x`, "GET")).toBe(false);
			expect(auditorMayRequest(`${base}/${ID.toUpperCase()}`, "GET")).toBe(false);
			expect(auditorMayRequestAfterEnd(base, "GET")).toBe(false);
		}
		expect(auditorMayRequest("/api/governance/management-system/settings", "GET")).toBe(false);
		expect(auditorMayRequest("/api/governance/management-system/settings", "PUT")).toBe(false);
	});
});

describe("the data inventory", () => {
	it("exports every new table per environment, cascades with it, and says which may name a person", () => {
		for (const model of ["ManagementSystemSettings", "InternalAudit", "InternalAuditConclusion", "ManagementReview", "ManagementReviewAction"] as const) {
			expect(POSTGRES_MODELS[model].export).toEqual(expect.objectContaining({ include: true, scope: "config" }));
			expect(POSTGRES_MODELS[model].deletion.kind).toBe("cascade");
		}
		expect(POSTGRES_MODELS.ManagementSystemSettings.person.holds).toBe(false);
		for (const model of ["InternalAudit", "InternalAuditConclusion", "ManagementReview", "ManagementReviewAction"] as const) {
			expect(POSTGRES_MODELS[model].person).toEqual(expect.objectContaining({ holds: true, erasure: "field-cleared" }));
		}
	});

	it("exports and erases a person named in free text, keeping the records", async () => {
		const identity = { names: ["Ana Lima"], emails: ["ana@acme.test"] };
		mockDb.managementReview.findMany.mockResolvedValue([
			{ id: "r1", databaseConfigId: "cfg_a", title: "Annual review", issuesChanges: "Ana Lima left", interestedParties: "", improvementOpportunities: "", externalAttendees: ["Board chair", "ana@acme.test"] },
			{ id: "r2", databaseConfigId: "cfg_a", title: "Q2 review", issuesChanges: "", interestedParties: "", improvementOpportunities: "", externalAttendees: ["Analima Corp"] },
		]);
		expect((await managementReviewsNamingPerson(["cfg_a"], identity)).map((r) => r.id)).toEqual(["r1"]);
		const result = await eraseManagementSystemNamingPerson(["cfg_a"], identity);
		expect(result.managementReviews).toBe(1);
		expect(mockDb.managementReview.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { issuesChanges: "", externalAttendees: ["Board chair"] } });
	});
});
