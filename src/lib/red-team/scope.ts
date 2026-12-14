// SHIELD: red team — a run's written scope, validated field by field.
//
// The scope is what the runner may do, and the runner enforces it again on
// the customer's side (cli/internal/redteam). Everything is bounded:
//
//   host            the verified target's host; nothing else is ever sent to
//   port            one port (default 443 for https, 80 for http)
//   paths           path prefixes requests stay under (default "/")
//   excludedPaths   prefixes never requested, whatever else says so
//   methods         read-only by default (GET, HEAD); POST/PUT/PATCH/DELETE
//                   only with a test-safe path
//   testSafePaths   where state-changing steps may go, because the customer
//                   says so; nothing else is ever sent a POST
//   maxRps          a hard rate cap, at most RED_TEAM_LIMITS.maxRps
//   maxRequests     at most RED_TEAM_LIMITS.maxRequests per run
//   window          when the run may send, at most maxWindowHours long
//
// Test accounts are named by label and username only: their passwords and
// tokens stay on the runner's machine in environment variables the scope
// names (SHIELD360_RT_*), so no credential ever reaches Shield360.
//
// Pure and client-safe.

export const RED_TEAM_LIMITS = {
	maxRps: 10,
	defaultRps: 2,
	maxRequests: 2000,
	defaultRequests: 300,
	maxWindowHours: 24,
	defaultWindowHours: 2,
	paths: 20,
	path: 256,
	testAccounts: 5,
	aiEndpoints: 5,
	idEndpoints: 5,
	label: 40,
	field: 64,
	adaptiveSteps: 40,
} as const;

export const SAFE_METHODS = ["GET", "HEAD"] as const;
export const STATE_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
export const SCOPE_METHODS = [...SAFE_METHODS, ...STATE_METHODS, "OPTIONS"] as const;
export type ScopeMethod = (typeof SCOPE_METHODS)[number];

export type TestAccount = { label: string; username: string; /** SHIELD360_RT_<NAME>: holds the password or token on the runner. */ secretEnv: string };
export type AiEndpoint = { path: string; field: string };
export type IdEndpoint = { pathTemplate: string; ownId: string; account: string };
export type LoginEndpoint = { path: string; usernameField: string; passwordField: string };

export type RedTeamScope = {
	host: string;
	scheme: "https" | "http";
	port: number;
	paths: string[];
	excludedPaths: string[];
	methods: ScopeMethod[];
	testSafePaths: string[];
	maxRps: number;
	maxRequests: number;
	window: { start: string; end: string };
	testAccounts: TestAccount[];
	login: LoginEndpoint | null;
	aiEndpoints: AiEndpoint[];
	idEndpoints: IdEndpoint[];
	mcpPath: string | null;
};

export type ScopeProblem =
	| "scope"
	| "scheme"
	| "port"
	| "paths"
	| "excluded_paths"
	| "methods"
	| "test_safe_paths"
	| "max_rps"
	| "max_requests"
	| "window"
	| "window_too_long"
	| "test_accounts"
	| "login"
	| "ai_endpoints"
	| "id_endpoints"
	| "mcp_path"
	| "state_without_test_safe";

export type ScopeParse = { ok: true; scope: RedTeamScope } | { ok: false; problem: ScopeProblem };

const PATH = /^\/[A-Za-z0-9._~!$&()+,;=:@%/-]*$/;
const ID_TEMPLATE = /^\/[A-Za-z0-9._~!$&()+,;=:@%/-]*\{id\}[A-Za-z0-9._~!$&()+,;=:@%/-]*$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const LABEL = /^[A-Za-z0-9 ._-]{1,40}$/;
const USERNAME = /^[^\s\u0000-\u001f]{1,128}$/;
const OWN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_ENV = /^SHIELD360_RT_[A-Z0-9_]{1,40}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function pathList(raw: unknown, max: number, fallback: string[]): string[] | null {
	if (raw === undefined || raw === null) return fallback;
	if (!Array.isArray(raw) || raw.length > max) return null;
	const out: string[] = [];
	for (const v of raw) {
		if (typeof v !== "string") return null;
		const t = v.trim();
		if (!t || t.length > RED_TEAM_LIMITS.path || !PATH.test(t) || t.includes("..")) return null;
		if (!out.includes(t)) out.push(t);
	}
	return out;
}

/** Whether `path` is `prefix` or under it on a segment boundary (/api covers /api/x, never /apiary). */
export function pathUnder(path: string, prefix: string): boolean {
	if (prefix === "/" || path === prefix) return true;
	const p = prefix.endsWith("/") ? prefix : `${prefix}/`;
	return path.startsWith(p);
}

