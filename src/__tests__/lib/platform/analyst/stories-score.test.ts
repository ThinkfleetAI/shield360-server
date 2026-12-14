/**
 * @jest-environment node
 *
 * The story pass's deterministic half: timelines bounded per subject and
 * overall, the score (families, span, patterns, feedback weight), each known
 * risky sequence — and the same signals in the wrong order not matching — and
 * which subjects become stories (two families, the floor, the top N).
 */
import {
	FAMILY_POINTS,
	buildTimelines,
	matchPatterns,
	scoreTimeline,
	selectCandidates,
	spanFactor,
	spanMinutes,
	storyDay,
	storyFingerprint,
	type StoryRow,
} from "@/lib/platform/analyst/stories/score";
import type { StoryEvent, StoryFamily } from "@/lib/platform/analyst/types";

const T0 = Date.parse("2026-10-01T08:00:00Z");
const MIN = 60_000;

const row = (family: StoryFamily, at: number, patch: Partial<StoryRow> = {}): StoryRow => ({
	subjectType: "person",
	subject: "ana.lima@acme.test",
	family,
	count: 1,
	firstAt: at,
	lastAt: at,
	destinations: 0,
	...patch,
});

const event = (family: StoryFamily, startMin: number, endMin = startMin, count = 1): StoryEvent => ({
	family,
	count,
	firstAt: new Date(T0 + startMin * MIN).toISOString(),
	lastAt: new Date(T0 + endMin * MIN).toISOString(),
	destinations: 0,
	href: "/alerts",
});

describe("timelines", () => {
	it("aggregates rows per subject and family: counts and destinations added, times widened, oldest first", () => {
		const [t] = buildTimelines([
			row("outbound_new_domain", T0 + 30 * MIN, { count: 2, destinations: 1 }),
			row("new_mcp_tool", T0, { count: 3, destinations: 2 }),
			row("outbound_new_domain", T0 + 10 * MIN, { count: 1, destinations: 1, lastAt: T0 + 50 * MIN }),
			// The same person spelled in another case is the same subject.
			row("new_mcp_tool", T0 + 5 * MIN, { subject: "Ana.Lima@acme.test" }),
		]);
		expect(t.subject).toBe("ana.lima@acme.test");
		expect(t.events.map((e) => [e.family, e.count, e.destinations, e.firstAt, e.lastAt])).toEqual([
			["new_mcp_tool", 4, 2, "2026-10-01T08:00:00.000Z", "2026-10-01T08:05:00.000Z"],
			["outbound_new_domain", 3, 2, "2026-10-01T08:10:00.000Z", "2026-10-01T08:50:00.000Z"],
		]);
		expect(t.events[0].href).toBe("/agents");
		expect(t.truncated).toBe(0);
	});

	it("keeps subjects of different kinds apart, and drops empty subjects and empty rows", () => {
		const timelines = buildTimelines([
			row("alert", T0, { subjectType: "machine", subject: "ana-mac" }),
			row("alert", T0, { subjectType: "person", subject: "ana-mac" }),
			row("alert", T0, { subject: "  " }),
			row("alert", T0, { subject: "bo", count: 0 }),
		]);
		expect(timelines.map((t) => `${t.subjectType}:${t.subject}`).sort()).toEqual(["machine:ana-mac", "person:ana-mac"]);
	});

	it("caps the subjects kept (most families first) and the families per subject (highest points first)", () => {
		const rows: StoryRow[] = [];
		for (let i = 0; i < 30; i += 1) rows.push(row("alert", T0, { subject: `person-${String(i).padStart(2, "0")}` }));
		rows.push(row("alert", T0, { subject: "busy" }), row("injection", T0, { subject: "busy" }), row("tamper", T0, { subject: "busy" }));
		const timelines = buildTimelines(rows, { maxSubjects: 5, maxEventsPerSubject: 2 });
		expect(timelines).toHaveLength(5);
		expect(timelines[0].subject).toBe("busy");
		expect(timelines[0].events.map((e) => e.family).sort()).toEqual(["injection", "tamper"]);
		expect(timelines[0].truncated).toBe(1);
	});
});

describe("span", () => {
	it("is the shortest stretch touching every family", () => {
		expect(spanMinutes([event("alert", 0, 30), event("injection", 20, 40)])).toBe(0);
		expect(spanMinutes([event("alert", 0, 10), event("injection", 70, 80)])).toBe(60);
		expect(spanMinutes([event("alert", 0)])).toBe(0);
	});

	it("weights tight stories more", () => {
		expect(spanFactor(60)).toBe(1.5);
		expect(spanFactor(300)).toBe(1.25);
		expect(spanFactor(600)).toBe(1);
	});
});

