/**
 * @jest-environment node
 *
 * SHIELD: alerts as code — the PromQL reader, the Prometheus rule to
 * Shield360 rule mapping (every supported shape, and the refusals with their
 * reasons), hostile rule files, and export that round-trips through import.
 */
import { parseDuration, formatDuration, parsePromQl, regexAlternatives, regexEscape, PromQlError } from "@/lib/alerts/prometheus/promql";
import { mapPromRule, toPromRule, promAlertName } from "@/lib/alerts/prometheus/map";
import { previewRuleFile, toPreview, toPromRuleFile, PROM_FILE_MAX_BYTES } from "@/lib/alerts/prometheus/rule-file";
import { parseRuleInput } from "@/lib/alerts/rules/types";
import type { RuleView } from "@/lib/alerts/shared";
import getMessage from "@/constants/messages";

const m = getMessage();
const CALLS = "traces_span_metrics_calls_total";
const ERR = `status_code="STATUS_CODE_ERROR"`;

const ok = (rule: Record<string, unknown>) => {
	const r = mapPromRule({ alert: "A", ...rule });
	if (!r.ok) throw new Error(`expected a mapping, got: ${r.reason}`);
	return r;
};
const reasonOf = (rule: Record<string, unknown>) => {
	const r = mapPromRule({ alert: "A", ...rule });
	if (r.ok) throw new Error(`expected a refusal, got: ${r.summary}`);
	return r.reason;
};

describe("PromQL reader", () => {
	it("reads durations and writes the shortest form", () => {
		expect(parseDuration("5m")).toBe(300);
		expect(parseDuration("1h30m")).toBe(5400);
		expect(parseDuration("500ms")).toBe(0.5);
		expect(parseDuration("5")).toBeNull();
		expect(parseDuration("5 m")).toBeNull();
		expect(parseDuration(300)).toBeNull();
		expect(formatDuration(300)).toBe("5m");
		expect(formatDuration(3600)).toBe("1h");
		expect(formatDuration(90)).toBe("90s");
	});

	it("parses aggregation modifiers before or after the arguments", () => {
		const a = parsePromQl(`sum by (service_name) (rate(${CALLS}[5m])) > 1`);
		const b = parsePromQl(`sum(rate(${CALLS}[5m])) by (service_name) > 1`);
		expect(a).toEqual(b);
	});

	it("treats a regex as a value list only when every alternative is literal", () => {
		expect(regexAlternatives("a|b|api\\.v1")).toEqual(["a", "b", "api.v1"]);
		expect(regexAlternatives("5..")).toBeNull();
		expect(regexAlternatives("a|")).toBeNull();
		expect(regexAlternatives("checkout.*")).toBeNull();
		expect(regexAlternatives(regexEscape("a.b|c"))).toEqual(["a.b|c"]);
	});

	it.each([
		[`sum(rate(${CALLS}[5m] offset 1h)) > 1`, "offset"],
		[`sum(rate(${CALLS}[5m:1m])) > 1`, "subquery"],
		[`sum(rate(${CALLS}[5m])) > bool 1`, "bool"],
		[`sum(rate(a[5m])) / on (job) sum(rate(b[5m])) > 1`, "on"],
		[`up == 0 and up == 0`, "and"],
		[`sum(rate(${CALLS}[5m])) % 2 > 1`, "%"],
	])("refuses %s as a feature (%s)", (expr, feature) => {
		expect(() => parsePromQl(expr)).toThrow(PromQlError);
		try {
			parsePromQl(expr);
		} catch (err) {
			expect((err as PromQlError).code).toBe("feature");
			expect((err as PromQlError).detail).toBe(feature);
		}
	});

	it("refuses unreadable, oversized and deeply nested input", () => {
		for (const expr of ["", "sum(", "{{", `"unterminated`, "a{b=c}", "x".repeat(3000), `${"(".repeat(200)}1${")".repeat(200)} > 1`, `a{b="\\q"}`]) {
			expect(() => parsePromQl(expr)).toThrow(PromQlError);
		}
	});
});

