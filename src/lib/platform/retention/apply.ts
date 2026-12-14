import { contentFamilyOf, type InFlightItem, retainOtlpRequest, type RetentionSummary } from "@/lib/platform/retention/content";
import { deliverInFlightContent, hasInFlightContentTap, type InFlightSpan } from "@/lib/platform/retention/in-flight";
import { anyValueToString, nanosToDateTime64 } from "@/lib/platform/otlp/rows";
import type { ContentFamily } from "@/lib/platform/retention/content";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";
import { contentPolicyFor, type ContentPolicy } from "@/lib/platform/retention/store";
import { captureTraceProvenance } from "@/lib/platform/provenance/sink";
// SHIELD: NVIDIA OpenShell sandbox alerts (a cheap check; the rest is loaded on demand).
import { hasOpenShellSpans } from "@/lib/platform/openshell/attributes";
// SHIELD: cost per end customer — customer ids on telemetry.
import { minimiseCustomerIdentity } from "@/lib/platform/end-customers/identity";

// SHIELD: data retention — applying the setting to a decoded OTLP request for
// a tenant. Every OTLP entrance goes through here before anything is written
// or forwarded to the collector: the API-key route, the device route and the
// platform's own write (lib/platform/otlp/write.ts).

/** Applies `policy` to a decoded request in place, handing content to the in-flight tap first. */
export function applyContentPolicy(signal: "traces" | "logs" | "metrics", request: Record<string, unknown>, policy: ContentPolicy): RetentionSummary {
	// SHIELD: cost per end customer — user ids hashed (tenant ids too when the
	// organisation chose it) before anything else sees the request.
	minimiseCustomerIdentity(signal, request, policy.customerIdentity ?? { hashTenants: true, unknown: true });
	const collect = hasInFlightContentTap();
	const seen: InFlightItem[] = [];
	const summary = retainOtlpRequest(signal, request, policy.settings, collect ? (item) => seen.push(item) : undefined, policy.credentials, { actionKey: policy.actionKey });
	if (collect && seen.length) {
		const spans = signal === "traces" ? spansInFlight(request, seen) : undefined;
		deliverInFlightContent({
			tenantId: policy.tenantId,
			signal,
			settings: policy.settings,
			// The decoded objects stay with ingest.
			items: seen.map(({ owner: _owner, ...item }) => item),
			...(spans ? { spans } : {}),
		});
	}
	// SHIELD: activity provenance — records are assembled from what retention
	// left, so they never hold more than the tenant stores.
	// SHIELD: only for an organisation that records it (ProvenanceSetting).
	if (signal === "traces") void captureTraceProvenance(policy.tenantId, policy.settings, request, policy.recordProvenance === true);
	// SHIELD: NVIDIA OpenShell — sandbox denials and policy changes raise
	// event alerts, from what retention left. Only requests carrying
	// OpenShell spans load anything.
	if (signal === "traces" && hasOpenShellSpans(request)) {
		void import("@/lib/platform/openshell/alerts")
			.then(({ notifyOpenShellSpans }) => notifyOpenShellSpans(policy.tenantId, request))
			.catch(() => undefined);
	}
	return summary;
}

// ---------------------------------------------------------------------------
// SHIELD: in-flight evaluation — content grouped by the span it arrived on.

const MAX_ATTRIBUTES = 128;
const MAX_ATTRIBUTE_LENGTH = 1024;

type Obj = Record<string, unknown>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

/** Ids arrive as hex (OTLP/JSON) or base64 (decoded protobuf); hex either way. */
function idHex(value: unknown): string {
	if (typeof value !== "string" || !value) return "";
	if (/^[0-9a-fA-F]+$/.test(value) && (value.length === 16 || value.length === 32)) return value.toLowerCase();
	try {
		return Buffer.from(value, "base64").toString("hex");
	} catch {
		return "";
	}
}

/** Attributes as text, content excluded whatever the setting kept, bounded. */
function plainAttributes(attributes: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	let n = 0;
	for (const kv of list(attributes)) {
		if (n >= MAX_ATTRIBUTES) break;
		const key = kv?.key;
		if (typeof key !== "string" || !key || contentFamilyOf(key, kv.value as Obj | undefined)) continue;
		out[key] = anyValueToString(kv.value).slice(0, MAX_ATTRIBUTE_LENGTH);
		n += 1;
	}
	return out;
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value : anyValueToString(value);
}

/** The spans of a request that carried content, after retention ran over it. */
export function spansInFlight(request: Record<string, unknown>, seen: InFlightItem[]): InFlightSpan[] {
	const byOwner = new Map<object, InFlightItem[]>();
	for (const item of seen) {
		if (!item.owner || (item.location !== "span" && item.location !== "event")) continue;
		const group = byOwner.get(item.owner);
		if (group) group.push(item);
		else byOwner.set(item.owner, [item]);
	}
	if (!byOwner.size) return [];
	const out: InFlightSpan[] = [];
	for (const resourceEntry of list(request.resourceSpans)) {
		const resource = resourceEntry?.resource as Obj | undefined;
		let resourceAttributes: Record<string, string> | null = null;
		for (const scope of list(resourceEntry?.scopeSpans)) {
			for (const span of list(scope?.spans)) {
				const items = byOwner.get(span);
				if (!items) continue;
				resourceAttributes ??= plainAttributes(resource?.attributes);
				const status = (span.status as Obj | undefined) || {};
				out.push({
					traceId: idHex(span.traceId),
					spanId: idHex(span.spanId),
					name: typeof span.name === "string" ? span.name : "",
					kind: span.kind === undefined ? "" : String(span.kind),
					statusCode: status.code === undefined ? "" : String(status.code),
					startTime: nanosToDateTime64(span.startTimeUnixNano),
					attributes: plainAttributes(span.attributes),
					resourceAttributes,
					content: items.map((item) => ({
						family: item.family,
						key: item.key,
						location: item.location === "event" ? "event" : "span",
						text: textOf(item.value),
					})),
				});
			}
		}
	}
	return out;
}

/** Reads the tenant's policy and applies it to a decoded request in place. */
export async function retainForTenant(signal: "traces" | "logs" | "metrics", request: Record<string, unknown>, tenantId: string): Promise<RetentionSummary> {
	return applyContentPolicy(signal, request, await contentPolicyFor(tenantId));
}

/** May content of this family be stored for this tenant? For callers outside ingest (in-flight evaluation, say). */
export async function mayStoreContent(tenantId: string, family: ContentFamily | "sensitive_values" | "free_text"): Promise<boolean> {
	const { settings } = await contentPolicyFor(tenantId);
	return allows(settings, family);
}

export function allows(settings: DataRetentionSettings, family: ContentFamily | "sensitive_values" | "free_text"): boolean {
	switch (family) {
		case "prompt":
			return settings.storeContent;
		case "tool":
			return settings.storeToolContent;
		case "sensitive_values":
			return settings.storeSensitiveValues;
		case "free_text":
			return settings.storeFreeText;
		default:
			return false;
	}
}
