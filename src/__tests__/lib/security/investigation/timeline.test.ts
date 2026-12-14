/**
 * @jest-environment node
 *
 * SHIELD: investigation — the pure parts of the Investigation screen: the
 * request's subject and window, the old screens' redirects, one timeline
 * across layers with a plain why and masked raw records, the replay (which
 * layer caught each step, or that none did), blocked or not, the verdict
 * (confirmed vs suspected, the ATT&CK stage) and the next steps a role may
 * take.
 */
import type { ClientRow, HostRecord, RequestRecord, SpanRecord, StoryRecord } from "@/lib/platform/analyst/case-investigation/attack-story/records";
import { legacyInvestigationHref, parseInvestigationParams, type InvestigationCan } from "@/lib/security/investigation/shared";
import { blockedOf, composeInvestigation, layerOf, maskText, replayOf, stageByRef, toTimeline, type InvestigationRaw, type SystemLogRecord } from "@/lib/security/investigation/timeline";

const T1 = "a".repeat(32);
const T2 = "b".repeat(32);
const NOW = Date.parse("2026-11-24T12:00:00.000Z");

const req = (over: Partial<RequestRecord>): RequestRecord => ({
	kind: "request",
	ref: `request:${over.traceId ?? T1}:${over.spanId ?? "1".repeat(16)}`,
	at: "2026-11-24T11:00:00.000Z",
	traceId: T1,
	spanId: "1".repeat(16),
	service: "edge",
	method: "GET",
	route: "/",
	path: "/",
	status: 200,
	durationMs: 10,
	answered: false,
	clientKind: "tool",
	country: "NL",
	agentKey: false,
	edgeRules: [],
	edgeDecisions: [],
	attacks: [],
	aiUsd: 0,
	aiTokens: 0,
	...over,
});
const span = (over: Partial<SpanRecord>): SpanRecord => ({
	kind: "span",
	ref: `span:${over.traceId ?? T1}:${over.spanId ?? "2".repeat(16)}`,
	at: "2026-11-24T11:00:01.000Z",
	traceId: T1,
	spanId: "2".repeat(16),
	service: "shop-api",
	name: "GET /orders",
	server: true,
	durationMs: 20,
	error: false,
	dbSystem: "",
	dbOperation: "",
	aiOperation: "",
	tool: "",
	mcpMethod: "",
	mcpServer: "",
	agentName: "",
	agentKey: false,
	model: "",
	aiTokens: 0,
	aiUsd: 0,
	...over,
});
const host = (over: Partial<HostRecord>): HostRecord => ({
	kind: "host",
	ref: "host:det_1",
	at: "2026-11-24T11:00:05.000Z",
	hostAgentId: "host_1",
	host: "web-1",
	detection: "shell_from_web",
	severity: "high",
	confidence: 0.92,
	process: "sh",
	pid: 4242,
	start: 99,
	podUid: "",
	remote: "203.0.113.0/24",
	remotePort: 4444,
	file: "",
	action: "none",
	actionStatus: "monitored",
	via: "edge",
	status: "open",
	...over,
});
const syslog = (over: Partial<SystemLogRecord>): SystemLogRecord => ({
	kind: "system_log",
	ref: "syslog:1",
	at: "2026-11-24T11:00:03.000Z",
	host: "web-1",
	source: "system",
	identifier: "sshd",
	unit: "ssh.service",
	severity: "INFO",
	message: "Failed password for root from 203.0.113.7 port 52211 ssh2",
	...over,
});
const client: ClientRow = { client: "203.0.113.7", network: "", byAddress: true, requests: 1, notFound: 0, authFailures: 0, waf: 0, edgeEvents: 0, kind: "", country: "", score: 0 };
const ALL: InvestigationCan = { act: true, contain: true, cases: true, hosts: true, agents: true, clientIps: true };
const raw = (over: Partial<InvestigationRaw>): InvestigationRaw => ({
	subject: { kind: "ip", value: "203.0.113.7" },
	label: "",
	window: { start: new Date(NOW - 3_600_000), end: new Date(NOW) },
	client,
	isSubject: false,
	records: [],
	systemLogs: [],
	appLogs: [],
	gateway: [],
	reads: { edge: "read", app: "read", os: "read", identity: "read" },
	truncated: false,
	case: null,
	aiFinding: null,
	storedStory: null,
	blockTarget: "203.0.113.7",
	agentName: null,
	now: new Date(NOW),
	...over,
});

