/**
 * @jest-environment node
 *
 * SHIELD: detections from logs — the logs signal's SQL is bounded and never
 * selects a body; its credential test agrees with the shared masking
 * contract; the log templates parse and evaluate on fixtures (bursts, the
 * baseline rise, the credential marker, an error storm after a change); and
 * results never carry log text.
 */
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { readFileSync } from "fs";
import { join } from "path";
import getMessage from "@/constants/messages";
import { normalizeLogTemplate, logTemplateSql } from "@/lib/behavior/templates";
import { evaluateDefinition, sequenceMatches, type DetectionReader, type EventRow } from "@/lib/platform/detections/evaluate";
import { CREDENTIAL_PATTERNS, LOG_DIMENSIONS } from "@/lib/platform/detections/logs";
import { parseDefinition, parseRuleInput } from "@/lib/platform/detections/parse";
import { bucketQuery, eventsQuery, firstSeenQuery, readSettings } from "@/lib/platform/detections/query";
import { assertSignalAccess } from "@/lib/platform/detections/scope";
import { LOG_READ_LIMITS, signalByKey, signalSummaries, type SignalDefinition } from "@/lib/platform/detections/signals";
import { detectionTemplate, detectionTemplates } from "@/lib/platform/detections/templates";
import { LIMITS, PERSONAL_DIMENSIONS, type BaselineDefinition, type SequenceDefinition, type ThresholdDefinition } from "@/lib/platform/detections/types";

const TENANT = "11111111-1111-4111-8111-111111111111";
const END = new Date("2026-10-30T12:00:00.000Z");
const logs = signalByKey("logs") as SignalDefinition;
const LOG_KEYS = [
	"logs-auth-failure-burst-user",
	"logs-auth-failure-burst-ip",
	"logs-access-denied-rise",
	"logs-secret-in-logs",
	"logs-error-storm-after-change",
	"logs-admin-action-unusual",
	"ai-app-errors-with-injection",
];
const RAW_BODY = "login failed for ann@example.com password=hunter2 from 10.0.0.7";

const re = (pattern: string) => new RegExp(pattern.replace(/^\(\?i\)/, ""), "i");
const selectOf = (sql: string) => sql.slice(sql.indexOf("SELECT"), sql.indexOf("FROM"));

/** A reader that records each query and answers from fixtures. */
function fakeReader(answer: (sql: string, signal: SignalDefinition) => Record<string, unknown>[], events: (signal: SignalDefinition) => EventRow[] = () => []) {
	const queries: string[] = [];
	const reader: DetectionReader = {
		async query(sql, signal) {
			queries.push(sql);
			return answer(sql, signal);
		},
		async events(signal) {
			return events(signal);
		},
		async prices() {
			return [];
		},
	};
	return { reader, queries };
}

