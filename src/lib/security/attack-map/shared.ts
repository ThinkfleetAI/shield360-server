// SHIELD: attack map — Security → Live → Attack map: where the attacks on
// this environment's apps come from, over the last hour, drawn on a world
// map. Pure and client-safe: types, bounds and the step that applies what the
// viewer may see. Reads live in read.ts.

/** The window every breakdown covers, and the longer one of the 24-hour tile. */
export const AM_WINDOW_MS = 60 * 60_000;
export const AM_DAY_MS = 24 * 60 * 60_000;
/** One shared read per environment, kept this long (stale for `stale` more while one refresh runs). */
export const AM_CACHE_MS = { read: 30_000, stale: 60_000 } as const;
/** How often the page asks. Never faster than the cache can answer. */
export const AM_POLL_MS = 30_000;
/** Rows each read may return. */
export const AM_LIMITS = { countries: 250, attackers: 50, targets: 200, feed: 40, topTargets: 10, topAttackers: 15 } as const;

export type CountryRow = { country: string; requests: number; flagged: number; blocked: number; attackers: number };
export type AttackerRaw = { ip: string; network: string; country: string; asn: number; org: string; flagged: number; blocked: number; last: string | null };
export type TargetRaw = { rule: string; path: string; flagged: number; blocked: number };
export type FeedRaw = { at: string | null; ip: string; network: string; country: string; org: string; method: string; path: string; rule: string; blocked: boolean };

/** What read.ts returns: one environment's last hour, before the viewer's access is applied. */
export type AttackMapRaw = {
	at: string;
	countries: CountryRow[] | null;
	attackers: AttackerRaw[] | null;
	targets: TargetRaw[] | null;
	day: { flagged: number; blocked: number } | null;
	feed: FeedRaw[] | null;
};

/** One client on the map: an address when the viewer may see addresses, else its network. */
export type Attacker = { client: string; isNetwork: boolean; country: string; asn: number; org: string; flagged: number; blocked: number; last: string | null };
export type Ranked = { name: string; flagged: number; blocked: number };
export type FeedItem = Omit<FeedRaw, "ip" | "network"> & { client: string; isNetwork: boolean };

export type AttackMap = {
	at: string;
	windowMinutes: number;
	cachedSeconds: number;
	/** Parts that could not be read, so the page says so instead of showing zero. */
	failed: ("countries" | "attackers" | "targets" | "day" | "feed")[];
	totals: { requests: number; flagged: number; blocked: number; attackers: number; notBlocked: number; dayBlocked: number | null; dayFlagged: number | null };
	countries: CountryRow[];
	attackers: Attacker[];
	rules: Ranked[];
	paths: Ranked[];
	feed: FeedItem[];
};

const COUNTRY = /^[A-Z]{2}$/;
/** An ISO 3166-1 alpha-2 code, upper-cased, or "" when Edge recorded none (or something else). */
export const countryCode = (v: string): string => {
	const c = v.trim().toUpperCase();
	return COUNTRY.test(c) ? c : "";
};

function rank(rows: TargetRaw[], key: "rule" | "path", limit: number): Ranked[] {
	const by = new Map<string, Ranked>();
	for (const r of rows) {
		const name = r[key];
		if (!name) continue;
		const cur = by.get(name) ?? { name, flagged: 0, blocked: 0 };
		cur.flagged += r.flagged;
		cur.blocked += r.blocked;
		by.set(name, cur);
	}
	return [...by.values()].sort((a, b) => b.flagged - a.flagged || a.name.localeCompare(b.name)).slice(0, limit);
}

/**
 * The page's view of the raw read. A viewer who may not see client addresses
 * gets networks instead (the attackers merged by network), as on the live
 * connection map.
 */
export function composeAttackMap(raw: AttackMapRaw, opts: { clientIps: boolean; cachedSeconds: number }): AttackMap {
	const failed: AttackMap["failed"] = [];
	for (const k of ["countries", "attackers", "targets", "day", "feed"] as const) if (raw[k] === null) failed.push(k);

	const byCountry = new Map<string, CountryRow>();
	for (const r of raw.countries ?? []) {
		const country = countryCode(r.country);
		const cur = byCountry.get(country) ?? { country, requests: 0, flagged: 0, blocked: 0, attackers: 0 };
		cur.requests += r.requests;
		cur.flagged += r.flagged;
		cur.blocked += r.blocked;
		cur.attackers += r.attackers;
		byCountry.set(country, cur);
	}
	const countries = [...byCountry.values()].sort((a, b) => b.flagged - a.flagged || b.requests - a.requests || a.country.localeCompare(b.country));
	const sum = (k: keyof Omit<CountryRow, "country">) => countries.reduce((s, r) => s + r[k], 0);

	const attackersBy = new Map<string, Attacker>();
	for (const r of raw.attackers ?? []) {
		const isNetwork = !opts.clientIps || !r.ip;
		const client = isNetwork ? r.network : r.ip;
		if (!client) continue;
		const cur = attackersBy.get(client);
		if (cur) {
			cur.flagged += r.flagged;
			cur.blocked += r.blocked;
			if (r.last && (!cur.last || r.last > cur.last)) cur.last = r.last;
		} else {
			attackersBy.set(client, { client, isNetwork, country: countryCode(r.country), asn: r.asn, org: r.org, flagged: r.flagged, blocked: r.blocked, last: r.last });
		}
	}
	const attackers = [...attackersBy.values()].sort((a, b) => b.flagged - a.flagged || a.client.localeCompare(b.client)).slice(0, AM_LIMITS.topAttackers);

	const feed: FeedItem[] = (raw.feed ?? []).map(({ ip, network, ...rest }) => {
		const isNetwork = !opts.clientIps || !ip;
		return { ...rest, country: countryCode(rest.country), client: isNetwork ? network : ip, isNetwork };
	});

	const flagged = sum("flagged");
	const blocked = sum("blocked");
	return {
		at: raw.at,
		windowMinutes: AM_WINDOW_MS / 60_000,
		cachedSeconds: opts.cachedSeconds,
		failed,
		totals: {
			requests: sum("requests"),
			flagged,
			blocked,
			attackers: sum("attackers"),
			notBlocked: Math.max(0, flagged - blocked),
			dayBlocked: raw.day ? raw.day.blocked : null,
			dayFlagged: raw.day ? raw.day.flagged : null,
		},
		countries,
		attackers,
		rules: rank(raw.targets ?? [], "rule", AM_LIMITS.topTargets),
		paths: rank(raw.targets ?? [], "path", AM_LIMITS.topTargets),
		feed,
	};
}

const IPV4_NETWORK = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;
/**
 * An AbuseIPDB page for a public IPv4 address or network (check-block takes
 * /24 and wider), or null. The page only links; nothing is sent until the
 * person opens it.
 */
export function abuseIpdbHref(client: string): string | null {
	const m = IPV4_NETWORK.exec(client);
	if (!m) return null;
	const octets = m.slice(1, 5).map(Number);
	if (octets.some((o) => o > 255)) return null;
	const [a, b] = octets;
	if (a === 10 || a === 127 || a === 0 || a >= 224 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return null;
	const prefix = m[5] === undefined ? 32 : Number(m[5]);
	if (prefix > 32) return null;
	if (prefix === 32) return `https://www.abuseipdb.com/check/${octets.join(".")}`;
	if (prefix < 24) return null;
	return `https://www.abuseipdb.com/check-block/${octets.join(".")}/${prefix}`;
}
