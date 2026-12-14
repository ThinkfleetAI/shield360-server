import { createHash } from "crypto";
import { emptyTarget, RULE_ID as ENGINE_RULE_ID, type EdgeFirewallThreat, type SecurityRule, type SecurityRuleSet } from "@/lib/security/rules/model";
import { edgeAcceptsCidr } from "./firewall";
import { networkRulesForEdge } from "./firewall-policy";

// SHIELD: Edge network firewall — the console side of Shield360 Edge's
// stateful firewall (cli/internal/edge/netfw): security-group style rules
// that Edge programs into nftables on the machine it runs on (host mode) or
// for the networks it routes (gateway mode).
//
//   - Rules look like AWS security group rules: direction, protocol, port
//     or range, a peer CIDR or a named group, allow or deny, priority (lower
//     first, the first match decides), and a description.
//   - The rules engine's port rules (the network layer) are added after the
//     table's rules, so Edge enforces them on packets too.
//   - Edge reports the rule ids in force, per-rule hits and issues in its
//     heartbeat (parsed here), so the console shows what is enforced, never
//     only what was asked for.
//
// Everything is parsed strictly, as Edge does: Edge refuses the whole
// section when one value is wrong. Pure (no database).
//
// SHIELD: Edge firewall rules — the rules themselves now live in the rules
// engine (Security → Rules, threat kind edge_firewall); this store keeps the
// named address groups (IP sets, Rules → Protection settings → Edge
// firewall). Rules still found in the old table are served as before until
// they are moved (lib/security/rules/import.ts), then the section is built
// from the rule set: the same ids, priorities and wire format, so no Edge
// release is needed.

export const NFW_DIRECTIONS = ["inbound", "outbound"] as const;
export type NfwDirection = (typeof NFW_DIRECTIONS)[number];
export const NFW_PROTOCOLS = ["tcp", "udp", "icmp", "icmpv6", "all"] as const;
export type NfwProtocol = (typeof NFW_PROTOCOLS)[number];
export const NFW_ACTIONS = ["allow", "deny"] as const;
export type NfwAction = (typeof NFW_ACTIONS)[number];

export const NFW_LIMITS = { rules: 500, groups: 64, addressesPerGroup: 1024, cidrsPerRule: 128, groupsPerRule: 8, countries: 50, description: 255, identityGroups: 16 } as const;

/** One security-group style rule. */
export type NfwRule = {
	id: string;
	direction: NfwDirection;
	priority: number;
	/** SHIELD: Edge firewall log rules — log only from the rule set, and only for an Edge that reads it. */
	action: NfwAction | "log";
	protocol: NfwProtocol;
	/** tcp/udp only; null for every port. */
	fromPort: number | null;
	toPort: number | null;
	/** icmp/icmpv6 only; null for every type. */
	icmpType: number | null;
	/** Inbound: sources. Outbound: destinations. Empty with no groups: anywhere. */
	cidrs: string[];
	groups: string[];
	/** Two-letter country codes of the peer (Edge's geo database). */
	countries: string[];
	/** Inbound allow only: only addresses a signed-in member of one of these groups opened (empty list: anyone signed in; null: no sign-in). */
	signedInGroups: string[] | null;
	/** Inbound allow only: new connections a source may open per minute (null: no limit). */
	newPerMinute: number | null;
	description: string;
};

export type NfwGroup = { name: string; description: string; addresses: string[] };

export type NetworkFirewallSettings = { groups: NfwGroup[]; rules: NfwRule[] };

export const emptyNetworkFirewall = (): NetworkFirewallSettings => ({ groups: [], rules: [] });

