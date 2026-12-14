import { parseCidr, parseIpBytes } from "@/lib/security/rasp/rule-expr";
import { clientTypeMatches, crawlerCategoriesOf, isThresholdRule, pathUnder, type ActionType, type AttackCategory, type SecurityRule, type Source, type Target, type Threat } from "./model";

// SHIELD: security rules engine — what a rule set means for one request,
// independent of any layer: the enabled rules in order, the first that
// matches decides (an exception placed above a block wins, as in AWS WAF).
// The compiler (compile.ts) turns the same order into each layer's own
// config; its tests check that what a layer will do agrees with this.
// Pure and client-safe.

export type RequestSample = {
	app: string;
	path: string;
	method: string;
	ip: string | null;
	country?: string | null;
	asn?: number | null;
	/** The attack category a check found in it, if any. */
	attack?: AttackCategory | null;
	/** Managed (CRS) rule ids that matched. */
	managedRules?: number[];
	/** The bot class Edge found, if any. */
	bot?: string | null;
	/** SHIELD: client type — Defend's classification, when it made one. */
	clientType?: string | null;
	/** SHIELD: crawler rules — Edge's crawler category and name for the request, when it found one. */
	crawlerCategory?: string | null;
	crawlerName?: string | null;
	/** Whether the client is over a rate rule's limit (rate rules only). */
	overRate?: boolean;
	/** Addresses the organization's people used recently (our_people). */
	ourPeople?: readonly string[];
	/**
	 * SHIELD: identity-aware access — who was signed in at Edge: null nobody,
	 * undefined not known (an identity rule then matches nothing).
	 */
	identity?: { provider: string; email: string | null; emailVerified: boolean; groups: string[] } | null;
};

/** Whether `ip` is inside `cidr` (an address alone is a full-length range). */
export function ipInCidr(ip: string, cidr: string): boolean {
	const net = parseCidr(cidr.includes("/") ? cidr : `${cidr}/${cidr.includes(":") ? 128 : 32}`);
	const bytes = parseIpBytes(ip);
	if (!net || !bytes) return false;
	let bits = net.prefix;
	for (let k = 0; k < 16 && bits > 0; k++, bits -= 8) {
		const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
		if ((bytes[k] & mask) !== (net.bytes[k] & mask)) return false;
	}
	return true;
}

/** Whether two ranges share any address. */
export function cidrsOverlap(a: string, b: string): boolean {
	const base = (c: string) => c.split("/")[0];
	return ipInCidr(base(a), b) || ipInCidr(base(b), a);
}

export function threatMatches(threat: Threat, s: RequestSample): boolean {
	switch (threat.kind) {
		case "any_request":
			return true;
		case "any_attack":
			return !!s.attack || !!s.managedRules?.length;
		case "attack":
			return s.attack === threat.category;
		case "managed_rule":
			return !!s.managedRules?.includes(threat.ruleId);
		case "bot":
			return s.bot === threat.botClass;
		case "rate":
			return s.overRate === true;
		// Raw rules are their layer's own (a RASP expression, an Edge list): this generic evaluator cannot say.
		case "rasp_expression":
		case "edge_entry":
		// SHIELD: behavior learning — decided from the learned profile, not from one request.
		case "abnormal_behavior":
			return false;
		// SHIELD: network layer — a port rule is about connections, never an HTTP request.
		case "port":
			return false;
		// SHIELD: Edge firewall rules — packets at Edge, never an HTTP request.
		case "edge_firewall":
			return false;
	}
}

export function sourceMatches(source: Source, s: RequestSample): boolean {
	switch (source.kind) {
		case "any":
			return true;
		case "cidr":
			return !!s.ip && source.cidrs.some((c) => ipInCidr(s.ip as string, c));
		case "geo": {
			const inside = (!!s.country && source.countries.includes(s.country)) || (!!s.asn && source.asns.includes(s.asn));
			return source.except ? !inside : inside;
		}
		case "our_people":
			return !!s.ip && (s.ourPeople ?? []).some((c) => ipInCidr(s.ip as string, c));
		// SHIELD: client type — a sample matches only when it carries the type (Defend classified it).
		case "client_type":
			// SHIELD: AI attack agents — scanner and ai_attack_agent count as unverified_automation.
			return clientTypeMatches(source.clientTypes, s.clientType);
		// SHIELD: crawler rules — a sample matches only when Edge categorized it.
		case "crawler":
			return !!s.crawlerCategory && (crawlerCategoriesOf(source) as string[]).includes(s.crawlerCategory) && (!source.names.length || (!!s.crawlerName && source.names.includes(s.crawlerName)));
		case "identity": {
			if (s.identity === undefined) return false;
			if (!source.signedIn) return s.identity === null;
			const who = s.identity;
			if (!who || (source.providers.length && !source.providers.includes(who.provider))) return false;
			if (!source.users.length && !source.groups.length && !source.emailDomains.length) return true;
			const email = who.emailVerified && who.email ? who.email.toLowerCase() : null;
			return (!!email && (source.users.includes(email) || source.emailDomains.includes(email.slice(email.lastIndexOf("@") + 1)))) || who.groups.some((g) => source.groups.includes(g));
		}
	}
}

export function targetMatches(target: Target, s: RequestSample): boolean {
	if (target.apps.length && !target.apps.includes(s.app)) return false;
	if (target.paths.length && !target.paths.some((p) => pathUnder(s.path, p))) return false;
	if (target.methods.length && !target.methods.includes(s.method.toUpperCase())) return false;
	return true;
}

// SHIELD: one rules engine — a threshold rule never decides one request by itself.
export const ruleMatches = (rule: SecurityRule, s: RequestSample) => rule.enabled && !isThresholdRule(rule) && threatMatches(rule.threat, s) && sourceMatches(rule.source, s) && targetMatches(rule.target, s);

export type Verdict = { rule: SecurityRule | null; action: ActionType | "none" };

/** The first enabled rule that matches decides; none: the layers' own settings decide. */
export function evaluate(rules: readonly SecurityRule[], s: RequestSample): Verdict {
	for (const rule of rules) {
		if (ruleMatches(rule, s)) return { rule, action: rule.action.type };
	}
	return { rule: null, action: "none" };
}
