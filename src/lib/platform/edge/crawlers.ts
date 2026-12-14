import { isIP } from "net";
import { createHash } from "crypto";
import type { CrawlerSettings } from "./crawlers-shared";
import type { EdgeCrawlerRule } from "@/lib/security/rules/compile";

export * from "./crawlers-shared";

// SHIELD: crawler handling — the console side of Shield360 Edge's crawler
// controls (cli/internal/edge/crawlers.go): the environment's settings, how
// they are validated (as strictly as Edge does), and the edgeCrawlers policy
// section (schema 1) that carries them with the operators' published IP
// ranges. Pure; server-only because it hashes.

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ── Published ranges ───────────────────────────────────────────────────

export const RANGE_LIMITS = { prefixesPerSet: 5000, bytes: 1 << 20 } as const;

/** A prefix as Edge accepts it: public, /8 or narrower. */
export function publicPrefix(raw: unknown): string | null {
	if (typeof raw !== "string" || raw.length > 64) return null;
	const [addr, bitsRaw, extra] = raw.trim().split("/");
	if (extra !== undefined || bitsRaw === undefined || !/^\d{1,3}$/.test(bitsRaw)) return null;
	const v = isIP(addr);
	const bits = Number(bitsRaw);
	if (!v || bits < 8 || bits > (v === 4 ? 32 : 128)) return null;
	const lower = addr.toLowerCase();
	if (v === 4) {
		const [a, b] = lower.split(".").map(Number);
		if (a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a >= 224) return null;
	} else if (!/^[23]/.test(lower)) return null; // global unicast only (2000::/3)
	return `${lower}/${bits}`;
}

/** The operators' format: {"creationTime": ..., "prefixes": [{"ipv4Prefix"|"ipv6Prefix": ...}]}. Null when it does not parse or holds nothing usable. */
export function parsePublishedRanges(body: unknown): { prefixes: string[]; createdAt: string | null } | null {
	if (!isObject(body) || !Array.isArray(body.prefixes)) return null;
	const out = new Set<string>();
	for (const p of body.prefixes.slice(0, RANGE_LIMITS.prefixesPerSet)) {
		if (!isObject(p)) continue;
		const v = publicPrefix(p.ipv4Prefix ?? p.ipv6Prefix);
		if (v) out.add(v);
	}
	if (out.size === 0) return null;
	const createdAt = typeof body.creationTime === "string" && body.creationTime.length <= 40 ? body.creationTime : null;
	return { prefixes: [...out].sort(), createdAt };
}

export type RangeSetRow = { set: string; prefixes: string[]; fetchedAt: Date | null };

/**
 * The edgeCrawlers section (cli/internal/edge PlatformCrawlers, schema 1).
 * SHIELD: crawler rules — `rules`: the rules engine's crawler rules, only for
 * an Edge that reports crawlers.rules; none leaves the section as it was.
 */
export function edgeCrawlersPolicy(settings: CrawlerSettings, ranges: RangeSetRow[], rules: EdgeCrawlerRule[] = []): Record<string, unknown> {
	const sets = ranges
		.filter((r) => r.prefixes.length > 0)
		.sort((a, b) => a.set.localeCompare(b.set))
		.map((r) => ({ set: r.set, prefixes: r.prefixes, ...(r.fetchedAt ? { fetchedAt: r.fetchedAt.toISOString() } : {}) }));
	const body = {
		enabled: settings.enabled,
		categories: settings.categories,
		...(Object.keys(settings.routes).length ? { routes: settings.routes } : {}),
		appPaths: settings.appPaths,
		...(settings.robots ? { robots: true } : {}),
		...(sets.length ? { ranges: sets } : {}),
		...(rules.length ? { rules } : {}),
	};
	const version = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
	return { schema: 1, version, ...body };
}
