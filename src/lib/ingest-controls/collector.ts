import type { Cap, LabelRule } from "@/lib/ingest-controls/model";

// SHIELD: ingest caps — the collector's side: the shield360enrich
// processor's `ingest_controls` section (src/otel-collector/processor/
// shield360enrichprocessor/ingestcontrols.go), pushed through the OpAMP
// server to the bundled collector with the rest of the processor's section
// (lib/platform/ingest/collector-config.ts). It enforces the same caps,
// sampling and label drops on telemetry sent straight to the collector's
// OTLP port. Telemetry the platform forwarded was already controlled at the
// entrance and carries CONTROLLED_MARKER, which the processor removes and
// skips, so nothing is capped or counted twice. A collector counts its own
// day (its caps are per collector) and logs its drop counts; they are not
// reported back to the meter. Every value is a JSON string literal (a YAML
// subset) or a validated number.

const q = (v: string) => JSON.stringify(v);

export function ingestControlsSection(controls: { caps: readonly Cap[]; labels: readonly LabelRule[] } | undefined, marker: string): string[] {
	const caps = (controls?.caps ?? []).filter((c) => c.enabled);
	const labels = (controls?.labels ?? []).filter((r) => r.enabled);
	if (!caps.length && !labels.length) return ["    ingest_controls:", "      enabled: false"];
	return [
		"    ingest_controls:",
		"      enabled: true",
		`      skip_marker: ${q(marker)}`,
		`      caps:${caps.length ? "" : " []"}`,
		...caps.flatMap((c) => [
			`        - signal: ${q(c.signal)}`,
			`          service: ${q(c.service)}`,
			`          daily_limit: ${c.dailyLimit ?? 0}`,
			`          keep_percent: ${c.keepPercent}`,
			`          overflow_keep_percent: ${c.overflowKeepPercent}`,
			`          keep_errors: ${c.keepErrors}`,
		]),
		`      drop_labels:${labels.length ? "" : " []"}`,
		...labels.flatMap((r) => [`        - signal: ${q(r.signal)}`, `          metric: ${q(r.metric)}`, `          label: ${q(r.label)}`]),
	];
}