export const newNfwRule = (direction: NfwDirection, existing: NfwRule[]): NfwRule => {
	const used = new Set(existing.map((r) => r.id));
	let n = existing.length + 1;
	while (used.has(`sg-${n}`)) n++;
	const prio = existing.filter((r) => r.direction === direction).reduce((m, r) => Math.max(m, r.priority), 0) + 10;
	return { id: `sg-${n}`, direction, priority: prio, action: "allow", protocol: "tcp", fromPort: 443, toPort: 443, icmpType: null, cidrs: [], groups: [], countries: [], signedInGroups: null, newPerMinute: null, description: "" };
};

export type NfwProblem =
	| "shape"
	| "too_many"
	| "group_name"
	| "group_taken"
	| "group_addresses"
	| "id"
	| "id_taken"
	| "direction"
	| "priority"
	| "action"
	| "protocol"
	| "ports"
	| "icmp_type"
	| "cidrs"
	| "groups"
	| "countries"
	| "signed_in"
	| "limit"
	| "description";
export type NfwParse = { ok: true; settings: NetworkFirewallSettings } | { ok: false; problem: NfwProblem; index?: number };

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const RULE_ID = /^[A-Za-z0-9_-]{1,48}$/;
const COUNTRY = /^[A-Z]{2}$/;
const GROUP_KEYS = new Set(["name", "description", "addresses"]);
const RULE_KEYS = new Set(["id", "direction", "priority", "action", "protocol", "fromPort", "toPort", "icmpType", "cidrs", "groups", "countries", "signedInGroups", "newPerMinute", "description"]);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const plainText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const strList = (v: unknown, max: number, ok: (s: string) => boolean): v is string[] => Array.isArray(v) && v.length <= max && v.every((s) => typeof s === "string" && ok(s));

