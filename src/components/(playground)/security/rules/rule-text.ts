// SHIELD: security rules engine — a rule in words for the table, and the
// page's one request helper. Pure apart from fetch.

import getMessage from "@/constants/messages";
import type { LayerResult } from "@/lib/security/rules/compile";
import type { SecurityRule, Source, Threat } from "@/lib/security/rules/model";
import { getRequestHeaders } from "@/utils/api";

export function threatText(t: Threat): string {
	const m = getMessage();
	switch (t.kind) {
		case "attack":
			return m.SR_CATEGORY_LABELS[t.category];
		case "managed_rule":
			return m.SR_MANAGED_RULE(t.ruleId);
		case "bot":
			return m.SR_BOT_LABELS[t.botClass];
		case "rate":
			return m.SR_RATE(t.requestsPerSecond, t.burst);
		// SHIELD: network layer.
		case "port":
			return m.SR_PORT_TEXT(t.protocol, t.fromPort, t.toPort);
		// SHIELD: Edge firewall rules — "Inbound TCP 443", "Outbound ICMP".
		case "edge_firewall":
			return m.SR_FW_WHEN(t.direction, m.NFW_PROTOCOLS[t.protocol] ?? t.protocol, t.fromPort === null ? (t.icmpType === null ? "" : `${m.SR_FW_ICMP_TYPE} ${t.icmpType}`) : t.fromPort === t.toPort ? String(t.fromPort) : `${t.fromPort}-${t.toPort}`);
		case "rasp_expression":
			return t.expression.length > 120 ? `${t.expression.slice(0, 117)}…` : t.expression;
		case "edge_entry": {
			const e = t.entry;
			if (e.type === "access") return m.SR_EDGE_ENTRY_TEXT[e.list === "deny" ? "access_deny" : "access_allow"](e.cidrs.length);
			if (e.type === "geo") return m.SR_EDGE_ENTRY_TEXT.geo(e.rules.length);
			if (e.type === "exclusions") return m.SR_EDGE_ENTRY_TEXT.exclusions(e.exclusions.length);
			return m.SR_EDGE_ENTRY_TEXT.challenge_paths(Object.values(e.paths).flat().length);
		}
		default:
			return m.SR_THREAT_LABELS[t.kind];
	}
}

export function sourceText(s: Source): string {
	const m = getMessage();
	switch (s.kind) {
		case "cidr":
			return s.cidrs.length > 3 ? `${s.cidrs.slice(0, 3).join(", ")} ${m.SR_MORE(s.cidrs.length - 3)}` : s.cidrs.join(", ");
		case "geo": {
			const codes = [...s.countries, ...s.asns.map((a) => `AS${a}`)].join(" ");
			return s.except ? m.SR_GEO_EXCEPT(codes) : codes;
		}
		// SHIELD: client type — "suspected AI agents", "unverified automation or suspected AI agents".
		case "client_type":
			return m.SR_CLIENT_TYPE_TEXT(s.clientTypes.map((c) => m.SR_CLIENT_TYPE_PLURAL[c]));
		// SHIELD: crawler rules — "verified AI training crawlers: gptbot".
		case "crawler":
			return m.SR_CRAWLER_TEXT(
				s.categories.map((c) => m.CRAWL_CATEGORY_LABELS[c]),
				s.verification.map((v) => m.SR_CRAWLER_VERIFICATION_LABELS[v]),
				s.names,
			);
		// SHIELD: identity-aware access.
		case "identity": {
			if (!s.signedIn) return m.SR_IDENTITY_NOBODY;
			const who = [...s.groups, ...s.users, ...s.emailDomains.map((d) => `@${d}`)];
			const shown = who.length > 3 ? `${who.slice(0, 3).join(", ")} ${m.SR_MORE(who.length - 3)}` : who.join(", ");
			return m.SR_IDENTITY_TEXT(shown || m.SR_IDENTITY_ANYONE);
		}
		default:
			return m.SR_SOURCE_LABELS[s.kind];
	}
}

/** SHIELD: the Source column as a security group shows it: "Anywhere" for every address. */
export function sgSourceText(s: Source): string {
	const m = getMessage();
	if (s.kind === "any") return m.SR_SG_ANYWHERE;
	if (s.kind === "cidr" && s.cidrs.every((c) => c === "0.0.0.0/0" || c === "::/0")) return m.SR_SG_ANYWHERE_FAMILY(s.cidrs.join(", "));
	if (s.kind === "our_people") return m.SR_SOURCE_KIND_LABELS.our_people;
	return sourceText(s);
}

/** SHIELD: identity-aware access — a require-sign-in action in words. */
export function actionText(r: SecurityRule): string {
	const m = getMessage();
	if (r.action.type === "require_sign_in" && r.action.signIn) return `${m.SR_ACTION_LABELS.require_sign_in}: ${m.SR_SIGN_IN_TEXT(r.action.signIn.providers.join(", "))}`;
	return m.SR_ACTION_LABELS[r.action.type] ?? r.action.type;
}

