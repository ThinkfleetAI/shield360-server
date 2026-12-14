/**
 * @jest-environment node
 *
 * SHIELD: RASP learning mode — suggestion generation from fixture
 * observations: thresholds, routes flagged as attacks by other rules left
 * out, outbound hosts from spans, conservative mode suggestions, custom
 * rules that the shared parser accepts, dismissal memory, and the queries
 * (tenant predicate, never a snippet).
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { compileRuleExpr } from "@/lib/security/rasp/rule-expr";
import { parseCustomRule } from "@/lib/security/rasp/custom-rules";
import {
	DEFAULT_LEARNING_THRESHOLDS,
	generateSuggestions,
	learnedRule,
	learningEventsQuery,
	learningHostsQuery,
	learningRoutesQuery,
	learningVulnsQuery,
	materiallyChanged,
	parseLearningThresholds,
	reconcileSuggestions,
	ruleString,
	storedEvidence,
	storedProposal,
	storedThresholds,
	type EventGroup,
	type LearningContext,
	type LearningObservations,
	type LearningThresholds,
} from "@/lib/security/rasp/learning";
import { queueKeyString, storedQueueChange, undoQueueChange, changesSettings } from "@/lib/security/rasp/queue";
import { defaultRaspSettings, type RaspSettings } from "@/lib/security/rasp/types";
import type { Window } from "@/lib/platform/collector/queries";

const NOW = new Date("2026-10-30T12:00:00Z");
const T: LearningThresholds = { ...DEFAULT_LEARNING_THRESHOLDS, minObservations: 10, minDistinctDays: 3 };

const group = (over: Partial<EventGroup> = {}): EventGroup => ({
	app: "orders-api",
	attack: "outbound",
	rule: "outbound.not_allowed",
	route: "/api/orders/:id",
	events: 40,
	blocked: 0,
	days: 6,
	firstSeen: "2026-10-18T09:00:00.000Z",
	lastSeen: "2026-10-30T09:00:00.000Z",
	methods: ["GET"],
	sinks: ["http.request"],
	...over,
});
const obs = (over: Partial<LearningObservations> = {}): LearningObservations => ({ events: [], vulns: [], routes: [], hosts: [], ...over });
const ctx = (over: Partial<LearningContext> = {}): LearningContext => ({ settings: new Map(), activeKeys: new Set(), falsePositives: [], customRules: [], ...over });
const run = (o: LearningObservations, c: LearningContext = ctx(), t = T) => generateSuggestions(o, c, t, NOW);

describe("allow-list suggestions", () => {
	it("suggests an outbound entry for the reviewer to name, with the hosts the app calls as context", () => {
		const out = run(
			obs({
				events: [group()],
				hosts: [
					{ app: "orders-api", host: "Partner.Example.com", calls: 900, days: 7 },
					{ app: "orders-api", host: "api.stripe.com", calls: 50, days: 4 },
					{ app: "orders-api", host: "rare.example.com", calls: 3, days: 1 },
					{ app: "orders-api", host: "10.0.0.5", calls: 999, days: 9 },
					{ app: "billing", host: "other.example.com", calls: 999, days: 9 },
				],
			})
		);
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ kind: "allow", app: "orders-api", attack: "outbound", rule: "outbound.not_allowed", route: "/api/orders/:id", proposal: { kind: "allow", list: "outboundHosts", value: null } });
		expect(out[0].evidence).toMatchObject({ observations: 40, distinctDays: 6, exampleRoute: "/api/orders/:id", windowDays: 14 });
		expect(out[0].evidence.candidates!.map((c) => c.host)).toEqual(["partner.example.com", "api.stripe.com"]);
	});

	it("skips hosts the allow-list already covers", () => {
		const settings: RaspSettings = { ...defaultRaspSettings("orders-api"), allow: { commands: [], outboundHosts: ["*.example.com"], fileRoots: [] } };
		const out = run(obs({ events: [group()], hosts: [{ app: "orders-api", host: "partner.example.com", calls: 900, days: 7 }] }), ctx({ settings: new Map([["orders-api", settings]]) }));
		expect(out[0].proposal).toEqual({ kind: "allow", list: "outboundHosts", value: null });
		expect(out[0].evidence.candidates).toBeUndefined();
	});

	it("leaves the command and directory for the reviewer to name: reports never carry them", () => {
		const out = run(
			obs({
				events: [
					group({ attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run", sinks: ["child_process.spawn"] }),
					group({ attack: "path_traversal", rule: "path.outside_root", route: "/files/:id", sinks: ["fs.readFile"] }),
				],
			})
		);
		expect(out.map((s) => s.proposal)).toEqual([
			{ kind: "allow", list: "commands", value: null },
			{ kind: "allow", list: "fileRoots", value: null },
		]);
	});

	it("needs the minimum observations and distinct days", () => {
		expect(run(obs({ events: [group({ events: 9 })] }))).toEqual([]);
		expect(run(obs({ events: [group({ days: 2 })] }))).toEqual([]);
		expect(run(obs({ events: [group({ events: 10, days: 3 })] }))).toHaveLength(1);
	});

	it("never suggests an allow entry where another rule flagged the route as an attack", () => {
		const ssrf = group({ attack: "ssrf", rule: "ssrf.internal", events: 1, days: 1 });
		expect(run(obs({ events: [group(), ssrf] })).filter((s) => s.kind === "allow")).toEqual([]);
		// An IAST finding of the same family flags it too.
		expect(run(obs({ events: [group()], vulns: [{ app: "orders-api", route: "/api/orders/:id", rule: "vuln.ssrf_host", sink: "http.request", count: 1 }] }))).toEqual([]);
		// A virtual patch hit flags every list.
		expect(run(obs({ events: [group(), group({ attack: "virtual_patch", rule: "vp.cve-2025-1", events: 1, days: 1 })] })).filter((s) => s.kind === "allow")).toEqual([]);
		// Another family on the same route, or the same family on another route, does not.
		const sqli = group({ attack: "sql_injection", rule: "sqli.userinput", events: 1, days: 1 });
		const ssrfElsewhere = group({ attack: "ssrf", rule: "ssrf.internal", route: "/other", events: 1, days: 1 });
		expect(run(obs({ events: [group(), sqli, ssrfElsewhere] })).filter((s) => s.kind === "allow")).toHaveLength(1);
		// Command injection on the route blocks a command allow entry.
		const shell = group({ attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run" });
		const cmdi = group({ attack: "command_injection", rule: "cmdi.userinput", route: "/jobs/run", events: 1, days: 1 });
		expect(run(obs({ events: [shell, cmdi] })).filter((s) => s.kind === "allow")).toEqual([]);
	});

	it("leaves a group the queue already has a decision on", () => {
		expect(run(obs({ events: [group()] }), ctx({ activeKeys: new Set([queueKeyString(group())]) }))).toEqual([]);
	});

	it("keys a suggestion by its group, not by counts or span hosts", () => {
		const a = run(obs({ events: [group()], hosts: [{ app: "orders-api", host: "a.example.com", calls: 99, days: 9 }] }))[0];
		const b = run(obs({ events: [group({ events: 80 })], hosts: [{ app: "orders-api", host: "b.example.com", calls: 99, days: 9 }] }))[0];
		const c = run(obs({ events: [group({ route: "/other" })] }))[0];
		expect(a.fingerprint).toBe(b.fingerprint);
		expect(a.fingerprint).not.toBe(c.fingerprint);
	});
});

describe("mode suggestions", () => {
	const sqli = (over: Partial<EventGroup> = {}) => group({ attack: "sql_injection", rule: "sqli.userinput", events: 60, days: 8, ...over });

	it("suggests block after a steady stream of reports with no false positive", () => {
		const out = run(obs({ events: [sqli(), sqli({ route: "/api/search", events: 5 })] }));
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ kind: "mode", attack: "sql_injection", rule: "sqli.userinput", route: "/api/orders/:id", proposal: { kind: "mode", attack: "sql_injection", from: "monitor", to: "block" } });
		expect(out[0].evidence).toMatchObject({ observations: 65, distinctDays: 8, falsePositives: 0, routes: 2 });
	});

	it("is conservative: three times the minimum, half the window in days, reported recently", () => {
		expect(run(obs({ events: [sqli({ events: 29 })] }))).toEqual([]);
		expect(run(obs({ events: [sqli({ days: 6 })] }))).toEqual([]);
		expect(run(obs({ events: [sqli({ lastSeen: "2026-10-27T00:00:00.000Z" })] }))).toEqual([]);
		// Blocked reports are not monitored reports.
		expect(run(obs({ events: [sqli({ events: 60, blocked: 40 })] }))).toEqual([]);
	});

	it("never suggests block after a false positive, for an attack already blocking, or one that never blocks", () => {
		expect(run(obs({ events: [sqli()] }), ctx({ falsePositives: [{ app: "orders-api", attack: "sql_injection" }] }))).toEqual([]);
		const blocking: RaspSettings = { ...defaultRaspSettings("orders-api"), attacks: { sql_injection: "block" } };
		expect(run(obs({ events: [sqli()] }), ctx({ settings: new Map([["orders-api", blocking]]) }))).toEqual([]);
		expect(run(obs({ events: [sqli({ attack: "xss", rule: "xss.reflected" })] }))).toEqual([]);
	});

	it("records the decision under a group without one", () => {
		const out = run(obs({ events: [sqli(), sqli({ route: "/api/search", events: 5 })] }), ctx({ activeKeys: new Set([queueKeyString(sqli())]) }));
		expect(out[0].route).toBe("/api/search");
	});
});

describe("custom rule suggestions", () => {
	const routes = [
		{ app: "orders-api", route: "/api/orders/:id", method: "GET", requests: 4000, days: 14 },
		{ app: "orders-api", route: "/api/orders/:id", method: "HEAD", requests: 12, days: 3 },
		{ app: "orders-api", route: "/health", method: "GET", requests: 9000, days: 14 },
		{ app: "orders-api", route: "/api/cart", method: "POST", requests: 300, days: 9 },
		{ app: "orders-api", route: "/quiet", method: "GET", requests: 5, days: 2 },
	];
	const attack = group({ attack: "sql_injection", rule: "sqli.userinput", events: 3, days: 1, methods: ["GET", "PUT"] });

	it("blocks methods a route never serves when attacks used one, as a rule the shared parser accepts", () => {
		const out = run(obs({ events: [attack], routes }));
		const guard = out.find((s) => s.proposal.kind === "rule" && s.proposal.template === "method_guard")!;
		expect(guard).toBeDefined();
		expect(guard.attack).toBe("custom_rule");
		expect(guard.route).toBe("/api/orders/:id");
		if (guard.proposal.kind !== "rule") throw new Error("not a rule");
		expect(guard.rule).toBe(`custom.${guard.proposal.ruleId}`);
		expect(guard.proposal.expression).toBe('app.name == "orders-api" && request.route == "/api/orders/:id" && !(request.method in ["GET", "HEAD", "OPTIONS"])');
		expect(guard.proposal.action).toBe("block");
		expect(guard.evidence).toMatchObject({ methods: ["PUT"], normalMethods: ["GET", "HEAD"], normalRequests: 4012 });
		expect(compileRuleExpr(guard.proposal.expression).ok).toBe(true);
		expect(parseCustomRule({ id: guard.proposal.ruleId, name: guard.proposal.name, expression: guard.proposal.expression, action: "block", apps: ["orders-api"] }).ok).toBe(true);
	});


	it("suggests no rules for apps that do not report, and none past the environment's rule limit", () => {
		expect(run(obs({ routes })).filter((s) => s.kind === "rule")).toEqual([]);
		const full = Array.from({ length: 64 }, (_, i) => ({ id: `r${i}`, name: "r", expression: "true", action: "monitor" as const, enabled: true, apps: [] }));
		expect(run(obs({ events: [attack], routes }), ctx({ customRules: full })).filter((s) => s.kind === "rule")).toEqual([]);
	});

	it("does not suggest a rule that already exists", () => {
		const first = run(obs({ events: [attack], routes })).find((s) => s.kind === "rule")!;
		if (first.proposal.kind !== "rule") throw new Error("not a rule");
		const existing = [{ id: first.proposal.ruleId, name: "x", expression: "true", action: "alert" as const, enabled: true, apps: [] }];
		const again = run(obs({ events: [attack], routes }), ctx({ customRules: existing }));
		expect(again.some((s) => s.proposal.kind === "rule" && s.proposal.ruleId === (first.proposal as { ruleId: string }).ruleId)).toBe(false);
	});

	it("escapes rule strings and skips routes that are not route templates", () => {
		expect(ruleString('a"b\\c')).toBe('"a\\"b\\\\c"');
		expect(compileRuleExpr(`request.route == ${ruleString('a"b\\c')}`).ok).toBe(true);
		const out = run(obs({ events: [attack], routes: [{ app: "orders-api", route: '/x"y', method: "GET", requests: 999, days: 9 }] }));
		expect(out.filter((s) => s.kind === "rule")).toEqual([]);
	});
});

describe("dismissal memory", () => {
	const s = run(obs({ events: [group()], hosts: [{ app: "orders-api", host: "a.example.com", calls: 99, days: 9 }] }))[0];

	it("creates new suggestions, refreshes open ones and removes open ones the evidence no longer supports", () => {
		const plan = reconcileSuggestions(
			[
				{ id: "open1", fingerprint: s.fingerprint, status: "open", decisionEvidence: null, decisionActive: false },
				{ id: "gone", fingerprint: "zzz", status: "open", decisionEvidence: null, decisionActive: false },
				{ id: "old", fingerprint: "yyy", status: "dismissed", decisionEvidence: { observations: 1, distinctDays: 1 } as never, decisionActive: false },
			],
			[s],
			T
		);
		expect(plan).toEqual({ create: [], update: [{ id: "open1", suggestion: s, reopen: false }], remove: ["gone"] });
		expect(reconcileSuggestions([], [s, s], T).create).toEqual([s]);
	});

	it("keeps a dismissed suggestion dismissed until the evidence changes materially", () => {
		const dismissed = (observations: number, distinctDays: number) => [
			{ id: "d1", fingerprint: s.fingerprint, status: "dismissed" as const, decisionEvidence: { ...s.evidence, observations, distinctDays }, decisionActive: false },
		];
		expect(reconcileSuggestions(dismissed(30, 5), [s], T).update).toEqual([]);
		expect(reconcileSuggestions(dismissed(20, 5), [s], T).update).toEqual([{ id: "d1", suggestion: s, reopen: true }]);
		expect(reconcileSuggestions(dismissed(39, 3), [s], T).update).toEqual([{ id: "d1", suggestion: s, reopen: true }]);
	});

	it("treats an accepted suggestion whose decision was undone like a dismissed one", () => {
		const accepted = (active: boolean) => [{ id: "a1", fingerprint: s.fingerprint, status: "accepted" as const, decisionEvidence: s.evidence, decisionActive: active }];
		expect(reconcileSuggestions(accepted(true), [s], T).update).toEqual([]);
		expect(reconcileSuggestions(accepted(false), [s], T).update).toEqual([]);
		expect(reconcileSuggestions(accepted(false), [{ ...s, evidence: { ...s.evidence, observations: 200 } }], T).update[0].reopen).toBe(true);
	});

	it("measures material change", () => {
		expect(materiallyChanged({ observations: 40, distinctDays: 6 }, { observations: 79, distinctDays: 8 }, T)).toBe(false);
		expect(materiallyChanged({ observations: 40, distinctDays: 6 }, { observations: 80, distinctDays: 6 }, T)).toBe(true);
		expect(materiallyChanged({ observations: 2, distinctDays: 6 }, { observations: 11, distinctDays: 6 }, T)).toBe(false);
		expect(materiallyChanged({ observations: 40, distinctDays: 6 }, { observations: 40, distinctDays: 9 }, T)).toBe(true);
	});
});

describe("thresholds", () => {
	it("defaults to a 14-day window", () => {
		expect(storedThresholds(null)).toEqual({ enabled: true, windowDays: 14, minObservations: 20, minDistinctDays: 5 });
		expect(storedThresholds({ windowDays: 999 } as never)).toEqual(DEFAULT_LEARNING_THRESHOLDS);
	});

	it("checks every field and keeps distinct days inside the window", () => {
		expect(parseLearningThresholds({ windowDays: 7, minObservations: 5 })).toEqual({ ok: true, thresholds: { enabled: true, windowDays: 7, minObservations: 5, minDistinctDays: 5 } });
		expect(parseLearningThresholds("x")).toEqual({ ok: false, error: "malformed" });
		expect(parseLearningThresholds({ windowDays: 0 })).toEqual({ ok: false, error: "windowDays" });
		expect(parseLearningThresholds({ windowDays: 31 })).toEqual({ ok: false, error: "windowDays" });
		expect(parseLearningThresholds({ minObservations: 1.5 })).toEqual({ ok: false, error: "minObservations" });
		expect(parseLearningThresholds({ windowDays: 3, minDistinctDays: 4 })).toEqual({ ok: false, error: "minDistinctDays" });
		expect(parseLearningThresholds({ enabled: "yes" })).toEqual({ ok: false, error: "enabled" });
	});
});

describe("stored rows and queries", () => {
	it("reads back only known proposal shapes and evidence fields", () => {
		expect(storedProposal({ kind: "allow", list: "commands", value: "" })).toEqual({ kind: "allow", list: "commands", value: null });
		expect(storedProposal({ kind: "allow", list: "env" })).toBeNull();
		expect(storedProposal({ kind: "mode", attack: "sql_injection", from: "monitor", to: "block" })).toEqual({ kind: "mode", attack: "sql_injection", from: "monitor", to: "block" });
		expect(storedEvidence({ observations: 3, snippet: "secret", candidates: [{ host: "a.example.com", calls: 2, days: 1, extra: 1 }] })).toEqual({
			observations: 3,
			distinctDays: 0,
			firstSeen: "",
			lastSeen: "",
			exampleRoute: "",
			windowDays: 0,
			candidates: [{ host: "a.example.com", calls: 2, days: 1 }],
		});
	});

	it("scopes every collector query to the tenant and never reads a snippet", () => {
		const window = { start: new Date("2026-10-16T00:00:00Z"), end: NOW } as Window;
		for (const q of [learningEventsQuery("cfg_a", window), learningVulnsQuery("cfg_a", window)]) {
			expect(q).toContain("database_config_id = 'cfg_a'");
			expect(q).not.toContain("snippet");
			expect(q).not.toContain("input_key");
		}
		expect(() => learningEventsQuery("cfg' OR 1=1", window)).toThrow();
		expect(learningRoutesQuery("db.otel_traces")).toContain("{apps:Array(String)}");
		expect(() => learningHostsQuery("db.otel_traces; DROP")).toThrow();
	});
});

describe("custom rule decisions in the queue", () => {
	it("reads back a custom rule change and leaves the settings alone on undo", () => {
		const change = storedQueueChange({ kind: "custom_rule", ruleId: "learn-m-abc", expression: "true", added: true });
		expect(change).toEqual({ kind: "custom_rule", ruleId: "learn-m-abc", expression: "true", added: true });
		expect(changesSettings(change)).toBe(false);
		const settings = defaultRaspSettings("orders-api");
		expect(undoQueueChange(settings, change)).toEqual({ settings, conflict: false, handOver: [] });
		expect(storedQueueChange({ kind: "custom_rule", ruleId: 1 })).toEqual({ kind: "none" });
	});
});

describe("review fixes: fail closed on doubtful evidence", () => {
	it("never pre-fills an outbound host from spans, and shows no candidates when the app had any SSRF signal", () => {
		const hosts = [{ app: "orders-api", host: "attacker.example.net", calls: 9000, days: 9 }];
		const out = run(obs({ events: [group()], hosts }));
		expect(out[0].proposal).toEqual({ kind: "allow", list: "outboundHosts", value: null });
		const ssrfElsewhere = group({ attack: "ssrf", rule: "ssrf.internal", route: "/proxy", events: 1, days: 1 });
		const flagged = run(obs({ events: [group(), ssrfElsewhere], hosts }));
		expect(flagged[0].evidence.candidates).toBeUndefined();
		const vulnElsewhere = run(obs({ events: [group()], hosts, vulns: [{ app: "orders-api", route: "/proxy", rule: "vuln.ssrf_host", sink: "fetch", count: 1 }] }));
		expect(vulnElsewhere[0].evidence.candidates).toBeUndefined();
	});

	it("flags routes from the separate attack-presence read, not only the ranked groups", () => {
		const flags = [{ app: "orders-api", route: "/jobs/run", attack: "command_injection" as const, rule: "cmdi.userinput" }];
		const shell = group({ attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run" });
		expect(run(obs({ events: [shell], flags })).filter((s) => s.kind === "allow")).toEqual([]);
		// The list's own rule in the presence read does not flag its route; a sibling rule of the same type does.
		const own = [{ app: "orders-api", route: "/jobs/run", attack: "shell_spawn" as const, rule: "shell_spawn.shell" }];
		expect(run(obs({ events: [shell], flags: own })).filter((s) => s.kind === "allow")).toHaveLength(1);
		const sibling = [{ app: "orders-api", route: "/jobs/run", attack: "shell_spawn" as const, rule: "shell_spawn.download_exec" }];
		expect(run(obs({ events: [shell], flags: sibling })).filter((s) => s.kind === "allow")).toEqual([]);
	});

	it("suggests no allow entry when attack presence or IAST could not be read in full", () => {
		const shell = group({ attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run" });
		expect(run(obs({ events: [shell], complete: { events: true, flags: false, vulns: true, routes: true } }))).toEqual([]);
		expect(run(obs({ events: [shell], complete: { events: true, flags: true, vulns: false, routes: true } }))).toEqual([]);
	});

	it("suggests no method guard when normal traffic was truncated", () => {
		const routes = [{ app: "orders-api", route: "/api/orders/:id", method: "GET", requests: 4000, days: 14 }];
		const attack = group({ attack: "sql_injection", rule: "sqli.userinput", events: 3, days: 1, methods: ["PUT"] });
		expect(run(obs({ events: [attack], routes })).filter((s) => s.kind === "rule")).toHaveLength(1);
		expect(run(obs({ events: [attack], routes, complete: { events: true, flags: true, vulns: true, routes: false } })).filter((s) => s.kind === "rule")).toEqual([]);
	});

	it("counts only monitored days and monitored recency toward a block suggestion", () => {
		const sqli = group({ attack: "sql_injection", rule: "sqli.userinput", events: 100, blocked: 40, days: 8, monitoredDays: 1 });
		expect(run(obs({ events: [sqli] }))).toEqual([]);
		const stale = group({ attack: "sql_injection", rule: "sqli.userinput", events: 100, blocked: 10, days: 8, monitoredDays: 8, monitoredLastSeen: "2026-10-20T00:00:00.000Z" });
		expect(run(obs({ events: [stale] }))).toEqual([]);
		const ok = group({ attack: "sql_injection", rule: "sqli.userinput", events: 100, blocked: 10, days: 8, monitoredDays: 8 });
		expect(run(obs({ events: [ok] }))).toHaveLength(1);
	});

	it("does not suggest first-sink rules: finding rules only run after a built-in finding", () => {
		const routes = [{ app: "orders-api", route: "/health", method: "GET", requests: 9000, days: 14 }];
		const attack = group({ attack: "sql_injection", rule: "sqli.userinput", events: 3, days: 1 });
		expect(run(obs({ events: [attack], routes })).filter((s) => s.kind === "rule")).toEqual([]);
		expect(storedProposal({ kind: "rule", template: "first_sink", ruleId: "x", name: "x", expression: "true", action: "alert" })).toBeNull();
	});
});
