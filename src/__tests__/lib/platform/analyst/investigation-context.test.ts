/**
 * @jest-environment node
 *
 * SHIELD: AI analyst — the correlated context an alert investigation reads
 * (changes, behavior findings, error groups), bound to the alert's
 * environment and window; error messages only when free text is kept; one
 * investigation shared by the alerts of an incident; and retention.
 */
jest.mock("ai", () => ({ tool: (definition: unknown) => definition, jsonSchema: (schema: unknown) => schema }));
const mockPrisma = {
	behaviorFinding: { findMany: jest.fn() },
	errorIssue: { findMany: jest.fn() },
	incidentAlert: { findMany: jest.fn() },
	analystInvestigation: { findFirst: jest.fn(), deleteMany: jest.fn() },
	analystCaseInvestigation: { deleteMany: jest.fn() },
	analystFinding: { deleteMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/platform/chat/tools", () => ({ getChatTools: jest.fn(() => ({})) }));
const mockChanges = jest.fn();
jest.mock("@/lib/behavior/live", () => ({ changes: (...a: unknown[]) => mockChanges(...a) }));
const mockRead = jest.fn();
jest.mock("@/lib/behavior/clickhouse", () => ({ liveTenantIO: jest.fn(async () => ({ read: (...a: unknown[]) => mockRead(...a) })) }));

import { changesView, contextWindow } from "@/lib/platform/analyst/investigation/context";
import { investigationTools, type InvestigationToolContext } from "@/lib/platform/analyst/investigation/tools";
import { groupedFinding } from "@/lib/platform/analyst/investigation/group";
import { investigationRetentionDays, pruneInvestigations } from "@/lib/platform/analyst/investigation/retention";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";

const FIRED = new Date("2026-11-03T10:00:00Z");
const MIN = 60_000;

const ctx = (patch: Partial<InvestigationToolContext> = {}): InvestigationToolContext => ({
	organisationId: "org",
	projectId: "proj",
	databaseConfigId: "cfg",
	alert: { id: "a1", kind: "behavior.finding", dedupeKey: "k", firedAt: FIRED },
	app: "checkout",
	seen: { relatedAlerts: 0, earlierOccurrences: 0 },
	...patch,
});

beforeEach(() => jest.clearAllMocks());

it("bounds the window to a day before and 15 minutes after the alert", () => {
	expect(contextWindow(FIRED, 2)).toEqual({ from: new Date(FIRED.getTime() - 120 * MIN), to: new Date(FIRED.getTime() + 15 * MIN) });
	expect(contextWindow(FIRED, 500).from).toEqual(new Date(FIRED.getTime() - 24 * 60 * MIN));
});

it("keeps changes for the app or for no app, newest first, with minutes before the alert", () => {
	const w = contextWindow(FIRED, 2);
	const out = changesView(
		[
			{ kind: "flag", label: "checkout-v2 enabled", at: FIRED.getTime() - 3 * MIN, entity: "checkout" },
			{ kind: "flag", label: "billing-x enabled", at: FIRED.getTime() - 2 * MIN, entity: "billing" },
			{ kind: "config", label: "settings.update", at: FIRED.getTime() - 30 * MIN, entity: null },
			{ kind: "deploy", label: "1.4.0", at: FIRED.getTime() - 5 * 60 * MIN, entity: "checkout" },
		],
		"checkout",
		FIRED,
		w
	);
	expect(out.map((c) => [c.label, c.minutesBeforeAlert])).toEqual([
		["checkout-v2 enabled", 3],
		["settings.update", 30],
	]);
});

describe("the tools", () => {
	it("reads changes and new releases of the alert's environment", async () => {
		mockChanges.mockResolvedValueOnce([{ kind: "flag", label: "checkout-v2 enabled", at: FIRED.getTime() - 4 * MIN, entity: "checkout" }]);
		const t = Math.floor(FIRED.getTime() / 1000);
		mockRead.mockResolvedValueOnce([
			{ entity: "checkout", release: "1.3.0", first: t - 86_400 },
			{ entity: "checkout", release: "1.4.0", first: t - 600 },
		]);
		const c = ctx();
		const out = await (investigationTools(c, new Pseudonymiser(true)) as any).get_recent_changes.execute({});
		expect(mockChanges.mock.calls[0][0]).toEqual({ id: "cfg", projectId: "proj", organisationId: "org" });
		expect(out.changes.map((x: any) => `${x.kind}:${x.label}`)).toEqual(["flag:checkout-v2 enabled", "deploy:1.4.0"]);
		expect(out.releasesRead).toBe(true);
		expect(c.seen.changes).toBe(2);
	});

	it("still answers with flag changes when ClickHouse cannot be read", async () => {
		mockChanges.mockResolvedValueOnce([]);
		mockRead.mockRejectedValueOnce(new Error("busy"));
		const out = await (investigationTools(ctx(), new Pseudonymiser(true)) as any).get_recent_changes.execute({});
		expect(out).toMatchObject({ success: true, changes: [], releasesRead: false });
	});

	it("reads behavior findings of the environment and app, with only the change link from evidence", async () => {
		mockPrisma.behaviorFinding.findMany.mockResolvedValueOnce([
			{
				kind: "spike",
				category: "observability",
				signal: "error_rate",
				entity: "checkout",
				severity: "critical",
				status: "open",
				value: 0.3,
				firstSeenAt: new Date(FIRED.getTime() - 10 * MIN),
				lastSeenAt: FIRED,
				evidence: { correlatedChange: { kind: "flag", label: "checkout-v2 enabled" }, samples: ["raw sample value"] },
			},
		]);
		const out = await (investigationTools(ctx(), new Pseudonymiser(true)) as any).get_behavior_findings.execute({ hours: 3 });
		const where = mockPrisma.behaviorFinding.findMany.mock.calls[0][0].where;
		expect(where).toMatchObject({ organisationId: "org", databaseConfigId: "cfg", entity: "checkout" });
		expect(out.findings[0].correlatedChange).toEqual({ kind: "flag", label: "checkout-v2 enabled" });
		expect(JSON.stringify(out)).not.toContain("raw sample value");
	});

	const issue = {
		exceptionType: "TimeoutError",
		culprit: "pay (src/routes/pay.ts)",
		service: "checkout",
		status: "open",
		count: BigInt(42),
		firstSeen: new Date(FIRED.getTime() - 5 * MIN),
		lastSeen: FIRED,
		releases: ["1.4.0"],
		lastTraceId: "abc123",
		message: "timed out after <num> ms",
	};

	it("leaves error messages out unless the organization keeps free text", async () => {
		mockPrisma.errorIssue.findMany.mockResolvedValue([issue]);
		const off = await (investigationTools(ctx(), new Pseudonymiser(true)) as any).get_error_issues.execute({});
		expect(off.issues[0]).toMatchObject({ exceptionType: "TimeoutError", count: 42, newInWindow: true, traceId: "abc123" });
		expect(off.issues[0].errorMessage).toBeUndefined();
		expect(off.messagesIncluded).toBe(false);
		const on = await (investigationTools(ctx({ contentAllowed: true }), new Pseudonymiser(true)) as any).get_error_issues.execute({});
		expect(on.issues[0].errorMessage).toBe("timed out after <num> ms");
		expect(mockPrisma.errorIssue.findMany.mock.calls[0][0].where).toMatchObject({ organisationId: "org", databaseConfigId: "cfg", service: "checkout" });
	});
});

describe("one investigation per incident", () => {
	it("shares the finding of another alert in the same incident investigated within the hour", async () => {
		mockPrisma.incidentAlert.findMany.mockResolvedValueOnce([{ incidentId: "inc1" }]).mockResolvedValueOnce([{ alertEventId: "a0" }]);
		mockPrisma.analystInvestigation.findFirst.mockResolvedValueOnce({ findingId: "f0" });
		expect(await groupedFinding("a1", "org", FIRED)).toBe("f0");
		const where = mockPrisma.analystInvestigation.findFirst.mock.calls[0][0].where;
		expect(where).toMatchObject({ organisationId: "org", alertEventId: { in: ["a0"] }, status: "done" });
		expect(where.finishedAt.gte).toEqual(new Date(FIRED.getTime() - 60 * MIN));
	});

	it("runs its own when the alert is in no incident", async () => {
		mockPrisma.incidentAlert.findMany.mockResolvedValueOnce([]);
		expect(await groupedFinding("a1", "org", FIRED)).toBeNull();
		expect(mockPrisma.analystInvestigation.findFirst).not.toHaveBeenCalled();
	});
});

describe("retention", () => {
	it("keeps 90 days unless configured between 7 and 3650", () => {
		expect(investigationRetentionDays({})).toBe(90);
		expect(investigationRetentionDays({ ANALYST_INVESTIGATION_RETENTION_DAYS: "30" })).toBe(30);
		expect(investigationRetentionDays({ ANALYST_INVESTIGATION_RETENTION_DAYS: "1" })).toBe(90);
	});

	it("deletes finished investigations and investigation findings older than the cutoff", async () => {
		mockPrisma.analystInvestigation.deleteMany.mockResolvedValueOnce({ count: 2 });
		mockPrisma.analystFinding.deleteMany.mockResolvedValueOnce({ count: 3 });
		expect(await pruneInvestigations(FIRED, 30)).toEqual({ findings: 3, investigations: 2 });
		const cutoff = new Date(FIRED.getTime() - 30 * 86_400_000);
		expect(mockPrisma.analystFinding.deleteMany).toHaveBeenCalledWith({ where: { kind: "investigation", createdAt: { lt: cutoff } } });
	});
});
