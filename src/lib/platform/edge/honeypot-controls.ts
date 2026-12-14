// SHIELD: honeypot controls — the full Honeypots panel (Security → Rules →
// Protection settings → Honeypots), per environment with per-route
// overrides: placement, rotation, routes where crumbs are never placed,
// decoy words, decoy paths turned off, how long each depth blocks, console
// decoy ports, and test runs. Pure and client-safe.
//
// The owner's rule is the floor: ANY decoy, crumb or fake-route hit blocks
// the client everywhere. Nothing here can lower it; a depth may only block
// longer. These fields reach Edge as schema 2 of edgeHoneypots, sent only to
// an instance that reports honeypots.v2 (older Edges parse the section
// strictly and would refuse it).

export const HP_PLACEMENTS = ["robots", "html", "headers", "files", "apiDocs", "tripwire", "ports", "mcp"] as const;
export type HpPlacement = (typeof HP_PLACEMENTS)[number];

/** Edge's static decoy paths (cli/internal/edge/honeypot StaticDecoys). */
export const HP_STATIC_DECOYS = ["/.aws/credentials", "/.env", "/.env.production", "/.git/config", "/backup.sql", "/config.json", "/openapi-internal.json"] as const;

export const HP_PORT_SERVICES = ["ssh", "mysql", "postgres", "redis", "http"] as const;
export type HpPortService = (typeof HP_PORT_SERVICES)[number];

export type HpRouteOverride = { off: boolean; excludePaths: string[] };

export type HoneypotControls = {
	placements: Record<HpPlacement, boolean>;
	/** Crumb rotation: a new crumb set every epochHours, the last `grace` epochs still recognized. */
	epochHours: number;
	grace: number;
	/** Path prefixes where crumbs are never placed (checkout, kiosk /display pages, health checks). */
	excludePaths: string[];
	/** The organization's own decoy words, and whether the app's real route words are learned too. */
	words: string[];
	learnWords: boolean;
	/** Static decoy paths turned off (one that collides with a real route). */
	disabledDecoys: string[];
	/** How long a hit blocks (the floor is a block everywhere), and longer per depth (null: the base). */
	blockTtlMinutes: number;
	levelTtlMinutes: Record<"1" | "2" | "3" | "4", number | null>;
	/** Decoy ports Edge opens beside the ones in edge.yaml. */
	ports: { listen: string; service: HpPortService }[];
	/** Per Edge route: placement off, or more excluded paths. */
	routes: Record<string, HpRouteOverride>;
};

export const HP_LIMITS = { paths: 50, words: 32, ports: 16, routes: 65, minEpochHours: 1, maxEpochHours: 168, maxGrace: 3, minTtl: 1, maxTtl: 1440, body: 32768 } as const;

/** Suggested exclusions: unattended and payment pages, health checks. */
export const HP_SUGGESTED_EXCLUDES = ["/checkout", "/display", "/kiosk", "/health", "/healthz", "/ready"] as const;

export function defaultHoneypotControls(): HoneypotControls {
	return {
		placements: { robots: true, html: true, headers: true, files: true, apiDocs: true, tripwire: true, ports: false, mcp: true },
		epochHours: 24,
		grace: 1,
		excludePaths: [],
		words: [],
		learnWords: true,
		disabledDecoys: [],
		blockTtlMinutes: 60,
		levelTtlMinutes: { "1": null, "2": null, "3": 240, "4": 1440 },
		ports: [],
		routes: {},
	};
}

