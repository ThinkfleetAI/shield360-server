/**
 * @jest-environment node
 *
 * SHIELD: behavior profiles — the shared rules: what a shape may be (the SDK
 * contract's examples, sdk/rasp/README.md "Behavior profiles"), the known-bad
 * shapes never learned, the learning plan (window, known-bad exclusion,
 * version relearn, the 5000 limit), the signed `behavior` field and its
 * limits, admin decision parsing, report parsing and the event check.
 */
import {
	BEHAVIOR_LIMITS,
	behaviorPhase,
	behaviorRouteOf,
	defaultBehaviorState,
	isBehaviorShape,
	knownBadReason,
	parseBehaviorDecision,
	planBehaviorLearning,
	signedBehavior,
	signedBehaviorMode,
	startsRelearn,
	type BehaviorObservationRow,
	type BehaviorState,
} from "@/lib/security/rasp/behavior";
import { parseBehaviorReport } from "@/lib/security/rasp/behavior-ingest";
import { withBehavior, raspConfigBody } from "@/lib/security/rasp/config";
import { checkRaspEvent } from "@/lib/security/rasp/events";
import { storedQueueChange, canBlockFrom } from "@/lib/security/rasp/queue";
import { RASP_ATTACK_TYPES, RASP_MODE_ATTACK_TYPES, RULE_PREFIX, defaultRaspSettings } from "@/lib/security/rasp/types";

jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/security/patch-feed/effective", () => ({ getSdkPatchRules: () => [] }));

const NOW = new Date("2026-11-23T12:00:00Z");
const DAY = 86_400_000;
const app = (v: string | unknown) => (typeof v === "string" && /^[a-z0-9-]+$/.test(v) ? v : null);

const state = (over: Partial<BehaviorState> = {}): BehaviorState => ({ ...defaultBehaviorState("orders-api"), ...over });
const obs = (category: BehaviorObservationRow["category"], shape: string, over: Partial<BehaviorObservationRow> = {}): BehaviorObservationRow => ({
	route: "/orders/:id",
	category,
	shape,
	count: 10,
	firstSeen: new Date(NOW.getTime() - 10 * DAY),
	lastSeen: NOW,
	firstVersion: "1.0.0",
	...over,
});

describe("the attack type", () => {
	it("is known everywhere with rule prefix behavior, and has no mode of its own in the settings forms", () => {
		expect(RASP_ATTACK_TYPES).toContain("novel_behavior");
		expect(RULE_PREFIX.novel_behavior).toBe("behavior");
		expect(RASP_MODE_ATTACK_TYPES).not.toContain("novel_behavior");
		expect(canBlockFrom("novel_behavior", "app")).toBe(false);
	});
});

describe("shapes", () => {
	it("accepts every shape form the SDK contract names", () => {
		const ok: [Parameters<typeof isBehaviorShape>[0], string][] = [
			["process", "sh"],
			["process", "curl"],
			["process", "*"],
			["file", "write:/app/uploads/*.png"],
			["file", "write:tmp:/upload-*/part.bin"],
			["file", "read:/app/node_modules/x/lib/**/index.js"],
			["file", "read:/a/b/c/d/**/x.js"],
			["file", "read:C:/app/logs/app-*.log"],
			["outbound", "api.stripe.com:443"],
			["outbound", "ip:10.1.2.0/24:443"],
			["outbound", "ip:2001:db8:1::/48:80"],
			["outbound", "*.tenant.example.com:443"],
			["sql", "select:3f2a9c1b4d5e6f70"],
			["sql", "other:0123456789abcdef"],
			["deser", "yaml"],
			["deser", "yaml:js/function"],
			["deser", "node_serialize:function"],
			["deser", "java:org.apache.commons.collections.map.LazyMap"],
			["module", "lodash/fp/map"],
			["module", "./plugins/*.js"],
		];
		for (const [category, shape] of ok) expect([category, shape, isBehaviorShape(category, shape)]).toEqual([category, shape, true]);
	});

	it("refuses anything else: too long, control characters, raw SQL", () => {
		expect(isBehaviorShape("process", "a".repeat(201))).toBe(false);
		expect(isBehaviorShape("process", "")).toBe(false);
		expect(isBehaviorShape("file", "read:/a\n/b")).toBe(false);
		expect(isBehaviorShape("file", " leading")).toBe(false);
		expect(isBehaviorShape("sql", "SELECT * FROM users WHERE id = 1")).toBe(false);
		expect(isBehaviorShape("sql", "select:3f2a")).toBe(false);
		// A hand-written SQL prefix only where asked for.
		expect(isBehaviorShape("sql", "select:*")).toBe(false);
		expect(isBehaviorShape("sql", "select:*", { prefix: true })).toBe(true);
	});

	it("keeps routes as *, - or a template; empty is outside requests", () => {
		expect(behaviorRouteOf("")).toBe("-");
		expect(behaviorRouteOf(undefined)).toBe("-");
		expect(behaviorRouteOf("*")).toBe("*");
		expect(behaviorRouteOf("-")).toBe("-");
		expect(behaviorRouteOf("/orders/:id")).toBe("/orders/:id");
		expect(behaviorRouteOf("orders")).toBeNull();
		expect(behaviorRouteOf(5)).toBeNull();
	});
});

