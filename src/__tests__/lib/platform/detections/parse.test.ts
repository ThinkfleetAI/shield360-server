/**
 * @jest-environment node
 *
 * SHIELD: detection rules from a request — each kind's definition is checked
 * against the catalogue and its bounds, nothing unknown is accepted, a PATCH
 * keeps what it leaves out, and every shipped template is a valid rule.
 */
import { DEFAULT_ACTIONS, parseActions, parseDefinition, parseRuleInput } from "@/lib/platform/detections/parse";
import { SIGNALS, signalByKey } from "@/lib/platform/detections/signals";
import { detectionTemplates } from "@/lib/platform/detections/templates";
import { signalsOf } from "@/lib/platform/detections/types";
import templatesJson from "@/lib/platform/detections/templates.json";
import getMessage from "@/constants/messages";

const threshold = {
	kind: "threshold",
	signal: "guard_decisions",
	filters: [{ field: "outcome", operator: "equals", value: "blocked" }],
	aggregate: { fn: "count" },
	groupBy: "person",
	comparator: "gt",
	value: 20,
	windowMinutes: 60,
};

const code = (input: unknown) => parseDefinition(input)[0]?.code ?? null;

describe("definitions", () => {
	it("accepts each kind", () => {
		expect(parseDefinition(threshold)[1]).toMatchObject({ kind: "threshold", groupBy: "person", value: 20 });
		expect(
			parseDefinition({ kind: "baseline", signal: "usage", filters: [], aggregate: { fn: "sum", measure: "cost_usd" }, groupBy: "model", windowMinutes: 1440, historyDays: 14, method: "zscore", threshold: 3, minVolume: 1 })[1]
		).toMatchObject({ kind: "baseline", seasonality: "none" });
		expect(
			parseDefinition({ kind: "sequence", subject: "session", first: { signal: "agent_tool_calls", filters: [] }, then: { signal: "agent_tool_calls" }, withinMinutes: 10, windowMinutes: 30 })[1]
		).toMatchObject({ kind: "sequence", then: { filters: [] } });
		expect(parseDefinition({ kind: "first_seen", signal: "network_observations", filters: [], field: "key", groupBy: "person", lookbackDays: 30, windowMinutes: 60 })[1]).toMatchObject({ field: "key" });
		expect(parseDefinition({ kind: "absence", signal: "collector_heartbeats", groupBy: "machine", silentMinutes: 60, expectedDays: 2 })[1]).toMatchObject({ kind: "absence" });
	});

	it("refuses anything unknown or out of bounds", () => {
		expect(code(null)).toBe("not_object");
		expect(code({ ...threshold, kind: "magic" })).toBe("unknown_kind");
		expect(code({ ...threshold, signal: "otel_traces" })).toBe("unknown_signal");
		expect(code({ ...threshold, filters: [{ field: "user_name", operator: "equals", value: "x" }] })).toBe("unknown_field");
		expect(code({ ...threshold, filters: [{ field: "__proto__", operator: "equals", value: "x" }] })).toBe("unknown_field");
		expect(code({ ...threshold, filters: [{ field: "outcome", operator: "gt", value: "1" }] })).toBe("bad_operator");
		expect(code({ ...threshold, filters: [{ field: "outcome", operator: "regex", value: "(" }] })).toBe("bad_value");
		expect(code({ ...threshold, filters: [{ field: "outcome", operator: "equals", value: "x".repeat(501) }] })).toBe("bad_value");
		expect(code({ ...threshold, filters: Array.from({ length: 11 }, () => threshold.filters[0]) })).toBe("too_many_filters");
		expect(code({ ...threshold, groupBy: "domain" })).toBe("bad_dimension");
		expect(code({ ...threshold, aggregate: { fn: "sum", measure: "seconds" } })).toBe("bad_aggregate");
		expect(code({ ...threshold, aggregate: { fn: "median" } })).toBe("bad_aggregate");
		expect(code({ ...threshold, windowMinutes: 1 })).toBe("bad_number");
		expect(code({ ...threshold, windowMinutes: 60.5 })).toBe("bad_number");
		expect(code({ ...threshold, value: Infinity })).toBe("bad_number");
		expect(code({ ...threshold, comparator: "eq" })).toBe("bad_value");
	});

	it("keeps a baseline's history readable", () => {
		const base = { kind: "baseline", signal: "usage", filters: [], aggregate: { fn: "count" }, groupBy: "person", method: "ratio", threshold: 3 };
		expect(code({ ...base, windowMinutes: 5, historyDays: 30 })).toBe("too_much_history");
		expect(code({ ...base, windowMinutes: 60, historyDays: 14, seasonality: "hour_of_week" })).toBeNull();
		expect(code({ ...base, windowMinutes: 425, historyDays: 14, seasonality: "hour_of_week" })).toBe("bad_number");
		expect(code({ ...base, windowMinutes: 60, historyDays: 3, seasonality: "hour_of_week" })).toBe("bad_number");
		expect(code({ ...base, windowMinutes: 1440, historyDays: 1 })).toBe("bad_number");
		expect(code({ ...base, windowMinutes: 60, historyDays: 14, threshold: 0.1 })).toBe("bad_number");
	});

	it("needs a sequence's subject on both signals", () => {
		const seq = { kind: "sequence", first: { signal: "alert_events", filters: [] }, then: { signal: "agent_tool_calls", filters: [] }, withinMinutes: 10, windowMinutes: 30 };
		expect(code({ ...seq, subject: "machine" })).toBeNull();
		expect(code({ ...seq, subject: "session" })).toBe("bad_dimension");
		expect(code({ ...seq, subject: "machine", withinMinutes: 0 })).toBe("bad_number");
	});

	it("keeps a first sighting's window inside its lookback, and its group apart from its value", () => {
		const fs = { kind: "first_seen", signal: "usage", filters: [], field: "model", groupBy: null, lookbackDays: 1, windowMinutes: 60 };
		expect(code(fs)).toBeNull();
		expect(code({ ...fs, windowMinutes: 1440 })).toBe("bad_number");
		expect(code({ ...fs, groupBy: "model" })).toBe("bad_dimension");
	});
});

