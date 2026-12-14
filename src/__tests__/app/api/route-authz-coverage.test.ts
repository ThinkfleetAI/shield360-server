/**
 * SHIELD: security — every API route handler is authorized.
 *
 * Middleware (middleware/check-auth.ts) only says *somebody* is signed in, or
 * holds an API key, or that a path is public. Which role may do what, and in
 * which organisation, is the route's job. This test reads every
 * app/api/**\/route.ts and fails when an exported handler (GET, POST, …)
 * reaches none of the permission helpers below and is not on the reviewed
 * allowlist (route-authz-allowlist.json), which names for each such route the
 * mechanism that does authorize it and why.
 *
 * The allowlist must stay exact: an entry for a route or method that no longer
 * exists, or that now uses a permission helper, fails too. Before adding an
 * entry, read the handler and say what checks the caller — a cron secret, a
 * signature, an API key bound to its tenant, a collector token, a session plus
 * a project-scoped lookup — never "it is under middleware".
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

const SRC = join(__dirname, "../../..");
const API_ROOT = join(SRC, "app/api");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/**
 * Helpers that resolve the caller and check a role permission (and, through
 * currentPrincipal, the organisation and project): lib/access/route-access.ts,
 * lib/rbac/current.ts and lib/rbac/route.ts.
 */
const CORE_HELPERS = [
	"withRouteAccess",
	"withCurrentOrganisationPermission",
	"withPermission",
	"withEntitledPermission",
	"requireRouteAccess",
	"requireCurrentOrganisationPermission",
	"requireCurrentOrganisationEntitledPermission",
];
const CORE_CHECK = new RegExp(`\\b(${CORE_HELPERS.join("|")}|allows|allowsOrganisationWide)\\(`);

/**
 * SHIELD: neutral wrappers, and the module each is defined in. One counts as
 * authorization only when its own implementation (with the local functions it
 * calls) reaches a core helper or `allows` — a wrapper that only scopes the
 * request, or a no-op fallback, does not. A wrapper whose module no longer
 * checks a role drops out here, and every route that relied on it shows up
 * as uncovered below.
 */
const NEUTRAL_WRAPPERS: Record<string, string> = {
	withConnectorAccess: "lib/access/connector-route.ts",
	withMemoryAccess: "lib/access/memory-route.ts",
	withScannerAccess: "lib/access/scanner-route.ts",
	withGovernanceAccess: "lib/access/governance-route.ts",
	withAddinAccess: "lib/platform/office-addin/access.ts",
	withDbConfigAccess: "lib/rbac/route.ts",
};

