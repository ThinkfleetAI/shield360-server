/**
 * @jest-environment node
 *
 * SHIELD: runtime protection (RASP) — the platform's side of the contract
 * (sdk/rasp/README.md): the bundled virtual patches are the SDKs' list byte
 * for byte, the advisory matcher, the report's queries (tenant predicate,
 * bound app, never a snippet), the rasp.attack alert, the signed config's
 * body and the ClickHouse tables.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/place", () => ({
	...jest.requireActual("@/lib/alerts/place"),
	alertPlaceOfTenant: jest.fn(async () => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" })),
}));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({ queriesRun: true })) }));

import { readFileSync } from "fs";
import { join } from "path";
import CreateRaspTablesMigration from "@/clickhouse/migrations/create-rasp-tables-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertKinds } from "@/lib/alerts/kinds";
import getMessage from "@/constants/messages";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { COLLECTOR_SCHEMA, RASP_COMPONENTS_SCHEMA, RASP_EVENTS_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getAdvisories } from "@/lib/security/patch-feed/effective";
import { compareVersions, inRange, matchAdvisories, normalisePackage } from "@/lib/security/rasp/advisories";
import { notifyRaspEvents, raspAlertSeverity } from "@/lib/security/rasp/alerts";
import { DEFAULT_RULES, etagMatches, raspConfigBody, raspConfigEtag, raspConfigVersion } from "@/lib/security/rasp/config";
import { checkRaspEvent, ruleBelongsTo } from "@/lib/security/rasp/events";
import { getRaspReport, raspReportQueries } from "@/lib/security/rasp/report";
import { normaliseDecoyPath, parseDeceptionInput, parseRaspSettingsInput, settingsOfRow, storedDeception, withInheritedDecoys } from "@/lib/security/rasp/settings";
import { NEVER_BLOCKS, RASP_ATTACK_TYPES, RASP_DECEPTION_PRESETS, RULE_PREFIX, defaultRaspSettings } from "@/lib/security/rasp/types";

const REPO = join(__dirname, "../../../../../../..");
const WINDOW = { start: new Date("2026-10-22T00:00:00Z"), end: new Date("2026-10-29T00:00:00Z") };

describe("the bundled virtual patches", () => {
	it("are a byte-identical copy of the SDKs' rules/default-rules.json", () => {
		const sdk = readFileSync(join(REPO, "sdk/rasp/rules/default-rules.json"));
		const platform = readFileSync(join(REPO, "src/client/src/lib/security/rasp/default-rules.json"));
		expect(platform.equals(sdk)).toBe(true);
	});

	it("are all virtual_patch rules with their CVEs on the docs page", () => {
		const doc = readFileSync(join(REPO, "docs/latest/shield360/runtime-protection.mdx"), "utf8");
		for (const rule of DEFAULT_RULES.rules) {
			expect(ruleBelongsTo(rule.id, "virtual_patch")).toBe(true);
			expect(doc).toContain(rule.id);
			for (const cve of rule.cves) expect(doc).toContain(cve);
		}
	});

	it("each attack type has a rule prefix and a label", () => {
		const m = getMessage();
		for (const attack of RASP_ATTACK_TYPES) {
			expect(RULE_PREFIX[attack]).toBeTruthy();
			expect(m.RASP_ATTACK_LABELS[attack]).toBeTruthy();
		}
		expect(ruleBelongsTo("sqli.userinput", "sql_injection")).toBe(true);
		expect(ruleBelongsTo("sqli.userinput", "command_injection")).toBe(false);
		expect(ruleBelongsTo("sqli.", "sql_injection")).toBe(false);
	});
});

describe("advisories", () => {
	it("compares versions numerically, pre-releases first", () => {
		expect(compareVersions("14.2.10", "14.2.9")).toBe(1);
		expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
		expect(compareVersions("v2.0", "2.0.0")).toBe(0);
		expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0);
		expect(compareVersions("latest", "1.0.0")).toBeNull();
		expect(inRange("14.2.24", ["14.0.0", "14.2.25"])).toBe(true);
		expect(inRange("14.2.25", ["14.0.0", "14.2.25"])).toBe(false);
		expect(inRange("0.0.4", ["0.0.0", null])).toBe(true);
	});

	it("matches names as their ecosystem writes them", () => {
		expect(normalisePackage("pypi", "PyYAML")).toBe("pyyaml");
		expect(normalisePackage("pypi", "zope.interface")).toBe("zope-interface");
		expect(normalisePackage("nuget", "Newtonsoft.Json")).toBe("newtonsoft.json");
		const found = matchAdvisories([
			{ app: "a", ecosystem: "npm", name: "next", version: "14.2.10" },
			{ app: "a", ecosystem: "npm", name: "next", version: "14.2.25" },
			{ app: "a", ecosystem: "pypi", name: "PyYAML", version: "5.3" },
			{ app: "a", ecosystem: "nuget", name: "newtonsoft.json", version: "13.0.3" },
			{ app: "a", ecosystem: "pypi", name: "next", version: "14.2.10" },
		]);
		expect(found.map((f) => [f.name, f.version, f.advisory])).toEqual([
			["next", "14.2.10", "CVE-2025-29927"],
			["PyYAML", "5.3", "CVE-2020-14343"],
			["PyYAML", "5.3", "CVE-2020-1747"],
		]);
		expect(found[0]).toMatchObject({ fixed: "14.2.25", virtualPatch: "vp.next-middleware-bypass" });
	});

	it("every advisory is well formed, cites a CVE and a reference, and names a known virtual patch", () => {
		const ruleIds = new Set(DEFAULT_RULES.rules.map((r) => r.id));
		for (const a of getAdvisories()) {
			expect(a.id).toMatch(/^CVE-\d{4}-\d{4,7}$/);
			expect(a.references.length).toBeGreaterThan(0);
			for (const ref of a.references) expect(ref).toMatch(/^https:\/\//);
			expect(["npm", "pypi", "go", "nuget", "runtime"]).toContain(a.ecosystem);
			for (const [from, to] of a.ranges) {
				expect(compareVersions(from, from)).toBe(0);
				if (to !== null) expect(compareVersions(from, to)).toBe(-1);
			}
			if (a.virtualPatch) expect(ruleIds.has(a.virtualPatch)).toBe(true);
		}
	});
});

describe("the report", () => {
	it("reads only the tenant's rows, binds the app and never reads a snippet", () => {
		const queries = Object.values(raspReportQueries("cfg_a", WINDOW));
		for (const q of queries) {
			expect(q).toContain(tenantPredicate("cfg_a"));
			expect(q).toContain("{app:String}");
			expect(q).not.toContain("snippet");
			expect(q).not.toContain("input_key");
		}
	});

	it("passes the app as a parameter, never in the query text, and marks a missing table unavailable", async () => {
		(intelligenceDataCollector as jest.Mock).mockImplementation(async ({ query }: { query: string }) =>
			query.includes(COLLECTOR_TABLES.raspComponents) ? { err: "Code: 60. DB::Exception: Table shield360_rasp_components doesn't exist" } : { data: [{ events: 4, blocked: 3, monitored: 1, rules: 2, last_seen: "2026-10-28 11:00:00.000" }], err: null }
		);
		const app = "orders' OR 1=1";
		const report = await getRaspReport("cfg_a", WINDOW, app);
		for (const [arg] of (intelligenceDataCollector as jest.Mock).mock.calls) {
			expect(arg.query).not.toContain(app);
			expect(arg.query_params).toEqual({ app });
		}
		expect(report.summary).toMatchObject({ events: 4, blocked: 3, monitored: 1 });
		expect(report.unavailable).toEqual(["components"]);
		expect(report.components).toBeNull();
	});
});

describe("rasp.attack", () => {
	const row = (over: Record<string, unknown> = {}) => ({ app: "orders-api", attack: "sql_injection", rule: "sqli.userinput", decision: "blocked", sink: "pg.query", route: "/api/orders/:id", count: 2, event_id: "a".repeat(32), snippet: "SNIPPET-MARKER", ...over });

	it("is a known kind with a label", () => {
		expect(alertKinds().find((k) => k.kind === "rasp.attack")).toMatchObject({ source: "event" });
		expect(getMessage().ALERT_KIND_LABELS["rasp.attack"]).toBeTruthy();
	});

	it("groups repeats into one alert per app, attack, rule and decision, without the snippet", async () => {
		await notifyRaspEvents("cfg_a", [row(), row({ count: 3 }), row({ decision: "monitored" })]);
		const calls = (emitAlertEvent as jest.Mock).mock.calls.map(([e]) => e);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({ kind: "rasp.attack", severity: "warning", attributes: { app: "orders-api", attack: "sql_injection", decision: "blocked", count: 5, sink: "pg.query" } });
		expect(calls[1]).toMatchObject({ severity: "critical", attributes: { decision: "monitored" } });
		expect(JSON.stringify(calls)).not.toContain("SNIPPET-MARKER");
	});

	it("rates the pipeline example rule as info", () => {
		expect(raspAlertSeverity(row({ attack: "virtual_patch", rule: "vp.example-test-header" }))).toBe("info");
	});

	it("never throws", async () => {
		(emitAlertEvent as jest.Mock).mockRejectedValueOnce(new Error("down"));
		await expect(notifyRaspEvents("cfg_a", [row()])).resolves.toBeUndefined();
	});
});

describe("the signed config's body", () => {
	const settings = { ...defaultRaspSettings("orders-api"), mode: "block" as const, attacks: { sql_injection: "block" as const } };

	it("has a version that changes with the settings and not with key order", () => {
		const body = raspConfigBody(settings, { managed: true, storesContent: false });
		const reordered = { ...body, allow: { fileRoots: [], outboundHosts: [], commands: [] } };
		expect(raspConfigVersion("orders-api", body)).toBe(raspConfigVersion("orders-api", reordered));
		expect(raspConfigVersion("orders-api", body)).not.toBe(raspConfigVersion("orders-api", { ...body, killSwitch: true }));
		expect(raspConfigVersion("orders-api", body)).not.toBe(raspConfigVersion("billing-api", body));
	});

	it("re-signs daily and on a key change, and matches weak or listed ETags", () => {
		const day = new Date("2026-10-29T10:00:00Z");
		const tag = raspConfigEtag("v".repeat(64), "kid1", day);
		expect(raspConfigEtag("v".repeat(64), "kid1", new Date("2026-10-29T11:00:00Z"))).toBe(tag);
		expect(raspConfigEtag("v".repeat(64), "kid1", new Date("2026-10-30T10:00:00Z"))).not.toBe(tag);
		expect(raspConfigEtag("v".repeat(64), "kid2", day)).not.toBe(tag);
		expect(etagMatches(`W/${tag}`, tag)).toBe(true);
		expect(etagMatches(`"other", ${tag}`, tag)).toBe(true);
		expect(etagMatches(null, tag)).toBe(false);
	});
});

describe("settings", () => {
	it("a stored row that a later rule made invalid falls back safely", () => {
		const s = settingsOfRow({ app: "a", enabled: true, killSwitch: false, snippets: false, mode: "off", attacks: { xss: "block", made_up: "block", ssrf: "off" }, allowCommands: ["git", "/bin/sh"], allowHosts: ["Example.com"], allowFileRoots: ["relative"] });
		expect(s).toMatchObject({ mode: "monitor", attacks: { xss: "monitor", ssrf: "off" }, allow: { commands: ["git"], outboundHosts: ["example.com"], fileRoots: [] } });
	});

	it("keeps only what the input names, with defaults for the rest", () => {
		const parsed = parseRaspSettingsInput({ app: "orders-api" });
		// SHIELD: RASP environment defaults — a save that does not ask to follow them keeps its own.
		expect(parsed).toEqual({ ok: true, settings: { ...defaultRaspSettings("orders-api"), followDefaults: false } });
	});
});

// Decoy paths, Shield360 Edge and the SDK middleware (sdk/rasp/README.md "Deception").
describe("deception", () => {
	const event = (over: Record<string, string> = {}) => ({
		"shield360.rasp.app": "orders-web",
		"shield360.rasp.attack": "deception",
		"shield360.rasp.rule": "deception.hit",
		"shield360.rasp.decision": "monitored",
		"shield360.rasp.mode": "monitor",
		"shield360.rasp.sink": "edge.deception",
		"shield360.rasp.framework": "shield360-edge",
		"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
		...over,
	});

	it("is a known attack type with a label and the deception rule prefix, and may block", () => {
		expect(RASP_ATTACK_TYPES).toContain("deception");
		expect(RULE_PREFIX.deception).toBe("deception");
		expect(NEVER_BLOCKS.has("deception")).toBe(false);
		expect(getMessage().RASP_ATTACK_LABELS.deception).toBeTruthy();
		expect(ruleBelongsTo("deception.hit", "deception")).toBe(true);
		expect(ruleBelongsTo("vp.example-test-header", "deception")).toBe(false);
	});

	it("accepts monitored and blocked events at ingest, and refuses another attack type's rule", () => {
		for (const over of <Record<string, string>[]>[{}, { "shield360.rasp.rule": "deception.suspicious", "shield360.rasp.decision": "blocked", "shield360.rasp.mode": "block" }]) {
			const checked = checkRaspEvent(event(over), {});
			expect(checked.ok ? null : checked.reason).toBeNull();
		}
		expect(checkRaspEvent(event({ "shield360.rasp.rule": "sqli.userinput" }), {})).toMatchObject({ ok: false, reason: "rule" });
	});

	it("can be set to monitor or block in an app's settings", () => {
		const parsed = parseRaspSettingsInput({ app: "orders-web", attacks: { deception: "block" } });
		expect(parsed.ok && parsed.settings.attacks.deception).toBe("block");
		expect(parseRaspSettingsInput({ app: "orders-web", attacks: { deception: "monitor" } }).ok).toBe(true);
	});

	it("is off by default: no decoy path unless someone sets one", () => {
		expect(defaultRaspSettings("orders-web").deception).toBeUndefined();
		const parsed = parseRaspSettingsInput({ app: "orders-web" });
		expect(parsed.ok && parsed.settings.deception).toBeUndefined();
		expect(raspConfigBody(defaultRaspSettings("orders-web"), { managed: true, storesContent: false })).not.toHaveProperty("deception");
		const empty = parseRaspSettingsInput({ app: "orders-web", deception: { paths: [" ", ""], action: "block", ttlSeconds: 600 } });
		// No paths is off: the action is kept for the form, and nothing reaches the SDK.
		expect(empty.ok && empty.settings.deception?.paths).toEqual([]);
		expect(empty.ok && raspConfigBody(empty.settings, { managed: true, storesContent: false })).not.toHaveProperty("deception");
	});

	it("reads decoy paths: trimmed, one trailing slash removed, duplicates dropped, action and TTL defaulted", () => {
		expect(parseDeceptionInput({ paths: [" /wp-admin/ ", "/wp-admin", "/.git/config"] })).toEqual({ ok: true, deception: { paths: ["/wp-admin", "/.git/config"], action: "monitor", ttlSeconds: 900 } });
		expect(parseDeceptionInput({ paths: ["/x"], action: "block", ttlSeconds: 60 })).toEqual({ ok: true, deception: { paths: ["/x"], action: "block", ttlSeconds: 60 } });
		for (const p of RASP_DECEPTION_PRESETS) expect(normaliseDecoyPath(p)).toBe(p);
	});

	it.each([
		["a relative path", { paths: ["wp-admin"] }],
		["the whole site", { paths: ["/"] }],
		["an empty segment", { paths: ["//admin"] }],
		["a dot segment", { paths: ["/a/../b"] }],
		["a percent sign", { paths: ["/%2e"] }],
		["a query", { paths: ["/a?b"] }],
		["a space", { paths: ["/a b"] }],
		["a non-string path", { paths: [5] }],
		["paths that are not a list", { paths: "/wp-admin" }],
		["a long path", { paths: ["/" + "a".repeat(256)] }],
		["too many paths", { paths: Array.from({ length: 65 }, (_, i) => `/d${i}`) }],
		["an unknown action", { paths: ["/x"], action: "deny" }],
		["a TTL under a minute", { paths: ["/x"], ttlSeconds: 59 }],
		["a TTL over a day", { paths: ["/x"], ttlSeconds: 86401 }],
		["a fractional TTL", { paths: ["/x"], ttlSeconds: 90.5 }],
		["a TTL as text", { paths: ["/x"], ttlSeconds: "900" }],
		["not an object", ["/x"]],
	])("refuses %s", (_label, input) => {
		expect(parseDeceptionInput(input).ok).toBe(false);
		expect(parseRaspSettingsInput({ app: "orders-web", deception: input }).ok).toBe(false);
	});

	it("sends the block in the signed config only when the app has decoys, and only when managed", () => {
		const settings = { ...defaultRaspSettings("orders-web"), deception: { paths: ["/wp-admin"], action: "block" as const, ttlSeconds: 600 } };
		const body = raspConfigBody(settings, { managed: true, storesContent: false });
		expect(body.deception).toEqual({ paths: ["/wp-admin"], action: "block", ttlSeconds: 600 });
		expect(raspConfigVersion("orders-web", body)).not.toBe(raspConfigVersion("orders-web", raspConfigBody(defaultRaspSettings("orders-web"), { managed: true, storesContent: false })));
		expect(raspConfigBody(settings, { managed: false, storesContent: false })).not.toHaveProperty("deception");
	});

	it("adds the environment's decoy paths to the app's own, which come first and keep their action", () => {
		const base = defaultRaspSettings("orders-web");
		expect(withInheritedDecoys(base, [])).toBe(base);
		const off = withInheritedDecoys(base, ["/.env"]);
		expect(off.deception).toEqual({ paths: ["/.env"], action: "monitor", ttlSeconds: 900 });
		expect(raspConfigBody(off, { managed: true, storesContent: false }).deception?.paths).toEqual(["/.env"]);
		const own = { ...base, deception: { paths: ["/mine", "/.env"], action: "block" as const, ttlSeconds: 600 } };
		expect(withInheritedDecoys(own, ["/.env", "/wp-admin"]).deception).toEqual({ paths: ["/mine", "/.env", "/wp-admin"], action: "block", ttlSeconds: 600 });
		const full = { ...base, deception: { paths: Array.from({ length: 64 }, (_, i) => `/own${i}`), action: "monitor" as const, ttlSeconds: 900 } };
		expect(withInheritedDecoys(full, ["/late"]).deception?.paths).toEqual(full.deception.paths);
	});

	it("a stored value a later rule made invalid falls back safely", () => {
		expect(storedDeception({})).toBeNull();
		// A chosen action or time survives with no paths, so the form does not silently lose it.
		expect(storedDeception({ paths: [], action: "block", ttlSeconds: 600 })).toEqual({ paths: [], action: "block", ttlSeconds: 600 });
		expect(parseDeceptionInput({ paths: [], action: "block", ttlSeconds: 600 })).toEqual({ ok: true, deception: { paths: [], action: "block", ttlSeconds: 600 } });
		expect(parseDeceptionInput({ paths: [], action: "monitor", ttlSeconds: 120 })).toEqual({ ok: true, deception: { paths: [], action: "monitor", ttlSeconds: 120 } });
		expect(parseDeceptionInput({ paths: [], action: "monitor", ttlSeconds: 900 })).toEqual({ ok: true, deception: null });
		// Kept for the form only: with no paths nothing reaches the SDK, so no app's config version changes.
		expect(raspConfigBody({ ...defaultRaspSettings("orders-web"), deception: { paths: [], action: "block", ttlSeconds: 600 } }, { managed: false, storesContent: false })).not.toHaveProperty("deception");
		expect(storedDeception(null)).toBeNull();
		expect(storedDeception({ paths: ["bad", "/ok", "/ok"], action: "explode", ttlSeconds: 10 })).toEqual({ paths: ["/ok"], action: "monitor", ttlSeconds: 60 });
		const row = { app: "a", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [] };
		expect(settingsOfRow({ ...row, deception: {} })).not.toHaveProperty("deception");
		expect(settingsOfRow({ ...row, deception: { paths: ["/wp-admin"], action: "block", ttlSeconds: 900 } }).deception).toEqual({ paths: ["/wp-admin"], action: "block", ttlSeconds: 900 });
	});
});

describe("tables", () => {
	it("lead their sort keys with the tenant and expire rows", () => {
		for (const schema of [RASP_EVENTS_SCHEMA, RASP_COMPONENTS_SCHEMA]) {
			const ddl = createTableQuery(schema);
			expect(ddl).toMatch(/ORDER BY \(database_config_id, app,/);
			// SHIELD: runtime protection retention — each row's own expiry, from the tenant's periods.
			expect(ddl).toContain("TTL expires_at DELETE");
			expect(COLLECTOR_SCHEMA).toContain(schema);
		}
		expect(RASP_EVENTS_SCHEMA.ttl.days).toBe(400);
		expect(createTableQuery(RASP_EVENTS_SCHEMA)).toContain("snippet String TTL snippet_expires_at");
		expect(createTableQuery(RASP_EVENTS_SCHEMA)).toContain("expires_at DateTime DEFAULT toDateTime(occurred_at) + INTERVAL 400 DAY");
	});

	it("are created by their own migration", async () => {
		await CreateRaspTablesMigration("cfg_a");
		const { clickhouseMigrationId, queries } = (migrationHelper as jest.Mock).mock.calls[0][0];
		expect(clickhouseMigrationId).toBe("create-rasp-tables");
		expect(queries).toEqual([createTableQuery(RASP_EVENTS_SCHEMA), createTableQuery(RASP_COMPONENTS_SCHEMA)]);
	});
});
