/**
 * @jest-environment node
 *
 * SHIELD: detections from logs — what review of the logs signal found:
 * secret-shaped groups, client addresses leaving the platform, a sequence
 * starved by another app's events, structured credentials stored as written,
 * and every value a person or a log record controls reaching SQL only as a
 * closed, escaped literal.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { readFileSync } from "fs";
import { join } from "path";
import { outboundAttributes } from "@/lib/alerts/outbound";
import { Pseudonymiser, scrub } from "@/lib/platform/analyst/privacy";
import { evaluateDefinition, type DetectionReader } from "@/lib/platform/detections/evaluate";
import { LOG_CREDENTIAL_SQL } from "@/lib/platform/detections/logs";
import { parseDefinition, parseFilters } from "@/lib/platform/detections/parse";
import { bucketQuery, eventsQuery, followersQuery } from "@/lib/platform/detections/query";
import { signalByKey, type SignalDefinition } from "@/lib/platform/detections/signals";
import { detectionTemplate } from "@/lib/platform/detections/templates";
import { LIMITS, type DetectionDefinition, type SequenceDefinition, type ThresholdDefinition } from "@/lib/platform/detections/types";
import { isSensitiveKey, maskSecrets, maskText } from "@/lib/platform/masking/contract";

const TENANT = "11111111-1111-4111-8111-111111111111";
const END = new Date("2026-10-30T12:00:00.000Z");
const logs = signalByKey("logs") as SignalDefinition;

function reader(answer: (sql: string, signal: SignalDefinition) => Record<string, unknown>[]): DetectionReader {
	return {
		query: async (sql, signal) => answer(sql, signal),
		events: async () => [],
		prices: async () => [],
	};
}

describe("the masking contract in the client", () => {
	const cases = JSON.parse(readFileSync(join(__dirname, "../../../../../../../sdk/rasp/testdata/masking.json"), "utf8")) as {
		text: { name: string; in: string; out: string }[];
		limited: { name: string; in: string; limit: number; out: string }[];
		keys: { key: string; sensitive: boolean }[];
	};
	it.each(cases.text.map((c) => [c.name, c] as const))("text: %s", (_name, c) => expect(maskSecrets(c.in)).toBe(c.out));
	it.each(cases.limited.map((c) => [c.name, c] as const))("limited: %s", (_name, c) => expect(maskText(c.in, c.limit)).toBe(c.out));
	it.each(cases.keys.map((c) => [c.key, c] as const))("key: %s", (_name, c) => expect(isSensitiveKey(c.key)).toBe(c.sensitive));
});

describe("finding 1: a group value the masking contract would mask never becomes a match", () => {
	const SECRETS = ["9f2c4e7a1b3d5f6e8a0c2e4f6a8b", "password=hunter2", "Bearer abc123", "***", "ghp-AbC12xYz98QrS45tUv"];

	it("drops secret-shaped people and addresses from threshold matches", async () => {
		const def: ThresholdDefinition = { kind: "threshold", signal: "logs", filters: [], aggregate: { fn: "count" }, groupBy: "person", comparator: "gte", value: 1, windowMinutes: 15 };
		const rows = ["u-17", "ann@example.com", ...SECRETS].map((g) => ({ g, b: 0, v: 5, n: 5, first_ms: 1, last_ms: 2 }));
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader(() => rows));
		expect(result.matches.map((m) => m.groupKey).sort()).toEqual(["ann@example.com", "u-17"]);
	});

	it("drops them from first sightings, the new value as well as the group", async () => {
		const def = detectionTemplate("logs-admin-action-unusual")!.definition;
		const rows = [
			{ g: "admin-portal", val: "u-new", first_ms: END.getTime() - 60_000, last_ms: END.getTime() - 60_000, n: 1 },
			{ g: "admin-portal", val: SECRETS[0], first_ms: END.getTime() - 60_000, last_ms: END.getTime() - 60_000, n: 1 },
		];
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader(() => rows));
		expect(result.matches.map((m) => m.parts[1].value)).toEqual(["u-new"]);
	});
});

describe("finding 2: a client address never leaves the platform or reaches a model", () => {
	it("is held back from outbound channels like a person or a host", () => {
		const out = outboundAttributes({ address: "203.0.113.9", clientAddress: "203.0.113.9", client_address: "203.0.113.9", count: 3 });
		expect(out).toEqual({ count: 3 });
	});

	it("is dropped from what the analyst sends a model, and a detection's subject is aliased by its type", () => {
		const p = new Pseudonymiser();
		const text = JSON.stringify(
			scrub(
				[
					{ subjectType: "address", subject: "203.0.113.9", count: 3 },
					{ subjectType: "app", subject: "checkout", address: "198.51.100.4" },
					{ subjectType: "person", subject: "ann.lima" },
					{ subjectType: "machine", subject: "ann-macbook" },
				],
				p
			)
		);
		expect(text).not.toContain("203.0.113.9");
		expect(text).not.toContain("198.51.100.4");
		expect(text).not.toContain("ann.lima");
		expect(text).not.toContain("ann-macbook");
		expect(text).toContain("checkout");
	});
});

describe("finding 3: another app's events never starve a sequence", () => {
	const at = (min: number) => END.getTime() - min * 60_000;
	/** The logs table, as the fake database holds it: 5,000 errors from a noisy app, then the storm after a deploy. */
	const errors = [
		...Array.from({ length: 5000 }, (_, i) => ({ s: "noisy", at_ms: at(29) + i })),
		...Array.from({ length: 60 }, (_, i) => ({ s: "checkout", at_ms: at(10) + 1000 * (i + 1) })),
	];
	const anchors = [{ s: "checkout", at_ms: at(10) }];

	/** Answers each query as ClickHouse would: a plain read is cut at its LIMIT, oldest first; a followers count is exact. */
	const db = reader((sql, signal) => {
		if (signal.key === "injection_detections") return anchors;
		if (sql.includes("ARRAY JOIN")) {
			return anchors.map((a) => {
				const after = errors.filter((e) => e.s === a.s && e.at_ms >= a.at_ms && e.at_ms <= a.at_ms + 15 * 60_000);
				return { s: a.s, a_ms: a.at_ms, n: after.length, last_ms: Math.max(...after.map((e) => e.at_ms)) };
			});
		}
		return errors.slice(0, LIMITS.maxEventRows);
	});

	it("still finds the storm in the app the injection was about", async () => {
		const def = detectionTemplate("ai-app-errors-with-injection")!.definition;
		const result = await evaluateDefinition(def, TENANT, { end: END }, db);
		expect(result.matches.map((m) => m.groupKey)).toEqual(["checkout"]);
		expect(result.matches[0].count).toBe(1);
	});

	it("counts followers per anchor, only for the anchors' own subjects, in a bounded query", () => {
		const def = parseDefinition(detectionTemplate("ai-app-errors-with-injection")!.definition)[1] as SequenceDefinition;
		const sql = followersQuery(logs, def.subject, def.then.filters, { tenantId: TENANT }, anchors, def.withinMinutes, new Date(at(30)), END);
		expect(sql).toContain("ARRAY JOIN");
		expect(sql).toContain("'checkout'");
		expect(sql).toContain(`toInt64(${anchors[0].at_ms})`);
		expect(sql).toMatch(/LIMIT \d+$/);
		expect(sql.slice(sql.indexOf("SELECT"), sql.indexOf("FROM"))).not.toMatch(/\bBody\b/);
	});

	it("says it was cut short when there are more anchors than it reads", async () => {
		const def = detectionTemplate("ai-app-errors-with-injection")!.definition;
		const many = Array.from({ length: LIMITS.maxSequenceAnchors + 5 }, (_, i) => ({ s: `app-${i}`, at_ms: at(10) }));
		const result = await evaluateDefinition(def, TENANT, { end: END }, reader((sql, signal) => (signal.key === "injection_detections" ? many : [])));
		expect(result.truncated).toBe(true);
	});
});

