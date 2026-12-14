import { LOGS_TRACES_PATH, traceLogsHref } from "@/lib/platform/logs/links";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";

// SHIELD: security drill-down — the raw record behind a live row (the attack
// stream, the actor timeline): a RASP event opens its replay, an Edge request
// opens its trace's logs, a response rule's action opens its detail. The ids
// are the stable row ids lib/security/live/compose.ts mints (`rasp:<event>`,
// `edge:<trace>:<at>`, `rules:<action>`, `agents:<call>`). Logs links point at
// the shared log explorer: pass them through useWorkspaceHref, which maps
// them to Security's own copy. Pure and client-safe.

export type RecordLink = { kind: "event" | "logs" | "response"; href: string };

/** The response rule action's detail sheet, opened on the Rules page. */
export const responseActionHref = (id: string) => `${RESPONSE_RULES_PATH}&action=${encodeURIComponent(id)}`;

export function liveRecordHref(row: { id: string; at: string; app?: string; traceId?: string }): RecordLink | null {
	const [prefix, ...rest] = row.id.split(":");
	const value = rest.join(":");
	if (prefix === "rasp" && isSecurityEventId(value)) return { kind: "event", href: securityEventHref("rasp", value, { app: row.app || undefined, at: row.at }) };
	if (prefix === "rules" && /^[A-Za-z0-9_-]{1,64}$/.test(value)) return { kind: "response", href: responseActionHref(value) };
	// SHIELD: security event page — an Edge row of the attack stream opens its event's page.
	if (prefix === "edge" && isSecurityEventId(rest[0])) return { kind: "event", href: securityEventHref("waf", rest[0], { app: row.app || undefined, at: row.at }) };
	const traceId = row.traceId || (prefix === "edge" ? rest[0] : "");
	if (traceId && /^[0-9a-f]{16,32}$/i.test(traceId)) return { kind: "logs", href: traceLogsHref({ traceId, around: row.at }) };
	return null;
}

/** The investigation of a client address, network or agent (the same address as the live map's actorHref). SHIELD: investigation — the actor view is now part of Security → Investigate. */
export const actorInvestigationHref = (kind: "network" | "ip" | "agent", value: string) => `/security/investigate?${new URLSearchParams({ [kind]: value }).toString()}`;

/** The actor view for a response's target, when it is a client (an address or a network). */
export function responseTargetActorHref(targetKind: string, target: string): string | null {
	if (targetKind !== "client_ip" || !/^[0-9a-fA-F:.]{2,45}(\/\d{1,3})?$/.test(target)) return null;
	return actorInvestigationHref(target.includes("/") ? "network" : "ip", target);
}

/** The Edge events from one client, over the 24 hours, 7 or 30 days that cover `at`. */
export function wafClientHref(client: string, window?: "24h" | "7d" | "30d"): string {
	const p = new URLSearchParams({ client });
	if (window) p.set("window", window);
	return `/security/waf?${p.toString()}`;
}

const CREDENTIAL = /\b(pass(?:word|wd)?|secret|token|api[_-]?key|access[_-]?key|authori[sz]ation|cookie)(\s*[=:]\s*|\s+)("[^"]*"|'[^']*'|\S+)/gi;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** A raw evidence line with credential values hidden (client-safe; the server's stored text is unchanged). */
export const maskCredentials = (line: string) => line.replace(BEARER, (_, scheme: string) => `${scheme} [redacted]`).replace(CREDENTIAL, (_, key: string, sep: string) => `${key}${sep}[redacted]`);

/** SHIELD: drill-down — an app's requests (traces) in the minute around a moment, such as a Defend event (#26). Pass it through useWorkspaceHref. */
export function appRequestsAroundHref(app: string, at: string): string | null {
	const t = Date.parse(at);
	if (!app || !Number.isFinite(t)) return null;
	const q = new URLSearchParams({ services: app, tr: "CUSTOM", ts: new Date(t - 60_000).toISOString(), te: new Date(t + 60_000).toISOString() });
	return `${LOGS_TRACES_PATH}?${q.toString()}`;
}

/** SHIELD: security drill-down — Edge's events over exactly a window (at most 30 days), optionally narrowed; the plain list when the window cannot be held. */
export function wafWindowHref(span: { from: number; to: number }, extra: Record<string, string> = {}): string {
	if (!Number.isFinite(span.from) || !Number.isFinite(span.to) || span.from >= span.to || span.to - span.from > 30 * 86_400_000) {
		const q = new URLSearchParams(extra).toString();
		return q ? `${WAF_EVENTS_PATH}?${q}` : WAF_EVENTS_PATH;
	}
	return `${WAF_EVENTS_PATH}?${new URLSearchParams({ ...extra, from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() }).toString()}`;
}
