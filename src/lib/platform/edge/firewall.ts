import { parseCidr } from "@/lib/security/rasp/rule-expr";

// SHIELD: Edge firewall — the console side of Shield360 Edge's built-in
// network firewall (cli/internal/edge/l4). Edge fronts TCP and UDP services
// (SSH, databases, admin ports) on listeners of its own, default deny.
//
//   - Listeners defined here reach Edge in the platform policy's
//     edgeFirewall section. An instance opens them only when its edge.yaml
//     sets firewall.platform_listeners and the upstream is inside
//     firewall.platform_upstreams; otherwise its heartbeat says why not.
//   - The security rules engine's port rules (the network layer) go in the
//     same section, and Edge applies them to every listener on that port.
//   - Edge reports its listeners and any issue in its heartbeat (parsed
//     here), so the console shows what is actually enforced, never what was
//     only asked for.
//
// Everything is parsed strictly: unknown keys and out-of-range values are
// refused, because Edge refuses the whole section when one value is wrong.
// Pure and client-safe.

export const FIREWALL_PROTOCOLS = ["tcp", "udp"] as const;
export type FirewallProtocol = (typeof FIREWALL_PROTOCOLS)[number];
export const FIREWALL_FAILURE = ["closed", "open"] as const;
export type FirewallFailure = (typeof FIREWALL_FAILURE)[number];

export const FIREWALL_LIMITS = { listeners: 32, allowFrom: 64, idleMinutes: 7 * 24 * 60, maxHours: 7 * 24 } as const;

/** A listener defined in the console. */
export type FirewallListener = {
	name: string;
	protocol: FirewallProtocol;
	/** The port Edge listens on. */
	port: number;
	/** The address Edge listens on; "" for every address. */
	bind: string;
	/** Where allowed connections go: an IP address and port (never a host name). */
	upstream: string;
	/** closed (the default): a rule that cannot be checked refuses. */
	failure: FirewallFailure;
	/** Address ranges let in; empty: only port rules and Edge's own file let anyone in. */
	allowFrom: string[];
	/** null: Edge's default (TCP 10 minutes, UDP 60 seconds). */
	idleMinutes: number | null;
	/** null: Edge's default (12 hours). */
	maxHours: number | null;
};

export type FirewallSettings = { listeners: FirewallListener[] };

export const emptyFirewall = (): FirewallSettings => ({ listeners: [] });

export const newListener = (): FirewallListener => ({ name: "", protocol: "tcp", port: 22, bind: "", upstream: "", failure: "closed", allowFrom: [], idleMinutes: null, maxHours: null });

export type FirewallProblem = "shape" | "too_many" | "name" | "name_taken" | "protocol" | "port" | "port_taken" | "bind" | "upstream" | "failure" | "allow_from" | "idle" | "max";
export type FirewallParse = { ok: true; settings: FirewallSettings } | { ok: false; problem: FirewallProblem; index?: number };

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LISTENER_KEYS = new Set(["name", "protocol", "port", "bind", "upstream", "failure", "allowFrom", "idleMinutes", "maxHours"]);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isPort = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535;

/** An IP address without a zone, or a CIDR range, as Edge reads it (IPv4-mapped IPv6 forms are refused). */
export function edgeAcceptsCidr(s: unknown): s is string {
	if (typeof s !== "string" || !s || s.length > 64 || s.trim() !== s) return false;
	if (/::ffff:/i.test(s) && s.includes(".")) return false;
	if (/^::ffff:/i.test(s)) return false;
	return parseCidr(s) !== null;
}

/** A bare IP address (no range, no zone). */
export function isIpAddress(s: string): boolean {
	return !s.includes("/") && edgeAcceptsCidr(s);
}

