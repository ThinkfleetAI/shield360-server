/**
 * @jest-environment node
 *
 * SHIELD: RASP decision queue — the pure parts: a decision request is
 * checked before anything is written; each decision maps to exactly one
 * change of the app's settings (and the signed config carries it); undo puts
 * back only what the decision changed; route patches are well-formed virtual
 * patches; the grouping query is tenant-scoped, monitored-only and reads a
 * snippet only when asked.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
import { raspConfigBody, DEFAULT_RULES } from "@/lib/security/rasp/config";
import {
	allowListFor,
	applyQueueDecision,
	isActiveDecision,
	parseQueueDecision,
	raspQueueQuery,
	storedQueueChange,
	undoQueueChange,
	type QueueDecisionInput,
} from "@/lib/security/rasp/queue";
import { MAX_ROUTE_PATCHES, buildRoutePatch, routePathPattern, storedRoutePatches } from "@/lib/security/rasp/route-patches";
import { settingsOfRow } from "@/lib/security/rasp/settings";
import { defaultRaspSettings, type RaspSettings } from "@/lib/security/rasp/types";

const KEY = { app: "orders-api", attack: "sql_injection", rule: "sqli.userinput", route: "/api/orders/:id" };
const input = (over: Partial<QueueDecisionInput> = {}): QueueDecisionInput => ({
	app: "orders-api",
	attack: "sql_injection",
	rule: "sqli.userinput",
	route: "/api/orders/:id",
	action: "block",
	methods: [],
	markers: [],
	enforce: false,
	note: "",
	...over,
});
const settings = (over: Partial<RaspSettings> = {}): RaspSettings => ({ ...defaultRaspSettings("orders-api"), ...over });

describe("parseQueueDecision", () => {
	it.each([
		["a non-object body", "nope", "malformed"],
		["an array body", [KEY], "malformed"],
		["a bad app", { ...KEY, app: "x' OR 1=1", action: "block" }, "app"],
		["an unknown attack type", { ...KEY, attack: "made_up", action: "block" }, "attack"],
		["a rule of another attack type", { ...KEY, rule: "cmdi.userinput", action: "block" }, "rule"],
		["a route that is not a template", { ...KEY, route: "/a b", action: "block" }, "route"],
		["a route that is not text", { ...KEY, route: 3, action: "block" }, "route"],
		["an unknown action", { ...KEY, action: "delete" }, "action"],
		["a snooze without days", { ...KEY, action: "snooze" }, "days"],
		["a snooze too long", { ...KEY, action: "snooze", days: 91 }, "days"],
		["a fractional snooze", { ...KEY, action: "snooze", days: 1.5 }, "days"],
		["a bad method", { ...KEY, action: "patch", methods: ["G ET"] }, "methods"],
		["too many markers", { ...KEY, action: "patch", markers: Array.from({ length: 11 }, (_, i) => `m${i}`) }, "markers"],
		["a marker with a control character", { ...KEY, action: "patch", markers: ["a\u0000b"] }, "markers"],
		["a long note", { ...KEY, action: "block", note: "x".repeat(501) }, "note"],
		["a non-text allow value", { ...KEY, action: "false_positive", value: 3 }, "value"],
	])("refuses %s", (_label, body, error) => {
		expect(parseQueueDecision(body)).toEqual({ ok: false, error });
	});

	it("accepts a patch with its methods, markers and enforcement (off unless asked)", () => {
		const parsed = parseQueueDecision({ ...KEY, action: "patch", methods: ["post", "GET", "GET"], markers: [" union ", ""], enforce: true });
		expect(parsed).toEqual({ ok: true, input: expect.objectContaining({ action: "patch", methods: ["POST", "GET"], markers: ["union"], enforce: true }) });
		expect(parseQueueDecision({ ...KEY, action: "patch" })).toMatchObject({ ok: true, input: { enforce: false } });
	});

	it("accepts an empty route (events outside a request)", () => {
		expect(parseQueueDecision({ ...KEY, route: "", action: "snooze", days: 7 })).toMatchObject({ ok: true, input: { route: "", days: 7 } });
	});
});

describe("applyQueueDecision", () => {
	it("block: turns on blocking for that attack type only, recording what it was", () => {
		const current = settings({ attacks: { ssrf: "off" } });
		const applied = applyQueueDecision(current, input(), "t");
		expect(applied).toMatchObject({ ok: true, action: "block", change: { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" } });
		if (!applied.ok) throw new Error();
		expect(applied.settings.attacks).toEqual({ ssrf: "off", sql_injection: "block" });
		expect(applied.settings.mode).toBe("monitor");
		expect(current.attacks).toEqual({ ssrf: "off" });
		expect(raspConfigBody(applied.settings, { managed: true, storesContent: false }).attacks).toEqual({ ssrf: "off", sql_injection: "block" });
	});

	it("block: refused for attack types that never block", () => {
		expect(applyQueueDecision(settings(), input({ attack: "xss", rule: "xss.reflected" }), "t")).toEqual({ ok: false, refusal: "never_blocks" });
		expect(applyQueueDecision(settings(), input({ attack: "baseline", rule: "baseline.running_as_root" }), "t")).toEqual({ ok: false, refusal: "never_blocks" });
	});

	it("patch: adds a route-scoped virtual patch the signed config carries after the built-in ones", () => {
		const applied = applyQueueDecision(settings(), input({ action: "patch", methods: ["GET"], markers: ["union select"], enforce: true }), "Route patch");
		if (!applied.ok) throw new Error(applied.refusal);
		const patch = applied.settings.patches![0];
		expect(patch).toMatchObject({
			id: expect.stringMatching(/^vp\.route\.[a-f0-9]{12}$/),
			action: "block",
			match: [
				{ target: "method", op: "equals", values: ["GET"] },
				{ target: "path", op: "regex", value: "^/api/orders/[^/]+/?$" },
				{ target: "request", op: "contains_any", values: ["union select"], ignoreCase: true },
			],
		});
		expect(applied.change).toEqual({ kind: "patch", patchId: patch.id, added: true, enforced: true, virtualPatchModeBefore: null });
		expect(applied.settings.attacks.virtual_patch).toBe("block");
		const body = raspConfigBody(applied.settings, { managed: true, storesContent: false });
		expect(body.rules).toEqual([...DEFAULT_RULES.rules, patch]);
		expect(body.attacks.virtual_patch).toBe("block");
	});

	it("patch: the same route twice adds nothing; enforcement is left alone when not asked or already blocking", () => {
		const first = applyQueueDecision(settings(), input({ action: "patch" }), "t");
		if (!first.ok) throw new Error();
		expect(first.settings.attacks.virtual_patch).toBeUndefined();
		const again = applyQueueDecision(first.settings, input({ action: "patch", enforce: true }), "t");
		if (!again.ok) throw new Error();
		expect(again.settings.patches).toHaveLength(1);
		expect(again.change).toMatchObject({ kind: "patch", added: false });
		const blocking = applyQueueDecision(settings({ mode: "block" }), input({ action: "patch", enforce: true }), "t");
		expect(blocking.ok && blocking.change).toEqual({ kind: "patch", patchId: expect.any(String), added: true, enforced: true });
	});

	it("patch: needs a route, and an app holds a bounded number", () => {
		expect(applyQueueDecision(settings(), input({ action: "patch", route: "" }), "t")).toEqual({ ok: false, refusal: "no_route" });
		const full = Array.from({ length: MAX_ROUTE_PATCHES }, (_, i) => buildRoutePatch({ app: "orders-api", route: `/r${i}`, methods: [], markers: [], title: "t" }));
		expect(applyQueueDecision(settings({ patches: full }), input({ action: "patch" }), "t")).toEqual({ ok: false, refusal: "too_many_patches" });
	});

	it.each([
		["shell_spawn", "shell_spawn.shell", "commands", "git", "git"],
		["outbound", "outbound.not_allowed", "outboundHosts", "API.Example.com", "api.example.com"],
		["path_traversal", "path.outside_root", "fileRoots", "/srv/app/uploads", "/srv/app/uploads"],
	] as const)("false positive on %s: adds the entry to allow.%s", (attack, rule, list, value, stored) => {
		expect(allowListFor(attack, rule)).toBe(list);
		const applied = applyQueueDecision(settings(), input({ action: "false_positive", attack, rule, value }), "t");
		expect(applied).toMatchObject({ ok: true, action: "allow", change: { kind: "allow", list, value: stored, added: true } });
		if (!applied.ok) throw new Error();
		expect(applied.settings.allow[list]).toEqual([stored]);
		expect(raspConfigBody(applied.settings, { managed: true, storesContent: false }).allow[list]).toEqual([stored]);
	});

	it("false positive without an allow-list (or without an entry) is a dismissal that changes nothing", () => {
		const current = settings();
		const applied = applyQueueDecision(current, input({ action: "false_positive" }), "t");
		expect(applied).toMatchObject({ ok: true, action: "dismiss", change: { kind: "none" } });
		expect(applied.ok && applied.settings).toBe(current);
		expect(applyQueueDecision(current, input({ action: "false_positive", attack: "outbound", rule: "outbound.not_allowed" }), "t")).toMatchObject({ action: "dismiss" });
	});

	it("false positive: refuses an entry the rule cannot take, or one that is not valid", () => {
		expect(applyQueueDecision(settings(), input({ action: "false_positive", value: "x" }), "t")).toEqual({ ok: false, refusal: "allow_not_applicable" });
		expect(applyQueueDecision(settings(), input({ action: "false_positive", attack: "shell_spawn", rule: "shell_spawn.shell", value: "/bin/sh" }), "t")).toEqual({ ok: false, refusal: "allow_invalid" });
		expect(applyQueueDecision(settings(), input({ action: "false_positive", attack: "path_traversal", rule: "path.outside_root", value: "/srv/../etc" }), "t")).toEqual({ ok: false, refusal: "allow_invalid" });
		const full = settings({ allow: { commands: Array.from({ length: 100 }, (_, i) => `c${i}`), outboundHosts: [], fileRoots: [] } });
		expect(applyQueueDecision(full, input({ action: "false_positive", attack: "shell_spawn", rule: "shell_spawn.shell", value: "git" }), "t")).toEqual({ ok: false, refusal: "allow_full" });
	});

	it("snooze: changes nothing and ends after the days asked", () => {
		const now = new Date("2026-10-30T00:00:00Z");
		const applied = applyQueueDecision(settings(), input({ action: "snooze", days: 7 }), "t", now);
		expect(applied).toMatchObject({ ok: true, action: "snooze", change: { kind: "none" }, snoozeUntil: new Date("2026-11-06T00:00:00Z") });
		expect(isActiveDecision({ action: "snooze", undoneAt: null, snoozeUntil: new Date("2026-11-06T00:00:00Z") }, now)).toBe(true);
		expect(isActiveDecision({ action: "snooze", undoneAt: null, snoozeUntil: new Date("2026-11-06T00:00:00Z") }, new Date("2026-11-07T00:00:00Z"))).toBe(false);
		expect(isActiveDecision({ action: "block", undoneAt: now, snoozeUntil: null }, now)).toBe(false);
	});
});

describe("undoQueueChange", () => {
	it("puts back the attack type's earlier mode, or removes it", () => {
		const blocked = settings({ attacks: { sql_injection: "block", ssrf: "off" } });
		expect(undoQueueChange(blocked, { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" }).settings.attacks).toEqual({ ssrf: "off" });
		expect(undoQueueChange(blocked, { kind: "attack_mode", attack: "sql_injection", before: "off", after: "block" }).settings.attacks).toEqual({ sql_injection: "off", ssrf: "off" });
	});

	it("refuses when a later edit changed the same value", () => {
		const edited = settings({ attacks: { sql_injection: "monitor" } });
		expect(undoQueueChange(edited, { kind: "attack_mode", attack: "sql_injection", before: null, after: "block" })).toEqual({ settings: edited, conflict: true, handOver: [] });
	});

	it("removes the patch it added and the enforcement it turned on; an entry it added, not one already there", () => {
		const applied = applyQueueDecision(settings(), input({ action: "patch", enforce: true }), "t");
		if (!applied.ok) throw new Error();
		const undone = undoQueueChange(applied.settings, applied.change);
		expect(undone.conflict).toBe(false);
		expect(undone.settings.patches).toBeUndefined();
		expect(undone.settings.attacks).toEqual({});
		const allowed = settings({ allow: { commands: ["git", "make"], outboundHosts: [], fileRoots: [] } });
		expect(undoQueueChange(allowed, { kind: "allow", list: "commands", value: "make", added: true }).settings.allow.commands).toEqual(["git"]);
		expect(undoQueueChange(allowed, { kind: "allow", list: "commands", value: "make", added: false }).settings.allow.commands).toEqual(["git", "make"]);
	});

	it("reads a stored change defensively", () => {
		expect(storedQueueChange(null)).toEqual({ kind: "none" });
		expect(storedQueueChange({ kind: "attack_mode", attack: "made_up", after: "block" })).toEqual({ kind: "none" });
		expect(storedQueueChange({ kind: "allow", list: "__proto__", value: "x" })).toEqual({ kind: "none" });
		expect(storedQueueChange({ kind: "attack_mode", attack: "ssrf", before: "weird", after: "block" })).toEqual({ kind: "attack_mode", attack: "ssrf", before: null, after: "block" });
	});
});

describe("route patches", () => {
	it.each([
		["/api/orders/:id", "^/api/orders/[^/]+/?$"],
		["/users/{userId}/files", "^/users/[^/]+/files/?$"],
		["/blog/[slug]", "^/blog/[^/]+/?$"],
		["/docs/[...path]", "^/docs/.*/?$"],
		["/static/*", "^/static/.*/?$"],
		["/a.b/c+d/(x)", "^/a\\.b/c\\+d/\\(x\\)/?$"],
		["/", "^/$"],
		["/search?q=1", "^/search/?$"],
	])("%s becomes %s", (route, pattern) => {
		expect(routePathPattern(route)).toBe(pattern);
		expect(() => new RegExp(pattern)).not.toThrow();
		expect(pattern).not.toMatch(/\(\?<?[=!]|\\[1-9]/);
	});

	it("matches the route's paths and nothing else", () => {
		const re = new RegExp(routePathPattern("/api/orders/:id"));
		expect(re.test("/api/orders/42")).toBe(true);
		expect(re.test("/api/orders/42/")).toBe(true);
		expect(re.test("/api/orders")).toBe(false);
		expect(re.test("/api/orders/42/items")).toBe(false);
		expect(re.test("/x/api/orders/42")).toBe(false);
	});

	it("drops stored patches that are not ones the queue makes", () => {
		const good = buildRoutePatch({ app: "a", route: "/x", methods: ["GET"], markers: [], title: "t" });
		const stored = storedRoutePatches([good, good, { ...good, id: "vp.react2shell" }, { ...good, id: "vp.route.aaaaaaaaaaaa", match: [{ target: "body", op: "regex", value: "x" }] }, null, "x"]);
		expect(stored).toEqual([good]);
		expect(storedRoutePatches("nope")).toEqual([]);
	});

	it("a stored row's patches reach the settings only when there are some", () => {
		const row = { app: "a", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [] };
		expect(settingsOfRow({ ...row, patches: [] }).patches).toBeUndefined();
		const good = buildRoutePatch({ app: "a", route: "/x", methods: [], markers: [], title: "t" });
		expect(settingsOfRow({ ...row, patches: [good] }).patches).toEqual([good]);
		expect(raspConfigBody(settingsOfRow({ ...row, patches: [] }), { managed: true, storesContent: false }).rules).toBe(DEFAULT_RULES.rules);
		expect(raspConfigBody(settingsOfRow({ ...row, patches: [good] }), { managed: false, storesContent: false }).rules).toBeNull();
	});
});

