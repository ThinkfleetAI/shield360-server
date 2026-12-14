// SHIELD: dynamic honeypots — the console side of Shield360 Edge's
// deception (cli/internal/edge/honeypots.go, agent-guides/edge-deception-spec.md).
//
//   - One switch per environment (enabled) and a mode: monitor (the default,
//     report only), challenge, or block (the recommended one-click setting:
//     a hit blocks the source on that Edge at once and on every Edge within
//     seconds).
//   - The per-environment secret crumbs are derived from is created here,
//     stored encrypted, and reaches Edge only in its platform policy.
//   - Hits are Edge events (rule honeypot.hit). The view reads them back as
//     a timeline, the trail each actor followed (by crumb owner), and the
//     actors seen from more than one client network (a crumb served to one
//     client used by another: likely one actor).
//
// Pure and client-safe, apart from the query builders, which only build SQL.

export const HONEYPOT_MODES = ["monitor", "challenge", "block"] as const;
export type HoneypotMode = (typeof HONEYPOT_MODES)[number];

export type HoneypotSettings = { enabled: boolean; mode: HoneypotMode };

export const defaultHoneypots = (): HoneypotSettings => ({ enabled: false, mode: "monitor" });

export type HoneypotParse = { ok: true; settings: HoneypotSettings } | { ok: false; problem: "shape" | "mode" };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Strictly parses the console's settings. */
export function parseHoneypotSettings(raw: unknown): HoneypotParse {
	if (!isObject(raw) || Object.keys(raw).some((k) => k !== "enabled" && k !== "mode") || typeof raw.enabled !== "boolean") return { ok: false, problem: "shape" };
	const mode = raw.mode ?? "monitor";
	if (!HONEYPOT_MODES.includes(mode as HoneypotMode)) return { ok: false, problem: "mode" };
	return { ok: true, settings: { enabled: raw.enabled, mode: mode as HoneypotMode } };
}

/** A 32-byte secret, base64url without padding, as Edge reads it. */
export const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

/** The edgeHoneypots section (cli/internal/edge PlatformHoneypots), or undefined when never set. */
export function edgeHoneypotsPolicy(settings: HoneypotSettings | null, secret: string | null): Record<string, unknown> | undefined {
	if (!settings) return undefined;
	const section: Record<string, unknown> = { version: "", enabled: settings.enabled, mode: settings.mode };
	if (settings.enabled && secret && SECRET_RE.test(secret)) section.secret = secret;
	section.version = `${settings.enabled ? "on" : "off"}-${settings.mode}-${secret ? secret.slice(0, 6) : "none"}`;
	return section;
}

// ── What Edge reports (heartbeat) ────────────────────────────────────

export type ReportedHoneypots = { enabled: boolean; mode: HoneypotMode; crumbs: boolean; ports: string[]; hits: number; blocked: number; issues: string[] };

const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "");
const PORT = /^[0-9a-fA-F.:[\]]{1,64}$/;

/** The heartbeat's honeypots section, or null when absent or not what Edge sends. */
export function parseReportedHoneypots(raw: unknown): ReportedHoneypots | null {
	if (!isObject(raw) || raw.enabled !== true || !HONEYPOT_MODES.includes(raw.mode as HoneypotMode)) return null;
	const hits = count(raw.hits ?? 0);
	const blocked = count(raw.blocked ?? 0);
	if (hits === null || blocked === null) return null;
	const ports = raw.ports ?? [];
	if (!Array.isArray(ports) || ports.length > 16 || !ports.every((p) => typeof p === "string" && PORT.test(p))) return null;
	return {
		enabled: true,
		mode: raw.mode as HoneypotMode,
		crumbs: raw.crumbs === true,
		ports: ports as string[],
		hits,
		blocked,
		issues: Array.isArray(raw.issues) ? raw.issues.slice(0, 8).map((x) => text(x, 300)).filter(Boolean) : [],
	};
}

// ── Hits (Edge events) ────────────────────────────────────────────────

type Built = { sql: string; params: Record<string, unknown> };
const ev = (key: string) => `ev_attrs['${key}']`;
const FROM = (table: string) => `FROM ${table} ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs`;
const CLIENT = `if(${ev("shield360.edge.client.network")} != '', ${ev("shield360.edge.client.network")}, ${ev("shield360.edge.client.ip")})`;
export const HONEYPOT_LIMITS = { hits: 500, actors: 50, trail: 20 } as const;

function where(window: { start: Date; end: Date }): Built {
	return {
		sql: [
			"Timestamp >= toDateTime64({start:UInt64}, 9)",
			"Timestamp <= toDateTime64({end:UInt64}, 9)",
			"has(Events.Name, 'shield360.edge.event')",
			"ev_name = 'shield360.edge.event'",
			`${ev("shield360.edge.rule")} = 'honeypot.hit'`,
		].join(" AND "),
		params: { start: Math.floor(window.start.getTime() / 1000), end: Math.ceil(window.end.getTime() / 1000) },
	};
}

