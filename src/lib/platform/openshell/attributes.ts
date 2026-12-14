// SHIELD: NVIDIA OpenShell — the span contract for agent-sandbox decisions.
//
// OpenShell (github.com/NVIDIA/OpenShell) runs AI agents in sandboxes whose
// network, process and file access a policy decides, and logs each decision
// as an OCSF event. The collector reads those events from the sandboxes'
// logs and sends each as one span (cli/internal/collector/openshell): named
// `openshell.<class>`, with the attributes below. Keep the two in sync; the
// Go side is the writer, this is every reader (activity provenance, alerts,
// the Sandbox decisions view). Nothing here reaches a database or the
// network, so it is safe in the browser.
//
// What a span never carries: a query string, a request or response body, a
// header, a credential, a command line, a resolved address, the free-text
// message. An HTTP path only at content capture "full" (the collector gates
// it, and the device route takes it out above a person's level:
// CONTENT_ATTRIBUTES in collector/collection-filter.ts).

export const OPENSHELL_SPAN_PREFIX = "openshell.";
export const OPENSHELL_SERVICE_NAME = "openshell";

export const OPENSHELL_ATTRS = {
	class: "openshell.event.class",
	classUid: "openshell.ocsf.class_uid",
	activity: "openshell.ocsf.activity",
	ocsfVersion: "openshell.ocsf.version",
	format: "openshell.ocsf.format",
	uid: "openshell.ocsf.uid",
	decision: "openshell.decision",
	disposition: "openshell.disposition",
	severity: "openshell.severity",
	reason: "openshell.reason",
	destHost: "openshell.destination.host",
	destPort: "openshell.destination.port",
	httpMethod: "openshell.http.method",
	httpScheme: "openshell.http.scheme",
	httpPath: "openshell.http.path",
	executable: "openshell.process.executable",
	agent: "openshell.agent",
	policyRule: "openshell.policy.rule",
	policyEngine: "openshell.policy.engine",
	policyHash: "openshell.policy.hash",
	policyVersion: "openshell.policy.version",
	policyChanged: "openshell.policy.changed",
	configState: "openshell.config.state",
	sandboxId: "openshell.sandbox.id",
	sandboxName: "openshell.sandbox.name",
	workspace: "openshell.sandbox.workspace",
	version: "openshell.version",
	source: "openshell.source",
} as const;

/**
 * When the platform received a span, in Unix milliseconds: stamped by the
 * device OTLP route on every OpenShell span, whatever a machine sent, and the
 * key the SIEM export walks. Not part of the collector's contract.
 */
export const OPENSHELL_INGESTED_AT = "openshell.ingested_at";

/** OCSF classes, by what they describe. */
export const OPENSHELL_CLASSES = ["network", "http", "ssh", "process", "file", "auth", "finding", "config", "api"] as const;
export type OpenShellClass = (typeof OPENSHELL_CLASSES)[number];

/** Decisions (OCSF action): allow, deny, observe, modify, other. */
export const OPENSHELL_DECISIONS = ["allow", "deny", "observe", "modify", "other"] as const;
export type OpenShellDecision = (typeof OPENSHELL_DECISIONS)[number];

/** Spans that record a decision about access, as opposed to a policy load or a process launch. */
export const OPENSHELL_ACCESS_SPANS = ["openshell.network", "openshell.http", "openshell.ssh", "openshell.file", "openshell.auth", "openshell.api"] as const;
export const OPENSHELL_POLICY_SPAN = "openshell.config";

export const isOpenShellSpanName = (name: unknown): boolean =>
	typeof name === "string" && name.startsWith(OPENSHELL_SPAN_PREFIX) && (OPENSHELL_CLASSES as readonly string[]).includes(name.slice(OPENSHELL_SPAN_PREFIX.length));

export const isOpenShellClass = (value: unknown): value is OpenShellClass =>
	typeof value === "string" && (OPENSHELL_CLASSES as readonly string[]).includes(value);

export const isOpenShellDecision = (value: unknown): value is OpenShellDecision =>
	typeof value === "string" && (OPENSHELL_DECISIONS as readonly string[]).includes(value);

/**
 * Span attributes a span rule is offered for OpenShell decisions (the rule
 * form's suggestions). All are allowed span-rule fields: none is sensitive,
 * none personal. The HTTP path is personal (a URL path) and usable only when
 * SHIELD360_SIGNAL_ATTRIBUTES lists it.
 */
export const OPENSHELL_RULE_FIELDS = [
	OPENSHELL_ATTRS.decision,
	OPENSHELL_ATTRS.class,
	OPENSHELL_ATTRS.destHost,
	OPENSHELL_ATTRS.destPort,
	OPENSHELL_ATTRS.httpMethod,
	OPENSHELL_ATTRS.executable,
	OPENSHELL_ATTRS.agent,
	OPENSHELL_ATTRS.policyRule,
	OPENSHELL_ATTRS.policyEngine,
	OPENSHELL_ATTRS.policyChanged,
	OPENSHELL_ATTRS.reason,
	OPENSHELL_ATTRS.sandboxName,
	OPENSHELL_ATTRS.severity,
] as const;

type AnyValue = Record<string, unknown> | undefined;
type KeyValue = { key?: unknown; value?: AnyValue };

function valueText(value: AnyValue): string {
	if (!value || typeof value !== "object") return "";
	const v = value as Record<string, unknown>;
	if (typeof v.stringValue === "string") return v.stringValue;
	if (typeof v.intValue === "string" || typeof v.intValue === "number") return String(v.intValue);
	if (typeof v.boolValue === "boolean") return v.boolValue ? "true" : "false";
	if (typeof v.doubleValue === "number") return String(v.doubleValue);
	return "";
}

/** An OTLP attribute list as text, keeping only OpenShell's and the few resource keys readers need. */
export function openShellAttributes(list: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!Array.isArray(list)) return out;
	for (const kv of list as KeyValue[]) {
		if (typeof kv?.key !== "string") continue;
		if (!kv.key.startsWith(OPENSHELL_SPAN_PREFIX) && kv.key !== "host.name" && kv.key !== "user.name" && kv.key !== "service.name") continue;
		const text = valueText(kv.value);
		if (text) out[kv.key] = text.slice(0, 512);
	}
	return out;
}

type Obj = Record<string, unknown>;
const objects = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

/** Does a decoded traces request carry any OpenShell span? A cheap look before anything else. */
export function hasOpenShellSpans(request: Obj): boolean {
	for (const rs of objects(request.resourceSpans)) {
		for (const ss of objects(rs?.scopeSpans)) {
			for (const span of objects(ss?.spans)) {
				if (isOpenShellSpanName(span?.name)) return true;
			}
		}
	}
	return false;
}

/**
 * Stamps when the platform received each OpenShell span (OPENSHELL_INGESTED_AT,
 * Unix milliseconds), replacing any value a machine sent. In place.
 */
export function stampOpenShellReceived(request: Obj, now = Date.now()): void {
	const stamp = { key: OPENSHELL_INGESTED_AT, value: { intValue: String(now) } };
	for (const rs of objects(request.resourceSpans)) {
		for (const ss of objects(rs?.scopeSpans)) {
			for (const span of objects(ss?.spans)) {
				if (!isOpenShellSpanName(span?.name)) continue;
				const attrs = Array.isArray(span.attributes) ? (span.attributes as { key?: unknown }[]).filter((kv) => kv?.key !== OPENSHELL_INGESTED_AT) : [];
				attrs.push({ ...stamp });
				span.attributes = attrs;
			}
		}
	}
}