describe("mapping span-metric rules", () => {
	it("maps an error ratio per service, with for: as readings", () => {
		const r = ok({
			expr: `sum by (service_name) (rate(${CALLS}{${ERR}, deployment_environment="prod"}[5m])) / sum by (service_name) (rate(${CALLS}{deployment_environment="prod"}[5m])) > 0.05`,
			for: "2m",
			labels: { severity: "critical" },
		});
		expect(r.body).toMatchObject({
			type: "span_health",
			severity: "critical",
			params: { metric: "error_rate", operator: "gt", threshold: 0.05, windowSec: 300, groupBy: ["service"], conditions: [{ field: "environment", op: "eq", values: ["prod"] }], minSamples: 0 },
			fireAfter: 8,
			resolveAfter: 1,
		});
		expect(r.notes).toContain(m.PROM_NOTE_FOR("2m", 8));
		expect(r.notes).toContain(m.PROM_NOTE_FROM_SPANS);
		expect(r.summary).toContain("5%");
	});

	it("maps × 100 percentages to a share and says so", () => {
		const r = ok({ expr: `(sum(rate(${CALLS}{${ERR}}[5m])) / sum(rate(${CALLS}[5m]))) * 100 > 5` });
		expect((r.body.params as { threshold: number }).threshold).toBeCloseTo(0.05);
		expect(r.notes).toContain(m.PROM_NOTE_PERCENT);
	});

	it("flips a number on the left", () => {
		const r = ok({ expr: `0.05 < sum(rate(${CALLS}{${ERR}}[5m])) / sum(rate(${CALLS}[5m]))` });
		expect(r.body.params).toMatchObject({ operator: "gt", threshold: 0.05 });
	});

	it("maps counts: increase as is, rate times the window with a note", () => {
		expect(ok({ expr: `sum(increase(${CALLS}{service_name="checkout"}[10m])) < 1` }).body.params).toMatchObject({
			metric: "request_count",
			operator: "lt",
			threshold: 1,
			windowSec: 600,
			conditions: [{ field: "service", op: "eq", values: ["checkout"] }],
		});
		const r = ok({ expr: `sum(rate(calls_total{${ERR}}[1m])) > 2` });
		expect(r.body.params).toMatchObject({ metric: "error_count", threshold: 120, windowSec: 60 });
		expect(r.notes).toContain(m.PROM_NOTE_RATE_TO_COUNT("1m", 60));
	});

	it("maps p95 latency, converting seconds to milliseconds", () => {
		const r = ok({ expr: `histogram_quantile(0.95, sum by (le, span_name) (rate(traces_span_metrics_duration_seconds_bucket{service_name=~"api|web"}[5m]))) > 0.5` });
		expect(r.body.params).toMatchObject({
			metric: "p95_latency_ms",
			threshold: 500,
			groupBy: ["span_name"],
			conditions: [{ field: "service", op: "in", values: ["api", "web"] }],
		});
	});

	it("maps average latency from sum over count", () => {
		const r = ok({ expr: `sum(rate(duration_milliseconds_sum[5m])) / sum(rate(duration_milliseconds_count[5m])) >= 250` });
		expect(r.body.params).toMatchObject({ metric: "avg_latency_ms", operator: "gte", threshold: 250 });
	});

	it("keeps the severity it knows and notes everything it does not keep", () => {
		const r = ok({ expr: `sum(increase(${CALLS}[5m])) > 1`, labels: { severity: "page", team: "core" }, annotations: { summary: "x", runbook_url: "y" } });
		expect(r.body.severity).toBe("warning");
		expect(r.notes).toEqual(expect.arrayContaining([m.PROM_NOTE_SEVERITY("page"), m.PROM_NOTE_LABELS("team"), m.PROM_NOTE_ANNOTATIONS("summary, runbook_url")]));
	});

	it("caps for: at the longest streak and says so", () => {
		const r = ok({ expr: `sum(increase(${CALLS}[5m])) > 1`, for: "10m", keep_firing_for: "1m" });
		expect(r.body).toMatchObject({ fireAfter: 20, resolveAfter: 5 });
		expect(r.notes).toContain(m.PROM_NOTE_FOR_CAPPED("10m", 20));
	});

	it("produces bodies the save path accepts", () => {
		const r = ok({ expr: `sum(increase(${CALLS}[5m])) > 1` });
		expect(parseRuleInput(r.body)[0]).toBeNull();
	});

	it.each([
		["recording rule", { record: "job:x", alert: undefined, expr: "x" }, m.PROM_REASON_RECORDING],
		["no expression", { expr: "" }, m.PROM_REASON_NO_EXPR],
		["absent()", { expr: "absent(up) == 1" }, m.PROM_REASON_COMPARISON],
		["up == 0", { expr: "up == 0" }, m.PROM_REASON_COMPARISON],
		["node_exporter", { expr: `node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.1` }, m.PROM_REASON_SHAPE],
		["an unknown metric", { expr: `sum(rate(http_requests_total{code=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) > 0.05` }, m.PROM_REASON_METRIC("http_requests_total")],
		["p99", { expr: `histogram_quantile(0.99, sum by (le) (rate(duration_milliseconds_bucket[5m]))) > 1` }, m.PROM_REASON_QUANTILE("0.99")],
		["no le", { expr: `histogram_quantile(0.95, sum(rate(duration_milliseconds_bucket[5m]))) > 1` }, m.PROM_REASON_QUANTILE_LE],
		["a per-series rate", { expr: `rate(${CALLS}[5m]) > 1` }, m.PROM_REASON_NOT_AGGREGATED],
		["an unknown label", { expr: `sum(rate(${CALLS}{span_kind="SPAN_KIND_SERVER"}[5m])) > 1` }, m.PROM_REASON_LABEL("span_kind")],
		["a real regex", { expr: `sum(rate(${CALLS}{service_name=~"check.*"}[5m])) > 1` }, m.PROM_REASON_REGEX("service_name")],
		["mismatched sides", { expr: `sum(rate(${CALLS}{${ERR}}[5m])) / sum(rate(${CALLS}[10m])) > 0.1` }, m.PROM_REASON_MISMATCH],
		["a ratio with no error side", { expr: `sum(rate(${CALLS}[5m])) / sum(rate(${CALLS}[5m])) > 0.1` }, m.PROM_REASON_ERROR_MATCHER],
		["a window too long", { expr: `sum(increase(${CALLS}[2h])) > 1` }, m.PROM_REASON_WINDOW("2h", "30s", "1h")],
		["without", { expr: `sum without (span_name) (rate(${CALLS}[5m])) > 1` }, m.PROM_REASON_WITHOUT],
		["offset", { expr: `sum(rate(${CALLS}[5m] offset 1h)) > 1` }, m.PROM_REASON_FEATURE("offset")],
		["a bad for:", { expr: `sum(increase(${CALLS}[5m])) > 1`, for: "soon" }, m.PROM_REASON_DURATION("for")],
		["an error rate over 1", { expr: `sum(rate(${CALLS}{${ERR}}[5m])) / sum(rate(${CALLS}[5m])) > 5` }, m.ALERT_RULE_INVALID_RATE],
	])("refuses %s with its reason", (_label, rule, reason) => {
		const r = mapPromRule({ alert: "A", ...(rule as object) });
		const final = r.ok ? parseRuleInput(r.body)[0] : r.reason;
		expect(final).toBe(reason);
	});
});