/** Strictly parses the console's network firewall settings. */
export function parseNetworkFirewallSettings(raw: unknown): NfwParse {
	if (!isObject(raw) || Object.keys(raw).some((k) => k !== "groups" && k !== "rules")) return { ok: false, problem: "shape" };
	const rawGroups = raw.groups ?? [];
	const rawRules = raw.rules ?? [];
	if (!Array.isArray(rawGroups) || !Array.isArray(rawRules)) return { ok: false, problem: "shape" };
	if (rawGroups.length > NFW_LIMITS.groups || rawRules.length > NFW_LIMITS.rules) return { ok: false, problem: "too_many" };
	const groups: NfwGroup[] = [];
	const names = new Set<string>();
	for (let i = 0; i < rawGroups.length; i++) {
		const g = rawGroups[i];
		const bad = (problem: NfwProblem): NfwParse => ({ ok: false, problem, index: i });
		if (!isObject(g) || Object.keys(g).some((k) => !GROUP_KEYS.has(k))) return bad("shape");
		if (typeof g.name !== "string" || !NAME.test(g.name)) return bad("group_name");
		if (names.has(g.name)) return bad("group_taken");
		const description = g.description ?? "";
		if (!plainText(description, NFW_LIMITS.description)) return bad("description");
		if (!strList(g.addresses, NFW_LIMITS.addressesPerGroup, edgeAcceptsCidr) || !g.addresses.length) return bad("group_addresses");
		names.add(g.name);
		groups.push({ name: g.name, description, addresses: [...g.addresses] });
	}
	const rules: NfwRule[] = [];
	const ids = new Set<string>();
	for (let i = 0; i < rawRules.length; i++) {
		const r = rawRules[i];
		const bad = (problem: NfwProblem): NfwParse => ({ ok: false, problem, index: i });
		if (!isObject(r) || Object.keys(r).some((k) => !RULE_KEYS.has(k))) return bad("shape");
		if (typeof r.id !== "string" || !RULE_ID.test(r.id)) return bad("id");
		if (ids.has(r.id)) return bad("id_taken");
		if (!NFW_DIRECTIONS.includes(r.direction as NfwDirection)) return bad("direction");
		if (!isInt(r.priority, 1, 99_999)) return bad("priority");
		if (!NFW_ACTIONS.includes(r.action as NfwAction)) return bad("action");
		if (!NFW_PROTOCOLS.includes(r.protocol as NfwProtocol)) return bad("protocol");
		const ported = r.protocol === "tcp" || r.protocol === "udp";
		const fromPort = r.fromPort ?? null;
		const toPort = r.toPort ?? fromPort;
		if (ported) {
			if (fromPort !== null && (!isInt(fromPort, 1, 65535) || !isInt(toPort, fromPort, 65535))) return bad("ports");
			if (fromPort === null && toPort !== null) return bad("ports");
		} else if (fromPort !== null || r.toPort != null) return bad("ports");
		const icmpType = r.icmpType ?? null;
		if (icmpType !== null && (!(r.protocol === "icmp" || r.protocol === "icmpv6") || !isInt(icmpType, 0, 255))) return bad("icmp_type");
		const cidrs = r.cidrs ?? [];
		if (!strList(cidrs, NFW_LIMITS.cidrsPerRule, edgeAcceptsCidr)) return bad("cidrs");
		const gs = r.groups ?? [];
		if (!strList(gs, NFW_LIMITS.groupsPerRule, (g) => names.has(g))) return bad("groups");
		const countries = r.countries ?? [];
		if (!strList(countries, NFW_LIMITS.countries, (c) => COUNTRY.test(c))) return bad("countries");
		const signedIn = r.signedInGroups ?? null;
		if (signedIn !== null && (r.direction !== "inbound" || r.action !== "allow" || !strList(signedIn, NFW_LIMITS.identityGroups, (g) => g.length > 0 && g.length <= 128 && !/[,\u0000-\u001f]/.test(g)))) return bad("signed_in");
		const npm = r.newPerMinute ?? null;
		if (npm !== null && (r.direction !== "inbound" || r.action !== "allow" || !isInt(npm, 1, 100_000))) return bad("limit");
		const description = r.description ?? "";
		if (!plainText(description, NFW_LIMITS.description)) return bad("description");
		ids.add(r.id);
		rules.push({
			id: r.id,
			direction: r.direction as NfwDirection,
			priority: r.priority,
			action: r.action as NfwAction,
			protocol: r.protocol as NfwProtocol,
			fromPort: ported ? (fromPort as number | null) : null,
			toPort: ported && fromPort !== null ? (toPort as number) : null,
			icmpType: icmpType as number | null,
			cidrs: [...cidrs],
			groups: [...gs],
			countries: [...countries],
			signedInGroups: signedIn ? [...(signedIn as string[])] : null,
			newPerMinute: npm as number | null,
			description,
		});
	}
	return { ok: true, settings: { groups, rules } };
}

/** Settings as stored; anything that no longer parses is dropped rather than served half-valid. */
export function readStoredNetworkFirewall(raw: unknown): NetworkFirewallSettings {
	const p = parseNetworkFirewallSettings(raw);
	return p.ok ? p.settings : emptyNetworkFirewall();
}

/** Rules-engine port rules carry this prefix in Edge, so their coverage can be read back. */
export const RULES_ENGINE_PREFIX = "re.";

/** One rule in Edge's wire format (cli/internal/edge/netfw Rule, JSON). */
export function ruleForEdge(r: NfwRule): Record<string, unknown> {
	return {
		id: r.id,
		priority: r.priority,
		action: r.action,
		protocol: r.protocol,
		...(r.fromPort !== null ? { fromPort: r.fromPort, toPort: r.toPort ?? r.fromPort } : {}),
		...(r.icmpType !== null ? { icmpType: r.icmpType } : {}),
		...(r.description ? { description: r.description } : {}),
		...(r.cidrs.length ? { cidrs: r.cidrs } : {}),
		...(r.groups.length ? { groups: r.groups } : {}),
		...(r.countries.length ? { countries: r.countries } : {}),
		...(r.signedInGroups !== null ? { identity: r.signedInGroups.length ? { groups: r.signedInGroups } : {} } : {}),
		...(r.newPerMinute !== null ? { limits: { newPerMinute: r.newPerMinute } } : {}),
	};
}

