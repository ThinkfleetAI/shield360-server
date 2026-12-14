import type { LogSample } from "@/lib/platform/logs/pipeline/engine";
import { isAttributeKey, LOG_PIPELINE_LIMITS } from "@/lib/platform/logs/pipeline/model";

// SHIELD: log pipelines — sample lines for a preview, checked and bounded.

const MAX_SAMPLE_ATTRIBUTES = 64;

export function parseLogSamples(raw: unknown): LogSample[] | null {
	if (!Array.isArray(raw) || !raw.length || raw.length > LOG_PIPELINE_LIMITS.samples) return null;
	const out: LogSample[] = [];
	for (const item of raw) {
		if (typeof item === "string") {
			if (item.length > LOG_PIPELINE_LIMITS.sampleLength) return null;
			out.push({ body: item });
			continue;
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const s = item as Record<string, unknown>;
		if (typeof s.body !== "string" || s.body.length > LOG_PIPELINE_LIMITS.sampleLength) return null;
		const sample: LogSample = { body: s.body };
		if (typeof s.severityText === "string") sample.severityText = s.severityText.slice(0, 32);
		if (typeof s.service === "string") sample.service = s.service.slice(0, 256);
		if (s.attributes !== undefined) {
			if (!s.attributes || typeof s.attributes !== "object" || Array.isArray(s.attributes)) return null;
			const entries = Object.entries(s.attributes as Record<string, unknown>);
			if (entries.length > MAX_SAMPLE_ATTRIBUTES) return null;
			const attributes: Record<string, string> = {};
			for (const [k, v] of entries) {
				if (!isAttributeKey(k) || typeof v !== "string" || v.length > LOG_PIPELINE_LIMITS.sampleLength) return null;
				attributes[k] = v;
			}
			sample.attributes = attributes;
		}
		out.push(sample);
	}
	return out;
}