export type ControlsProblem = "shape" | "placement" | "rotation" | "path" | "word" | "decoy" | "ttl" | "port" | "route";
export type ControlsParse = { ok: true; controls: HoneypotControls } | { ok: false; problem: ControlsProblem; field?: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const PATH = /^\/[A-Za-z0-9._~!$&()*+,;=:@%/-]{0,255}$/;
const WORD = /^[a-z][a-z-]{1,23}$/;
const ROUTE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LISTEN = /^(\[[0-9a-fA-F:.]+\]|[0-9.]*):(\d{1,5})$/;
const int = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const KEYS = ["placements", "epochHours", "grace", "excludePaths", "words", "learnWords", "disabledDecoys", "blockTtlMinutes", "levelTtlMinutes", "ports", "routes"];

function pathList(v: unknown): string[] | null {
	if (!Array.isArray(v) || v.length > HP_LIMITS.paths) return null;
	const out = new Set<string>();
	for (const p of v) {
		if (typeof p !== "string" || !PATH.test(p.trim())) return null;
		out.add(p.trim());
	}
	return [...out];
}

/** Strictly parses the panel's settings (every field known and checked, as Edge checks schema 2). */
export function parseHoneypotControls(raw: unknown): ControlsParse {
	if (!isObject(raw) || Object.keys(raw).some((k) => !KEYS.includes(k))) return { ok: false, problem: "shape" };
	const c = defaultHoneypotControls();
	if (raw.placements !== undefined) {
		if (!isObject(raw.placements)) return { ok: false, problem: "placement" };
		for (const [k, v] of Object.entries(raw.placements)) {
			if (!(HP_PLACEMENTS as readonly string[]).includes(k) || typeof v !== "boolean") return { ok: false, problem: "placement", field: k.slice(0, 40) };
			c.placements[k as HpPlacement] = v;
		}
	}
	if (raw.epochHours !== undefined) {
		const v = int(raw.epochHours, HP_LIMITS.minEpochHours, HP_LIMITS.maxEpochHours);
		if (v === null) return { ok: false, problem: "rotation", field: "epochHours" };
		c.epochHours = v;
	}
	if (raw.grace !== undefined) {
		const v = int(raw.grace, 0, HP_LIMITS.maxGrace);
		if (v === null) return { ok: false, problem: "rotation", field: "grace" };
		c.grace = v;
	}
	if (raw.excludePaths !== undefined) {
		const v = pathList(raw.excludePaths);
		if (!v) return { ok: false, problem: "path", field: "excludePaths" };
		c.excludePaths = v;
	}
	if (raw.words !== undefined) {
		if (!Array.isArray(raw.words) || raw.words.length > HP_LIMITS.words) return { ok: false, problem: "word" };
		const out = new Set<string>();
		for (const w of raw.words) {
			if (typeof w !== "string" || !WORD.test(w) || w === "api") return { ok: false, problem: "word", field: typeof w === "string" ? w.slice(0, 40) : undefined };
			out.add(w);
		}
		c.words = [...out];
	}
	if (raw.learnWords !== undefined) {
		if (typeof raw.learnWords !== "boolean") return { ok: false, problem: "word", field: "learnWords" };
		c.learnWords = raw.learnWords;
	}
	if (raw.disabledDecoys !== undefined) {
		if (!Array.isArray(raw.disabledDecoys) || !raw.disabledDecoys.every((d) => (HP_STATIC_DECOYS as readonly unknown[]).includes(d))) return { ok: false, problem: "decoy" };
		c.disabledDecoys = [...new Set(raw.disabledDecoys as string[])];
	}
	if (raw.blockTtlMinutes !== undefined) {
		const v = int(raw.blockTtlMinutes, HP_LIMITS.minTtl, HP_LIMITS.maxTtl);
		if (v === null) return { ok: false, problem: "ttl", field: "blockTtlMinutes" };
		c.blockTtlMinutes = v;
	}
	if (raw.levelTtlMinutes !== undefined) {
		if (!isObject(raw.levelTtlMinutes)) return { ok: false, problem: "ttl" };
		for (const [k, v] of Object.entries(raw.levelTtlMinutes)) {
			if (!["1", "2", "3", "4"].includes(k)) return { ok: false, problem: "ttl", field: k.slice(0, 8) };
			if (v === null) c.levelTtlMinutes[k as "1"] = null;
			else {
				const n = int(v, HP_LIMITS.minTtl, HP_LIMITS.maxTtl);
				if (n === null) return { ok: false, problem: "ttl", field: k };
				c.levelTtlMinutes[k as "1"] = n;
			}
		}
	}
	if (raw.ports !== undefined) {
		if (!Array.isArray(raw.ports) || raw.ports.length > HP_LIMITS.ports) return { ok: false, problem: "port" };
		const seen = new Set<string>();
		const out: HoneypotControls["ports"] = [];
		for (const p of raw.ports) {
			if (!isObject(p) || Object.keys(p).some((k) => k !== "listen" && k !== "service")) return { ok: false, problem: "port" };
			const m = typeof p.listen === "string" ? LISTEN.exec(p.listen.trim()) : null;
			const port = m ? Number(m[2]) : 0;
			if (!m || port < 1 || port > 65535 || !(HP_PORT_SERVICES as readonly unknown[]).includes(p.service)) return { ok: false, problem: "port", field: typeof p.listen === "string" ? p.listen.slice(0, 40) : undefined };
			const listen = p.listen as string;
			if (seen.has(listen.trim())) continue;
			seen.add(listen.trim());
			out.push({ listen: listen.trim(), service: p.service as HpPortService });
		}
		c.ports = out;
	}
	if (raw.routes !== undefined) {
		if (!isObject(raw.routes) || Object.keys(raw.routes).length > HP_LIMITS.routes) return { ok: false, problem: "route" };
		for (const [name, v] of Object.entries(raw.routes)) {
			if (!ROUTE.test(name) || !isObject(v) || Object.keys(v).some((k) => k !== "off" && k !== "excludePaths")) return { ok: false, problem: "route", field: name.slice(0, 40) };
			if (v.off !== undefined && typeof v.off !== "boolean") return { ok: false, problem: "route", field: name };
			const paths = v.excludePaths === undefined ? [] : pathList(v.excludePaths);
			if (!paths) return { ok: false, problem: "route", field: name };
			c.routes[name] = { off: v.off === true, excludePaths: paths };
		}
	}
	return { ok: true, controls: c };
}

/** Reads stored controls (an old or bad row reads as the defaults). */
export function storedControls(raw: unknown): HoneypotControls {
	const p = parseHoneypotControls(raw ?? {});
	return p.ok ? p.controls : defaultHoneypotControls();
}

export type HpSimulate = { id: string; maxLevel: number };

/**
 * The schema 2 fields of edgeHoneypots for an Edge that reads them
 * (cli/internal/edge/honeypots.go v2Settings). The base block duration and
 * the rotation ride on the schema 1 fields every Edge reads.
 */
export function honeypotV2Fields(c: HoneypotControls, simulate: HpSimulate | null): Record<string, unknown> {
	const levels: Record<string, number> = {};
	for (const [k, v] of Object.entries(c.levelTtlMinutes)) if (v) levels[k] = v * 60;
	const routes: Record<string, { off?: boolean; excludePaths?: string[] }> = {};
	for (const [name, r] of Object.entries(c.routes)) routes[name] = { ...(r.off ? { off: true } : {}), ...(r.excludePaths.length ? { excludePaths: r.excludePaths } : {}) };
	return {
		schema: 2,
		...(c.excludePaths.length ? { excludePaths: c.excludePaths } : {}),
		...(c.words.length ? { words: c.words } : {}),
		...(c.learnWords ? {} : { learnWords: false }),
		...(c.disabledDecoys.length ? { disabledDecoys: c.disabledDecoys } : {}),
		...(Object.keys(levels).length ? { levelTtlSeconds: levels } : {}),
		...(Object.keys(routes).length ? { routes } : {}),
		portsManaged: true,
		...(c.placements.ports && c.ports.length ? { ports: c.ports } : {}),
		...(simulate ? { simulate } : {}),
	};
}

/** The schema 1 fields from the controls (every Edge reads them). */
export function honeypotV1Fields(c: HoneypotControls): Record<string, unknown> {
	return {
		epochSeconds: c.epochHours * 3600,
		grace: c.grace,
		blockTtlSeconds: c.blockTtlMinutes * 60,
		web: { robots: c.placements.robots, html: c.placements.html, headers: c.placements.headers, files: c.placements.files, tripwire: c.placements.tripwire },
	};
}

/** schema 2 adds the API docs switch to web. */
export function honeypotV2Web(c: HoneypotControls): Record<string, unknown> {
	return { robots: c.placements.robots, html: c.placements.html, headers: c.placements.headers, files: c.placements.files, tripwire: c.placements.tripwire, apiDocs: c.placements.apiDocs };
}

// ── Preview and collisions ───────────────────────────────────────────

export type HpCollision = { kind: "decoy_path" | "word_route" | "port"; subject: string; detail: string };

/**
 * Collisions between today's decoys and the real routes: a static decoy path
 * the app itself answers (it would shadow the real page), and a decoy word
 * that is also a real first path segment under /_internal (never wanted).
 * realPaths are the first path segments the app answered (Edge records only
 * the first segment).
 */
export function decoyCollisions(c: HoneypotControls, realPaths: string[]): HpCollision[] {
	const real = new Set(realPaths.map((p) => p.toLowerCase()));
	const out: HpCollision[] = [];
	for (const d of HP_STATIC_DECOYS) {
		if (c.disabledDecoys.includes(d)) continue;
		if (d === "/openapi-internal.json" && !c.placements.apiDocs) continue;
		if (!c.placements.files) continue;
		const first = `/${d.split("/")[1]}`;
		if (real.has(d.toLowerCase()) || (first !== d && real.has(first.toLowerCase()) && first !== "/")) out.push({ kind: "decoy_path", subject: d, detail: first });
	}
	if (real.has("/_internal")) out.push({ kind: "word_route", subject: "/_internal", detail: "" });
	return out;
}

/** Ports the console asks for that an instance reported it could not open. */
export function portCollisions(c: HoneypotControls, instances: { name: string; issues: string[] }[]): HpCollision[] {
	const out: HpCollision[] = [];
	for (const p of c.ports) {
		for (const i of instances) {
			if (i.issues.some((x) => x.includes(p.listen) && x.includes("collides"))) out.push({ kind: "port", subject: p.listen, detail: i.name });
		}
	}
	return out;
}