/** SHIELD: Edge firewall rules — an engine rule as the table rule Edge reads (null: not an Edge firewall rule). */
export function nfwRuleOf(rule: SecurityRule): NfwRule | null {
	const t = rule.threat;
	if (t.kind !== "edge_firewall") return null;
	return {
		id: t.edgeId ?? rule.id,
		direction: t.direction,
		priority: t.priority,
		action: rule.action.type === "allow" ? "allow" : rule.action.type === "monitor" ? "log" : "deny",
		protocol: t.protocol,
		fromPort: t.fromPort,
		toPort: t.toPort,
		icmpType: t.icmpType,
		cidrs: rule.source.kind === "cidr" ? [...rule.source.cidrs] : [],
		groups: [...t.ipSets],
		countries: [...t.countries],
		signedInGroups: t.signedInGroups ? [...t.signedInGroups] : null,
		newPerMinute: t.newPerMinute,
		description: rule.note,
	};
}

/** SHIELD: Edge firewall rules — why an engine rule is not sent to one Edge instance (null: it is sent). */
export type EdgeFirewallSkip = "off" | "log_only" | "other_instance" | "unknown_ip_set";

/**
 * SHIELD: Edge firewall log rules — the Edge capability of a network firewall
 * that reads log rules (cli/internal/edge netfirewall.go). An Edge without it
 * refuses the whole section for an action it does not know, so log rules go
 * only to an instance that reports it.
 */
export const NETWORK_FIREWALL_LOG_CAPABILITY = "network_firewall.log";

/** `instanceId` undefined: whichever instance (the scope is not checked). `log`: the instance reads log rules. */
export function edgeFirewallSkip(rule: SecurityRule, instanceId: string | null | undefined, ipSets: Set<string>, log = false): EdgeFirewallSkip | null {
	const t = rule.threat;
	if (t.kind !== "edge_firewall") return null;
	if (!rule.enabled || rule.trigger) return "off";
	// An older Edge's firewall decides allow or deny on the first match: it has no log rule.
	if (rule.action.type !== "allow" && rule.action.type !== "block" && !(log && rule.action.type === "monitor")) return "log_only";
	if (instanceId !== undefined && t.instances.length && (!instanceId || !t.instances.includes(instanceId))) return "other_instance";
	// Edge refuses the whole section for a group it does not have: the rule is left out instead.
	if (t.ipSets.some((g) => !ipSets.has(g))) return "unknown_ip_set";
	return null;
}

/** SHIELD: Edge firewall rules — the rule set's Edge firewall rules one instance gets, in rule-set order. */
export function edgeFirewallRulesFor(set: SecurityRuleSet | null, instanceId: string | null, ipSets: Set<string>, log = false): NfwRule[] {
	const out: NfwRule[] = [];
	for (const rule of set?.rules ?? []) {
		if (edgeFirewallSkip(rule, instanceId, ipSets, log) !== null) continue;
		const r = nfwRuleOf(rule);
		if (r) out.push(r);
	}
	return out;
}

/** SHIELD: Edge firewall rules — a free engine rule id from the table rule's id. */
function engineId(wanted: string, taken: Set<string>): string {
	let base = wanted.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 28) || "fw";
	if (!ENGINE_RULE_ID.test(base)) base = "fw";
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
	taken.add(id);
	return id;
}

const portsText = (r: NfwRule) => (r.fromPort === null ? "" : r.fromPort === r.toPort ? ` ${r.fromPort}` : ` ${r.fromPort}-${r.toPort}`);

/**
 * SHIELD: Edge firewall rules — a rule of the old table as an engine rule
 * that sends Edge exactly what it did: the same id (edgeId), priority,
 * peer, ports and action. `taken`: engine ids already in the set.
 */