describe("known-bad shapes", () => {
	it("flags shells and network tools, also as the inner words of a shell line", () => {
		for (const s of ["sh", "bash", "cmd", "powershell", "pwsh"]) expect(knownBadReason("process", s)).toBe("shell");
		for (const s of ["curl", "wget", "nc", "ncat"]) expect(knownBadReason("process", s)).toBe("network_tool");
		expect(knownBadReason("process", "git")).toBeNull();
	});

	it("flags scripts and executables written into a web root, never reads", () => {
		expect(knownBadReason("file", "write:/var/www/html/uploads/*.php")).toBe("script_write");
		expect(knownBadReason("file", "write:/app/public/shell.jsp")).toBe("script_write");
		expect(knownBadReason("file", "read:/var/www/html/index.php")).toBeNull();
		expect(knownBadReason("file", "write:/app/uploads/*.png")).toBeNull();
		expect(knownBadReason("file", "write:tmp:/x/run.sh")).toBeNull();
	});

	it("flags the cloud metadata address", () => {
		expect(knownBadReason("outbound", "ip:169.254.169.0/24:80")).toBe("metadata");
		expect(knownBadReason("outbound", "metadata.google.internal:80")).toBe("metadata");
		expect(knownBadReason("outbound", "api.stripe.com:443")).toBeNull();
	});
});

describe("phase and signed mode", () => {
	it("is off, then learning (day N of M) until the profile is built, then the admin's mode", () => {
		expect(behaviorPhase(state(), NOW)).toEqual({ phase: "off" });
		expect(signedBehaviorMode(state(), NOW)).toBe("off");
		const learning = state({ mode: "block", learningStartedAt: new Date(NOW.getTime() - 2.5 * DAY), learningUntil: new Date(NOW.getTime() + 11.5 * DAY) });
		expect(behaviorPhase(learning, NOW)).toEqual({ phase: "learning", day: 3, days: 14 });
		expect(signedBehaviorMode(learning, NOW)).toBe("learn");
		const built = { ...learning, profileBuiltAt: NOW };
		expect(behaviorPhase(built, NOW)).toEqual({ phase: "enforcing", mode: "block" });
		expect(signedBehaviorMode(built, NOW)).toBe("block");
	});

	it("relearns a new version in monitor at most (nothing new blocked), then enforces again", () => {
		const s = state({ mode: "block", profileBuiltAt: NOW, relearnVersion: "1.6.0", relearnStartedAt: NOW, relearnUntil: new Date(NOW.getTime() + 3 * DAY) });
		expect(behaviorPhase(s, NOW)).toEqual({ phase: "relearning", version: "1.6.0", day: 1, days: 3 });
		expect(signedBehaviorMode(s, NOW)).toBe("monitor");
		expect(signedBehaviorMode(s, new Date(NOW.getTime() + 4 * DAY))).toBe("block");
	});

	it("starts a relearn only for a new version of an app that has a profile", () => {
		expect(startsRelearn(state({ mode: "monitor", profileBuiltAt: NOW, appVersion: "1.5.0" }), "1.6.0")).toBe(true);
		expect(startsRelearn(state({ mode: "monitor", profileBuiltAt: NOW, appVersion: "1.5.0" }), "1.5.0")).toBe(false);
		expect(startsRelearn(state({ mode: "monitor", profileBuiltAt: NOW, appVersion: "" }), "1.6.0")).toBe(false);
		expect(startsRelearn(state({ mode: "monitor", appVersion: "1.5.0" }), "1.6.0")).toBe(false);
		expect(startsRelearn(state({ mode: "off", profileBuiltAt: NOW, appVersion: "1.5.0" }), "1.6.0")).toBe(false);
	});
});