describe("raspQueueQuery", () => {
	const window = { start: new Date("2026-10-20T00:00:00Z"), end: new Date("2026-10-27T00:00:00Z") };
	it("reads monitored events of the tenant only, grouped by app, attack type, rule and route", () => {
		const q = raspQueueQuery("cfg_a", window, { withSnippet: false });
		expect(q).toContain("'cfg_a'");
		expect(q).toContain("decision = 'monitored'");
		expect(q).toContain("GROUP BY app, attack, rule, route");
		expect(q).not.toContain("snippet");
		expect(q).not.toContain("{app:String}");
	});
	it("binds the app and reads a snippet only when asked", () => {
		const q = raspQueueQuery("cfg_a", window, { app: "orders-api", withSnippet: true });
		expect(q).toContain("app = {app:String}");
		expect(q).not.toContain("orders-api");
		expect(q).toContain("snippet_expires_at > now()");
	});
	it("refuses a tenant id that is not one", () => {
		expect(() => raspQueueQuery("x' OR 1=1", window, { withSnippet: false })).toThrow();
	});
});

describe("review fixes", () => {
	const decide = (current: RaspSettings, over: Partial<QueueDecisionInput>) => {
		const applied = applyQueueDecision(current, input(over), "t");
		if (!applied.ok) throw new Error(applied.refusal);
		return applied;
	};

	it("undoing one of two block decisions on an attack type keeps blocking, and the other inherits the earlier mode", () => {
		const a = decide(settings(), { route: "/a" });
		const b = decide(a.settings, { route: "/b" });
		expect(b.change).toMatchObject({ before: "block" });
		const undoneA = undoQueueChange(b.settings, a.change, [{ id: "b", change: b.change }]);
		expect(undoneA.conflict).toBe(false);
		expect(undoneA.settings.attacks.sql_injection).toBe("block");
		expect(undoneA.handOver).toEqual([{ id: "b", change: { ...b.change, before: null } }]);
		const undoneB = undoQueueChange(undoneA.settings, undoneA.handOver[0].change, []);
		expect(undoneB.settings.attacks.sql_injection).toBeUndefined();
	});

	it("undoing one of two enforced route patches keeps the virtual_patch mode the other needs", () => {
		const a = decide(settings(), { action: "patch", route: "/a", enforce: true });
		const b = decide(a.settings, { action: "patch", route: "/b", enforce: true });
		const undoneA = undoQueueChange(b.settings, a.change, [{ id: "b", change: b.change }]);
		expect(undoneA.settings.attacks.virtual_patch).toBe("block");
		expect(undoneA.settings.patches!.map((p) => p.id)).toEqual([(b.change as { patchId: string }).patchId]);
		expect(undoneA.handOver[0].change).toMatchObject({ kind: "patch", virtualPatchModeBefore: null });
		const undoneB = undoQueueChange(undoneA.settings, undoneA.handOver[0].change, []);
		expect(undoneB.settings.attacks.virtual_patch).toBeUndefined();
		expect(undoneB.settings.patches).toBeUndefined();
	});

	it("undoing a patch another decision shares keeps the patch and hands it on", () => {
		const a = decide(settings(), { action: "patch" });
		const b = decide(a.settings, { action: "patch", attack: "command_injection", rule: "cmdi.userinput" });
		expect(b.change).toMatchObject({ added: false });
		const undoneA = undoQueueChange(b.settings, a.change, [{ id: "b", change: b.change }]);
		expect(undoneA.settings.patches).toHaveLength(1);
		expect(undoneA.handOver[0].change).toMatchObject({ added: true });
	});

	it("a patch with other markers on the same route is a patch of its own", () => {
		const a = decide(settings(), { action: "patch", markers: ["alpha"] });
		const b = decide(a.settings, { action: "patch", markers: ["beta"] });
		expect(b.change).toMatchObject({ added: true });
		expect(b.settings.patches).toHaveLength(2);
		expect(b.settings.patches![1].match).toContainEqual({ target: "request", op: "contains_any", values: ["beta"], ignoreCase: true });
	});

	it("refuses markers that hold a credential", () => {
		expect(parseQueueDecision({ ...KEY, action: "patch", markers: ["token=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] })).toEqual({ ok: false, error: "marker_secret" });
	});

	it("does not raise the virtual_patch mode unless asked", () => {
		expect(parseQueueDecision({ ...KEY, action: "patch" })).toMatchObject({ ok: true, input: { enforce: false } });
		expect(parseQueueDecision({ ...KEY, action: "patch", enforce: true })).toMatchObject({ ok: true, input: { enforce: true } });
	});
});
