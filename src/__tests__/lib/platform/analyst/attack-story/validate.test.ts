/**
 * @jest-environment node
 *
 * SHIELD: AI attack story — the model's answer is untrusted: steps citing no
 * real record are dropped, unknown ids are ignored, times and costs come from
 * the records, a technique off the list falls back, confidence is capped by
 * the records, and free text is cleaned and masked.
 */
import { assembleStory } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import type { RequestRecord, StoryRecord } from "@/lib/platform/analyst/case-investigation/attack-story/records";
import { cleanText, extractJson, mergeNarrated, validateStoryAnswer } from "@/lib/platform/analyst/case-investigation/attack-story/validate";

const T = "a".repeat(32);
const r = (n: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
	kind: "request",
	ref: `request:${T}:${String(n).padStart(16, "0")}`,
	at: `2026-11-17T10:0${n}:00.000Z`,
	traceId: T,
	spanId: String(n).padStart(16, "0"),
	service: "edge",
	method: "GET",
	route: "/login",
	path: "/login",
	status: 401,
	durationMs: 5,
	answered: false,
	clientKind: "tool",
	country: "",
	agentKey: false,
	edgeRules: [],
	edgeDecisions: [],
	attacks: [],
	aiUsd: 0,
	aiTokens: 0,
	...over,
});

const ids = new Map<string, StoryRecord>([
	["E1", r(1)],
	["E2", r(2, { edgeRules: ["waf.matched"], attacks: ["sqli"] })],
	["E3", r(3)],
]);
const opts = { byAddress: true, computeRate: null };

it("keeps steps that cite real records and drops the rest", () => {
	const answer = JSON.stringify({
		summary: "A login attack.",
		steps: [
			{ stage: "exploit", title: "SQL injection on login", narrative: "Tried sqli.", evidence: ["E2", "E99"], technique: "T1190", confidence: "high" },
			{ stage: "data", title: "Stole the user table", narrative: "Invented.", evidence: ["E42"], technique: "T1041", confidence: "high" },
			{ stage: "made_up", title: "x", evidence: ["E1"] },
			{ stage: "entry", title: "First login", evidence: ["E1"], technique: "T1190", confidence: "low" },
		],
	});
	const v = validateStoryAnswer(answer, ids, opts)!;
	expect(v.dropped).toBe(2);
	expect(v.steps.map((s) => [s.id, s.stage])).toEqual([
		["s1", "entry"],
		["s2", "exploit"],
	]);
	expect(v.steps[1].evidence.map((e) => e.ref)).toEqual([ids.get("E2")!.ref]);
	// The time is the record's, not anything the model said.
	expect(v.steps[1].at).toBe(ids.get("E2")!.at);
});

it("falls back to the records' technique and caps confidence by them", () => {
	const answer = JSON.stringify({ steps: [{ stage: "exploit", title: "Logins", evidence: ["E1", "E3"], technique: "T0000", confidence: "high" }] });
	const [step] = validateStoryAnswer(answer, ids, opts)!.steps;
	expect(step.technique.id).toBe("T1110");
	expect(step.tactic.id).toBe("TA0006");
	expect(step.confidence).toBe("medium");
	const network = validateStoryAnswer(answer, ids, { ...opts, byAddress: false })!.steps[0];
	expect(network.confidence).toBe("low");
});

it("is null for an answer that is not a story, and the draft stands", () => {
	expect(validateStoryAnswer("I cannot help with that.", ids, opts)).toBeNull();
	expect(validateStoryAnswer('{"steps": "no"}', ids, opts)).toBeNull();
	const draft = assembleStory({ client: null, isSubject: false, records: Array.from(ids.values()), computeRate: null, window: { start: new Date(0), end: new Date(1) }, truncated: false, now: new Date(2) });
	expect(mergeNarrated(draft, null)).toEqual({ ...draft, dropped: 0 });
	const allDropped = validateStoryAnswer(JSON.stringify({ steps: [{ stage: "entry", evidence: ["E9"] }] }), ids, opts);
	const merged = mergeNarrated(draft, allDropped);
	expect(merged.narratedBy).toBe("records");
	expect(merged.dropped).toBe(1);
	const good = mergeNarrated(draft, validateStoryAnswer(JSON.stringify({ summary: "S", steps: [{ stage: "entry", title: "T", evidence: ["E1"] }] }), ids, opts));
	expect(good.narratedBy).toBe("ai");
	expect(good.summary).toBe("S");
});

it("reads JSON inside a code fence", () => {
	expect(extractJson('```json\n{"steps": []}\n```')).toEqual({ steps: [] });
});

it("cleans model text: markup, credentials and addresses", () => {
	const key = ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_");
	const text = cleanText(`<b>**Attacker**</b> at 198.51.100.7 used ${key}`, 200);
	expect(text).not.toContain("<b>");
	expect(text).not.toContain("**");
	expect(text).toContain("198.51.100.0/24");
	expect(text).not.toContain("198.51.100.7");
	expect(text).not.toContain(key);
	expect(cleanText("x".repeat(500), 10)).toHaveLength(10);
});