describe("the learning plan", () => {
	const learning = state({ mode: "monitor", learningStartedAt: new Date(NOW.getTime() - 14 * DAY), learningUntil: new Date(NOW.getTime() - 1000), appVersion: "1.5.0" });

	it("waits for the window", () => {
		expect(planBehaviorLearning({ ...learning, learningUntil: new Date(NOW.getTime() + DAY) }, [obs("process", "git")], new Set(), 0, NOW)).toEqual({ kind: "none" });
	});

	it("learns every observed shape after the window, sending known-bad shapes to review", () => {
		const plan = planBehaviorLearning(learning, [obs("process", "git"), obs("process", "curl"), obs("outbound", "ip:169.254.169.0/24:80"), obs("file", "write:/app/uploads/*.png")], new Set(), 0, NOW);
		expect(plan.kind).toBe("learn");
		if (plan.kind !== "learn") return;
		const byShape = Object.fromEntries(plan.entries.map((e) => [e.shape, `${e.status}/${e.source}`]));
		expect(byShape).toEqual({ git: "allowed/learned", curl: "review/known_bad", "ip:169.254.169.0/24:80": "review/known_bad", "write:/app/uploads/*.png": "allowed/learned" });
	});

	it("skips shapes that already have an entry, and stops at the signed limit", () => {
		const existing = new Set([JSON.stringify(["/orders/:id", "process", "git"])]);
		const plan = planBehaviorLearning(learning, [obs("process", "git"), obs("module", "lodash"), obs("module", "zod")], existing, BEHAVIOR_LIMITS.signedShapes - 1, NOW);
		if (plan.kind !== "learn") throw new Error(plan.kind);
		expect(plan.entries.map((e) => e.shape)).toHaveLength(1);
		expect(plan.truncated).toBe(1);
	});

	it("goes on learning a day at a time when nothing was reported", () => {
		const plan = planBehaviorLearning(learning, [], new Set(), 0, NOW);
		expect(plan).toEqual({ kind: "extend", learningUntil: new Date(NOW.getTime() + DAY) });
	});

	it("after a relearn adds only the shapes first seen since it began, recorded as relearned after the version", () => {
		const s = state({ mode: "block", profileBuiltAt: new Date(NOW.getTime() - 30 * DAY), relearnVersion: "1.6.0", relearnStartedAt: new Date(NOW.getTime() - 3 * DAY), relearnUntil: new Date(NOW.getTime() - 1000) });
		const plan = planBehaviorLearning(s, [obs("module", "old-lib", { firstSeen: new Date(NOW.getTime() - 10 * DAY) }), obs("module", "new-lib", { firstSeen: new Date(NOW.getTime() - DAY) }), obs("process", "wget", { firstSeen: new Date(NOW.getTime() - DAY) })], new Set(), 0, NOW);
		expect(plan.kind).toBe("relearn");
		if (plan.kind !== "relearn") return;
		expect(plan.version).toBe("1.6.0");
		expect(plan.entries).toEqual([
			expect.objectContaining({ shape: "new-lib", status: "allowed", source: "relearned", sourceVersion: "1.6.0" }),
			expect.objectContaining({ shape: "wget", status: "review", source: "known_bad" }),
		]);
	});
});

describe("the signed behavior field", () => {
	const on = state({ mode: "block", blockCategories: ["process", "file"], profileBuiltAt: NOW, profileVersion: 7 });

	it("is absent when off", () => {
		expect(signedBehavior(state(), [], NOW)).toBeNull();
	});

	it("groups the profile by route and category, deny by category, and carries the version", () => {
		const body = signedBehavior(
			on,
			[
				{ route: "*", category: "outbound", shape: "api.stripe.com:443", status: "allowed" },
				{ route: "/orders/:id", category: "sql", shape: "select:3f2a9c1b4d5e6f70", status: "allowed" },
				{ route: "*", category: "process", shape: "nc", status: "denied" },
				{ route: "*", category: "sql", shape: "select:0000000000000000", status: "denied" },
				{ route: "/x", category: "process", shape: "curl", status: "review" },
			],
			NOW
		);
		expect(body).toEqual({
			mode: "block",
			block_categories: ["process", "file"],
			profile: { "*": { outbound: ["api.stripe.com:443"] }, "/orders/:id": { sql: ["select:3f2a9c1b4d5e6f70"] } },
			deny: { process: ["nc"] },
			profile_version: "7",
		});
	});

	it("never holds more than 5000 shapes, deny first", () => {
		const many = Array.from({ length: 6000 }, (_, i) => ({ route: "*", category: "module", shape: `m${i}`, status: "allowed" }));
		const body = signedBehavior(on, [...many, { route: "*", category: "process", shape: "nc", status: "denied" }], NOW)!;
		const count = Object.values(body.profile).reduce((n, cats) => n + Object.values(cats).reduce((k, l) => k + (l?.length ?? 0), 0), 0) + Object.values(body.deny).reduce((n, l) => n + (l?.length ?? 0), 0);
		expect(count).toBe(BEHAVIOR_LIMITS.signedShapes);
		expect(body.deny.process).toEqual(["nc"]);
	});

	it("pins attacks.novel_behavior so the SDK does not cap the profile's mode", () => {
		const base = raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false });
		const blocked = withBehavior(base, signedBehavior(on, [], NOW));
		expect(blocked.behavior?.mode).toBe("block");
		expect(blocked.attacks.novel_behavior).toBe("block");
		const learning = withBehavior(base, signedBehavior(state({ mode: "block" }), [], NOW));
		expect(learning.attacks.novel_behavior).toBe("monitor");
		expect(withBehavior(base, null)).toBe(base);
	});
});

