// SHIELD: cloud metrics — samples as one OTLP/JSON metrics export request, for
// the platform's own write path (otlp/write.ts ingestOtlp), so cloud metrics
// land in otel_metrics_gauge exactly as a collector's would. Pure.

import type { MetricSpec } from "./catalog";
import { pointLabels, resourceAttributes, type CloudResource } from "./entities";

export type Point = { t: number; v: number };
export type Sample = { resource: CloudResource; metric: MetricSpec; points: Point[] };

export const SCOPE = { name: "shield360.cloud-metrics", version: "1" } as const;

/** The metric Infrastructure reads a host's CPU from (lib/infrastructure/sql.ts). */
export const HOST_CPU_METRIC = "system.cpu.utilization";

type KeyValue = { key: string; value: { stringValue: string } };
const kv = (record: Record<string, string>): KeyValue[] =>
	Object.entries(record)
		.filter(([, v]) => v !== "")
		.map(([key, value]) => ({ key, value: { stringValue: value } }));

const nanos = (ms: number) => `${BigInt(Math.round(ms)) * BigInt(1_000_000)}`;

/** The number of points a request will write. */
export const pointCount = (samples: readonly Sample[]) => samples.reduce((n, s) => n + s.points.length * (s.metric.hostCpu ? 2 : 1), 0);

/**
 * One request, a resource per cloud resource. Points that are not finite are
 * dropped; a metric with `hostCpu` is also written as system.cpu.utilization,
 * scaled to a 0..1 share.
 */
export function toOtlpRequest(samples: readonly Sample[]): { resourceMetrics: unknown[] } {
	const byResource = new Map<string, { resource: CloudResource; metrics: unknown[] }>();
	for (const sample of samples) {
		const points = sample.points.filter((p) => Number.isFinite(p.v) && Number.isFinite(p.t) && p.t > 0);
		if (!points.length) continue;
		const key = `${sample.resource.cloud}\u0000${sample.resource.id}`;
		let entry = byResource.get(key);
		if (!entry) {
			entry = { resource: sample.resource, metrics: [] };
			byResource.set(key, entry);
		}
		const labels = kv(pointLabels(sample.resource));
		const gauge = (name: string, unit: string, scale: number) => ({
			name,
			unit,
			description: "",
			gauge: { dataPoints: points.map((p) => ({ timeUnixNano: nanos(p.t), asDouble: p.v * scale, attributes: labels })) },
		});
		entry.metrics.push(gauge(sample.metric.name, sample.metric.unit, 1));
		if (sample.metric.hostCpu) entry.metrics.push(gauge(HOST_CPU_METRIC, "1", sample.metric.hostCpu));
	}
	return {
		resourceMetrics: Array.from(byResource.values()).map(({ resource, metrics }) => ({
			resource: { attributes: kv(resourceAttributes(resource)) },
			scopeMetrics: [{ scope: { name: SCOPE.name, version: SCOPE.version }, metrics }],
		})),
	};
}