/** "10.0.0.5:22" or "[2001:db8::5]:22". */
export function parseUpstream(s: unknown): { host: string; port: number } | null {
	if (typeof s !== "string" || s.length > 64) return null;
	const m = /^(?:\[([0-9A-Fa-f:.]+)\]|([0-9.]+)):([1-9][0-9]{0,4})$/.exec(s);
	if (!m) return null;
	const host = m[1] ?? m[2];
	const port = Number(m[3]);
	if (!isPort(port) || !isIpAddress(host) || host === "0.0.0.0" || host === "::") return null;
	if (m[1] && !host.includes(":")) return null;
	return { host, port };
}

/** Strictly parses the console's firewall settings. */
export function parseFirewallSettings(raw: unknown): FirewallParse {
	if (!isObject(raw) || Object.keys(raw).some((k) => k !== "listeners") || !Array.isArray(raw.listeners)) return { ok: false, problem: "shape" };
	if (raw.listeners.length > FIREWALL_LIMITS.listeners) return { ok: false, problem: "too_many" };
	const out: FirewallListener[] = [];
	const names = new Set<string>();
	const binds = new Set<string>();
	for (let i = 0; i < raw.listeners.length; i++) {
		const l = raw.listeners[i];
		const bad = (problem: FirewallProblem): FirewallParse => ({ ok: false, problem, index: i });
		if (!isObject(l) || Object.keys(l).some((k) => !LISTENER_KEYS.has(k))) return bad("shape");
		if (typeof l.name !== "string" || !NAME.test(l.name)) return bad("name");
		if (names.has(l.name)) return bad("name_taken");
		const protocol = l.protocol ?? "tcp";
		if (!FIREWALL_PROTOCOLS.includes(protocol as FirewallProtocol)) return bad("protocol");
		if (!isPort(l.port)) return bad("port");
		const bind = l.bind ?? "";
		if (typeof bind !== "string" || (bind !== "" && !isIpAddress(bind))) return bad("bind");
		const key = `${protocol} ${l.port}`;
		if (binds.has(key)) return bad("port_taken");
		if (!parseUpstream(l.upstream)) return bad("upstream");
		const failure = l.failure ?? "closed";
		if (!FIREWALL_FAILURE.includes(failure as FirewallFailure)) return bad("failure");
		const allowFrom = l.allowFrom ?? [];
		if (!Array.isArray(allowFrom) || allowFrom.length > FIREWALL_LIMITS.allowFrom || !allowFrom.every(edgeAcceptsCidr)) return bad("allow_from");
		const idle = l.idleMinutes ?? null;
		if (idle !== null && (typeof idle !== "number" || !Number.isInteger(idle) || idle < 1 || idle > FIREWALL_LIMITS.idleMinutes)) return bad("idle");
		const max = l.maxHours ?? null;
		if (max !== null && (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > FIREWALL_LIMITS.maxHours)) return bad("max");
		names.add(l.name);
		binds.add(key);
		out.push({ name: l.name, protocol: protocol as FirewallProtocol, port: l.port, bind, upstream: l.upstream as string, failure: failure as FirewallFailure, allowFrom: [...(allowFrom as string[])], idleMinutes: idle as number | null, maxHours: max as number | null });
	}
	return { ok: true, settings: { listeners: out } };
}

/** Settings as stored; anything that no longer parses is dropped rather than served half-valid. */
export function readStoredFirewall(raw: unknown): FirewallSettings {
	const p = parseFirewallSettings(raw);
	return p.ok ? p.settings : emptyFirewall();
}

/** A listener in Edge's wire format (cli/internal/edge/l4 ListenerConfig, JSON). */
export function listenerForEdge(l: FirewallListener): Record<string, unknown> {
	const listen = l.bind ? (l.bind.includes(":") ? `[${l.bind}]:${l.port}` : `${l.bind}:${l.port}`) : `:${l.port}`;
	const timeouts: Record<string, number> = {};
	if (l.idleMinutes) timeouts.idle = l.idleMinutes * 60;
	if (l.maxHours) timeouts.maxDuration = l.maxHours * 3600;
	return {
		name: l.name,
		protocol: l.protocol,
		listen,
		upstream: l.upstream,
		failure: l.failure,
		...(l.allowFrom.length ? { rules: [{ name: "console-allow", action: "allow", sources: l.allowFrom }] } : {}),
		...(Object.keys(timeouts).length ? { timeouts } : {}),
	};
}