describe("admin decisions", () => {
	it("parses each change and refuses malformed ones", () => {
		expect(parseBehaviorDecision(null, app)).toEqual({ ok: false, error: "malformed" });
		expect(parseBehaviorDecision({ app: "Bad App!", op: "reset" }, app)).toEqual({ ok: false, error: "app" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "nuke" }, app)).toEqual({ ok: false, error: "op" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "settings", settings: { mode: "block", blockCategories: ["sql"] } }, app)).toEqual({ ok: false, error: "sql_never_blocks" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "settings", settings: { mode: "block", learningDays: 0 } }, app)).toEqual({ ok: false, error: "learning_days" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "deny", category: "sql", shape: "select:3f2a9c1b4d5e6f70" }, app)).toEqual({ ok: false, error: "sql_never_blocks" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "approve", category: "process", shape: "" }, app)).toEqual({ ok: false, error: "shape" });
		expect(parseBehaviorDecision({ app: "orders-api", op: "remove", entryId: "x" }, app)).toEqual({ ok: false, error: "entry" });
	});

	it("makes a deny app-wide and keeps a manual prefix", () => {
		const deny = parseBehaviorDecision({ app: "orders-api", op: "deny", route: "/orders/:id", category: "process", shape: "nc" }, app);
		expect(deny).toEqual({ ok: true, input: { op: "deny", app: "orders-api", note: "", key: { route: "*", category: "process", shape: "nc" } } });
		const manual = parseBehaviorDecision({ app: "orders-api", op: "manual", route: "/files", category: "file", shape: "read:/app/templates/*", list: "profile" }, app);
		expect(manual.ok && manual.input.op === "manual" && manual.input.key).toEqual({ route: "/files", category: "file", shape: "read:/app/templates/*" });
	});

	it("re-reads a stored behavior change, and anything malformed changes nothing", () => {
		const change = { kind: "behavior", op: "approve", entryId: "e1", key: { route: "*", category: "process", shape: "git" }, before: null, after: { status: "allowed", source: "approved", sourceVersion: "", removed: false } };
		expect(storedQueueChange(change)).toEqual(change);
		expect(storedQueueChange({ kind: "behavior", op: "explode" })).toEqual({ kind: "none" });
	});
});