describe("parseInvestigationParams", () => {
	const p = (q: string) => parseInvestigationParams(new URLSearchParams(q), NOW);
	it("takes the first subject present, checked against its shape", () => {
		expect(p("ip=203.0.113.7")).toMatchObject({ ok: true, subject: { kind: "ip", value: "203.0.113.7" } });
		expect(p("network=203.0.113.0/24&ip=203.0.113.7")).toMatchObject({ ok: true, subject: { kind: "ip" } });
		expect(p("host=web-1.internal")).toMatchObject({ ok: true, subject: { kind: "host" } });
		expect(p("ip=not-an-ip")).toEqual({ ok: false, field: "ip" });
		expect(p("network=203.0.113.0/99")).toEqual({ ok: false, field: "network" });
		expect(p("host=' OR 1=1 --")).toEqual({ ok: false, field: "host" });
		expect(p("case=../../etc")).toEqual({ ok: false, field: "case" });
		expect(p("")).toEqual({ ok: false, field: "subject" });
	});
	it("defaults to the last hour and refuses a window over 12 hours or in the future's past", () => {
		const ok = p("ip=203.0.113.7");
		expect(ok.ok && ok.window).toEqual({ from: NOW - 3_600_000, to: NOW, given: false });
		expect(p("ip=203.0.113.7&from=2026-11-23T00:00:00Z&to=2026-11-24T00:00:00Z")).toEqual({ ok: false, field: "window" });
		expect(p("ip=203.0.113.7&from=nope")).toEqual({ ok: false, field: "from" });
		const future = p("ip=203.0.113.7&from=2026-11-24T11:30:00Z&to=2026-11-25T00:00:00Z");
		expect(future.ok && future.window.to).toBe(NOW);
	});
});

describe("legacyInvestigationHref", () => {
	it("keeps the subject and window of the actor view, the attack story and the stream", () => {
		expect(legacyInvestigationHref("actor", { kind: "ip", value: "203.0.113.7" })).toBe("/security/investigate?ip=203.0.113.7");
		expect(legacyInvestigationHref("actor", { kind: "agent", value: "agt_1" })).toBe("/security/investigate?agent=agt_1");
		expect(legacyInvestigationHref("attack-story", { case: "ckabc", from: "2026-11-24T10:00:00Z" })).toBe("/security/investigate?case=ckabc&from=2026-11-24T10%3A00%3A00Z");
		expect(legacyInvestigationHref("stream", {})).toBe("/security/investigate");
	});
});

describe("timeline", () => {
	it("puts each record in its layer, with a plain why", () => {
		expect(layerOf(req({}))).toBe("edge");
		expect(layerOf(req({ route: "/login", status: 401 }))).toBe("identity");
		expect(layerOf(span({}))).toBe("app");
		expect(layerOf(span({ tool: "search" }))).toBe("agents");
		expect(layerOf(host({}))).toBe("os");
		expect(layerOf(syslog({}))).toBe("identity");
		expect(layerOf(syslog({ identifier: "kernel", message: "oom-killer invoked" }))).toBe("os");
		const events = toTimeline([req({ edgeRules: ["waf.matched"], attacks: ["sqli"], status: 200 }), host({})], { showAddresses: false, caseId: null, stages: new Map() });
		expect(events[0].why).toContain("let it through");
		expect(events[0].severity).toBe("high");
		expect(events[1].why).toContain("web-1");
		expect(events[1].link).toEqual({ kind: "host", href: "/security/hosts" });
	});

	it("masks addresses unless the viewer may see them, and always hides credentials", () => {
		const hidden = toTimeline([syslog({})], { showAddresses: false, caseId: null, stages: new Map() })[0];
		expect(JSON.stringify(hidden)).not.toContain("203.0.113.7");
		expect(String(hidden.raw.message)).toContain("203.0.113.0/24");
		const shown = toTimeline([syslog({})], { showAddresses: true, caseId: null, stages: new Map() })[0];
		expect(String(shown.raw.message)).toContain("203.0.113.7");
		expect(maskText("login password=hunter2 ok", true)).not.toContain("hunter2");
	});

	it("files host detections in the attack story's stages", () => {
		const stages = stageByRef([req({}), host({})]);
		expect(stages.get("host:det_1")).toBe("exploit");
	});
});

