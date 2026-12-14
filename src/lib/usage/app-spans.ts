import { applyMappings } from "@/lib/platform/otlp/enrich/mapping";
import { attributesToMap } from "@/lib/platform/otlp/rows";
import { COLLECTOR_SERVICE_NAME } from "@/lib/platform/collector/tables";
import { isProductionRow } from "@/lib/usage/apps";

// SHIELD: app limits (SaaS) — which spans in an OTLP trace export would make
// a service count as a production application, by the same rules the usage
// job counts with (apps.ts and collect.ts appSpansQuery), read from the
// decoded request before it is written:
//
//   - the service: resource attribute service.name, trimmed; compared
//     trimmed and lower-cased. Empty, the collector's own service, and spans a
//     collector reported (shield360.collector.id) are never applications;
//   - production: deployment.environment is production, prod or prd, or is
//     unset and the Shield360 environment the key writes into is production;
//   - an AI span: gen_ai.request.model, gen_ai.operation.name, a finish reason
//     or gen_ai.response.model, after the vendor names are mapped to the GenAI
//     ones as ingest maps them (enrich/mapping.ts), so OpenLLMetry,
//     OpenInference and Vercel AI SDK spans count exactly as they are stored.
//
// Everything else — other environments, non-AI spans, logs and metrics — can
// never make a service count, so it is never refused. Pure.

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const COLLECTOR_ID_ATTRIBUTE = "shield360.collector.id";

/** An application, as the plan counts it. */
export type AppRef = { key: string; name: string };

/** The application a resource's spans belong to when they are production; null when they can never count. */
export function productionAppOf(resourceAttributes: Record<string, string>, configProduction: boolean): AppRef | null {
	const name = String(resourceAttributes["service.name"] ?? "").trim();
	if (!name || name === COLLECTOR_SERVICE_NAME) return null;
	if (resourceAttributes[COLLECTOR_ID_ATTRIBUTE]) return null;
	if (!isProductionRow({ service: name, environment: resourceAttributes["deployment.environment"] ?? "", calls: 0 }, configProduction)) return null;
	return { key: name.toLowerCase(), name };
}

/** HAS_LLM_SPAN_SQL (lib/platform/generation-health/sql.ts) over one span's attribute map. */
export function isAiSpan(spanAttributes: Record<string, string>): boolean {
	const attrs = { ...spanAttributes };
	applyMappings({ span: attrs, resource: {} });
	const present = (key: string) => typeof attrs[key] === "string" && attrs[key] !== "";
	return (
		present("gen_ai.request.model") ||
		present("gen_ai.operation.name") ||
		present("gen_ai.response.finish_reasons") ||
		present("gen_ai.response.finish_reason") ||
		(typeof attrs["gen_ai.response.model"] === "string" && attrs["gen_ai.response.model"].trim() !== "")
	);
}

/** The production applications with AI spans in a decoded trace export, and how many AI spans each has. */
export function appsInTraces(request: Obj, configProduction: boolean): Map<string, AppRef & { spans: number }> {
	const apps = new Map<string, AppRef & { spans: number }>();
	for (const rs of list(request.resourceSpans)) {
		const resourceSpans = obj(rs);
		const app = productionAppOf(attributesToMap(obj(resourceSpans.resource).attributes), configProduction);
		if (!app) continue;
		for (const ss of list(resourceSpans.scopeSpans)) {
			for (const span of list(obj(ss).spans)) {
				if (!span || typeof span !== "object" || !isAiSpan(attributesToMap(obj(span).attributes))) continue;
				const seen = apps.get(app.key);
				if (seen) seen.spans += 1;
				else apps.set(app.key, { ...app, spans: 1 });
			}
		}
	}
	return apps;
}

/**
 * Takes the AI spans of the `refused` applications out of a decoded trace
 * export, in place. Their other spans stay. Returns how many were taken out
 * and how many spans are left in the request.
 */
export function dropRefusedAppSpans(request: Obj, refused: ReadonlySet<string>, configProduction: boolean): { dropped: number; kept: number } {
	let dropped = 0;
	let kept = 0;
	for (const rs of list(request.resourceSpans)) {
		const resourceSpans = obj(rs);
		const app = productionAppOf(attributesToMap(obj(resourceSpans.resource).attributes), configProduction);
		const refusing = Boolean(app && refused.has(app.key));
		for (const ss of list(resourceSpans.scopeSpans)) {
			const scopeSpans = obj(ss);
			const spans = list(scopeSpans.spans);
			if (!refusing) {
				kept += spans.length;
				continue;
			}
			const remaining = spans.filter((span) => !(span && typeof span === "object" && isAiSpan(attributesToMap(obj(span).attributes))));
			dropped += spans.length - remaining.length;
			kept += remaining.length;
			if (Array.isArray(ss) || !ss || typeof ss !== "object") continue;
			(ss as Obj).spans = remaining;
		}
	}
	return { dropped, kept };
}