/** The newest hits in the window: labels and counts only, never a token. */
export function buildHoneypotHitsQuery(table: string, window: { start: Date; end: Date }): Built {
	const w = where(window);
	return {
		sql: `SELECT toString(ev_ts) AS time, ${CLIENT} AS client, ${ev("shield360.trap.surface")} AS surface, ${ev("shield360.trap.kind")} AS kind, ${ev("shield360.trap.level")} AS level,
			${ev("shield360.trap.decoy")} AS decoy, ${ev("shield360.trap.crumb.state")} AS state, ${ev("shield360.trap.crumb.owner")} AS owner, ${ev("shield360.trap.crumb.foreign")} AS foreign,
			${ev("shield360.edge.decision")} AS decision, ${ev("shield360.trap.leaker.network")} AS leaker, ${ev("shield360.trap.test")} AS test ${FROM(table)} WHERE ${w.sql} ORDER BY ev_ts DESC LIMIT ${HONEYPOT_LIMITS.hits}`,
		params: w.params,
	};
}

/** surface: web or network (Edge), or host (a host agent's decoys, cli/internal/hostagent). */
export type HoneypotHit = { time: string; client: string; surface: string; kind: string; level: number; decoy: string; state: string; owner: string; foreign: boolean; decision: string; leaker?: string; test?: boolean };

const SHAPED = /^[A-Za-z0-9 _./:{}@%+[\]-]{0,80}$/;
const shaped = (v: unknown) => (typeof v === "string" && SHAPED.test(v) ? v : "");

/** Rows as the query returns them, shaped strictly. */
export function parseHoneypotHits(rows: Record<string, unknown>[]): HoneypotHit[] {
	return rows.slice(0, HONEYPOT_LIMITS.hits).map((r) => ({
		time: shaped(r.time),
		client: shaped(r.client),
		surface: r.surface === "network" || r.surface === "host" ? (r.surface as string) : "web",
		kind: shaped(r.kind),
		level: Math.min(4, Math.max(1, Number(r.level) || 1)),
		decoy: shaped(r.decoy),
		state: shaped(r.state),
		owner: /^[0-9a-f]{12}$/.test(String(r.owner ?? "")) ? String(r.owner) : "",
		foreign: r.foreign === true || r.foreign === "true",
		decision: r.decision === "blocked" || r.decision === "challenged" ? (r.decision as string) : "monitored",
		// SHIELD: crawler handling — the client the crumb was served to, when the Edge that served it saw it used.
		...(shaped(r.leaker) ? { leaker: shaped(r.leaker) } : {}),
		// SHIELD: honeypot controls — a simulated hit (reserved test identity; it blocked nothing).
		...(r.test === true || r.test === "true" ? { test: true } : {}),
	}));
}

/** SHIELD: crawler handling — a crumb served to one client (from) and used by another (usedBy). */
export type CrumbLeak = { owner: string; from: string; usedBy: string; time: string; blocked: boolean };

/**
 * Leaks: every foreign crumb use, with the client the crumb was served to.
 * Edge names it when it served the crumb (leaker); otherwise the clients
 * that used the same owner's crumbs as their own (not foreign) are its own.
 * "" when nobody can say yet.
 */