export function targetText(r: SecurityRule): string {
	const m = getMessage();
	const parts = [r.target.apps.length ? r.target.apps.join(", ") : m.SR_ALL_APPS_SHORT];
	if (r.target.paths.length) parts.push(r.target.paths.map((p) => `${p}/*`).join(" "));
	if (r.target.methods.length) parts.push(r.target.methods.join(" "));
	return parts.join(" · ");
}

export function noteText(n: LayerResult["notes"][number]): string {
	const m = getMessage();
	const text = m.SR_NOTES[n.code] ?? m.EFW_NOTES[n.code] ?? m.NFW_NOTES[n.code] ?? n.code;
	return n.detail ? `${text} (${n.detail})` : text;
}

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; err: string; data: Record<string, unknown> | null };

export async function api<T>(method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<ApiResult<T>> {
	try {
		const res = await fetch(url, {
			method,
			credentials: "same-origin",
			headers: getRequestHeaders(body === undefined ? undefined : { "Content-Type": "application/json" }),
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
		if (!res.ok) return { ok: false, status: res.status, err: typeof data?.err === "string" ? data.err : getMessage().OPERATION_FAILED, data };
		return { ok: true, status: res.status, data: data as T };
	} catch {
		return { ok: false, status: 0, err: getMessage().OPERATION_FAILED, data: null };
	}
}

// SHIELD: one rules engine — the When / Trigger / Then / For / Mode columns, in words.

/** What the rule is about: the threat (every time), or what a threshold counts. */
export function whenText(r: SecurityRule): string {
	const m = getMessage();
	if (r.trigger) {
		const t = r.trigger;
		const label = m.RESPONSE_TRIGGER_LABELS[t.measure];
		if (!t.filter.length) return label;
		const names = t.filter.map((v) => (t.measure === "waf_matches" ? m.RESPONSE_WAF_CATEGORY_LABELS[v] : m.RESPONSE_RASP_TYPE_LABELS[v]) ?? v);
		return `${label} (${m.RESPONSE_FILTER_SUMMARY(names.join(", "))})`;
	}
	if (r.threat.kind === "edge_firewall") return `${m.SR_THREAT_LABELS.edge_firewall} · ${threatText(r.threat)}`;
	return r.threat.kind === "port" ? `${m.SR_THREAT_LABELS.port} ${threatText(r.threat)}` : threatText(r.threat);
}

/** SHIELD: Edge firewall rules — the peer: addresses (or anywhere) and the IP sets named. */
export function edgeFirewallPeerText(r: SecurityRule): string {
	const m = getMessage();
	if (r.threat.kind !== "edge_firewall") return sgSourceText(r.source);
	const sets = r.threat.ipSets.length ? m.SR_FW_PEER_SETS(r.threat.ipSets.join(", ")) : "";
	const where = r.source.kind === "any" ? (sets ? "" : m.SR_SG_ANYWHERE) : sgSourceText(r.source);
	const countries = r.threat.countries.length ? r.threat.countries.join(" ") : "";
	return [where, sets, countries].filter(Boolean).join(" · ");
}

/** SHIELD: Edge firewall rules — the instances a rule is sent to, by name. */
export function edgeFirewallTargetText(r: SecurityRule, instances: { id: string; name: string }[]): string {
	const m = getMessage();
	if (r.threat.kind !== "edge_firewall" || !r.threat.instances.length) return m.SR_FW_ALL_INSTANCES;
	const names = new Map(instances.map((i) => [i.id, i.name]));
	const all = r.threat.instances.map((id) => names.get(id) ?? id);
	return m.SR_FW_TARGET_SOME(all.slice(0, 3).join(", "), Math.max(0, all.length - 3));
}

/** Every time, or "30 times in 60 s, per client address". */
export function triggerText(r: SecurityRule): string {
	const m = getMessage();
	if (!r.trigger) return m.SR_TRIGGER_EVERY_TIME;
	return m.SR_TRIGGER_THRESHOLD_TEXT(r.trigger.count, r.trigger.windowSeconds, m.RESPONSE_GROUP_LABELS[r.trigger.per]);
}

/** How long it lasts: a rule acting every time lasts until changed; a triggered challenge or block for its duration. */
export function forText(r: SecurityRule): string {
	const m = getMessage();
	if (!r.trigger) return m.SR_FOR_PERMANENT;
	if (r.action.type === "alert") return "—";
	return m.SR_FOR_MINUTES(r.trigger.durationMinutes);
}

/** Monitor or enforce, and whether a person is asked first. */
export function modeText(r: SecurityRule): string {
	const m = getMessage();
	if (!r.trigger) return r.action.type === "monitor" ? m.RESPONSE_MODE_LABELS.monitor : m.RESPONSE_MODE_LABELS.enforce;
	const mode = m.RESPONSE_MODE_LABELS[r.trigger.mode];
	return r.trigger.requireApproval && r.action.type !== "alert" ? `${mode} · ${m.SR_MODE_ASK_FIRST}` : mode;
}