export function engineRuleOf(r: NfwRule, taken: Set<string>, fallbackName: (direction: string, what: string) => string): SecurityRule {
	const whole = r.cidrs.includes("0.0.0.0/0") && r.cidrs.includes("::/0");
	const threat: EdgeFirewallThreat = {
		kind: "edge_firewall",
		direction: r.direction,
		protocol: r.protocol,
		fromPort: r.fromPort,
		toPort: r.toPort,
		icmpType: r.icmpType,
		priority: r.priority,
		// Every address already: a group adds nothing.
		ipSets: whole ? [] : [...r.groups],
		countries: [...r.countries],
		signedInGroups: r.signedInGroups ? [...r.signedInGroups] : null,
		newPerMinute: r.newPerMinute,
		instances: [],
		edgeId: r.id,
	};
	const name = r.description.trim().slice(0, 120).trim() || fallbackName(r.direction, `${r.protocol.toUpperCase()}${portsText(r)}`);
	return {
		id: engineId(r.id, taken),
		name,
		enabled: true,
		threat,
		source: r.cidrs.length && !whole ? { kind: "cidr", cidrs: [...r.cidrs] } : { kind: "any" },
		target: emptyTarget(),
		action: { type: r.action === "allow" ? "allow" : r.action === "log" ? "monitor" : "block" },
		enforcedAt: "auto",
		note: r.description.slice(0, 200),
		changedAt: null,
		changedByUserId: null,
	};
}

/**
 * The edgeNetworkFirewall section, or undefined when there is nothing to
 * send (Edge then follows its file alone). The table's rules first (only
 * until they are moved into the rule set), then the rule set's Edge firewall
 * rules for this instance, then the rules engine's port rules (inbound,
 * after every other rule).
 */
export function edgeNetworkFirewallPolicy(settings: NetworkFirewallSettings, set: SecurityRuleSet | null, instanceId: string | null = null, log = false): Record<string, unknown> | undefined {
	const engine = edgeFirewallRulesFor(set, instanceId, new Set(settings.groups.map((g) => g.name)), log);
	const taken = new Set(settings.rules.map((r) => r.id));
	const all = [...settings.rules, ...engine.filter((r) => !taken.has(r.id))];
	const inbound = all.filter((r) => r.direction === "inbound").map(ruleForEdge);
	const outbound = all.filter((r) => r.direction === "outbound").map(ruleForEdge);
	const { rules: portRules } = networkRulesForEdge(set);
	portRules.forEach((r, i) => {
		const id = `${RULES_ENGINE_PREFIX}${r.id}`;
		if (id.length > 64) return;
		inbound.push({ id, priority: 100_000 + i, action: r.action === "block" ? "deny" : "allow", protocol: r.protocol, fromPort: r.fromPort, toPort: r.toPort, ...(r.sources?.length ? { cidrs: r.sources } : {}) });
	});
	if (!inbound.length && !outbound.length) return undefined;
	const groups = settings.groups.map((g) => ({ name: g.name, addresses: g.addresses, ...(g.description ? { description: g.description } : {}) }));
	const content = { ...(groups.length ? { groups } : {}), ...(inbound.length ? { inbound } : {}), ...(outbound.length ? { outbound } : {}) };
	const version = createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
	return { version, ...content };
}

// ── What Edge reports (heartbeat) ────────────────────────────────────

export type ReportedNetworkFirewall = {
	state: "off" | "trial" | "confirmed" | "rolled_back" | "error";
	mode: "host" | "gateway" | "";
	version: string;
	defaultInbound: string;
	defaultOutbound: string;
	failure: string;
	inbound: string[];
	outbound: string[];
	hits: { id: string; packets: number; bytes: number }[];
	blocked: number;
	quarantined: number;
	issues: string[];
};