describe("finding 5: a credential stored as written in a structured attribute is found", () => {
	it("tests attributes in the exposed branch too, by the contract's sensitive names", () => {
		const exposed = LOG_CREDENTIAL_SQL.slice(LOG_CREDENTIAL_SQL.indexOf("'masked',\n\tarrayExists") + 1);
		const branch = exposed.slice(exposed.indexOf("'masked'"), exposed.lastIndexOf("'exposed'"));
		expect(branch).toMatch(/arrayExists\(.*LogAttributes/s);
		expect(branch).toContain("'***'");
		// Sensitive names are compared by word, as the contract splits them: total_tokens is not a token.
		expect(LOG_CREDENTIAL_SQL).toContain("splitByRegexp");
		expect(LOG_CREDENTIAL_SQL).not.toContain("match(k, '(?i)(password|");
	});
});

describe("hostile values reach SQL only as closed literals (P1)", () => {
	const MARK = "INJECTED";
	const HOSTILE = [
		`x' OR '${MARK}'='${MARK}`,
		`x\\' OR ${MARK} --`,
		`x\\`,
		`') UNION SELECT ${MARK} --`,
		`a'; DROP TABLE otel_logs; -- ${MARK}`,
		`${MARK}\u0000'\n) OR 1=1`,
		`x\\\\' OR ${MARK}`,
		`'${MARK}'`,
	];
	/** What is left of SQL when every well-formed ClickHouse string literal is removed. */
	const outsideLiterals = (sql: string) => sql.replace(/'(?:[^'\\]|\\.)*'/g, "''");

	const stringFields = Object.entries(logs.fields)
		.filter(([, f]) => f.type === "string")
		.map(([k]) => k);
	const OPERATORS = ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "regex", "in", "not_in"] as const;

	it("every string field, every operator, in every query kind", () => {
		let checked = 0;
		for (const field of stringFields) {
			for (const operator of OPERATORS) {
				for (const value of HOSTILE) {
					const [err, filters] = parseFilters([{ field, operator, value }], logs, "filters");
					if (err || !filters) continue;
					const def: DetectionDefinition = { kind: "threshold", signal: "logs", filters, aggregate: { fn: "count" }, groupBy: "app", comparator: "gte", value: 1, windowMinutes: 15 };
					const queries = [
						bucketQuery(def, logs, { tenantId: TENANT }, { end: END, windowMinutes: 15, totalBuckets: 1, evalBuckets: 1 }),
						eventsQuery(logs, "app", filters, { tenantId: TENANT }, new Date(END.getTime() - 900_000), END),
						followersQuery(logs, "app", filters, { tenantId: TENANT }, [{ s: value, at_ms: END.getTime() - 60_000 }], 15, new Date(END.getTime() - 900_000), END),
					];
					for (const sql of queries) {
						expect(outsideLiterals(sql)).not.toContain(MARK);
						checked += 1;
					}
				}
			}
		}
		expect(checked).toBeGreaterThan(stringFields.length * OPERATORS.length);
	});

	it("subjects read from log records (sequence anchors) are literals too", () => {
		for (const value of HOSTILE) {
			const sql = followersQuery(logs, "app", [], { tenantId: TENANT }, [{ s: value, at_ms: END.getTime() - 60_000 }], 15, new Date(END.getTime() - 900_000), END);
			expect(outsideLiterals(sql)).not.toContain(MARK);
		}
	});

	it("numbers, booleans, fields, groupings and the tenant are refused, never interpolated", () => {
		for (const value of HOSTILE) {
			expect(parseFilters([{ field: "http_status", operator: "gt", value }], logs, "f")[0]).not.toBeNull();
			expect(parseFilters([{ field: "http_status", operator: "between", value: `1,${value}` }], logs, "f")[0]).not.toBeNull();
			expect(parseFilters([{ field: "error", operator: "equals", value }], logs, "f")[0]).not.toBeNull();
			expect(parseFilters([{ field: value, operator: "equals", value: "x" }], logs, "f")[0]).not.toBeNull();
			expect(parseDefinition({ kind: "threshold", signal: "logs", filters: [], aggregate: { fn: "count" }, groupBy: value, comparator: "gte", value: 1, windowMinutes: 15 })[0]).not.toBeNull();
			expect(parseDefinition({ kind: "threshold", signal: value, filters: [], aggregate: { fn: "count" }, groupBy: null, comparator: "gte", value: 1, windowMinutes: 15 })[0]).not.toBeNull();
			const def: ThresholdDefinition = { kind: "threshold", signal: "logs", filters: [], aggregate: { fn: "count" }, groupBy: null, comparator: "gte", value: 1, windowMinutes: 15 };
			expect(() => bucketQuery(def, logs, { tenantId: value }, { end: END, windowMinutes: 15, totalBuckets: 1, evalBuckets: 1 })).toThrow();
		}
	});
});