// ── What Edge reports (heartbeat) ────────────────────────────────────

export type ReportedListener = {
	name: string;
	protocol: FirewallProtocol;
	port: number;
	origin: "file" | "console";
	state: "listening" | "error";
	failure: FirewallFailure;
	rules: number;
	consoleRules: boolean;
	networkRules: string[];
	identity: boolean;
	tls: boolean;
	/** SHIELD: how sign-in lets a connection in: certificate (per person) or shared_ip (by address, never per-user); "" without sign-in rules. */
	binding: "certificate" | "shared_ip" | "";
	active: number;
	accepted: number;
	refused: number;
	unchecked: number;
	issue: string;
};

export type ReportedFirewall = { version: string; listeners: ReportedListener[]; issues: string[] };

const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null);
const RULE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The heartbeat's firewall section, or null when absent or not what Edge sends. */
export function parseReportedFirewall(raw: unknown): ReportedFirewall | null {
	if (!isObject(raw) || !Array.isArray(raw.listeners) || raw.listeners.length > 64) return null;
	const listeners: ReportedListener[] = [];
	for (const l of raw.listeners) {
		if (!isObject(l) || typeof l.name !== "string" || !NAME.test(l.name)) return null;
		if (!FIREWALL_PROTOCOLS.includes(l.protocol as FirewallProtocol) || !isPort(l.port)) return null;
		const nr = l.networkRules ?? [];
		if (!Array.isArray(nr) || nr.length > 32 || !nr.every((x) => typeof x === "string" && RULE_ID.test(x))) return null;
		const active = count(l.active ?? 0);
		const accepted = count(l.accepted ?? 0);
		const refused = count(l.refused ?? 0);
		const unchecked = count(l.unchecked ?? 0);
		const rules = count(l.rules ?? 0);
		if (active === null || accepted === null || refused === null || unchecked === null || rules === null) return null;
		listeners.push({
			name: l.name,
			protocol: l.protocol as FirewallProtocol,
			port: l.port,
			origin: l.origin === "console" ? "console" : "file",
			state: l.state === "listening" ? "listening" : "error",
			failure: l.failure === "open" ? "open" : "closed",
			rules,
			consoleRules: l.consoleRules !== false,
			networkRules: nr as string[],
			identity: l.identity === true,
			tls: l.tls === true,
			binding: l.binding === "certificate" || l.binding === "shared_ip" ? l.binding : "",
			active,
			accepted,
			refused,
			unchecked,
			issue: text(l.issue, 300) ?? "",
		});
	}
	const issues = Array.isArray(raw.issues) ? raw.issues.slice(0, 16).map((x) => text(x, 400)).filter((x): x is string => !!x) : [];
	return { version: text(raw.version, 128) ?? "", listeners, issues };
}

/** An Edge instance's reported listeners, as the rules engine reads them. */
export type EdgeListenerCoverage = { instance: string; listener: string; protocol: FirewallProtocol; port: number; listening: boolean; networkRules: string[] };

/** The listeners of the active instances, for the network layer. */
export function edgeCoverage(instances: { name: string; status: string; firewall?: ReportedFirewall | null }[]): EdgeListenerCoverage[] {
	const out: EdgeListenerCoverage[] = [];
	for (const i of instances) {
		if (i.status !== "active" || !i.firewall) continue;
		for (const l of i.firewall.listeners) out.push({ instance: i.name, listener: l.name, protocol: l.protocol, port: l.port, listening: l.state === "listening", networkRules: l.networkRules });
	}
	return out;
}