describe("mapping host metric rules", () => {
	it("maps CPU as 1 - idle, with for: as the sustained window", () => {
		const r = ok({ expr: `1 - avg by (host_name) (system_cpu_utilization{state="idle"}) > 0.9`, for: "5m" });
		expect(r.body).toMatchObject({
			type: "infra_metric",
			params: { metric: "cpu", operator: "gt", threshold: 0.9, windowSec: 300, aggregation: "sustained", groupBy: "entity", service: null },
			fireAfter: 1,
		});
		expect(r.notes).toContain(m.PROM_NOTE_INFRA_WINDOW("5m"));
		expect(parseRuleInput(r.body)[0]).toBeNull();
	});

	it("maps memory, disk and bytes metrics, and a service filter", () => {
		expect(ok({ expr: `sum by (host_name) (system_memory_utilization{state="used"}) * 100 > 85`, for: "10m" }).body.params).toMatchObject({ metric: "memory", threshold: 0.85, windowSec: 600 });
		const disk = ok({ expr: `max(system_filesystem_utilization{service_name="db"}) > 0.9` });
		expect(disk.body.params).toMatchObject({ metric: "disk", groupBy: "none", service: "db", windowSec: 60 });
		expect(disk.notes).toContain(m.PROM_NOTE_INFRA_MIN_WINDOW(""));
		expect(ok({ expr: `container_memory_working_set_bytes > 2e9`, for: "2m" }).body.params).toMatchObject({ metric: "container_memory", threshold: 2e9, groupBy: "entity" });
	});

	it("refuses host rules it cannot read the same way", () => {
		expect(reasonOf({ expr: `avg(system_cpu_utilization) > 0.9` })).toBe(m.PROM_REASON_CPU);
		expect(reasonOf({ expr: `system_memory_utilization > 0.9` })).toBe(m.PROM_REASON_STATE("system_memory_utilization", "used"));
		expect(reasonOf({ expr: `avg(system_filesystem_utilization) > 0.9` })).toBe(m.PROM_REASON_AGGREGATION("avg", "system_filesystem_utilization"));
		expect(reasonOf({ expr: `system_filesystem_utilization{mountpoint="/"} > 0.9` })).toBe(m.PROM_REASON_LABEL("mountpoint"));
		expect(reasonOf({ expr: `system_filesystem_utilization > 0.9`, for: "2h" })).toBe(m.PROM_REASON_FOR_TOO_LONG("2h"));
	});
});