describe("known risky sequences", () => {
	it("mcp_exfiltration: a new MCP tool, a file-read spike and outbound calls to a new domain, the tool first", () => {
		expect(matchPatterns([event("new_mcp_tool", 0), event("file_reads_spike", 5, 20), event("outbound_new_domain", 25)])).toEqual(["mcp_exfiltration"]);
		// The outbound calls were all over before the tool first appeared: not this story.
		expect(matchPatterns([event("outbound_new_domain", 0, 5), event("file_reads_spike", 6), event("new_mcp_tool", 30)])).toEqual([]);
		// Missing a part.
		expect(matchPatterns([event("new_mcp_tool", 0), event("outbound_new_domain", 25)])).toEqual([]);
	});

	it("blind_agent: the collector silent or tampered with, and permissions bypassed, within two hours", () => {
		expect(matchPatterns([event("collector_silent", 0, 60), event("permission_bypass", 90)])).toEqual(["blind_agent"]);
		expect(matchPatterns([event("tamper", 0), event("permission_bypass", 100)])).toEqual(["blind_agent"]);
		expect(matchPatterns([event("collector_silent", 0, 10), event("permission_bypass", 10 + 121)])).toEqual([]);
	});

	it("careless_data: sensitive data sent anyway more than once, and an unapproved model", () => {
		expect(matchPatterns([event("sent_anyway", 0, 10, 2), event("unapproved_model", 300)])).toEqual(["careless_data"]);
		expect(matchPatterns([event("sent_anyway", 0, 0, 1), event("unapproved_model", 300)])).toEqual([]);
	});

	it("key_misuse: a key on a new machine, then a spend spike that goes on after it", () => {
		expect(matchPatterns([event("key_new_machine", 0), event("spend_spike", 10, 200)])).toEqual(["key_misuse"]);
		expect(matchPatterns([event("spend_spike", 0, 10), event("key_new_machine", 60)])).toEqual([]);
	});

	it("lists every pattern a timeline completes, the largest bonus first", () => {
		expect(matchPatterns([event("sent_anyway", 0, 1, 3), event("unapproved_model", 2), event("key_new_machine", 3), event("spend_spike", 4, 9)])).toEqual(["key_misuse", "careless_data"]);
	});
});

describe("scoring", () => {
	it("adds each family's points once, scales by span, adds pattern bonuses", () => {
		const generic = scoreTimeline([event("injection", 0, 0, 50), event("violation", 30)]);
		expect(generic).toMatchObject({ familyPoints: FAMILY_POINTS.injection + FAMILY_POINTS.violation, rawScore: 7.5, score: 7.5, pattern: "multi_signal", patterns: [], weight: 1 });
		const exfil = scoreTimeline([event("new_mcp_tool", 0), event("file_reads_spike", 5, 20), event("outbound_new_domain", 25)]);
		// 6 points × 1.5 (within two hours) + 6 bonus.
		expect(exfil).toMatchObject({ rawScore: 15, score: 15, pattern: "mcp_exfiltration" });
	});

	it("multiplies by the main pattern's feedback weight", () => {
		const events = [event("new_mcp_tool", 0), event("file_reads_spike", 5, 20), event("outbound_new_domain", 25)];
		expect(scoreTimeline(events, new Map([["mcp_exfiltration", 0.5]]))).toMatchObject({ rawScore: 15, weight: 0.5, score: 7.5 });
		// Another pattern's weight does not touch it.
		expect(scoreTimeline(events, new Map([["multi_signal", 0.25]]))).toMatchObject({ score: 15, weight: 1 });
	});

	it("chooses the top N above the floor, needing two families", () => {
		const timelines = [
			{ subjectType: "person" as const, subject: "single", truncated: 0, events: [event("tamper", 0, 0, 500)] },
			{ subjectType: "person" as const, subject: "weak", truncated: 0, events: [event("alert", 0), event("guard_blocked", 600)] },
			{ subjectType: "machine" as const, subject: "blind", truncated: 0, events: [event("collector_silent", 0, 60), event("permission_bypass", 70)] },
			{ subjectType: "person" as const, subject: "exfil", truncated: 0, events: [event("new_mcp_tool", 0), event("file_reads_spike", 5, 20), event("outbound_new_domain", 25)] },
		];
		const chosen = selectCandidates(timelines, new Map(), { topN: 5, floor: 8 });
		expect(chosen.map((c) => [c.subject, c.score])).toEqual([
			["exfil", 15],
			["blind", 11],
		]);
		expect(selectCandidates(timelines, new Map(), { topN: 1, floor: 8 }).map((c) => c.subject)).toEqual(["exfil"]);
		expect(selectCandidates(timelines, new Map(), { topN: 0, floor: 8 })).toEqual([]);
		// The same events through two subjects are one story, about the person.
		const shared = [event("new_mcp_tool", 0), event("file_reads_spike", 5, 20), event("outbound_new_domain", 25)];
		expect(
			selectCandidates(
				[
					{ subjectType: "agent", subject: "claude-code", truncated: 0, events: shared },
					{ subjectType: "person", subject: "ana", truncated: 0, events: shared },
				],
				new Map(),
				{ topN: 5, floor: 8 }
			).map((c) => `${c.subjectType}:${c.subject}`)
		).toEqual(["person:ana"]);
		// Noise feedback on blind_agent takes it under the floor.
		expect(selectCandidates(timelines, new Map([["blind_agent", 0.49]]), { topN: 5, floor: 8 }).map((c) => c.subject)).toEqual(["exfil"]);
	});
});

describe("identity", () => {
	it("fingerprints a story by its main pattern and families, whatever the counts", () => {
		const a = storyFingerprint({ pattern: "blind_agent", events: [event("permission_bypass", 5, 5, 9), event("collector_silent", 0)] });
		const b = storyFingerprint({ pattern: "blind_agent", events: [event("collector_silent", 1, 2, 1), event("permission_bypass", 50, 50, 1)] });
		expect(a).toBe("blind_agent:collector_silent,permission_bypass");
		expect(b).toBe(a);
	});

	it("dates a story by its latest event", () => {
		expect(storyDay([event("alert", 0), event("injection", 23 * 60)])).toBe("2026-10-02");
	});
});
