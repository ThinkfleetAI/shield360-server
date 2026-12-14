import getMessage from "@/constants/messages";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { OPENSHELL_ATTRS, hasOpenShellSpans, openShellAttributes } from "@/lib/platform/openshell/attributes";

export { hasOpenShellSpans };
import { consoleLog } from "@/utils/log";

// SHIELD: NVIDIA OpenShell — event alerts for sandbox decisions.
//
// Called where every OTLP request is retained (lib/platform/retention/
// apply.ts), so both entrances raise them: the bundled collector's database
// and the databases the platform writes. Two kinds:
//
//   openshell.denied           a sandbox's policy refused a connection,
//                              request, SSH session or API call;
//   openshell.policy_changed   a sandbox replaced its policy at run time.
//
// One alert per sandbox, destination and rule (or per sandbox and policy) per
// kind's dedupe window; repeats are counted on it. An "event" rule routes
// them to channels; span rules (span_match) can watch the same spans in
// seconds with their own conditions (templates in lib/alerts/rules/templates.ts).
//
// What reaches an alert: the sandbox's name, the destination host and port,
// the HTTP method, the binary, the rule and engine, the reason code. Never a
// path (not even when the tenant keeps paths), a query, a body or a person.

type Obj = Record<string, unknown>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

/** Groups raised from one request, at most. */
const MAX_ALERTS_PER_BATCH = 20;

export type OpenShellAlertGroup = {
	kind: "openshell.denied" | "openshell.policy_changed";
	key: string;
	count: number;
	attrs: Record<string, string>;
};

/** The denials and policy changes in a decoded traces request, grouped as alerts would be. */
export function openShellAlertGroups(request: Obj): OpenShellAlertGroup[] {
	const A = OPENSHELL_ATTRS;
	const groups = new Map<string, OpenShellAlertGroup>();
	for (const rs of list(request.resourceSpans)) {
		const resource = openShellAttributes((rs?.resource as Obj | undefined)?.attributes);
		for (const ss of list(rs?.scopeSpans)) {
			for (const span of list(ss?.spans)) {
				const name = typeof span?.name === "string" ? span.name : "";
				if (!name.startsWith("openshell.")) continue;
				const a = { ...resource, ...openShellAttributes(span.attributes) };
				let group: OpenShellAlertGroup | null = null;
				if (a[A.decision] === "deny" && name !== "openshell.process") {
					const key = ["openshell.denied", dedupePart(a[A.sandboxId] || a[A.sandboxName]), dedupePart(a[A.destHost]), dedupePart(a[A.destPort], 8), dedupePart(a[A.policyRule])].join(":");
					group = { kind: "openshell.denied", key, count: 0, attrs: pick(a, [A.sandboxName, A.destHost, A.destPort, A.httpMethod, A.executable, A.agent, A.policyRule, A.policyEngine, A.reason, A.class, "host.name"]) };
				} else if (name === "openshell.config" && a[A.policyChanged] === "true") {
					const key = ["openshell.policy_changed", dedupePart(a[A.sandboxId] || a[A.sandboxName]), dedupePart(a[A.policyHash], 64)].join(":");
					group = { kind: "openshell.policy_changed", key, count: 0, attrs: pick(a, [A.sandboxName, A.policyHash, A.agent, "host.name"]) };
				}
				if (!group) continue;
				const existing = groups.get(group.key);
				if (existing) existing.count += 1;
				else if (groups.size < MAX_ALERTS_PER_BATCH) groups.set(group.key, { ...group, count: 1 });
			}
		}
	}
	return Array.from(groups.values());
}

function pick(a: Record<string, string>, keys: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (const k of keys) if (a[k]) out[k] = a[k].slice(0, 200);
	return out;
}

/**
 * Raises the alerts for a decoded traces request. Never throws: the
 * telemetry is written whatever happens here.
 */
export async function notifyOpenShellSpans(tenantId: string, request: Obj): Promise<void> {
	try {
		const groups = openShellAlertGroups(request);
		if (!groups.length) return;
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		const m = getMessage();
		const A = OPENSHELL_ATTRS;
		for (const g of groups) {
			const sandbox = g.attrs[A.sandboxName] || "";
			const destination = g.attrs[A.destHost] ? `${g.attrs[A.destHost]}${g.attrs[A.destPort] ? `:${g.attrs[A.destPort]}` : ""}` : "";
			const attributes: Record<string, string | number> = { count: g.count };
			for (const [k, v] of Object.entries(g.attrs)) attributes[k.replace(/^openshell\./, "").replace(/\./g, "_")] = v;
			const link = `/compliance/sandbox-decisions${sandbox ? `?sandbox=${encodeURIComponent(sandbox)}` : ""}`;
			if (g.kind === "openshell.denied") {
				await emitAlertEvent({
					...place,
					kind: g.kind,
					severity: "warning",
					title: m.OPENSHELL_DENIED_ALERT_TITLE(sandbox, destination, g.count),
					body: m.OPENSHELL_DENIED_ALERT_BODY(g.attrs[A.executable] || "", g.attrs[A.policyRule] || "", g.attrs[A.reason] || ""),
					link,
					dedupeKey: g.key,
					occurredAt: new Date(),
					attributes,
				});
			} else {
				await emitAlertEvent({
					...place,
					kind: g.kind,
					severity: "info",
					title: m.OPENSHELL_POLICY_CHANGED_ALERT_TITLE(sandbox),
					body: m.OPENSHELL_POLICY_CHANGED_ALERT_BODY(g.attrs[A.policyHash] || ""),
					link,
					dedupeKey: g.key,
					occurredAt: new Date(),
					attributes,
				});
			}
		}
	} catch (err) {
		consoleLog(`OpenShell alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}