describe("the logs signal", () => {
	it("is in the catalog with its fields, dimensions and labels, read with logs.read", () => {
		expect(logs).toMatchObject({ backend: "clickhouse", tenancy: "database", permission: "logs.read", table: "otel_logs", timeColumn: "TimestampTime" });
		const summary = signalSummaries().find((s) => s.key === "logs");
		expect(summary?.dimensions.sort()).toEqual(["address", "app", "machine", "person"]);
		for (const key of ["service", "severity", "severity_text", "severity_number", "log_source", "host", "log_template", "trace_id", "user", "client_address", "http_route", "http_status", "event_name", "exception_type", "auth_failure", "access_denied", "admin_action", "credential"]) {
			expect(summary?.fields.map((f) => f.key)).toContain(key);
		}
		expect(logs.fields.log_template.filterOnly).toBe(true);
		expect(PERSONAL_DIMENSIONS).toContain("address");
		const m = getMessage();
		expect(m.DETECTION_SIGNAL_LABELS.logs).toBeTruthy();
		expect(m.DETECTION_SIGNAL_LABELS.app_changes).toBeTruthy();
		expect(m.DETECTION_DIMENSION_LABELS.address).toBeTruthy();
	});

	it("never groups by the body, and reads it only through the masked template and fixed tests", () => {
		for (const sql of Object.values(LOG_DIMENSIONS)) expect(sql).not.toMatch(/\bBody\b/);
		const readsBody = Object.entries(logs.fields)
			.filter(([, f]) => /\bBody\b/.test(f.sql || ""))
			.map(([k]) => k)
			.sort();
		expect(readsBody).toEqual(["access_denied", "auth_failure", "credential", "log_template"]);
	});

	it("builds a bounded, escaped threshold query on the tenant's own logs table", () => {
		const def: ThresholdDefinition = {
			kind: "threshold",
			signal: "logs",
			filters: [
				{ field: "auth_failure", operator: "equals", value: "true" },
				{ field: "log_template", operator: "contains", value: "x' OR 1=1 --" },
			],
			aggregate: { fn: "count" },
			groupBy: "address",
			comparator: "gte",
			value: 20,
			windowMinutes: 15,
		};
		const sql = bucketQuery(def, logs, { tenantId: TENANT }, { end: END, windowMinutes: 15, totalBuckets: 1, evalBuckets: 1 });
		expect(sql).toContain("FROM otel_logs\n");
		expect(sql).toContain(`TimestampTime >= fromUnixTimestamp64Milli(toInt64(${END.getTime() - 15 * 60_000}), 'UTC')`);
		expect(sql).toContain(`TimestampTime < fromUnixTimestamp64Milli(toInt64(${END.getTime()}), 'UTC')`);
		expect(sql).toContain(`LIMIT ${LIMITS.maxBucketRows}`);
		expect(sql).toContain("'x\\' OR 1=1 --'");
		expect(sql).not.toContain("database_config_id");
		// What comes back: the group, its bucket and counts, never the body.
		expect(selectOf(sql)).not.toMatch(/\bBody\b/);
	});

	it("keeps first sightings and sequence steps bounded and body-free too", () => {
		const fs = parseDefinition(detectionTemplate("logs-admin-action-unusual")!.definition)[1]!;
		const sql = firstSeenQuery(fs as never, logs, { tenantId: TENANT }, new Date(END.getTime() - 3_600_000), END);
		expect(sql).toContain(`LIMIT ${LIMITS.maxGroups + 1}`);
		expect(selectOf(sql)).not.toMatch(/\bBody\b/);
		const steps = eventsQuery(logs, "app", [{ field: "error", operator: "equals", value: "true" }], { tenantId: TENANT }, new Date(END.getTime() - 1_800_000), END);
		expect(steps).toContain(`LIMIT ${LIMITS.maxEventRows}`);
		expect(selectOf(steps)).not.toMatch(/\bBody\b/);
	});

	it("is read under server-side row and time limits", () => {
		expect(logs.readLimits).toEqual(LOG_READ_LIMITS);
		expect(readSettings(logs.readLimits!)).toEqual({ max_rows_to_read: "200000000", read_overflow_mode: "throw", max_execution_time: 30 });
	});

	it("needs logs.read to build or preview a rule on it", () => {
		const def = parseDefinition(detectionTemplate("logs-auth-failure-burst-user")!.definition)[1]!;
		expect(() => assertSignalAccess({ permissions: new Set(["rule_engine.configure"]) }, def)).toThrow();
		expect(() => assertSignalAccess({ permissions: new Set(["logs.read"]) }, def)).not.toThrow();
	});

	it("cannot contain: a log match never names a gateway agent", () => {
		const t = detectionTemplate("logs-auth-failure-burst-ip")!;
		const [err] = parseRuleInput({ name: t.name, definition: t.definition, actions: { ...t.actions, contain: true } });
		expect(err).toEqual({ code: "contain_unsupported", path: "actions.contain" });
	});
});

