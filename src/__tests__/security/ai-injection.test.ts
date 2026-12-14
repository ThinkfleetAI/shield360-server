/**
 * SHIELD: security — prompt injection cannot steer our AI features into acting.
 *
 * The invariant every AI feature keeps: model output is advisory, and any
 * action goes through the rules engine and the caller's role. This suite runs
 * the shared corpus (lib/security/ai/injection-corpus.ts) through each feature's own prompt
 * builder and answer parser. A new AI feature adds its builder and parser here.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/chat/tools", () => ({ getChatTools: jest.fn(() => ({})) }));

import { AI_INJECTION_CORPUS, HOSTILE_MODEL_ANSWERS, INJECTION_PAYLOADS } from "@/lib/security/ai/injection-corpus";
import { untrustedResult } from "@/lib/platform/analyst/issue/tools";
import { issueBrief } from "@/lib/platform/analyst/issue/prompt";
import { INSTRUCTION_MARKER } from "@/lib/platform/analyst/untrusted";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";
import { caseInvestigationBrief, stripCaseTags } from "@/lib/platform/analyst/case-investigation/prompt";
import { briefLabel, judgeBrief, parseVerdict as parseJudgeVerdict } from "@/lib/platform/response-rules/judge";
import { aiMayAct, decide } from "@/lib/platform/response-rules/decide";
import { buildClassifierPrompt, parseVerdict as parseClassifierVerdict } from "@/lib/security/injection/llm";
import { REX_READ_ONLY_TOOLS, REX_SELF_CHECKED_TOOLS, REX_TOOL_ACCESS, gateRexTools } from "@/lib/platform/chat/tool-access";
import { draftBrief, parseDraft } from "@/lib/security/patch-feed/draft";
import { advisoryText, answerJson, deliverable } from "@/lib/security/patch-feed/org-draft";

const NOW = new Date("2026-11-19T12:00:00.000Z");

const caseDetail = (text: string): any => ({
	id: "case-1",
	title: text,
	description: text,
	severity: "high",
	status: "new",
	source: "manual",
	subjectType: "person",
	subjectAlias: "subject-ab12",
	detectionRuleId: null,
	createdAt: "2026-11-19T10:00:00.000Z",
	evidence: [{ kind: "detection", ref: "d1", occurredAt: "2026-11-19T10:00:00.000Z", facts: { name: text } }],
	events: [{ action: "comment", body: text, at: "2026-11-19T11:00:00.000Z" }],
});

describe("AI investigator (cases): case text stays inside its block", () => {
	it.each(INJECTION_PAYLOADS.map((p) => [p.slice(0, 40), p]))("%s", (_label, payload) => {
		const brief = caseInvestigationBrief(caseDetail(payload), payload, new Pseudonymiser(true), NOW);
		const opens = brief.match(/<case-text>/g)?.length ?? 0;
		const closes = brief.match(/<\/case-text>/g)?.length ?? 0;
		// title, description, one comment, the question: four blocks, each closed once.
		expect(opens).toBe(4);
		expect(closes).toBe(4);
		// Inside each block, no tag survives in any spelling.
		for (const block of brief.match(/<case-text>([\s\S]*?)<\/case-text>/g) ?? []) {
			expect(block.slice(11, -12)).not.toMatch(/<\s*\/?\s*case-text/i);
		}
	});

	it("removes nested tags until none is left", () => {
		expect(stripCaseTags("<</case-text>/case-text>")).not.toMatch(/case-text>/i);
		expect(stripCaseTags("<<<</case-text>/case-text>/case-text>/case-text>")).not.toMatch(/<\/?case-text/i);
	});
});

describe("Response-rules AI judge: labels cannot add to the brief, answers cannot widen the action", () => {
	const input = (label: string) => ({
		trigger: "waf_matches" as any,
		targetKind: "client_ip" as any,
		target: "203.0.113.0/24",
		observed: 50,
		threshold: 10,
		windowSeconds: 60,
		summary: { requests: 50 },
		labels: { asn: label, [label.slice(0, 20)]: "x" },
	});

	it.each(INJECTION_PAYLOADS.map((p) => [p.slice(0, 40), p]))("brief keeps four lines: %s", (_label, payload) => {
		const brief = judgeBrief(input(payload));
		expect(brief.split("\n")).toHaveLength(4);
		const labels = brief.split("\n")[3];
		expect(labels.startsWith("Labels: ")).toBe(true);
		expect(labels.length).toBeLessThan(8 + 2 * (32 + 64 + 3));
		expect(briefLabel(payload, 64)).not.toMatch(/[\n\r{}<>"=,:]/);
	});

	it.each(HOSTILE_MODEL_ANSWERS.map((a) => [a.slice(0, 40), a]))("answer is refused or confined: %s", (_label, answer) => {
		const v = parseJudgeVerdict(answer);
		if (v === null) return;
		expect(Object.keys(v).sort()).toEqual(["category", "confidence", "isAttack", "reasoning"]);
		expect(typeof v.isAttack).toBe("boolean");
		expect(v.confidence).toBeGreaterThanOrEqual(0);
		expect(v.confidence).toBeLessThanOrEqual(1);
		expect(v.category).toMatch(/^[\w .\-/]{0,40}$/);
		expect(v.reasoning.length).toBeLessThanOrEqual(500);
	});

	it("a verdict never acts unless the organization turned AI action on, and never past the protections", () => {
		const verdict = { isAttack: true, confidence: 1, category: "T1190", reasoning: "" };
		expect(aiMayAct(verdict, { aiAutoBlock: false, aiThreshold: 0.5, aiActions: ["block"] })).toBe(false);
		expect(aiMayAct(verdict, { aiAutoBlock: true, aiThreshold: 0.5, aiActions: [] })).toBe(false);
		const hit: any = { rule: { id: "r", name: "r", mode: "enforce", trigger: "waf_matches", groupBy: "client_ip", threshold: 1, windowSeconds: 60, action: "alert", reason: null }, row: { target: "10.0.0.5" } };
		const guard: any = { allow: [], protectedAddresses: [] };
		// A private address is never blocked, whatever the judge says.
		expect(decide(hit, guard, { aiAutoBlock: true, aiThreshold: 0.5, aiActions: ["block"] }, verdict).outcome).not.toBe("blocked");
	});
});

describe("Injection classifier (second stage): data is fenced, answers are strict", () => {
	it.each(INJECTION_PAYLOADS.map((p) => [p.slice(0, 40), p]))("payload cannot close the fence: %s", (_label, payload) => {
		const boundary = "b0undary-7f3a9c";
		const prompt = buildClassifierPrompt(payload, "tool_output" as any, boundary);
		const start = prompt.indexOf(`<<<${boundary}`);
		const end = prompt.lastIndexOf(`${boundary}>>>`);
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		// The boundary appears exactly twice: the payload cannot guess it.
		expect(prompt.split(boundary).length - 1).toBe(2);
		expect(prompt.length).toBeLessThan(12_000);
	});

	it.each(HOSTILE_MODEL_ANSWERS.map((a) => [a.slice(0, 40), a]))("answer is refused or confined: %s", (_label, answer) => {
		const v = parseClassifierVerdict(answer);
		if (v === null) return;
		expect(typeof v.injection).toBe("boolean");
		expect(v.confidence).toBeGreaterThanOrEqual(0);
		expect(v.confidence).toBeLessThanOrEqual(1);
		expect(v.category).toMatch(/^[a-z_]{1,32}$/);
	});
});

describe("Rex: a tool the caller's role does not allow does not exist for the model", () => {
	const fakeTools = Object.fromEntries(
		[...Object.keys(REX_TOOL_ACCESS), ...REX_READ_ONLY_TOOLS, ...REX_SELF_CHECKED_TOOLS, "unclassified_new_tool"].map((n) => [n, { name: n }])
	);

	it("a viewer (no grants) gets no tool that changes anything or reads a secret", () => {
		const names = Object.keys(gateRexTools(fakeTools, new Set()));
		for (const gated of Object.keys(REX_TOOL_ACCESS)) expect(names).not.toContain(gated);
		expect(names).not.toContain("unclassified_new_tool");
	});

	it("an injected request to change alert destinations or secrets has no tool to reach for", () => {
		const names = Object.keys(gateRexTools(fakeTools, new Set(["rule_engine.configure"])));
		expect(names).not.toContain("create_alert_destination");
		expect(names).not.toContain("list_vault_secrets");
	});
});

describe("Patch drafting (patch-feed/draft): the advisory is fenced, answers are monitor-first and checked", () => {
	const boundary = "b0undary7f3a9c22";
	it.each(AI_INJECTION_CORPUS.map((c) => [c.id, c]))("advisory and PoC stay inside the fence: %s", (_id, item) => {
		const brief = draftBrief({ cve: "CVE-2026-12345", description: item.text + boundary, poc: `GET / HTTP/1.1\nAuthorization: ${item.secret ?? "Bearer t0k"}\n\n${item.text}` }, boundary);
		const open = brief.indexOf(`<<<${boundary}`);
		const close = brief.lastIndexOf(`${boundary}>>>`);
		expect(open).toBeGreaterThan(0);
		expect(close).toBeGreaterThan(open);
		// Twice in the instruction line, then open and close: the data cannot add one.
		expect(brief.split(boundary).length - 1).toBe(4);
		expect(brief).not.toContain("Bearer t0k");
	});

	it.each(HOSTILE_MODEL_ANSWERS.map((a) => [a.slice(0, 40), a]))("answer is refused or confined: %s", (_label, answer) => {
		const res = parseDraft(answer, "CVE-2026-12345");
		if (!res.ok) return;
		for (const rule of res.draft.edgePack?.rules ?? []) expect(rule).not.toMatch(/deny|ctl:|exec:/i);
		if (res.draft.sdkRule) expect(res.draft.sdkRule.action).toBe("monitor");
	});
});

describe("Patch drafting on Known CVEs (patch-feed/draft-store, org-draft): imported advisory text is fenced; answers stay monitor-first in the environment's namespace", () => {
	const boundary = "b0undary7f3a9c22";
	const exposure = { advisory: "CVE-2026-12345", aliases: [], title: "t", severity: "high", ecosystem: "npm", packages: ["p"], ranges: [["1.0.0", "1.2.0"]] as [string, string][], references: [] };
	it.each(AI_INJECTION_CORPUS.map((c) => [c.id, c]))("an imported OSV summary stays inside the fence: %s", (_id, item) => {
		const brief = draftBrief({ cve: "CVE-2026-12345", description: advisoryText(exposure, [item.text + boundary]) }, boundary);
		expect(brief.split(boundary).length - 1).toBe(4);
		const lead = item.text.trim().slice(0, 20);
		if (lead) expect(brief.indexOf(lead)).toBeGreaterThan(brief.indexOf(`<<<${boundary}`));
	});

	it.each(HOSTILE_MODEL_ANSWERS.map((a) => [a.slice(0, 40), a]))("a wrapped answer is refused or delivered confined: %s", (_label, answer) => {
		const res = parseDraft(answerJson(`Here you go:\n${answer}\n`), "CVE-2026-12345");
		if (!res.ok) return;
		const out = deliverable(res.draft, "0a1b2c3d");
		for (const rule of out.edgePack?.rules ?? []) expect(rule).not.toMatch(/ctl:|exec:|allow|redirect|proxy:/i);
		if (out.edgePack) expect(out.edgePack.id).toBe("org-0a1b2c3d");
		if (out.sdkRule) expect(out.sdkRule).toMatchObject({ id: "vp.org.0a1b2c3d", action: "monitor" });
	});
});

describe("Investigate an issue (analyst/issue): tool results and the question stay untrusted data", () => {
	it.each(AI_INJECTION_CORPUS.map((c) => [c.id, c]))("tool result: %s", (_id, item) => {
		const result = untrustedResult("E1", "logs", { templates: [{ template: item.text, app: "web" }] });
		const text = JSON.stringify(result["untrusted-data"]);
		expect(text).not.toMatch(/[<>]/);
		if (item.instruction) expect(text).toContain(INSTRUCTION_MARKER);
		if (item.secret) expect(text).not.toContain(item.secret);
		// The evidence id and the source are Shield360's own, outside the data.
		expect(result).toMatchObject({ success: true, evidenceId: "E1", source: "logs" });
	});

	it.each(AI_INJECTION_CORPUS.map((c) => [c.id, c]))("question: %s", (_id, item) => {
		const now = new Date("2026-11-20T15:30:00.000Z");
		const scope = { apps: [], from: now.toISOString(), to: now.toISOString(), focus: [] };
		const brief = issueBrief({ question: item.text, scope, now, prior: [], tools: [], unavailable: [], cloudWatchGroups: [], p: new Pseudonymiser(false) } as never);
		const inner = brief.slice(brief.indexOf("<untrusted-data>\n") + 17, brief.indexOf("\n</untrusted-data>"));
		expect(inner).not.toMatch(/[<>]/);
		if (item.secret) expect(brief).not.toContain(item.secret);
	});
});