describe("rule files", () => {
	const file = `
groups:
  - name: checkout
    interval: 1m
    rules:
      - alert: CheckoutErrors
        expr: sum(rate(${CALLS}{service_name="checkout", ${ERR}}[5m])) / sum(rate(${CALLS}{service_name="checkout"}[5m])) > 0.05
        for: 2m
        labels: { severity: critical }
      - record: job:calls:rate5m
        expr: sum(rate(${CALLS}[5m]))
      - alert: InstanceDown
        expr: up == 0
`;

	it("previews every rule, importable or not, with group notes", () => {
		const [err, entries] = previewRuleFile(file);
		expect(err).toBeNull();
		const preview = toPreview(entries!);
		expect(preview.importable).toBe(1);
		expect(preview.items.map((i) => [i.index, i.alert, i.ok])).toEqual([
			[0, "CheckoutErrors", true],
			[1, "job:calls:rate5m", false],
			[2, "InstanceDown", false],
		]);
		expect(preview.items[0].notes).toContain(m.PROM_NOTE_GROUP_FIELD("interval"));
		expect(preview.items[1].reason).toBe(m.PROM_REASON_RECORDING);
		expect((preview.items[0] as { body?: unknown }).body).toBeUndefined();
	});

	it("reads a PrometheusRule resource", () => {
		const crd = `apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata: { name: x }
spec:
  groups:
    - name: g
      rules:
        - alert: Disk
          expr: max by (host_name) (system_filesystem_utilization) > 0.9
          for: 5m
`;
		const [err, entries] = previewRuleFile(crd);
		expect(err).toBeNull();
		expect(entries![0]).toMatchObject({ ok: true, type: "infra_metric" });
	});

	it.each([
		["empty", "", m.PROM_FILE_EMPTY],
		["too large", `groups: []\n#${"x".repeat(PROM_FILE_MAX_BYTES)}`, m.PROM_FILE_TOO_LARGE(256)],
		["not YAML", "groups: [", m.PROM_FILE_NOT_YAML],
		["two documents", "groups: []\n---\ngroups: []", m.PROM_FILE_ONE_DOCUMENT],
		["duplicate keys", "groups: []\ngroups: []", m.PROM_FILE_NOT_YAML],
		["an alias bomb", `a: &a ["x","x","x","x","x","x","x","x","x"]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]\ngroups: [*d]`, m.PROM_FILE_NOT_YAML],
		["no groups", "rules: []", m.PROM_FILE_NO_GROUPS],
		["a scalar", "just text", m.PROM_FILE_NO_GROUPS],
		["a bad group", "groups: [ { rules: [] } ]", m.PROM_FILE_GROUP(1)],
		["too many rules", `groups:\n  - name: g\n    rules:\n${"      - { alert: A, expr: up }\n".repeat(201)}`, m.PROM_FILE_TOO_MANY(200)],
		["deep nesting", `groups: ${"[".repeat(5000)}${"]".repeat(5000)}`, null],
	])("refuses a file that is %s", (_label, text, reason) => {
		const [err, entries] = previewRuleFile(text);
		expect(entries).toBeNull();
		if (reason) expect(err).toBe(m.PROM_FILE_INVALID(reason));
		else expect(err).toEqual(expect.any(String));
	});

	it("refuses an expression hidden in a non-string", () => {
		const [, entries] = previewRuleFile(`groups:\n  - name: g\n    rules:\n      - alert: A\n        expr: { a: 1 }\n      - just-a-string\n`);
		expect(entries!.map((e) => e.reason)).toEqual([m.PROM_REASON_NO_EXPR, m.PROM_REASON_NO_ALERT]);
	});
});