describe("rules", () => {
	const rule = { name: "Blocks spike", definition: threshold };

	it("fills defaults and refuses unknown fields", () => {
		expect(parseRuleInput(rule)[1]).toMatchObject({ severity: "warning", enabled: false, scheduleMinutes: 15, cooldownMinutes: 60, actions: DEFAULT_ACTIONS });
		expect(parseRuleInput({ ...rule, databaseConfigId: "cfg_b" })[0]).toEqual({ code: "unknown_field", path: "databaseConfigId" });
		expect(parseRuleInput({ ...rule, name: " " })[0]?.code).toBe("bad_name");
		expect(parseRuleInput({ ...rule, name: "a\u0000b" })[0]?.code).toBe("bad_name");
		expect(parseRuleInput({ ...rule, severity: "high" })[0]?.code).toBe("bad_severity");
		expect(parseRuleInput({ ...rule, scheduleMinutes: 1 })[0]?.code).toBe("bad_number");
		expect(parseRuleInput({ ...rule, cooldownMinutes: -1 })[0]?.code).toBe("bad_number");
		expect(parseRuleInput({ ...rule, enabled: "yes" })[0]?.code).toBe("bad_value");
	});

	it("keeps what a PATCH leaves out", () => {
		const [, base] = parseRuleInput({ ...rule, severity: "critical", scheduleMinutes: 30 });
		const [err, patched] = parseRuleInput({ enabled: true }, base!);
		expect(err).toBeNull();
		expect(patched).toMatchObject({ name: "Blocks spike", severity: "critical", scheduleMinutes: 30, enabled: true, definition: { kind: "threshold" } });
	});

	it("checks actions", () => {
		expect(parseActions({ alert: false, investigate: true, risk: { enabled: true, category: "data_leakage" } })[1]).toEqual({ alert: false, investigate: true, risk: { enabled: true, category: "data_leakage" } });
		expect(parseActions({ risk: { enabled: true, category: "made_up" } })[0]?.code).toBe("bad_actions");
		expect(parseActions({ investigate: "yes" })[0]?.code).toBe("bad_actions");
	});
});

describe("catalogue", () => {
	it("names every signal, field, dimension and measure for the screens", () => {
		const m = getMessage();
		for (const signal of SIGNALS) {
			expect(m.DETECTION_SIGNAL_LABELS[signal.key]).toBeTruthy();
			expect(m.DETECTION_SIGNAL_HELP[signal.key]).toBeTruthy();
			for (const field of Object.keys(signal.fields)) expect(m.DETECTION_FIELD_LABELS[field]).toBeTruthy();
			for (const dim of Object.keys(signal.dimensions)) expect(m.DETECTION_DIMENSION_LABELS[dim]).toBeTruthy();
			for (const measure of Object.keys(signal.measures)) expect(m.DETECTION_MEASURE_LABELS[measure]).toBeTruthy();
		}
	});

	it("never offers a column that holds content or a stopped value", () => {
		for (const signal of SIGNALS) {
			for (const [key, field] of Object.entries(signal.fields)) {
				expect(["findings", "fingerprints", "subject", "message", "override_reason", "matched", "url"]).not.toContain(key);
				if (key === "args" || key === "action_text") expect(field.filterOnly).toBe(true);
			}
		}
	});
});