describe("observation reports", () => {
	const report = (over: Record<string, unknown> = {}) => ({
		app: "orders-api",
		version: "1.5.0",
		environment: "production",
		observations: [
			{ route: "/orders/:id", category: "file", shape: "write:/app/uploads/*.png", count: 41, first_seen: "2026-11-23T10:00:03.120Z" },
			{ route: "-", category: "outbound", shape: "ip:10.1.2.0/24:5432", count: 2, first_seen: "2026-11-23T10:00:03.120Z" },
			{ route: "-", category: "outbound", shape: "ip:2001:db8:1::/48:80", count: 1, first_seen: "2026-11-23T10:00:03.120Z" },
			{ route: "/orders/:id", category: "sql", shape: "select:3f2a9c1b4d5e6f70", count: 3, first_seen: "2026-11-23T10:00:03.120Z" },
		],
		dropped: 0,
		...over,
	});

	it("accepts the contract's report", () => {
		const parsed = parseBehaviorReport(report(), NOW);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.report.observations).toHaveLength(4);
		expect(parsed.report.observations[1].route).toBe("-");
		expect(parsed.report.observations[0].firstSeen.toISOString()).toBe("2026-11-23T10:00:03.120Z");
	});

	it("reads app_version (the app's release) apart from version (the SDK's)", () => {
		const parsed = parseBehaviorReport(report({ app_version: " 2026.11.3 " }), NOW);
		expect(parsed.ok && parsed.report).toMatchObject({ version: "1.5.0", appVersion: "2026.11.3" });
		const none = parseBehaviorReport(report(), NOW);
		expect(none.ok && none.report.appVersion).toBe("");
		expect(parseBehaviorReport(report({ app_version: "release 7 (build 9f3a)" }), NOW).ok).toBe(true);
		for (const app_version of [7, true, ["1"], "x".repeat(65), "a\u0000b"]) {
			expect(parseBehaviorReport(report({ app_version }), NOW)).toEqual({ ok: false, error: "app_version" });
		}
	});

	it("refuses a report with any malformed observation", () => {
		expect(parseBehaviorReport(report({ observations: [{ route: "/x", category: "magic", shape: "x", count: 1 }] }), NOW)).toEqual({ ok: false, error: "category", index: 0 });
		expect(parseBehaviorReport(report({ observations: [{ route: "/x", category: "sql", shape: "SELECT * FROM t", count: 1 }] }), NOW)).toEqual({ ok: false, error: "shape", index: 0 });
		expect(parseBehaviorReport(report({ observations: [{ route: "x", category: "process", shape: "git", count: 1 }] }), NOW)).toEqual({ ok: false, error: "route", index: 0 });
		expect(parseBehaviorReport(report({ observations: [{ route: "/x", category: "process", shape: "git", count: 0 }] }), NOW)).toEqual({ ok: false, error: "count", index: 0 });
		expect(parseBehaviorReport(report({ observations: Array.from({ length: 501 }, () => ({ route: "/x", category: "process", shape: "git", count: 1 })) }), NOW)).toEqual({ ok: false, error: "too_many" });
		expect(parseBehaviorReport(report({ dropped: -1 }), NOW)).toEqual({ ok: false, error: "dropped" });
		expect(parseBehaviorReport(report({ app: "" }), NOW)).toEqual({ ok: false, error: "app" });
	});

	it("refuses a shape that still holds a secret", () => {
		const secretish = "write:/app/" + "AKIA" + "ABCDEFGHIJKLMNOP" + ".txt";
		expect(parseBehaviorReport(report({ observations: [{ route: "/x", category: "file", shape: secretish, count: 1 }] }), NOW)).toEqual({ ok: false, error: "shape", index: 0 });
	});
});

describe("novel_behavior events", () => {
	const raw = (over: Record<string, unknown> = {}) => ({
		"shield360.rasp.event_id": "a".repeat(32),
		"shield360.rasp.app": "orders-api",
		"shield360.rasp.attack": "novel_behavior",
		"shield360.rasp.rule": "behavior.process",
		"shield360.rasp.decision": "monitored",
		"shield360.rasp.sink": "child_process.spawn",
		"shield360.rasp.route": "/orders/:id",
		"shield360.rasp.shape": "curl",
		"shield360.rasp.profile_version": "2026-11-23T10:00:00Z.41",
		...over,
	});

	it("keeps the shape and profile version", () => {
		const checked = checkRaspEvent(raw(), {});
		expect(checked.ok).toBe(true);
		if (!checked.ok) return;
		expect(checked.attrs["shield360.rasp.shape"]).toBe("curl");
		expect(checked.attrs["shield360.rasp.profile_version"]).toBe("2026-11-23T10:00:00Z.41");
	});

	it("refuses one without a valid shape or category rule, and drops a bad profile version", () => {
		expect(checkRaspEvent(raw({ "shield360.rasp.shape": undefined }), {})).toEqual({ ok: false, reason: "shape" });
		expect(checkRaspEvent(raw({ "shield360.rasp.rule": "behavior.magic" }), {})).toEqual({ ok: false, reason: "shape" });
		expect(checkRaspEvent(raw({ "shield360.rasp.rule": "behavior.sql", "shield360.rasp.shape": "SELECT 1" }), {})).toEqual({ ok: false, reason: "shape" });
		const checked = checkRaspEvent(raw({ "shield360.rasp.profile_version": "bad version!" }), {});
		expect(checked.ok && checked.attrs["shield360.rasp.profile_version"]).toBeUndefined();
	});
});
