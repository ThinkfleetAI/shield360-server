import getMessage from "@/constants/messages";
import type { AlertRuleTemplate } from "@/lib/alerts/shared";
// SHIELD: NVIDIA OpenShell sandbox decision templates.
import { OPENSHELL_ACCESS_SPANS, OPENSHELL_ATTRS, OPENSHELL_POLICY_SPAN } from "@/lib/platform/openshell/attributes";

// SHIELD: starting points for the rule form's span rules. Nothing runs until
// someone saves a rule from one. Adapted from upstream OpenLIT 89aaf4f3e
// (src/client/src/lib/platform/realtime/templates.ts), renamed, with the
// realtime engine's rules expressed as Shield360's span_health and span_match
// rule types.

const WINDOW_SEC = 300;
const MIN_SAMPLES = 20;
const COOLDOWN_MINUTES = 15;

export function alertRuleTemplates(): AlertRuleTemplate[] {
	const m = getMessage();
	const health = (metric: string, threshold: number, groupBy: string[], minSamples: number) => ({
		metric,
		operator: "gt",
		threshold,
		windowSec: WINDOW_SEC,
		groupBy,
		conditions: [],
		minSamples,
	});
	return [
		{
			id: "error_rate",
			name: m.ALERT_TEMPLATE_ERROR_RATE_NAME,
			description: m.ALERT_TEMPLATE_ERROR_RATE,
			type: "span_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: health("error_rate", 0.25, ["service"], MIN_SAMPLES),
		},
		{
			id: "p95_latency",
			name: m.ALERT_TEMPLATE_P95_LATENCY_NAME,
			description: m.ALERT_TEMPLATE_P95_LATENCY,
			type: "span_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: health("p95_latency_ms", 30_000, ["model"], MIN_SAMPLES),
		},
		{
			id: "token_spike",
			name: m.ALERT_TEMPLATE_TOKEN_SPIKE_NAME,
			description: m.ALERT_TEMPLATE_TOKEN_SPIKE,
			type: "span_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: health("total_tokens", 1_000_000, ["model"], 1),
		},
		{
			id: "cost_spike",
			name: m.ALERT_TEMPLATE_COST_SPIKE_NAME,
			description: m.ALERT_TEMPLATE_COST_SPIKE,
			type: "span_health",
			severity: "critical",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: health("cost", 25, ["model"], 1),
		},
		{
			id: "expensive_call",
			name: m.ALERT_TEMPLATE_EXPENSIVE_CALL_NAME,
			description: m.ALERT_TEMPLATE_EXPENSIVE_CALL,
			type: "span_match",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: { conditions: [{ field: "cost", op: "gt", values: ["1"] }], groupBy: ["model"] },
		},
		{
			id: "model_errors",
			name: m.ALERT_TEMPLATE_MODEL_ERRORS_NAME,
			description: m.ALERT_TEMPLATE_MODEL_ERRORS,
			type: "span_match",
			severity: "critical",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: {
				conditions: [
					{ field: "status", op: "eq", values: ["error"] },
					{ field: "model", op: "in", values: ["gpt-4o"] },
				],
				groupBy: ["service"],
			},
		},
		// SHIELD: infrastructure — metric thresholds per host.
		{
			id: "infra_cpu",
			name: m.ALERT_TEMPLATE_INFRA_CPU_NAME,
			description: m.ALERT_TEMPLATE_INFRA_CPU,
			type: "infra_metric",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: { metric: "cpu", operator: "gt", threshold: 0.9, windowSec: 300, aggregation: "sustained", groupBy: "entity", service: null, minSamples: 2 },
		},
		{
			id: "infra_memory",
			name: m.ALERT_TEMPLATE_INFRA_MEMORY_NAME,
			description: m.ALERT_TEMPLATE_INFRA_MEMORY,
			type: "infra_metric",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: { metric: "memory", operator: "gt", threshold: 0.85, windowSec: 300, aggregation: "sustained", groupBy: "entity", service: null, minSamples: 2 },
		},
		{
			id: "infra_disk",
			name: m.ALERT_TEMPLATE_INFRA_DISK_NAME,
			description: m.ALERT_TEMPLATE_INFRA_DISK,
			type: "infra_metric",
			severity: "critical",
			cooldownMinutes: 60,
			params: { metric: "disk", operator: "gt", threshold: 0.9, windowSec: 600, aggregation: "sustained", groupBy: "entity", service: null, minSamples: 1 },
		},
		// SHIELD: application logs — windowed log rules.
		{
			id: "log_error_rate",
			name: m.ALERT_TEMPLATE_LOG_ERROR_RATE_NAME,
			description: m.ALERT_TEMPLATE_LOG_ERROR_RATE,
			type: "log_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: { metric: "error_log_rate", operator: "gt", threshold: 0.1, windowSec: WINDOW_SEC, groupBy: ["service"], conditions: [], minSamples: MIN_SAMPLES },
		},
		{
			id: "log_errors",
			name: m.ALERT_TEMPLATE_LOG_ERRORS_NAME,
			description: m.ALERT_TEMPLATE_LOG_ERRORS,
			type: "log_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: { metric: "error_log_count", operator: "gt", threshold: 50, windowSec: WINDOW_SEC, groupBy: ["service"], conditions: [], minSamples: 1 },
		},
		{
			id: "log_text",
			name: m.ALERT_TEMPLATE_LOG_TEXT_NAME,
			description: m.ALERT_TEMPLATE_LOG_TEXT,
			type: "log_health",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: {
				metric: "log_count",
				operator: "gte",
				threshold: 1,
				windowSec: WINDOW_SEC,
				groupBy: ["service"],
				conditions: [
					{ field: "severity", op: "gte", values: ["warn"] },
					{ field: "body", op: "contains", values: ["timeout"] },
				],
				minSamples: 1,
			},
		},
		// SHIELD: NVIDIA OpenShell — a sandbox's policy refused access, or a
		// sandbox replaced its policy (spans the collector sends; see
		// lib/platform/openshell/attributes.ts).
		{
			id: "openshell_denied",
			name: m.ALERT_TEMPLATE_OPENSHELL_DENIED_NAME,
			description: m.ALERT_TEMPLATE_OPENSHELL_DENIED,
			type: "span_match",
			severity: "warning",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: {
				conditions: [
					{ field: "span_name", op: "in", values: [...OPENSHELL_ACCESS_SPANS] },
					{ field: OPENSHELL_ATTRS.decision, op: "eq", values: ["deny"] },
				],
				groupBy: [OPENSHELL_ATTRS.sandboxName, OPENSHELL_ATTRS.destHost],
			},
		},
		{
			id: "openshell_policy_changed",
			name: m.ALERT_TEMPLATE_OPENSHELL_POLICY_NAME,
			description: m.ALERT_TEMPLATE_OPENSHELL_POLICY,
			type: "span_match",
			severity: "info",
			cooldownMinutes: COOLDOWN_MINUTES,
			params: {
				conditions: [
					{ field: "span_name", op: "eq", values: [OPENSHELL_POLICY_SPAN] },
					{ field: OPENSHELL_ATTRS.policyChanged, op: "eq", values: ["true"] },
				],
				groupBy: [OPENSHELL_ATTRS.sandboxName],
			},
		},
	];
}
