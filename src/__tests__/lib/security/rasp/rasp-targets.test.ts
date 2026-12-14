/**
 * @jest-environment node
 *
 * SHIELD: RASP allow-list targets (sdk/rasp/README.md "Allow-list targets") —
 * ingest validation of the target and SQL dialect, the storage migration, the
 * settings flag and signed config, and learning mode pre-filling allow
 * entries from reported targets (never applying them).
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({ queriesRun: true })) }));

import AddRaspEventTargetsMigration, { raspEventTargetsQueries } from "@/clickhouse/migrations/add-rasp-event-targets-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import { RASP_EVENTS_SCHEMA } from "@/lib/platform/collector/schema";
import { raspConfigBody } from "@/lib/security/rasp/config";
import { checkRaspEvent, raspTargetOf } from "@/lib/security/rasp/events";
import { DEFAULT_LEARNING_THRESHOLDS, generateSuggestions, learningEventsQuery, storedEvidence, targetEntry, type EventGroup, type LearningObservations } from "@/lib/security/rasp/learning";
import { parseRaspSettingsInput, settingsOfRow } from "@/lib/security/rasp/settings";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import type { Window } from "@/lib/platform/collector/queries";

const event = (over: Record<string, unknown> = {}) => ({
	"shield360.rasp.event_id": "0123456789abcdef0123456789abcdef",
	"shield360.rasp.app": "orders-api",
	"shield360.rasp.attack": "outbound",
	"shield360.rasp.rule": "outbound.not_allowed",
	"shield360.rasp.decision": "monitored",
	"shield360.rasp.mode": "monitor",
	"shield360.rasp.sink": "http.request",
	...over,
});
const attrsOf = (over: Record<string, unknown>) => {
	const checked = checkRaspEvent(event(over), {});
	if (!checked.ok) throw new Error(checked.reason);
	return checked.attrs;
};

describe("ingest validation", () => {
	it("keeps a target only on the three allow-list rules", () => {
		expect(attrsOf({ "shield360.rasp.target": "api.example.com" })["shield360.rasp.target"]).toBe("api.example.com");
		expect(attrsOf({ "shield360.rasp.attack": "shell_spawn", "shield360.rasp.rule": "shell_spawn.shell", "shield360.rasp.target": "bash" })["shield360.rasp.target"]).toBe("bash");
		expect(attrsOf({ "shield360.rasp.attack": "path_traversal", "shield360.rasp.rule": "path.outside_root", "shield360.rasp.target": "/var/data" })["shield360.rasp.target"]).toBe("/var/data");
		expect(attrsOf({ "shield360.rasp.attack": "path_traversal", "shield360.rasp.rule": "path.traversal", "shield360.rasp.target": "/var/data" })["shield360.rasp.target"]).toBeUndefined();
	});

	it("drops a target that is too long, holds a control character or is not text, and keeps the event", () => {
		expect(raspTargetOf("outbound.not_allowed", "a".repeat(257))).toBe("");
		expect(raspTargetOf("outbound.not_allowed", "a".repeat(256))).toHaveLength(256);
		expect(raspTargetOf("outbound.not_allowed", "api.example.com\n")).toBe("api.example.com");
		expect(raspTargetOf("outbound.not_allowed", "api\u0000example.com")).toBe("");
		expect(raspTargetOf("outbound.not_allowed", 42)).toBe("");
		expect(attrsOf({ "shield360.rasp.target": "x".repeat(400) })["shield360.rasp.target"]).toBeUndefined();
	});

	it("keeps a known SQL dialect on SQL findings only", () => {
		const sql = { "shield360.rasp.attack": "sql_injection", "shield360.rasp.rule": "sqli.userinput", "shield360.rasp.sink": "pg.query" };
		expect(attrsOf({ ...sql, "shield360.rasp.sql.dialect": "db2" })["shield360.rasp.sql.dialect"]).toBe("db2");
		expect(attrsOf({ ...sql, "shield360.rasp.sql.dialect": "cobol" })["shield360.rasp.sql.dialect"]).toBeUndefined();
		expect(attrsOf({ "shield360.rasp.sql.dialect": "mysql" })["shield360.rasp.sql.dialect"]).toBeUndefined();
	});
});

describe("storage", () => {
	it("maps both attributes to columns, and the migration adds them idempotently", async () => {
		const columns = RASP_EVENTS_SCHEMA.columns.filter((c) => c.name === "target" || c.name === "sql_dialect");
		expect(columns.map((c) => [c.name, c.attr, c.maxLength])).toEqual([
			["target", "shield360.rasp.target", 256],
			["sql_dialect", "shield360.rasp.sql.dialect", undefined],
		]);
		const queries = raspEventTargetsQueries();
		expect(queries).toEqual([
			"ALTER TABLE shield360_rasp_events ADD COLUMN IF NOT EXISTS target String DEFAULT '' AFTER snippet_expires_at",
			"ALTER TABLE shield360_rasp_events ADD COLUMN IF NOT EXISTS sql_dialect LowCardinality(String) DEFAULT '' AFTER target",
		]);
		await AddRaspEventTargetsMigration("cfg_a");
		expect((migrationHelper as jest.Mock).mock.calls[0][0]).toMatchObject({ clickhouseMigrationId: "add-rasp-event-targets", databaseConfigId: "cfg_a", queries });
	});
});

describe("settings and the signed config", () => {
	it("is off by default and only a boolean switches it", () => {
		expect(defaultRaspSettings("orders-api").reportTargets).toBeUndefined();
		const off = parseRaspSettingsInput({ app: "orders-api" });
		expect(off.ok && off.settings.reportTargets).toBeFalsy();
		const on = parseRaspSettingsInput({ app: "orders-api", reportTargets: true });
		expect(on.ok && on.settings.reportTargets).toBe(true);
		expect(parseRaspSettingsInput({ app: "orders-api", reportTargets: "true" }).ok).toBe(false);
		expect(settingsOfRow({ app: "a", enabled: true, killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allowCommands: [], allowHosts: [], allowFileRoots: [] }).reportTargets).toBe(false);
	});

	it("carries reportTargets only when on and managed", () => {
		const settings = { ...defaultRaspSettings("orders-api"), reportTargets: true };
		expect(raspConfigBody(settings, { managed: true, storesContent: false }).reportTargets).toBe(true);
		expect("reportTargets" in raspConfigBody(defaultRaspSettings("orders-api"), { managed: true, storesContent: false })).toBe(false);
		expect("reportTargets" in raspConfigBody(settings, { managed: false, storesContent: false })).toBe(false);
	});
});

describe("learning mode", () => {
	const T = { ...DEFAULT_LEARNING_THRESHOLDS, minObservations: 10, minDistinctDays: 3 };
	const NOW = new Date("2026-10-30T12:00:00Z");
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
	const run = (o: Partial<LearningObservations>) =>
		generateSuggestions({ events: [], vulns: [], routes: [], hosts: [], ...o }, { settings: new Map(), activeKeys: new Set(), falsePositives: [], customRules: [] }, T, NOW);

	it("pre-fills the entry from the most frequent usable reported target, with the targets as evidence", () => {
		const out = run({
			events: [
				group({ targets: ["***.example.com", "Partner.Example.com", "10.0.0.5"] }),
				group({ attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run", targets: ["git"] }),
				group({ attack: "path_traversal", rule: "path.outside_root", route: "/files/:id", targets: ["/srv/***/tmp", "/var/data/exports"] }),
			],
		});
		expect(out.map((s) => s.proposal)).toEqual([
			{ kind: "allow", list: "outboundHosts", value: "partner.example.com" },
			{ kind: "allow", list: "commands", value: "git" },
			{ kind: "allow", list: "fileRoots", value: "/var/data/exports" },
		]);
		expect(out[0].evidence.targets).toEqual(["partner.example.com"]);
	});

	it("leaves the value for the reviewer when no target was reported, or the app had an SSRF report", () => {
		expect(run({ events: [group()] })[0].proposal).toEqual({ kind: "allow", list: "outboundHosts", value: null });
		const out = run({ events: [group({ targets: ["partner.example.com"] }), group({ attack: "ssrf", rule: "ssrf.internal", route: "/other" })] });
		expect(out.find((s) => s.kind === "allow")!.proposal).toEqual({ kind: "allow", list: "outboundHosts", value: null });
	});

	it("never suggests anything for a route another rule flagged, target or not", () => {
		const out = run({ events: [group({ attack: "shell_spawn", rule: "shell_spawn.shell", targets: ["sh"] }), group({ attack: "command_injection", rule: "cmdi.userinput" })] });
		expect(out.filter((s) => s.kind === "allow")).toEqual([]);
	});

	it("checks targets as entries and reads them back from stored evidence", () => {
		expect(targetEntry("commands", "/usr/bin/git")).toBeNull();
		expect(targetEntry("outboundHosts", "localhost")).toBeNull();
		// Other spellings of an address, loopback included, are never learned.
		for (const host of ["127.1", "2130706433", "0x7f000001", "0177.0.0.1", "10.0.0.5"]) expect(targetEntry("outboundHosts", host)).toBeNull();
		expect(targetEntry("outboundHosts", "api2.example.com")).toBe("api2.example.com");
		expect(targetEntry("fileRoots", "relative/dir")).toBeNull();
		expect(storedEvidence({ observations: 1, targets: ["git", 3] }).targets).toEqual(["git"]);
	});

	it("reads the most frequent targets, never the snippet", () => {
		const q = learningEventsQuery("cfg_a", { start: new Date(0), end: NOW } as Window);
		expect(q).toContain("topKIf(5)(target, target != '') AS targets");
		expect(q).not.toContain("snippet");
	});
});