/** A function's text with the local functions it calls, and the `@/` imports it names (two modules deep). */
function implementation(file: string, name: string, depth = 0): string {
	if (!existsSync(file) || depth > 2) return "";
	const source = readFileSync(file, "utf8");
	const body = definition(source, name);
	if (!body) return "";
	let text = expand(source, body);
	for (const m of Array.from(source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@\/([^"']+)["']/g))) {
		const target = join(SRC, `${m[2]}.ts`);
		for (const imported of m[1].split(",").map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
			if (new RegExp(`\\b${imported}\\b`).test(text)) text += `\n${implementation(target, imported, depth + 1)}`;
		}
	}
	return text;
}

function wrapperChecksRole(name: string): boolean {
	return CORE_CHECK.test(implementation(join(SRC, NEUTRAL_WRAPPERS[name]), name));
}

const CHECKING_WRAPPERS = Object.keys(NEUTRAL_WRAPPERS).filter(wrapperChecksRole);
const PERMISSION_HELPERS = new RegExp(`\\b(${[...CORE_HELPERS, ...CHECKING_WRAPPERS].join("|")})\\(`);

const MECHANISMS = [
	"public",
	"cron-secret",
	"internal-secret",
	"webhook-signature",
	"signed-token",
	"api-key",
	"collector-token",
	"agent-token",
	"gateway-token",
	"scim-token",
	"portal-session",
	"platform-admin",
	// SHIELD: managed operator console — provider staff with MFA (lib/ops/staff.ts), never a customer role.
	"ops-staff",
	"session-lib-check",
	"session-project-scope",
	"nextauth",
] as const;

type AllowEntry = { path: string; methods: string[]; mechanism: string; reason: string };

function routeFiles(dir: string, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) routeFiles(full, acc);
		else if (name === "route.ts") acc.push(full);
	}
	return acc;
}

/** The body text of a top-level function or const named `name`, or "". */
function definition(source: string, name: string): string {
	const fn = source.match(new RegExp(`(?:^|\\n)(?:export )?(?:async )?function ${name}\\b([\\s\\S]*?)(?=\\n(?:export |async function |function |const |let |type |interface )|$)`));
	if (fn) return fn[1];
	const constant = source.match(new RegExp(`(?:^|\\n)(?:export )?const ${name}\\b([\\s\\S]*?)(?=\\n(?:export |async function |function |const |let |type |interface )|$)`));
	return constant ? constant[1] : "";
}

/** The handler's own text plus the local functions it names, four levels deep (withResolvedParams, an access log and a dispatcher can sit in front of the wrapper). */
function expand(source: string, text: string, depth = 0, seen = new Set<string>()): string {
	if (depth > 4) return text;
	let out = text;
	for (const id of Array.from(new Set(text.match(/\b[A-Za-z_]\w*\b/g) || []))) {
		if (seen.has(id)) continue;
		seen.add(id);
		const body = definition(source, id);
		if (body) out += `\n${expand(source, body, depth + 1, seen)}`;
	}
	return out;
}

/** The text a handler export is built from, or null when the file does not export it. */
function handlerText(source: string, method: string, depth = 0): string | null {
	const constant = source.match(new RegExp(`export const ${method}\\s*=([\\s\\S]*?)(?:;\\s*\\n|\\n\\s*\\n|$)`));
	if (constant) return expand(source, constant[1]);
	const fn = source.match(new RegExp(`export (?:async )?function ${method}\\b([\\s\\S]*?)(?=\\nexport |$)`));
	if (fn) return expand(source, fn[1]);
	const reexport = source.match(new RegExp(`export \\{[^}]*\\b${method}\\b[^}]*\\} from ["']@/([^"']+)["']`));
	if (reexport) {
		if (depth > 3) return "";
		const target = [join(SRC, `${reexport[1]}.ts`), join(SRC, reexport[1], "route.ts")].find((p) => existsSync(p));
		return target ? handlerText(readFileSync(target, "utf8"), method, depth + 1) ?? "" : "";
	}
	if (new RegExp(`export \\{[^}]*\\b${method}\\b[^}]*\\}`).test(source)) return expand(source, method);
	return null;
}

/** route path (relative to app/api) → methods whose handler reaches no permission helper. */
function scan(): Map<string, string[]> {
	const result = new Map<string, string[]>();
	for (const file of routeFiles(API_ROOT)) {
		const source = readFileSync(file, "utf8");
		const rel = relative(API_ROOT, file);
		const uncovered: string[] = [];
		for (const method of METHODS) {
			const text = handlerText(source, method);
			if (text === null) continue;
			if (!PERMISSION_HELPERS.test(text)) uncovered.push(method);
		}
		if (uncovered.length) result.set(rel, uncovered);
	}
	return result;
}

const allowlist: AllowEntry[] = JSON.parse(readFileSync(join(__dirname, "route-authz-allowlist.json"), "utf8"));
const uncovered = scan();

describe("API route authorization coverage", () => {
	it("finds the route files", () => {
		expect(routeFiles(API_ROOT).length).toBeGreaterThan(500);
	});

	it("every handler reaches a permission helper or is on the reviewed allowlist", () => {
		const listed = new Map(allowlist.map((entry) => [entry.path, new Set(entry.methods)]));
		const missing: string[] = [];
		for (const [path, methods] of Array.from(uncovered.entries())) {
			for (const method of methods) {
				if (!listed.get(path)?.has(method)) missing.push(`${method} ${path}`);
			}
		}
		// Each line is a handler with no permission check. Wrap it with
		// withRouteAccess (lib/access/route-access.ts), or, when another
		// mechanism authorizes it, add it to route-authz-allowlist.json with
		// that mechanism and the reason.
		expect(missing).toEqual([]);
	});

	it("the allowlist names only handlers that exist and still need it", () => {
		const stale: string[] = [];
		for (const entry of allowlist) {
			const still = uncovered.get(entry.path) || [];
			for (const method of entry.methods) {
				if (!still.includes(method)) stale.push(`${method} ${entry.path}`);
			}
		}
		expect(stale).toEqual([]);
	});

	it("every allowlist entry is well formed and listed once", () => {
		const seen = new Set<string>();
		const bad: string[] = [];
		for (const entry of allowlist) {
			if (seen.has(entry.path)) bad.push(`duplicate ${entry.path}`);
			seen.add(entry.path);
			if (!Array.isArray(entry.methods) || !entry.methods.length || entry.methods.some((m) => !(METHODS as readonly string[]).includes(m))) bad.push(`methods ${entry.path}`);
			if (!(MECHANISMS as readonly string[]).includes(entry.mechanism)) bad.push(`mechanism ${entry.path}: ${entry.mechanism}`);
			if (typeof entry.reason !== "string" || entry.reason.trim().length < 20) bad.push(`reason ${entry.path}`);
		}
		expect(bad).toEqual([]);
	});

	it("counts a neutral wrapper only when its implementation checks a role", () => {
		// withDbConfigAccess scopes a request to a data source the caller can
		// see; it checks no role, so it authorizes nothing on its own.
		expect(CHECKING_WRAPPERS).not.toContain("withDbConfigAccess");
		expect(CHECKING_WRAPPERS.sort()).toEqual(
			["withAddinAccess", "withConnectorAccess", "withGovernanceAccess", "withMemoryAccess", "withScannerAccess"].sort()
		);
		const noop = `export function withThingAccess(_action, handler) {\n\treturn handler;\n}\n`;
		const real = `export function withThingAccess(action, handler) {\n\treturn withActionAccess(KEYS[action], handler);\n}\nfunction withActionAccess(key, handler) {\n\treturn async (r) => (await requireRouteAccess(key, r)) || handler(r);\n}\n`;
		expect(CORE_CHECK.test(expand(noop, definition(noop, "withThingAccess")))).toBe(false);
		expect(CORE_CHECK.test(expand(real, definition(real, "withThingAccess")))).toBe(true);
	});

	it("recognizes the permission wrappers and the bare handlers", () => {
		const wrapped = `async function GETHandler() { return 1; }\nexport const GET = withRouteAccess("x.read", GETHandler);\n`;
		const bare = `export async function POST(request: Request) {\n\treturn Response.json({});\n}\n`;
		const indirect = `async function handle() {\n\tconst denied = await requireRouteAccess("x.read");\n}\nexport const PUT = withAudit(handle);\n`;
		expect(PERMISSION_HELPERS.test(handlerText(wrapped, "GET") || "")).toBe(true);
		expect(PERMISSION_HELPERS.test(handlerText(bare, "POST") || "")).toBe(false);
		expect(PERMISSION_HELPERS.test(handlerText(indirect, "PUT") || "")).toBe(true);
		expect(handlerText(bare, "GET")).toBeNull();
	});
});