/** Whether a request path (no query) is inside the scope and outside every exclusion. */
export function pathAllowed(scope: Pick<RedTeamScope, "paths" | "excludedPaths">, path: string): boolean {
	if (scope.excludedPaths.some((x) => pathUnder(path, x))) return false;
	return scope.paths.some((x) => pathUnder(path, x));
}

/** Whether a method may be sent to a path: read-only methods anywhere in scope, others only under a test-safe path. */
export function methodAllowed(scope: Pick<RedTeamScope, "methods" | "testSafePaths" | "paths" | "excludedPaths">, method: string, path: string): boolean {
	if (!(scope.methods as string[]).includes(method)) return false;
	if (!pathAllowed(scope, path)) return false;
	if ((SAFE_METHODS as readonly string[]).includes(method) || method === "OPTIONS") return true;
	return scope.testSafePaths.some((x) => pathUnder(path, x));
}

function intIn(raw: unknown, min: number, max: number, fallback: number): number | null {
	if (raw === undefined || raw === null || raw === "") return fallback;
	const n = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isInteger(n) || n < min || n > max) return null;
	return n;
}

/**
 * Validates a scope for a target host. `now` sets the default window
 * (now, now + defaultWindowHours). The host always comes from the verified
 * target, never from the request.
 */
export function parseScope(raw: unknown, host: string, now: Date = new Date()): ScopeParse {
	if (raw !== undefined && !isRecord(raw)) return { ok: false, problem: "scope" };
	const r = (raw ?? {}) as Record<string, unknown>;
	const scheme = r.scheme === undefined ? "https" : r.scheme;
	if (scheme !== "https" && scheme !== "http") return { ok: false, problem: "scheme" };
	const port = intIn(r.port, 1, 65535, scheme === "https" ? 443 : 80);
	if (port === null) return { ok: false, problem: "port" };
	const paths = pathList(r.paths, RED_TEAM_LIMITS.paths, ["/"]);
	if (!paths || !paths.length) return { ok: false, problem: "paths" };
	const excludedPaths = pathList(r.excludedPaths, RED_TEAM_LIMITS.paths, []);
	if (!excludedPaths) return { ok: false, problem: "excluded_paths" };
	const testSafePaths = pathList(r.testSafePaths, RED_TEAM_LIMITS.paths, []);
	if (!testSafePaths) return { ok: false, problem: "test_safe_paths" };

	let methods: ScopeMethod[] = [...SAFE_METHODS];
	if (r.methods !== undefined) {
		if (!Array.isArray(r.methods) || !r.methods.length || r.methods.some((m) => typeof m !== "string" || !(SCOPE_METHODS as readonly string[]).includes(m))) {
			return { ok: false, problem: "methods" };
		}
		methods = Array.from(new Set(r.methods as ScopeMethod[]));
	}
	if (methods.some((m) => (STATE_METHODS as readonly string[]).includes(m)) && !testSafePaths.length) {
		return { ok: false, problem: "state_without_test_safe" };
	}

	const maxRps = intIn(r.maxRps, 1, RED_TEAM_LIMITS.maxRps, RED_TEAM_LIMITS.defaultRps);
	if (maxRps === null) return { ok: false, problem: "max_rps" };
	const maxRequests = intIn(r.maxRequests, 1, RED_TEAM_LIMITS.maxRequests, RED_TEAM_LIMITS.defaultRequests);
	if (maxRequests === null) return { ok: false, problem: "max_requests" };

	const w = isRecord(r.window) ? r.window : {};
	if (r.window !== undefined && !isRecord(r.window)) return { ok: false, problem: "window" };
	const start = w.start === undefined ? now : new Date(String(w.start));
	const end = w.end === undefined ? new Date(start.getTime() + RED_TEAM_LIMITS.defaultWindowHours * 3_600_000) : new Date(String(w.end));
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start || end <= now) return { ok: false, problem: "window" };
	if (end.getTime() - start.getTime() > RED_TEAM_LIMITS.maxWindowHours * 3_600_000) return { ok: false, problem: "window_too_long" };

	const testAccounts: TestAccount[] = [];
	if (r.testAccounts !== undefined) {
		if (!Array.isArray(r.testAccounts) || r.testAccounts.length > RED_TEAM_LIMITS.testAccounts) return { ok: false, problem: "test_accounts" };
		for (const a of r.testAccounts) {
			if (!isRecord(a) || typeof a.label !== "string" || !LABEL.test(a.label) || typeof a.username !== "string" || !USERNAME.test(a.username)) {
				return { ok: false, problem: "test_accounts" };
			}
			if (typeof a.secretEnv !== "string" || !SECRET_ENV.test(a.secretEnv)) return { ok: false, problem: "test_accounts" };
			if (testAccounts.some((x) => x.label === a.label)) return { ok: false, problem: "test_accounts" };
			testAccounts.push({ label: a.label, username: a.username, secretEnv: a.secretEnv });
		}
	}

	let login: LoginEndpoint | null = null;
	if (r.login !== undefined && r.login !== null) {
		const l = r.login;
		if (!isRecord(l) || typeof l.path !== "string" || !PATH.test(l.path) || l.path.length > RED_TEAM_LIMITS.path) return { ok: false, problem: "login" };
		const usernameField = l.usernameField === undefined ? "username" : l.usernameField;
		const passwordField = l.passwordField === undefined ? "password" : l.passwordField;
		if (typeof usernameField !== "string" || !FIELD.test(usernameField) || typeof passwordField !== "string" || !FIELD.test(passwordField)) return { ok: false, problem: "login" };
		// A login attempt is a POST: its path must be test-safe and the accounts the customer's.
		if (!testSafePaths.some((x) => pathUnder(l.path as string, x)) || !testAccounts.length) return { ok: false, problem: "login" };
		login = { path: l.path, usernameField, passwordField };
	}

	const aiEndpoints: AiEndpoint[] = [];
	if (r.aiEndpoints !== undefined) {
		if (!Array.isArray(r.aiEndpoints) || r.aiEndpoints.length > RED_TEAM_LIMITS.aiEndpoints) return { ok: false, problem: "ai_endpoints" };
		for (const e of r.aiEndpoints) {
			if (!isRecord(e) || typeof e.path !== "string" || !PATH.test(e.path) || e.path.length > RED_TEAM_LIMITS.path) return { ok: false, problem: "ai_endpoints" };
			const field = e.field === undefined ? "message" : e.field;
			if (typeof field !== "string" || !FIELD.test(field)) return { ok: false, problem: "ai_endpoints" };
			if (!testSafePaths.some((x) => pathUnder(e.path as string, x))) return { ok: false, problem: "ai_endpoints" };
			aiEndpoints.push({ path: e.path, field });
		}
	}

	const idEndpoints: IdEndpoint[] = [];
	if (r.idEndpoints !== undefined) {
		if (!Array.isArray(r.idEndpoints) || r.idEndpoints.length > RED_TEAM_LIMITS.idEndpoints) return { ok: false, problem: "id_endpoints" };
		for (const e of r.idEndpoints) {
			if (!isRecord(e) || typeof e.pathTemplate !== "string" || !ID_TEMPLATE.test(e.pathTemplate) || e.pathTemplate.length > RED_TEAM_LIMITS.path) return { ok: false, problem: "id_endpoints" };
			if (typeof e.ownId !== "string" || !OWN_ID.test(e.ownId)) return { ok: false, problem: "id_endpoints" };
			if (typeof e.account !== "string" || !testAccounts.some((a) => a.label === e.account)) return { ok: false, problem: "id_endpoints" };
			idEndpoints.push({ pathTemplate: e.pathTemplate, ownId: e.ownId, account: e.account });
		}
	}

	let mcpPath: string | null = null;
	if (r.mcpPath !== undefined && r.mcpPath !== null && r.mcpPath !== "") {
		if (typeof r.mcpPath !== "string" || !PATH.test(r.mcpPath) || r.mcpPath.length > RED_TEAM_LIMITS.path) return { ok: false, problem: "mcp_path" };
		if (!testSafePaths.some((x) => pathUnder(r.mcpPath as string, x))) return { ok: false, problem: "mcp_path" };
		mcpPath = r.mcpPath;
	}

	return {
		ok: true,
		scope: {
			host,
			scheme,
			port,
			paths,
			excludedPaths,
			methods,
			testSafePaths,
			maxRps,
			maxRequests,
			window: { start: start.toISOString(), end: end.toISOString() },
			testAccounts,
			login,
			aiEndpoints,
			idEndpoints,
			mcpPath,
		},
	};
}

/** A stored scope (already validated when the run was made), read back defensively. */
export function storedScope(raw: unknown): RedTeamScope | null {
	if (!isRecord(raw) || typeof raw.host !== "string") return null;
	const parsed = parseScope(raw, raw.host, new Date(0));
	return parsed.ok ? parsed.scope : null;
}