const STATES = ["off", "trial", "confirmed", "rolled_back", "error"] as const;
const HIT_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "");
const ids = (v: unknown) => (Array.isArray(v) && v.length <= 512 && v.every((x) => typeof x === "string" && HIT_ID.test(x)) ? (v as string[]) : null);

/** The heartbeat's networkFirewall section, or null when absent or not what Edge sends. */
export function parseReportedNetworkFirewall(raw: unknown): ReportedNetworkFirewall | null {
	if (!isObject(raw) || !STATES.includes(raw.state as (typeof STATES)[number])) return null;
	const inbound = ids(raw.inbound ?? []);
	const outbound = ids(raw.outbound ?? []);
	if (!inbound || !outbound) return null;
	const hits: ReportedNetworkFirewall["hits"] = [];
	if (raw.hits !== undefined && raw.hits !== null) {
		if (!Array.isArray(raw.hits) || raw.hits.length > 512) return null;
		for (const h of raw.hits) {
			if (!isObject(h) || typeof h.id !== "string" || !HIT_ID.test(h.id)) return null;
			const packets = count(h.packets);
			const bytes = count(h.bytes);
			if (packets === null || bytes === null) return null;
			hits.push({ id: h.id, packets, bytes });
		}
	}
	const blocked = count(raw.blocked ?? 0);
	const quarantined = count(raw.quarantined ?? 0);
	if (blocked === null || quarantined === null) return null;
	return {
		state: raw.state as ReportedNetworkFirewall["state"],
		mode: raw.mode === "host" || raw.mode === "gateway" ? raw.mode : "",
		version: text(raw.version, 64),
		defaultInbound: raw.defaultInbound === "allow" ? "allow" : raw.defaultInbound === "deny" ? "deny" : "",
		defaultOutbound: raw.defaultOutbound === "allow" ? "allow" : raw.defaultOutbound === "deny" ? "deny" : "",
		failure: raw.failure === "open" ? "open" : raw.failure === "closed" ? "closed" : "",
		inbound,
		outbound,
		hits,
		blocked,
		quarantined,
		issues: Array.isArray(raw.issues) ? raw.issues.slice(0, 16).map((x) => text(x, 400)).filter(Boolean) : [],
	};
}

/** What an active instance's network firewall enforces, as the rules engine reads it. */
/** SHIELD: Edge firewall rules — `id`: the instance's id (an Edge firewall rule may be scoped to some), and the packets each rule id matched. */
/** SHIELD: Edge firewall log rules — `log`: the instance reads log rules (NETWORK_FIREWALL_LOG_CAPABILITY). */
export type EdgeNetworkCoverage = { instance: string; id?: string; enforcing: boolean; ruleIds: string[]; hits?: Record<string, number>; log?: boolean };

/** The network firewalls of the active instances. A rule is enforced where the state is trial or confirmed and its id is in force. */
export function edgeNetworkCoverage(instances: { id?: string; name: string; status: string; networkFirewall?: ReportedNetworkFirewall | null; capabilities?: string[] }[]): EdgeNetworkCoverage[] {
	const out: EdgeNetworkCoverage[] = [];
	for (const i of instances) {
		const nf = i.networkFirewall;
		if (i.status !== "active" || !nf) continue;
		const log = !!i.capabilities?.includes(NETWORK_FIREWALL_LOG_CAPABILITY);
		out.push({ instance: i.name, ...(i.id ? { id: i.id } : {}), enforcing: nf.state === "confirmed" || nf.state === "trial", ruleIds: [...nf.inbound, ...nf.outbound], hits: Object.fromEntries(nf.hits.map((h) => [h.id, h.packets])), ...(log ? { log } : {}) });
	}
	return out;
}

/** A rule's hits across instances (packets), for the table. */
export function hitsByRule(instances: { networkFirewall?: ReportedNetworkFirewall | null }[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const i of instances) for (const h of i.networkFirewall?.hits ?? []) out[h.id] = (out[h.id] ?? 0) + h.packets;
	return out;
}
