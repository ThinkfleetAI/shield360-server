import { CRAWLER_CATEGORIES, type CrawlerCategory } from "@/lib/security/crawlers/catalog";

// SHIELD: crawler handling — the environment's crawler settings for Shield360
// Edge (cli/internal/edge/crawlers.go): their shape, defaults and strict
// parsing (as strict as Edge's). Pure and client-safe; crawlers.ts builds the
// policy section.

export const CRAWLER_ACTIONS = ["allow", "monitor", "challenge", "block"] as const;
export type CrawlerAction = (typeof CRAWLER_ACTIONS)[number];
export type CrawlerCategorySetting = { public: CrawlerAction; app: CrawlerAction; perMinute: number };
export type RouteContent = "public" | "app";

export type CrawlerSettings = {
	enabled: boolean;
	categories: Record<CrawlerCategory, CrawlerCategorySetting>;
	/** Route name ("*": the rest) to public content or app/API. */
	routes: Record<string, RouteContent>;
	/** App/API, sign-in and webhook paths kept from every crawler on every route. */
	appPaths: string[];
	/** Edge adds the crawler rules to robots.txt (or serves them). */
	robots: boolean;
};

export const CRAWLER_LIMITS = { perMinute: 600000, routes: 65, appPaths: 100, pathLength: 256, body: 16384 } as const;

/** Edge's defaults (crawlers.go defaultAppPaths). */
export const DEFAULT_APP_PATHS: readonly string[] = Object.freeze([
	"/api", "/graphql", "/rpc", "/trpc", "/auth", "/login", "/logout", "/signin", "/signout", "/signup", "/register",
	"/oauth", "/oauth2", "/sso", "/saml", "/session", "/sessions", "/token", "/callback", "/webhook", "/webhooks", "/hooks",
	"/admin", "/account", "/accounts", "/dashboard", "/settings", "/checkout", "/cart", "/wp-admin", "/wp-login.php",
]);

/** Search and AI assistants allowed on public routes; AI training allowed but limited; unverified challenged on app routes; fakes blocked; every crawler off app/API routes. */
export function defaultCrawlerCategories(): Record<CrawlerCategory, CrawlerCategorySetting> {
	return {
		search_crawler: { public: "allow", app: "block", perMinute: 6000 },
		ai_search_assistant: { public: "allow", app: "block", perMinute: 3000 },
		ai_training_crawler: { public: "allow", app: "block", perMinute: 600 },
		verified_bot: { public: "allow", app: "block", perMinute: 1200 },
		unverified_bot: { public: "monitor", app: "challenge", perMinute: 0 },
		fake_crawler: { public: "block", app: "block", perMinute: 0 },
	};
}

export const defaultCrawlerSettings = (): CrawlerSettings => ({ enabled: true, categories: defaultCrawlerCategories(), routes: {}, appPaths: [...DEFAULT_APP_PATHS], robots: false });

export type CrawlerProblem = "shape" | "category" | "action" | "fake_allowed" | "limit" | "route" | "path";
export type CrawlerParse = { ok: true; settings: CrawlerSettings } | { ok: false; problem: CrawlerProblem; field?: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const APP_PATH = /^\/[A-Za-z0-9._~!$&()*+,;=:@%/-]*$/;
const isAction = (v: unknown): v is CrawlerAction => (CRAWLER_ACTIONS as readonly unknown[]).includes(v);

/** Strictly parses settings from the console (every field known, every value checked as Edge checks it). */
export function parseCrawlerSettings(raw: unknown): CrawlerParse {
	if (!isObject(raw) || Object.keys(raw).some((k) => !["enabled", "categories", "routes", "appPaths", "robots"].includes(k))) return { ok: false, problem: "shape" };
	if (typeof raw.enabled !== "boolean" || (raw.robots !== undefined && typeof raw.robots !== "boolean")) return { ok: false, problem: "shape" };
	const categories = defaultCrawlerCategories();
	if (raw.categories !== undefined) {
		if (!isObject(raw.categories)) return { ok: false, problem: "shape" };
		for (const [cat, v] of Object.entries(raw.categories)) {
			if (!(CRAWLER_CATEGORIES as readonly string[]).includes(cat)) return { ok: false, problem: "category", field: cat };
			if (!isObject(v) || Object.keys(v).some((k) => !["public", "app", "perMinute"].includes(k))) return { ok: false, problem: "shape", field: cat };
			const k = cat as CrawlerCategory;
			const next = { ...categories[k] };
			if (v.public !== undefined) {
				if (!isAction(v.public)) return { ok: false, problem: "action", field: cat };
				next.public = v.public;
			}
			if (v.app !== undefined) {
				if (!isAction(v.app)) return { ok: false, problem: "action", field: cat };
				next.app = v.app;
			}
			if (v.perMinute !== undefined) {
				if (typeof v.perMinute !== "number" || !Number.isSafeInteger(v.perMinute) || v.perMinute < 0 || v.perMinute > CRAWLER_LIMITS.perMinute) return { ok: false, problem: "limit", field: cat };
				next.perMinute = v.perMinute;
			}
			if (k === "fake_crawler" && (next.public === "allow" || next.app === "allow")) return { ok: false, problem: "fake_allowed", field: cat };
			if ((k === "fake_crawler" || k === "unverified_bot") && next.perMinute !== 0) return { ok: false, problem: "limit", field: cat };
			categories[k] = next;
		}
	}
	const routes: Record<string, RouteContent> = {};
	if (raw.routes !== undefined) {
		if (!isObject(raw.routes) || Object.keys(raw.routes).length > CRAWLER_LIMITS.routes) return { ok: false, problem: "route" };
		for (const [name, content] of Object.entries(raw.routes)) {
			if ((name !== "*" && !ROUTE_NAME.test(name)) || (content !== "public" && content !== "app")) return { ok: false, problem: "route", field: name.slice(0, 40) };
			routes[name] = content;
		}
	}
	let appPaths = [...DEFAULT_APP_PATHS];
	if (raw.appPaths !== undefined) {
		if (!Array.isArray(raw.appPaths) || raw.appPaths.length > CRAWLER_LIMITS.appPaths) return { ok: false, problem: "path" };
		const seen = new Set<string>();
		for (const p of raw.appPaths) {
			if (typeof p !== "string" || p.length > CRAWLER_LIMITS.pathLength || !APP_PATH.test(p) || p === "/") return { ok: false, problem: "path", field: typeof p === "string" ? p.slice(0, 40) : undefined };
			seen.add(p);
		}
		appPaths = [...seen];
	}
	return { ok: true, settings: { enabled: raw.enabled, categories, routes, appPaths, robots: raw.robots === true } };
}