export function crumbLeaks(hits: HoneypotHit[]): CrumbLeak[] {
	const own = new Map<string, string>();
	for (const h of hits) if (h.owner && !h.foreign && h.client) own.set(h.owner, h.client);
	const out: CrumbLeak[] = [];
	const seen = new Set<string>();
	for (const h of [...hits].sort((a, b) => b.time.localeCompare(a.time))) {
		if (!h.foreign || !h.owner) continue;
		const from = h.leaker || own.get(h.owner) || "";
		const key = `${h.owner}|${h.client}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ owner: h.owner, from, usedBy: h.client, time: h.time, blocked: h.decision === "blocked" });
		if (out.length >= HONEYPOT_LIMITS.actors) break;
	}
	return out;
}

export type HoneypotActor = {
	/** The crumb owner (a fingerprint) when hits carried crumbs, else the client network. */
	id: string;
	clients: string[];
	maxLevel: number;
	hits: number;
	first: string;
	last: string;
	/** Oldest first. */
	trail: { time: string; level: number; kind: string; decoy: string; client: string; state: string; surface: string }[];
	/** Seen from more than one client network with the same crumb: likely one actor. */
	linked: boolean;
	blocked: boolean;
	/** The host the crumbs were planted on (its decoy files), when the owner is a host. */
	plantedOn: string | null;
	/** The trail crossed layers: Edge and a host agent. */
	crossLayer: boolean;
	/** SHIELD: honeypot controls — a simulated actor (the reserved test identity). */
	test?: boolean;
};

export type HoneypotView = { total: number; byLevel: Record<1 | 2 | 3 | 4, number>; timeline: { hour: string; hits: number }[]; actors: HoneypotActor[]; linkedActors: number; blocked: number; leaks: CrumbLeak[] };

/**
 * Groups hits into actors (by crumb owner, else by client), with each
 * actor's trail. hostOwners names the crumb owners that are hosts (their
 * fingerprint to the hostname): Edge and the host agents mint with one
 * generator, so a credential from a host's decoy presented at Edge (or the
 * reverse) is one actor with one trail.
 */
export function honeypotView(hits: HoneypotHit[], hostOwners: ReadonlyMap<string, string> = new Map()): HoneypotView {
	const byLevel: HoneypotView["byLevel"] = { 1: 0, 2: 0, 3: 0, 4: 0 };
	const hours = new Map<string, number>();
	const actors = new Map<string, HoneypotActor>();
	// A client network that ever presented a crumb belongs to that crumb's owner.
	const ownerOf = new Map<string, string>();
	for (const h of hits) if (h.owner && h.client) ownerOf.set(h.client, h.owner);
	for (const h of [...hits].sort((a, b) => a.time.localeCompare(b.time))) {
		byLevel[h.level as 1 | 2 | 3 | 4]++;
		const hour = h.time.slice(0, 13);
		hours.set(hour, (hours.get(hour) ?? 0) + 1);
		const id = h.owner || ownerOf.get(h.client) || h.client || "unknown";
		let a = actors.get(id);
		if (!a) {
			a = { id, clients: [], maxLevel: 0, hits: 0, first: h.time, last: h.time, trail: [], linked: false, blocked: false, plantedOn: hostOwners.get(id) ?? null, crossLayer: false };
			actors.set(id, a);
		}
		a.hits++;
		a.last = h.time;
		a.maxLevel = Math.max(a.maxLevel, h.level);
		a.blocked ||= h.decision === "blocked";
		if (h.test) a.test = true;
		if (h.client && !a.clients.includes(h.client)) a.clients.push(h.client);
		if (a.trail.length < HONEYPOT_LIMITS.trail) a.trail.push({ time: h.time, level: h.level, kind: h.kind, decoy: h.decoy, client: h.client, state: h.state, surface: h.surface });
	}
	const list = [...actors.values()];
	const surfaces = new Map<string, Set<string>>();
	for (const h of hits) {
		const id = h.owner || ownerOf.get(h.client) || h.client || "unknown";
		const set = surfaces.get(id) ?? new Set<string>();
		set.add(h.surface === "host" ? "host" : "edge");
		surfaces.set(id, set);
	}
	for (const a of list) {
		a.linked = a.clients.length > 1 && /^[0-9a-f]{12}$/.test(a.id);
		a.crossLayer = (surfaces.get(a.id)?.size ?? 0) > 1;
	}
	list.sort((a, b) => b.maxLevel - a.maxLevel || b.last.localeCompare(a.last));
	return {
		total: hits.length,
		byLevel,
		timeline: [...hours.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hour, n]) => ({ hour, hits: n })),
		actors: list.slice(0, HONEYPOT_LIMITS.actors),
		linkedActors: list.filter((a) => a.linked).length,
		blocked: list.filter((a) => a.blocked).length,
		leaks: crumbLeaks(hits),
	};
}

// ── Host agents' decoys (the same trail) ─────────────────────────────

/** A host detection that carried a crumb, as stored (lib/platform/host-agent). */
export type HostCrumbRow = { at: Date; hostname: string; remote: string | null; decoy: string | null; kind: string; crumb: unknown; blocked: boolean };

/** Host detections with crumbs, as hits of the host surface (shaped like Edge's). */
export function hostCrumbHits(rows: HostCrumbRow[]): HoneypotHit[] {
	const out: HoneypotHit[] = [];
	for (const r of rows.slice(0, HONEYPOT_LIMITS.hits)) {
		const c = isObject(r.crumb) ? r.crumb : null;
		if (!c) continue;
		const level = Math.min(4, Math.max(1, Number(c.level) || 1));
		out.push({
			time: r.at.toISOString().replace("T", " ").slice(0, 23),
			client: shaped(r.remote ?? "") || shaped(`host:${r.hostname}`.slice(0, 80)),
			surface: "host",
			kind: shaped(c.kind),
			level,
			decoy: shaped(r.decoy ?? r.kind) || shaped(r.kind),
			state: shaped(c.state),
			owner: /^[0-9a-f]{12}$/.test(String(c.owner ?? "")) ? String(c.owner) : "",
			foreign: c.foreign === true,
			decision: r.blocked ? "blocked" : "monitored",
		});
	}
	return out;
}
