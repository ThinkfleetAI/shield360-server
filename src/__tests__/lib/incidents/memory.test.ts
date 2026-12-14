/**
 * @jest-environment node
 *
 * SHIELD: incident memory — what a resolved incident's fix records (the note
 * only when free text is kept), how similar past incidents are found (same
 * organization and project only, best match first), and how the analyst's
 * brief cites them with people pseudonymised.
 */
const mockPrisma = {
	incidentAlert: { findMany: jest.fn() },
	alertEvent: { findMany: jest.fn() },
	incidentResolution: { upsert: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockMayStore = jest.fn();
jest.mock("@/lib/platform/retention/apply", () => ({ mayStoreContent: (...a: unknown[]) => mockMayStore(...a) }));

import { parseResolutionInput, pruneResolutions, recordResolution, scoreResolution, signatureOf, similarResolutions } from "@/lib/incidents/memory";
import { investigationBrief } from "@/lib/platform/analyst/investigation/prompt";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";

const NOW = new Date("2026-11-03T12:00:00Z");
beforeEach(() => jest.clearAllMocks());

it("takes an alert's service, signal and error signature from its attributes", () => {
	expect(signatureOf({ kind: "issue.new", attributes: { service: "Checkout", exception: "TimeoutError" } })).toEqual({ service: "checkout", kind: "issue.new", signal: null, signature: "TimeoutError" });
	expect(signatureOf({ kind: "behavior.finding", attributes: { app: "api", signal: "error_rate", findingKind: "spike" } }).signature).toBe("spike:error_rate");
	expect(signatureOf({ kind: "rule.error_rate", ruleId: "r1", attributes: {} }).signature).toBe("rule:r1");
});

it("parses a fix: nothing, a known fix kind with an optional note, or refused", () => {
	expect(parseResolutionInput(null)).toEqual({ ok: true, value: null });
	expect(parseResolutionInput({})).toEqual({ ok: true, value: null });
	expect(parseResolutionInput({ fixKind: "rollback", note: "  rolled back 1.4.0 " })).toEqual({ ok: true, value: { fixKind: "rollback", note: "rolled back 1.4.0" } });
	expect(parseResolutionInput({ fixKind: "reboot" }).ok).toBe(false);
	expect(parseResolutionInput({ note: "no kind" }).ok).toBe(false);
	expect(parseResolutionInput({ fixKind: "other", extra: 1 }).ok).toBe(false);
	expect(parseResolutionInput({ fixKind: "other", note: "x".repeat(1001) }).ok).toBe(false);
	expect(parseResolutionInput([]).ok).toBe(false);
});

const incident = { id: "inc1", organisationId: "org", projectId: "proj", title: "Checkout errors", service: "Checkout", severity: "critical", triggeredAt: new Date(NOW.getTime() - 42 * 60_000), resolvedAt: NOW };

describe("recording a fix", () => {
	beforeEach(() => {
		mockPrisma.incidentAlert.findMany.mockResolvedValue([{ alertEventId: "a1" }]);
		mockPrisma.alertEvent.findMany.mockResolvedValue([{ kind: "issue.new", ruleId: null, attributes: { service: "checkout", exception: "TimeoutError" }, databaseConfigId: "cfg" }]);
	});

	it("keeps the note only when the organization keeps free text", async () => {
		mockMayStore.mockResolvedValueOnce(false);
		expect(await recordResolution(incident, { fixKind: "rollback", note: "rolled back 1.4.0" }, "u1", NOW)).toEqual({ noteKept: false });
		const off = mockPrisma.incidentResolution.upsert.mock.calls[0][0];
		expect(off.create).toMatchObject({ incidentId: "inc1", organisationId: "org", projectId: "proj", service: "checkout", kinds: ["issue.new"], signatures: ["TimeoutError"], fixKind: "rollback", note: null, durationMinutes: 42 });
		expect(mockMayStore).toHaveBeenCalledWith("cfg", "free_text");

		mockMayStore.mockResolvedValueOnce(true);
		await recordResolution(incident, { fixKind: "rollback", note: "rolled back 1.4.0" }, "u1", NOW);
		expect(mockPrisma.incidentResolution.upsert.mock.calls[1][0].create.note).toBe("rolled back 1.4.0");
		expect(mockPrisma.incidentAlert.findMany.mock.calls[0][0].where).toEqual({ incidentId: "inc1", organisationId: "org" });
	});
});

describe("similar past incidents", () => {
	const row = (patch: Record<string, unknown>) => ({
		id: "r",
		incidentId: "old",
		title: "t",
		service: "",
		kinds: [] as string[],
		signals: [] as string[],
		signatures: [] as string[],
		severity: "warning",
		fixKind: "other",
		note: null,
		triggeredAt: NOW,
		resolvedAt: NOW,
		durationMinutes: 5,
		...patch,
	});

	it("scores a matching error signature above the same service and kind", () => {
		const want = [{ service: "checkout", kind: "issue.new", signal: null, signature: "TimeoutError" }];
		expect(scoreResolution(row({ signatures: ["TimeoutError"] }), want).score).toBe(4);
		expect(scoreResolution(row({ service: "checkout", kinds: ["issue.new"] }), want)).toEqual({ score: 4, matched: ["service", "kind"] });
		expect(scoreResolution(row({ kinds: ["issue.new"] }), want).score).toBe(2);
	});

	it("reads the organization's project only, and keeps those similar enough, best first", async () => {
		mockPrisma.incidentResolution.findMany.mockResolvedValueOnce([
			row({ incidentId: "kind-only", kinds: ["issue.new"] }),
			row({ incidentId: "sig", signatures: ["TimeoutError"], service: "checkout", resolvedAt: new Date(NOW.getTime() - 86_400_000) }),
			row({ incidentId: "svc", service: "checkout", kinds: ["issue.new"] }),
		]);
		const out = await similarResolutions({ organisationId: "org", projectId: "proj" }, [{ service: "checkout", kind: "issue.new", signal: null, signature: "TimeoutError" }], { now: NOW, excludeIncidentId: "inc1" });
		expect(out.map((r) => r.incidentId)).toEqual(["sig", "svc"]);
		const where = mockPrisma.incidentResolution.findMany.mock.calls[0][0].where;
		expect(where).toMatchObject({ organisationId: "org", projectId: "proj", incidentId: { not: "inc1" } });
		expect(where.resolvedAt.gte).toEqual(new Date(NOW.getTime() - 365 * 86_400_000));
	});

	it("prunes records older than a year", async () => {
		mockPrisma.incidentResolution.deleteMany.mockResolvedValueOnce({ count: 4 });
		expect(await pruneResolutions(NOW)).toBe(4);
	});
});

it("lists similar past incidents in the brief, with people pseudonymised", () => {
	const p = new Pseudonymiser(true);
	p.alias("person", "ana.lima@acme.test");
	const brief = investigationBrief(
		{ id: "a1", kind: "issue.new", severity: "critical", status: "firing", title: "TimeoutError in checkout", body: null, link: null, occurrences: 3, value: null, attributes: {}, firedAt: NOW, lastSeenAt: NOW, resolvedAt: null, ruleId: null },
		null,
		p,
		NOW,
		[{ title: "Checkout timeouts", service: "checkout", fixKind: "rollback", note: "ana.lima@acme.test rolled back 1.4.0", resolvedAt: new Date("2026-10-12T09:00:00Z"), durationMinutes: 42, matched: ["signature"] }]
	);
	expect(brief).toContain("Similar past incidents");
	expect(brief).toContain("2026-10-12: Checkout timeouts in checkout; fixed: rolled back a release after 42 min; matched on signature");
	expect(brief).not.toContain("ana.lima@acme.test");
});