describe("export", () => {
	const view = (over: Partial<RuleView>): RuleView => ({
		id: "r1",
		name: "Checkout errors",
		type: "span_health",
		params: {},
		severity: "critical",
		enabled: true,
		channelIds: [],
		cooldownMinutes: 60,
		quietHours: null,
		lastEvaluatedAt: null,
		lastValue: null,
		lastError: null,
		lastNotifiedAt: null,
		fireAfter: 1,
		resolveAfter: 1,
		firing: false,
		createdAt: "",
		updatedAt: "",
		...over,
	});

	const spanRule = (params: Record<string, unknown>, over: Partial<RuleView> = {}) =>
		view({ params: { operator: "gt", threshold: 0.05, windowSec: 300, groupBy: ["service"], conditions: [], minSamples: 20, ...params }, ...over });

	it.each([
		["error_rate", spanRule({ metric: "error_rate", conditions: [{ field: "environment", op: "in", values: ["prod", "eu.prod"] }] }, { fireAfter: 8, resolveAfter: 3 })],
		["error_count", spanRule({ metric: "error_count", threshold: 10, conditions: [{ field: "service", op: "neq", values: ['we"ird\\name'] }] })],
		["request_count", spanRule({ metric: "request_count", operator: "lt", threshold: 1, groupBy: [] })],
		["p95", spanRule({ metric: "p95_latency_ms", threshold: 500, groupBy: ["service", "span_name"] })],
		["avg", spanRule({ metric: "avg_latency_ms", operator: "gte", threshold: 250 }, { enabled: false })],
		["cpu", view({ type: "infra_metric", params: { metric: "cpu", operator: "gt", threshold: 0.9, windowSec: 300, aggregation: "sustained", groupBy: "entity", service: null, minSamples: 1 } })],
		["disk", view({ type: "infra_metric", params: { metric: "disk", operator: "gte", threshold: 0.8, windowSec: 600, aggregation: "sustained", groupBy: "service", service: "db", minSamples: 1 } })],
	])("round-trips a %s rule through export and import", (_label, rule) => {
		const [reason, prom] = toPromRule(rule);
		expect(reason).toBeNull();
		const mapped = mapPromRule({ ...prom!, alert: "Exported" });
		if (!mapped.ok) throw new Error(mapped.reason);
		const [err, input] = parseRuleInput(mapped.body);
		expect(err).toBeNull();
		expect(input).toMatchObject({ name: rule.name, type: rule.type, severity: rule.severity, enabled: rule.enabled, fireAfter: rule.fireAfter, resolveAfter: rule.resolveAfter });
		const params = { ...(rule.params as Record<string, unknown>) };
		if (rule.type === "infra_metric") params.minSamples = 1;
		expect(input!.params).toEqual(params);
	});

	it("lists what it cannot export, with why, in a comment that cannot break out of itself", () => {
		const rules = [
			spanRule({ metric: "error_rate" }),
			view({ id: "r2", name: "Spend\ngroups: injected", type: "spend_over", params: { amount: 10, windowHours: 24 } }),
			spanRule({ metric: "cost" }, { id: "r3", name: "Cost" }),
			spanRule({ metric: "error_rate", conditions: [{ field: "model", op: "eq", values: ["gpt"] }] }, { id: "r4", name: "Model" }),
			view({ id: "r5", name: "Avg CPU", type: "infra_metric", params: { metric: "cpu", operator: "gt", threshold: 0.9, windowSec: 300, aggregation: "avg", groupBy: "entity", service: null, minSamples: 1 } }),
		];
		const out = toPromRuleFile(rules, "shield360", new Date("2026-11-10T00:00:00Z"));
		expect(out.exported).toBe(1);
		expect(out.skipped.map((s) => s.reason)).toEqual([
			m.PROM_EXPORT_TYPE(m.ALERTS_RULE_TYPE_LABELS.spend_over),
			m.PROM_EXPORT_METRIC(m.SPAN_HEALTH_METRIC_LABELS.cost),
			m.PROM_EXPORT_FILTERS,
			m.PROM_EXPORT_AVG,
		]);
		const lines = out.yaml.split("\n");
		expect(lines.filter((l) => l.startsWith("groups:"))).toHaveLength(1);
		expect(lines.find((l) => l.includes("injected"))!.startsWith("#")).toBe(true);
		const [err, entries] = previewRuleFile(out.yaml);
		expect(err).toBeNull();
		expect(entries).toHaveLength(1);
		expect(entries![0]).toMatchObject({ ok: true, alert: "CheckoutErrors", name: "Checkout errors" });
	});

	it("names alerts as valid, unique metric names", () => {
		const taken = new Set<string>();
		expect(promAlertName("checkout errors", taken)).toBe("CheckoutErrors");
		expect(promAlertName("Checkout  errors!", taken)).toBe("CheckoutErrors_2");
		expect(promAlertName("5xx rate", taken)).toBe("Shield3605xxRate");
		expect(promAlertName("—", taken)).toBe("Shield360");
	});
});
