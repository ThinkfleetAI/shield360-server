/**
 * @jest-environment node
 *
 * SHIELD: findings — the overdue alert (once per due date, through the alert
 * channels, without the text people typed) and what ties findings into the
 * rest of Shield360: the permission and the roles that hold it (catalog and
 * migration), the alert kind, the Auditor allowlist (exact read paths only),
 * and the organisation export.
 */
type Row = Record<string, any>;
const mockStore: { findings: Row[] } = { findings: [] };
const mockDb = {
	complianceFinding: {
		findMany: jest.fn(async ({ where }: Row) =>
			mockStore.findings.filter((r) => where.status.in.includes(r.status) && r.dueDate.getTime() < where.dueDate.lt.getTime())
		),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.findings.find(
				(r) =>
					r.id === where.id &&
					where.status.in.includes(r.status) &&
					r.dueDate.getTime() === where.dueDate.getTime() &&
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
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { runFindingOverdueAlerts } from "@/lib/platform/governance/findings/overdue";
import { alertKind } from "@/lib/alerts/kinds";
import { AUDITOR_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { auditorMayRequest, auditorMayRequestAfterEnd } from "@/lib/auditor/policy";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const CLIENT = join(__dirname, "../../../../../..");
const MIGRATION_NAME = "20261013090000_compliance_findings";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");

const finding = (id: string, patch: Row = {}): Row => ({
	id,
	databaseConfigId: "cfg_a",
	severity: "high",
	status: "contained",
	framework: "iso_42001",
	controlIds: ["A.6.2.7"],
	dueDate: new Date("2026-10-09T00:00:00Z"),
	overdueAlertedFor: null,
	title: "Ana Lima approved it",
	databaseConfig: { projectId: "proj_a", project: { organisationId: "org_a" } },
	...patch,
});

describe("the overdue alert", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockStore.findings = [
			finding("cfinding0000000000000001"),
			// Due today: not overdue until the day has ended.
			finding("cfinding0000000000000002", { dueDate: new Date("2026-10-10T00:00:00Z") }),
			// The action is done: its due date no longer applies.
			finding("cfinding0000000000000003", { status: "action_done" }),
			finding("cfinding0000000000000004", { status: "closed" }),
		];
	});

	it("raises finding.overdue once per due date for a finding whose action is not done, without its text", async () => {
		const emit = jest.fn(async () => undefined);
		expect(await runFindingOverdueAlerts(NOW, { emit })).toEqual({ overdue: 1, alerts: 1, failed: 0 });
		expect(emit).toHaveBeenCalledTimes(1);
		const [alert] = (emit.mock.calls[0] as unknown as [Row]);
		expect(alert).toEqual(
			expect.objectContaining({
				organisationId: "org_a",
				projectId: "proj_a",
				databaseConfigId: "cfg_a",
				kind: "finding.overdue",
				severity: "critical",
				link: "/compliance/findings?finding=cfinding0000000000000001",
				dedupeKey: "finding:overdue:cfinding0000000000000001:2026-10-09",
			})
		);
		expect(JSON.stringify(alert)).not.toContain("Ana Lima");

		// The next run, and a run at the same time, raise nothing more.
		expect((await runFindingOverdueAlerts(NOW, { emit })).alerts).toBe(0);
		expect(emit).toHaveBeenCalledTimes(1);

		// A new due date that also passes raises it again.
		mockStore.findings[0].dueDate = new Date("2026-10-09T00:00:00Z");
		mockStore.findings[0].overdueAlertedFor = new Date("2026-09-30T00:00:00Z");
		expect((await runFindingOverdueAlerts(NOW, { emit })).alerts).toBe(1);
	});

	it("is a registered event kind with a day's dedupe window", () => {
		expect(alertKind("finding.overdue")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 }));
	});
});

describe("the permission", () => {
	const holders = (permission: string) =>
		SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "auditor" && r.permissions.includes(permission))
			.map((r) => r.key)
			.sort();

	it("is declared in dot form under Compliance, project-level, and changes things", () => {
		expect(isDeclared("compliance.findings.manage")).toBe(true);
		expect(PERMISSIONS.find((p) => p.key === "compliance.findings.manage")?.group).toBe("Compliance");
		expect(isOrganisationLevel("compliance.findings.manage")).toBe(false);
		expect(isReadAccessKey("compliance.findings.manage")).toBe(false);
	});

	it("is held by the roles that maintain the Statement of Applicability, and written into the stored system roles", () => {
		expect(holders("compliance.findings.manage")).toEqual(holders("compliance.soa.manage"));
		expect(holders("compliance.findings.manage")).toEqual(["admin", "compliance"]);
		const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", 'compliance.findings.manage')`))!;
		const keys = (/"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "").split(",").map((k) => k.trim().replace(/'/g, "")).sort();
		expect(keys).toEqual(["admin", "compliance"]);
		expect(MIGRATION).toContain(`NOT ('compliance.findings.manage' = ANY("permissions"))`);
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		// After the risk register it links to and the roles it updates.
		expect(migrations.indexOf(MIGRATION_NAME)).toBeGreaterThan(migrations.indexOf("20261012090000_evidence_package_and_auditor_access"));
		expect(migrations.indexOf(MIGRATION_NAME)).toBeGreaterThan(migrations.indexOf("20261001120000_ai_risk_register"));
	});

	it("is not the Auditor's", () => {
		expect(AUDITOR_PERMISSIONS).not.toContain("compliance.findings.manage");
	});
});

describe("the Auditor allowlist", () => {
	const ID = "clx0abc123def456ghi789jkl";

	it("lets an Auditor read the list and one finding", () => {
		expect(auditorMayRequest("/api/governance/findings", "GET")).toBe(true);
		expect(auditorMayRequest(`/api/governance/findings/${ID}`, "GET")).toBe(true);
	});

	it("refuses every change, the suggestions, and anything else under the path", () => {
		expect(auditorMayRequest("/api/governance/findings", "POST")).toBe(false);
		expect(auditorMayRequest(`/api/governance/findings/${ID}`, "PATCH")).toBe(false);
		expect(auditorMayRequest(`/api/governance/findings/${ID}`, "DELETE")).toBe(false);
		expect(auditorMayRequest("/api/governance/findings/suggestions", "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/findings/${ID}/events`, "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/findings/${ID}/../../risks`, "GET")).toBe(false);
		expect(auditorMayRequest("/api/governance/findingsx", "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/findings/${ID.toUpperCase()}`, "GET")).toBe(false);
		expect(auditorMayRequestAfterEnd("/api/governance/findings", "GET")).toBe(false);
	});
});

describe("the data inventory", () => {
	it("exports findings and their steps per environment, cascades with it, and says findings may name a person", () => {
		expect(POSTGRES_MODELS.ComplianceFinding.export).toEqual(expect.objectContaining({ include: true, set: "compliance_findings", scope: "config" }));
		expect(POSTGRES_MODELS.ComplianceFinding.person).toEqual(expect.objectContaining({ holds: true, erasure: "field-cleared" }));
		expect(POSTGRES_MODELS.ComplianceFindingEvent.export).toEqual(expect.objectContaining({ include: true, set: "compliance_finding_events", scope: "config" }));
		expect(POSTGRES_MODELS.ComplianceFindingEvent.deletion).toEqual({ kind: "cascade", via: ["finding", "databaseConfig"] });
		expect(POSTGRES_MODELS.ComplianceFindingEvent.person.holds).toBe(false);
	});
});
