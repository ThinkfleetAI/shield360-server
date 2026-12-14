/**
 * @jest-environment node
 */
// SHIELD: runtime protection (RASP) — sink rules on the platform: the same
// checks as the SDKs, the built-in list a byte-identical copy of theirs, an
// app's rules saved with its settings and signed after the built-in ones,
// and the event a sink rule produces accepted at ingest.

// The config and settings modules reach the database and the collector; nothing here touches either.
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { readFileSync } from "fs";
import { join } from "path";
import { raspConfigBody } from "@/lib/security/rasp/config";
import { checkRaspEvent } from "@/lib/security/rasp/events";
import { parseRaspSettingsInput, settingsOfRow } from "@/lib/security/rasp/settings";
import { DEFAULT_SINKS, parseSinkRule, parseSinkRulesInput, signedSinks, storedSinkRules } from "@/lib/security/rasp/sinks";
import { defaultRaspSettings } from "@/lib/security/rasp/types";

const REPO = join(__dirname, "../../../../../../..");
const RULE = { id: "sink.example.query", module: "example-driver", target: "Connection.prototype.query", check: "sql", dialect: "postgres" };

describe("the bundled sink rules", () => {
	it("are a byte-identical copy of the SDKs' rules/default-sinks.json", () => {
		const sdk = readFileSync(join(REPO, "sdk/rasp/rules/default-sinks.json"));
		const platform = readFileSync(join(REPO, "src/client/src/lib/security/rasp/default-sinks.json"));
		expect(platform.equals(sdk)).toBe(true);
		for (const rule of DEFAULT_SINKS.sinks) expect(parseSinkRule(rule)).not.toBeNull();
	});
});

describe("parseSinkRule", () => {
	it("accepts a Node and a Python rule and fills the defaults", () => {
		expect(parseSinkRule(RULE)).toEqual({ ...RULE, arg: 0, action: "monitor" });
		expect(parseSinkRule({ id: "sink.py.execute", runtimes: ["python"], module: "example_db.cursor", target: "Cursor.execute", check: "sql" })).not.toBeNull();
	});

	it.each([
		["an id with a hyphen", { ...RULE, id: "sink.my-driver.query" }],
		["an id too long for the event sink", { ...RULE, id: `s${"x".repeat(59)}` }],
		["__proto__ in the target", { ...RULE, target: "a.__proto__" }],
		["constructor in the target", { ...RULE, target: "constructor" }],
		["a target over 4 segments", { ...RULE, target: "a.b.c.d.e" }],
		["an unknown check", { ...RULE, check: "anything" }],
		["deser without a format", { ...RULE, check: "deser" }],
		["a format on another check", { ...RULE, format: "yaml" }],
		["an action of off", { ...RULE, action: "off" }],
		["a runtime the rules do not reach", { ...RULE, runtimes: ["go"] }],
		["a module path with ..", { ...RULE, module: "../driver" }],
		["a field that is a path", { ...RULE, field: "a.b" }],
		["an argument past 16", { ...RULE, arg: 17 }],
		["a non-object", "sink"],
	])("refuses %s", (_label, raw) => {
		expect(parseSinkRule(raw)).toBeNull();
	});
});

describe("an app's rules", () => {
	it("reports the first bad rule by position, and duplicates", () => {
		expect(parseSinkRulesInput([RULE, { ...RULE, id: "sink.other", check: "nope" }])).toEqual({ ok: false, index: 1, reason: "invalid" });
		expect(parseSinkRulesInput([RULE, RULE])).toEqual({ ok: false, index: 1, reason: "duplicate" });
		expect(parseSinkRulesInput(null)).toEqual({ ok: true, rules: [] });
	});

	it("stays within the SDKs' limit of 64 with the built-in rules", () => {
		const many = Array.from({ length: 65 }, (_, i) => ({ ...RULE, id: `sink.r${i}` }));
		expect(parseSinkRulesInput(many)).toMatchObject({ ok: false, reason: "too_many" });
	});

	it("read back, drops what is no longer valid and keeps the rest", () => {
		expect(storedSinkRules([RULE, { id: "bad id" }, RULE]).map((r) => r.id)).toEqual(["sink.example.query"]);
		expect(storedSinkRules("nope")).toEqual([]);
	});

	it("are part of the settings: checked on input, kept on the row", () => {
		const ok = parseRaspSettingsInput({ app: "orders-api", sinks: [RULE] });
		expect(ok.ok && ok.settings.sinks).toEqual([{ ...RULE, arg: 0, action: "monitor" }]);
		const bad = parseRaspSettingsInput({ app: "orders-api", sinks: [RULE, { ...RULE, id: "x", target: "__proto__" }] });
		expect(bad).toEqual({ ok: false, error: expect.stringContaining("2") });
		expect(parseRaspSettingsInput({ app: "orders-api", sinks: "not a list" }).ok).toBe(false);
		const row = { app: "orders-api", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [], sinks: [RULE] };
		expect(settingsOfRow(row).sinks).toHaveLength(1);
	});
});

describe("the signed config", () => {
	it("sends the built-in rules, then the app's, when managed", () => {
		const settings = { ...defaultRaspSettings("orders-api"), sinks: [parseSinkRule(RULE)!] };
		const body = raspConfigBody(settings, { managed: true, storesContent: false });
		expect(body.sinks).toEqual(signedSinks(settings.sinks));
		expect(body.sinks?.at(-1)?.id).toBe("sink.example.query");
	});

	it("sends none without the module, so the SDK keeps its own built-in list", () => {
		const settings = { ...defaultRaspSettings("orders-api"), sinks: [parseSinkRule(RULE)!] };
		expect(raspConfigBody(settings, { managed: false, storesContent: false }).sinks).toBeNull();
	});
});

describe("events from a sink rule", () => {
	it("are accepted at ingest with the rule:<id> sink", () => {
		const attrs = {
			"shield360.rasp.app": "orders-api",
			"shield360.rasp.attack": "sql_injection",
			"shield360.rasp.rule": "sqli.userinput",
			"shield360.rasp.decision": "monitored",
			"shield360.rasp.mode": "monitor",
			"shield360.rasp.sink": "rule:sink.example.query",
			"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
		};
		const checked = checkRaspEvent(attrs, {});
		expect(checked.ok ? null : checked.reason).toBeNull();
	});
});