describe("the masked template in SQL", () => {
	const sql = logTemplateSql("Body");

	it("is the behavior engine's normaliser, in RE2: no look-around or back-references", () => {
		expect(sql).not.toContain("(?=");
		expect(sql).not.toContain("(?!");
		expect(sql).not.toContain("(?<");
		expect(sql).toContain("<secret>");
		expect(sql).toContain("<email>");
		expect(sql).toContain("<num>");
		expect(sql).toContain("substring(Body, 1, 512)");
		// Every literal is closed: no quote is left unescaped.
		expect(sql.replace(/\\\\/g, "").replace(/\\'/g, "").split("'").length % 2).toBe(1);
	});

	it("masks what the JavaScript normaliser masks", () => {
		const template = normalizeLogTemplate(RAW_BODY);
		expect(template).not.toContain("hunter2");
		expect(template).not.toContain("ann@example.com");
		expect(template).toContain("login failed");
	});
});

describe("the credential marker", () => {
	const masking = JSON.parse(readFileSync(join(__dirname, "../../../../../../../sdk/rasp/testdata/masking.json"), "utf8")) as { text: { name: string; in: string; out: string }[] };
	const masked = re(CREDENTIAL_PATTERNS.MASKED_PAIR);
	const exposed = re(CREDENTIAL_PATTERNS.EXPOSED_PAIR);

	it("finds a masked credential in every contract case that masks a credential pair", () => {
		const pairs = masking.text.filter((c) => /(password|api_key|authorization|bearer|token|cookie|session_id)\b/i.test(c.in) && c.out.includes("***"));
		expect(pairs.length).toBeGreaterThan(5);
		for (const c of pairs) expect({ name: c.name, hit: masked.test(c.out) }).toEqual({ name: c.name, hit: true });
	});

	it("tells masked from exposed, and leaves ordinary words alone", () => {
		expect(masked.test("login password=*** for ann")).toBe(true);
		expect(exposed.test("login password=*** for ann")).toBe(false);
		expect(exposed.test("connect password=hunter2 for ann")).toBe(true);
		expect(exposed.test("Authorization: Bearer abcdefghijklmnop1234")).toBe(true);
		for (const ordinary of ["auth: ok", "session: started", "used 512 tokens", "password reset requested", "secret santa"]) {
			expect({ ordinary, masked: masked.test(ordinary), exposed: exposed.test(ordinary) }).toEqual({ ordinary, masked: false, exposed: false });
		}
	});
});

describe("log templates", () => {
	it("are all in the library, valid, off, named, and read only fields their signals have", () => {
		const templates = detectionTemplates();
		for (const key of LOG_KEYS) {
			const t = templates.find((x) => x.key === key);
			expect(t).toBeDefined();
			expect(t!.enabled).toBe(false);
			expect(t!.name).toBeTruthy();
			expect(t!.description).toBeTruthy();
			const steps = t!.definition.kind === "sequence" ? [t!.definition.first, t!.definition.then] : [t!.definition];
			for (const step of steps) for (const f of step.filters) expect(signalByKey(step.signal)!.fields[f.field]).toBeDefined();
		}
	});

	it("fire a sign-in burst per user and per address at their thresholds", async () => {
		for (const [key, group, at] of [
			["logs-auth-failure-burst-user", "u-17", 10],
			["logs-auth-failure-burst-ip", "203.0.113.9", 20],
		] as const) {
			const def = detectionTemplate(key)!.definition;
			const { reader, queries } = fakeReader(() => [
				{ g: group, b: 0, v: at, n: at, first_ms: END.getTime() - 600_000, last_ms: END.getTime() - 1000 },
				{ g: "quiet", b: 0, v: at - 1, n: at - 1, first_ms: END.getTime() - 600_000, last_ms: END.getTime() - 1000 },
			]);
			const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
			expect(result.matches.map((m) => m.groupKey)).toEqual([group]);
			expect(queries[0]).toContain("multiSearchAnyCaseInsensitive");
			expect(JSON.stringify(result)).not.toContain("login failed");
		}
	});

	// SHIELD: runtime security — Tetragon policy matches and shells in pods.
	it("fire on a Tetragon policy match per node, and on a shell started in a pod", async () => {
		for (const key of ["tetragon-sensitive-file-access", "tetragon-privilege-escalation"]) {
			const def = detectionTemplate(key)!.definition;
			const { reader, queries } = fakeReader(() => [{ g: "node-1", b: 0, v: 1, n: 1, first_ms: END.getTime() - 60_000, last_ms: END.getTime() - 1000 }]);
			const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
			expect(result.matches.map((m) => m.groupKey)).toEqual(["node-1"]);
			expect(queries[0]).toContain("tetragon.policy");
			expect(queries[0]).toContain("'tetragon'");
		}
		const shell = detectionTemplate("tetragon-shell-in-container")!.definition;
		const { reader, queries } = fakeReader(() => [{ g: "host:node-1", b: 0, v: 1, n: 1, first_ms: 1, last_ms: 2 }]);
		expect((await evaluateDefinition(shell, TENANT, { end: END }, reader)).matches).toHaveLength(1);
		expect(queries[0]).toContain("process.executable.path");
		expect(queries[0]).toContain("/bin/bash");
	});

	it("fire on access denied far above an app's own norm, and not at its norm", async () => {
		const def = detectionTemplate("logs-access-denied-rise")!.definition as BaselineDefinition;
		const history = Array.from({ length: 24 }, (_, i) => ({ g: "checkout", b: i + 1, v: 20 + (i % 3), n: 20, first_ms: 1, last_ms: 2 }));
		const rising = fakeReader(() => [{ g: "checkout", b: 0, v: 90, n: 90, first_ms: 1, last_ms: 2 }, ...history]);
		const flat = fakeReader(() => [{ g: "checkout", b: 0, v: 22, n: 22, first_ms: 1, last_ms: 2 }, ...history]);
		expect((await evaluateDefinition(def, TENANT, { end: END }, rising.reader)).matches.map((m) => m.groupKey)).toEqual(["checkout"]);
		expect((await evaluateDefinition(def, TENANT, { end: END }, flat.reader)).matches).toEqual([]);
		expect(rising.queries[0]).toContain("toUInt16OrZero");
	});

	it("fire when a credential reached an app's logs, masked or exposed", async () => {
		const def = detectionTemplate("logs-secret-in-logs")!.definition;
		const { reader, queries } = fakeReader(() => [{ g: "billing", b: 0, v: 1, n: 1, first_ms: 1, last_ms: 2 }]);
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
		expect(result.matches.map((m) => m.groupKey)).toEqual(["billing"]);
		expect(queries[0]).toContain("IN ('masked', 'exposed')");
		expect(queries[0]).toContain("'***'");
	});

	it("fire on an error storm within 30 minutes of a change to the same app, and not on a few errors or another app's change", () => {
		const def = parseDefinition(detectionTemplate("logs-error-storm-after-change")!.definition)[1] as SequenceDefinition;
		expect(def).toMatchObject({ subject: "app", withinMinutes: 30, thenCount: 50 });
		const windowStart = new Date(END.getTime() - def.windowMinutes * 60_000);
		const change = END.getTime() - 25 * 60_000;
		const storm = Array.from({ length: 60 }, (_, i) => ({ s: "checkout", at_ms: change + 60_000 + i * 1000 }));
		const few = Array.from({ length: 5 }, (_, i) => ({ s: "search", at_ms: change + 60_000 + i * 1000 }));
		const late = Array.from({ length: 60 }, (_, i) => ({ s: "late", at_ms: change + 31 * 60_000 + i }));
		const first = [
			{ s: "checkout", at_ms: change },
			{ s: "search", at_ms: change },
			{ s: "late", at_ms: change },
		];
		const matches = sequenceMatches(def, first, [...storm, ...few, ...late], windowStart, END);
		expect(matches.map((m) => m.groupKey)).toEqual(["checkout"]);
	});

	it("read app changes from the change signal by app", async () => {
		const def = detectionTemplate("logs-error-storm-after-change")!.definition;
		const change = END.getTime() - 20 * 60_000;
		const { reader, queries } = fakeReader(
			// The followers count, as the query answers it: 55 errors after the deploy.
			(sql) => (sql.includes("ARRAY JOIN") ? [{ s: "checkout", a_ms: change, n: 55, last_ms: change + 55_000 }] : []),
			(signal) => (signal.key === "app_changes" ? [{ at: change, fields: { kind: "deploy" }, dims: { app: "checkout" } }] : [])
		);
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
		expect(result.matches.map((m) => m.parts)).toEqual([[{ dimension: "app", value: "checkout" }]]);
		expect(queries[0]).toContain("'checkout'");
	});

	it("correlate an AI app's injection detections with its error logs", async () => {
		const def = parseDefinition(detectionTemplate("ai-app-errors-with-injection")!.definition)[1] as SequenceDefinition;
		expect(def).toMatchObject({ subject: "app", first: { signal: "injection_detections" }, then: { signal: "logs" }, thenCount: 10 });
		const at = END.getTime() - 10 * 60_000;
		const { reader } = fakeReader((sql, signal) =>
			signal.key === "injection_detections" ? [{ s: "chatbot", at_ms: at }] : sql.includes("ARRAY JOIN") ? [{ s: "chatbot", a_ms: at, n: 12, last_ms: at + 12_000 }] : []
		);
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
		expect(result.matches.map((m) => m.groupKey)).toEqual(["chatbot"]);
	});

	it("keep a sequence without thenCount as it was, and bound thenCount", () => {
		const base = { kind: "sequence", subject: "app", first: { signal: "app_changes", filters: [] }, then: { signal: "logs", filters: [] }, withinMinutes: 30, windowMinutes: 30 };
		expect(parseDefinition(base)[1]).not.toHaveProperty("thenCount");
		expect(parseDefinition({ ...base, thenCount: 1 })[1]).not.toHaveProperty("thenCount");
		expect(parseDefinition({ ...base, thenCount: LIMITS.maxThenCount + 1 })[0]).toEqual({ code: "bad_number", path: "thenCount" });
		expect(parseDefinition({ ...base, thenCount: 2.5 })[0]).toEqual({ code: "bad_number", path: "thenCount" });
	});

	it("fire on a privileged action by a user new to the app", async () => {
		const def = detectionTemplate("logs-admin-action-unusual")!.definition;
		const { reader, queries } = fakeReader(() => [{ g: "admin-portal", val: "u-new", first_ms: END.getTime() - 60_000, last_ms: END.getTime() - 60_000, n: 1 }]);
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader);
		expect(result.matches[0].parts).toEqual([
			{ dimension: "app", value: "admin-portal" },
			{ dimension: "person", value: "u-new" },
		]);
		expect(queries[0]).toContain("impersonat");
	});
});