describe("replay and blocked", () => {
	it("says which layer caught a step, or that one flagged it and none stopped it", () => {
		const events = toTimeline(
			[
				req({ traceId: T1, edgeRules: ["waf.matched"], attacks: ["sqli"], answered: true, edgeDecisions: ["blocked"], status: 403 }),
				req({ traceId: T2, ref: `request:${T2}:${"3".repeat(16)}`, spanId: "3".repeat(16), at: "2026-11-24T11:00:02.000Z", edgeRules: ["waf.matched"], attacks: ["rce"], status: 200 }),
				span({ traceId: T2, ref: `span:${T2}:${"4".repeat(16)}`, spanId: "4".repeat(16), at: "2026-11-24T11:00:02.500Z" }),
			],
			{ showAddresses: false, caseId: null, stages: new Map() }
		);
		const steps = replayOf(events);
		expect(steps).toHaveLength(2);
		expect(steps[0].caughtBy).toBe("edge");
		expect(steps[1].caughtBy).toBeNull();
		expect(steps[1].missed).toBe(true);
		expect(steps[1].layers.map((l) => l.layer)).toEqual(["edge", "app"]);
		expect(blockedOf(steps)).toEqual({ state: "partly", stopped: 1, through: 1 });
		expect(blockedOf([])).toEqual({ state: "nothing", stopped: 0, through: 0 });
	});
});

describe("composeInvestigation", () => {
	const records: StoryRecord[] = [req({ edgeRules: ["waf.matched"], attacks: ["sqli"], status: 200 }), span({ dbSystem: "postgresql", dbOperation: "SELECT" }), host({})];

	it("confirms what a security record shows and names the ATT&CK stage", () => {
		const view = composeInvestigation(raw({ records, systemLogs: [syslog({})] }), ALL);
		expect(view.verdict.call).toBe("malicious");
		expect(view.verdict.steps.some((s) => s.certainty === "confirmed")).toBe(true);
		expect(view.verdict.tactic?.id).toMatch(/^TA\d{4}$/);
		expect(view.layers.os).toEqual({ state: "ok", count: 1 });
		expect(view.layers.identity.count).toBe(1);
		expect(view.layers.agents.state).toBe("none");
		expect(view.where.hosts).toEqual(["web-1"]);
	});

	it("offers only the actions the role may take, and nothing runs by itself", () => {
		const view = composeInvestigation(raw({ records }), ALL);
		const ids = view.actions.map((a) => (a.id === "host_action" ? `${a.id}:${a.kind}` : a.id));
		expect(ids).toEqual(["block_everywhere", "host_action:freeze", "host_action:kill", "open_case"]);
		const viewer = composeInvestigation(raw({ records }), { act: false, contain: false, cases: false, hosts: true, agents: false, clientIps: false });
		expect(viewer.actions).toEqual([]);
		// A private address is never offered for blocking everywhere.
		expect(composeInvestigation(raw({ records, blockTarget: "10.0.0.5" }), ALL).actions.some((a) => a.id === "block_everywhere")).toBe(false);
	});

	it("never shows a full address on a case, whoever looks", () => {
		const view = composeInvestigation(raw({ subject: { kind: "case", value: "ck1" }, records, systemLogs: [syslog({})], case: { id: "ck1", title: "Brute force", status: "new", severity: "high" }, blockTarget: null }), ALL);
		expect(JSON.stringify(view.events)).not.toContain("203.0.113.7");
		expect(view.label).toBe("Brute force");
		expect(view.actions.map((a) => a.id)).toEqual(["host_action", "host_action", "investigate_case", "build_story", "close_case"]);
	});

	it("uses the AI analyst's reading of a case when there is one", () => {
		const view = composeInvestigation(raw({ subject: { kind: "case", value: "ck1" }, records, case: { id: "ck1", title: "x", status: "resolved", severity: "high" }, aiFinding: { id: "f1", summary: "Likely SQL injection.", confidence: "high", severity: "high" } }), ALL);
		expect(view.verdict).toMatchObject({ by: "ai", summary: "Likely SQL injection.", confidence: "high", findingId: "f1" });
		expect(view.actions.some((a) => a.id === "close_case")).toBe(false);
	});

	it("says nothing is flagged when the records hold nothing suspicious", () => {
		const view = composeInvestigation(raw({ records: [req({})] }), ALL);
		expect(view.blocked.state).toBe("nothing");
		expect(view.verdict.call).toBe("benign");
		expect(view.actions.some((a) => a.id === "open_case")).toBe(false);
	});
});