describe("templates", () => {
	it("are all valid, disabled, named, and read signals that exist", () => {
		const templates = detectionTemplates();
		expect(templates).toHaveLength((templatesJson as unknown[]).length);
		expect(new Set(templates.map((t) => t.key)).size).toBe(templates.length);
		for (const t of templates) {
			expect(t.enabled).toBe(false);
			expect(t.name).toBeTruthy();
			for (const key of signalsOf(t.definition)) expect(signalByKey(key)).toBeDefined();
		}
	});

	// SHIELD: enforcement coverage — removing coding-agent hooks raises collector.tamper, so nothing is waiting on a producer.
	it("mark a template available once its alert kind is emitted", () => {
		const templates = detectionTemplates();
		expect(templates.find((t) => t.key === "tamper-then-bypass-machine")).toMatchObject({ requires: "collector.tamper", available: true });
		expect(templates.filter((t) => !t.available).map((t) => t.key)).toEqual([]);
	});

	it("cover the library the product promises", () => {
		expect(detectionTemplates().map((t) => t.key)).toEqual([
			"sensitive-blocks-spike-person",
			"sent-anyway-person",
			"unapproved-model-first-seen",
			"spend-anomaly-person",
			"spend-anomaly-model",
			"mcp-tool-first-seen",
			"secret-read-then-outbound",
			"tamper-then-bypass-machine",
			"guard-silent-machine",
			"injection-burst",
			"agent-loop-spike",
			"mcp-call-then-outbound",
			"sent-anyway-then-unapproved-model",
			// SHIELD: activity provenance.
			"privileged-cloud-command-by-agent",
			"agent-touches-secret-files",
			"agent-denied-actions-spike",
			"agent-session-cost-runaway",
			// SHIELD: security cases — insider-risk templates.
			"insider-personal-account-bulk",
			"insider-repeated-sensitive-pastes",
			"insider-unapproved-ai-after-warning",
			"insider-usage-spike-baseline",
			"insider-credentials-pasted",
			// SHIELD: agent containment.
			"gateway-agent-denied-repeatedly",
			"gateway-agent-sensitive-then-other-tool",
			// SHIELD: security per app.
			"app-llm-error-rate",
			"app-llm-p95-latency",
			"app-cost-per-call-rise",
			"app-token-anomaly",
			"app-injection-burst",
			"app-sensitive-blocks-spike",
			"app-evaluation-failures",
			"rasp-blocked-exploit",
			"rasp-attempts-spike",
			// SHIELD: AI app security.
			"ai-app-jailbreak-spike",
			"ai-app-jailbreak-repeat-user",
			"ai-app-cross-tenant-answer",
			"ai-app-mcp-rug-pull",
			"ai-app-limit-abuse-user",
			// SHIELD: detections from logs.
			"logs-auth-failure-burst-user",
			"logs-auth-failure-burst-ip",
			"logs-access-denied-rise",
			"logs-secret-in-logs",
			"logs-error-storm-after-change",
			"logs-admin-action-unusual",
			"ai-app-errors-with-injection",
			// SHIELD: runtime security — Tetragon events from Kubernetes nodes.
			"tetragon-sensitive-file-access",
			"tetragon-privilege-escalation",
			"tetragon-shell-in-container",
			"tetragon-unexpected-egress",
		]);
		const kinds = new Set(detectionTemplates().map((t) => t.definition.kind));
		expect(Array.from(kinds).sort()).toEqual(["absence", "baseline", "first_seen", "sequence", "threshold"]);
	});
});

// SHIELD: security per app — avg and p95 need a measure the signal has.
describe("measured aggregates", () => {
	const def = (aggregate: unknown) => ({
		name: "x",
		severity: "warning",
		definition: { kind: "threshold", signal: "llm_spans", filters: [], aggregate, groupBy: "app", comparator: "gt", value: 1, windowMinutes: 15 },
	});

	it("accepts avg and p95 of a measure, grouped by app", () => {
		for (const fn of ["avg", "p95"]) {
			const [err, fields] = parseRuleInput(def({ fn, measure: "duration_ms" }));
			expect(err).toBeNull();
			expect(fields?.definition).toMatchObject({ aggregate: { fn, measure: "duration_ms" }, groupBy: "app" });
		}
	});

	it("refuses one without a measure, or with one the signal lacks", () => {
		expect(parseRuleInput(def({ fn: "avg" }))[0]?.code).toBe("bad_aggregate");
		expect(parseRuleInput(def({ fn: "p95", measure: "seconds" }))[0]?.code).toBe("bad_aggregate");
	});
});
