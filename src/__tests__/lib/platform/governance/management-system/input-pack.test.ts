/**
 * @jest-environment node
 *
 * SHIELD: management reviews — the input pack. Each section from mocked
 * sources: the previous review's actions, control status trends from the
 * daily history, findings and effectiveness outcomes, internal audit results,
 * risk register changes from the audit log, AI inventory counts, and
 * Statement of Applicability changes. A source that fails is named and the
 * rest still counts; the pack holds no free text.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { generateInputPack, historyRangeFor, type GatherDeps } from "@/lib/platform/governance/management-system/gather";
import { asInputPack, buildInputPack, inPeriod, INPUT_PACK_VERSION } from "@/lib/platform/governance/management-system/input-pack";
import type { FindingWithEvents } from "@/lib/platform/governance/findings/period";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const PERIOD = { from: "2026-01-01", to: "2026-09-30" };
const summary = (days: number, met: number, gap: number, notRecorded: number) => ({
	days,
	recorded: days - notRecorded,
	notRecorded,
	met,
	gap,
	noEvidence: days - notRecorded - met - gap,
	notApplicable: 0,
	metPercent: Math.floor((met * 100) / days),
	firstGap: null,
	lastGap: null,
});

function finding(id: string, patch: Partial<FindingWithEvents> = {}): FindingWithEvents {
	return {
		id,
		source: "control_gap",
		framework: "iso_42001",
		controlIds: ["A.6.2.7"],
		riskId: null,
		title: "Ana Lima approved it",
		description: "Typed by a person",
		severity: "high",
		owner: "Ana Lima",
		dueDate: "2026-12-31",
		status: "open",
		containment: "",
		rootCause: "",
		actionPlan: "",
		actionDoneAt: null,
		effectivenessReviewAt: null,
		effectivenessBasis: null,
		effectivenessReason: "",
		acceptanceJustification: "",
		acceptanceApprover: "",
		suggestionKey: null,
		sourceRecordId: null,
		createdByUserId: "u",
		createdAt: "2026-02-01T00:00:00.000Z",
		updatedAt: "2026-02-01T00:00:00.000Z",
		closedAt: null,
		overdue: false,
		reviewDue: false,
		events: [{ id: `${id}e0`, action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: "u", at: "2026-02-01T00:00:00.000Z" }],
		...patch,
	};
}

const sources = () => ({
	period: PERIOD,
	historyRange: PERIOD,
	history: [
		{
			framework: "iso_42001",
			controls: [
				{ controlId: "A.2.2", summary: summary(100, 90, 10, 0) },
				{ controlId: "A.6.2.7", summary: summary(100, 50, 40, 10) },
				{ controlId: "A.7.5", summary: summary(100, 100, 0, 0) },
			],
		},
		// Nothing recorded: says nothing about the period.
		{ framework: "soc2", controls: [{ controlId: "CC8.1", summary: summary(100, 0, 0, 100) }] },
	],
	previousReview: {
		id: "cprevreview00000000000001",
		meetingDate: "2025-10-01",
		status: "signed_off",
		actions: [
			{ id: "ca1000000000000000000001", category: "improvement" as const, status: "done" as const, dueDate: "2026-03-01", findingId: null },
			{ id: "ca1000000000000000000002", category: "resources" as const, status: "open" as const, dueDate: "2026-06-01", findingId: "cfinding000000000000000009" },
			{ id: "ca1000000000000000000003", category: "other" as const, status: "open" as const, dueDate: "2026-12-01", findingId: null },
		],
	},
	findings: [
		// Raised and closed in the period, verified from the history.
		finding("f1", {
			status: "closed",
			closedAt: "2026-05-01T00:00:00.000Z",
			events: [
				{ id: "a", action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: "u", at: "2026-02-01T00:00:00.000Z" },
				{ id: "b", action: "verify_effectiveness", fromStatus: "action_done", toStatus: "effectiveness_verified", changed: [], basis: "history", actorUserId: "u", at: "2026-04-20T00:00:00.000Z" },
				{ id: "c", action: "close", fromStatus: "effectiveness_verified", toStatus: "closed", changed: [], basis: null, actorUserId: "u", at: "2026-05-01T00:00:00.000Z" },
			],
		}),
		// Raised in the period from an audit, overdue at its end, judged not effective once.
		finding("f2", {
			source: "internal_audit",
			dueDate: "2026-08-01",
			createdAt: "2026-03-01T00:00:00.000Z",
			events: [
				{ id: "d", action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: "u", at: "2026-03-01T00:00:00.000Z" },
				{ id: "e", action: "verify_effectiveness", fromStatus: "action_done", toStatus: "action_planned", changed: [], basis: "manual", actorUserId: "u", at: "2026-07-01T00:00:00.000Z" },
			],
			status: "action_planned",
		}),
		// Accepted before the period.
		finding("f3", {
			createdAt: "2025-06-01T00:00:00.000Z",
			events: [
				{ id: "f", action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: "u", at: "2025-06-01T00:00:00.000Z" },
				{ id: "g", action: "accept", fromStatus: "open", toStatus: "accepted", changed: [], basis: null, actorUserId: "u", at: "2025-07-01T00:00:00.000Z" },
			],
			status: "accepted",
		}),
	],
	audits: [
		{ id: "caudit000000000000000001", framework: "iso_42001", plannedDate: "2026-03-01", status: "reported" as const, reportedAt: "2026-03-20T00:00:00.000Z", conclusions: [{ conclusion: "conforms" as const }, { conclusion: "major_nc" as const }, { conclusion: "minor_nc" as const }] },
		{ id: "caudit000000000000000002", framework: "iso_42001", plannedDate: "2026-11-01", status: "planned" as const, reportedAt: null, conclusions: [] },
		{ id: "caudit000000000000000003", framework: "iso_42001", plannedDate: "2025-11-01", status: "reported" as const, reportedAt: "2025-11-10T00:00:00.000Z", conclusions: [{ conclusion: "major_nc" as const }] },
	],
	risks: {
		addedIds: ["risk-new-1", "risk-new-2"],
		updates: [
			{ riskId: "risk-a", metadata: { previousScore: 6, score: 12, status: "open", previousStatus: "open", changed: ["likelihood"] } },
			{ riskId: "risk-b", metadata: { previousScore: 20, score: 9, status: "treating", previousStatus: "open", changed: ["status", "treatment"] } },
			{ riskId: "risk-c", metadata: { previousScore: 4, score: 4, status: "open", previousStatus: "open", changed: "treatment,owner" } },
			{ riskId: "risk-d", metadata: { outcome: "error" } },
		],
	},
	inventory: {
		assets: [
			{ status: "approved", firstSeen: "2026-04-01T00:00:00.000Z", record: null },
			{ status: "retired", firstSeen: "2025-01-01T00:00:00.000Z", record: { decidedAt: "2026-05-01T00:00:00.000Z", detectedAt: null } },
			{ status: "retired", firstSeen: "2025-01-01T00:00:00.000Z", record: { decidedAt: "2025-05-01T00:00:00.000Z", detectedAt: null } },
			{ status: "not_approved", firstSeen: null, record: { decidedAt: null, detectedAt: "2026-09-30T23:00:00.000Z" } },
		],
		unowned: 3,
		lapsedDecisions: 1,
	},
	soa: {
		changes: [
			{ framework: "iso_42001", controlId: "A.2.2", from: "undecided", to: "applicable", at: "2026-02-01T00:00:00.000Z" },
			{ framework: "iso_42001", controlId: "A.2.2", from: "applicable", to: "not_applicable", at: "2026-03-01T00:00:00.000Z" },
			// Changed and changed back: no change.
			{ framework: "iso_42001", controlId: "A.7.5", from: "applicable", to: "not_applicable", at: "2026-02-01T00:00:00.000Z" },
			{ framework: "iso_42001", controlId: "A.7.5", from: "not_applicable", to: "applicable", at: "2026-02-02T00:00:00.000Z" },
		],
		entries: [
			{ framework: "iso_42001", controlId: "A.2.2", reviewDueAt: "2026-09-01T00:00:00.000Z" },
			{ framework: "iso_42001", controlId: "A.7.5", reviewDueAt: "2027-01-01T00:00:00.000Z" },
			{ framework: "iso_42001", controlId: "A.6.2.7", reviewDueAt: null },
		],
	},
	failed: [] as never[],
});

describe("buildInputPack", () => {
	const pack = buildInputPack(sources(), NOW);

	it("says what it covers, and is read back only as a pack", () => {
		expect(pack).toEqual(expect.objectContaining({ version: INPUT_PACK_VERSION, generatedAt: NOW.toISOString(), period: PERIOD, unavailable: [] }));
		expect(asInputPack(JSON.parse(JSON.stringify(pack)))).toEqual(pack);
		expect(asInputPack({ version: 99 })).toBeNull();
		expect(asInputPack("x")).toBeNull();
	});

	it("lists the previous review's actions and their status now", () => {
		expect(pack.previousReview?.counts).toEqual({ open: 2, in_progress: 0, done: 1, cancelled: 0, total: 3, overdue: 1 });
		expect(pack.previousReview?.actions.map((a) => [a.id, a.overdue, a.findingId])).toEqual([
			["ca1000000000000000000001", false, null],
			["ca1000000000000000000002", true, "cfinding000000000000000009"],
			["ca1000000000000000000003", false, null],
		]);
	});

	it("gives each framework's met share of control-days and the controls with most gap days", () => {
		expect(pack.controls?.frameworks).toEqual([
			{ framework: "iso_42001", controls: 3, metPercent: 80, gapDays: 50, notRecordedDays: 10, topGaps: [{ controlId: "A.6.2.7", gapDays: 40 }, { controlId: "A.2.2", gapDays: 10 }] },
		]);
	});

	it("counts findings raised, closed, open, overdue and accepted, and the effectiveness outcomes", () => {
		expect(pack.findings).toEqual({
			opened: 2,
			closed: 1,
			openAtEnd: 1,
			overdueAtEnd: 1,
			acceptedAtEnd: 1,
			openedBySource: { control_gap: 1, internal_audit: 1 },
			effectiveness: { fromHistory: 1, manualEffective: 0, notEffective: 1 },
			overdueIds: ["f2"],
		});
	});

	it("counts audits planned and reported in the period and their conclusions", () => {
		expect(pack.audits?.planned).toBe(1);
		expect(pack.audits?.reported).toBe(1);
		expect(pack.audits?.conclusions).toEqual({ conforms: 1, minor_nc: 1, major_nc: 1, observation: 0, not_audited: 0 });
		expect(pack.audits?.audits.map((a) => a.id)).toEqual(["caudit000000000000000001"]);
	});

	it("counts risks added, whose score changed, and treated, from the register and the audit log", () => {
		expect(pack.risks).toEqual({
			added: 2,
			scoreChanged: 2,
			scoreRaised: 1,
			scoreLowered: 1,
			treated: 2,
			addedIds: ["risk-new-1", "risk-new-2"],
			changedIds: ["risk-a", "risk-b"],
			treatedIds: ["risk-b", "risk-c"],
		});
	});

	it("counts AI inventory changes only", () => {
		expect(pack.inventory).toEqual({ firstSeen: 2, retired: 1, unowned: 3, lapsedDecisions: 1 });
	});

	it("lists applicability changes over the period (first value to last) and attested reviews overdue now", () => {
		expect(pack.soa).toEqual({
			applicabilityChanged: 1,
			changes: [{ framework: "iso_42001", controlId: "A.2.2", from: "undecided", to: "not_applicable" }],
			reviewsOverdue: 1,
			overdue: [{ framework: "iso_42001", controlId: "A.2.2", dueAt: "2026-09-01T00:00:00.000Z" }],
		});
	});

	it("holds no free text a person typed", () => {
		expect(JSON.stringify(pack)).not.toMatch(/Ana Lima|Typed by a person/);
	});

	it("names a section whose source failed and leaves it empty", () => {
		const partial = buildInputPack({ ...sources(), risks: null, inventory: null, failed: ["inventory", "risks"] as never }, NOW);
		expect(partial.unavailable).toEqual(["risks", "inventory"]);
		expect(partial.risks).toBeNull();
		expect(partial.inventory).toBeNull();
		expect(partial.findings).not.toBeNull();
	});

	it("reads periods by UTC day, both ends included", () => {
		expect(inPeriod("2026-09-30T23:59:59.000Z", "2026-01-01", "2026-09-30")).toBe(true);
		expect(inPeriod("2026-10-01T00:00:00.000Z", "2026-01-01", "2026-09-30")).toBe(false);
		expect(inPeriod("2026-01-01", "2026-01-01", "2026-09-30")).toBe(true);
		expect(inPeriod(null, "2026-01-01", "2026-09-30")).toBe(false);
	});
});

describe("generateInputPack", () => {
	const deps = (): GatherDeps => {
		const s = sources();
		return {
			history: jest.fn(async () => s.history),
			findings: jest.fn(async () => s.findings),
			audits: jest.fn(async () => s.audits),
			risksAdded: jest.fn(async () => s.risks.addedIds),
			auditEvents: jest.fn(async (_t: string, actions: string[]) =>
				actions.includes("risk.update")
					? s.risks.updates.map((u) => ({ action: "risk.update", targetId: u.riskId, metadata: u.metadata, createdAt: new Date("2026-05-01T00:00:00Z") }))
					: s.soa.changes.map((c) => ({ action: "controls.soa.update", targetId: null, metadata: { framework: c.framework, controlId: c.controlId, previousApplicability: c.from, applicability: c.to }, createdAt: new Date(c.at) }))
			),
			inventory: jest.fn(async () => s.inventory),
			soaEntries: jest.fn(async () => s.soa.entries),
			previousReview: jest.fn(async () => s.previousReview),
		};
	};

	it("reads each source for the review's period and environment, and builds the pack", async () => {
		const d = deps();
		const pack = await generateInputPack("cfg_a", { id: "creview000000000000000001", periodFrom: PERIOD.from, periodTo: PERIOD.to, meetingDate: "2026-10-05" }, NOW, d);
		expect(d.history).toHaveBeenCalledWith("cfg_a", expect.arrayContaining(["iso_42001"]), "2026-01-01", "2026-09-30");
		expect(d.previousReview).toHaveBeenCalledWith("cfg_a", new Date("2026-10-05T00:00:00.000Z"), "creview000000000000000001");
		expect(d.findings).toHaveBeenCalledWith("cfg_a", new Date("2026-10-01T00:00:00.000Z"), NOW);
		expect(pack.risks?.treated).toBe(2);
		expect(pack.soa?.applicabilityChanged).toBe(1);
		expect(pack.unavailable).toEqual([]);
	});

	it("keeps going when a source fails, naming it", async () => {
		const d = deps();
		d.inventory = jest.fn(async () => {
			throw new Error("ClickHouse down");
		});
		const pack = await generateInputPack("cfg_a", { id: null, periodFrom: PERIOD.from, periodTo: PERIOD.to, meetingDate: "2026-10-05" }, NOW, d);
		expect(pack.unavailable).toEqual(["inventory"]);
		expect(pack.inventory).toBeNull();
		expect(pack.findings?.opened).toBe(2);
	});

	it("reads only history that has ended and is still kept", () => {
		expect(historyRangeFor("2026-09-01", "2026-12-31", NOW)).toEqual({ from: "2026-09-01", to: "2026-10-09" });
		expect(historyRangeFor("2026-10-10", "2026-12-31", NOW)).toBeNull();
		expect(historyRangeFor("2020-01-01", "2020-12-31", NOW)).toBeNull();
	});
});
