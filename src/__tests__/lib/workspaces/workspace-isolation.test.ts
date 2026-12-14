/**
 * @jest-environment node
 *
 * SHIELD: workspace isolation — a page in one workspace never links to,
 * navigates to or embeds a page another workspace owns (owner, 2026-11-17).
 *
 * The scan, over app/(playground) and components/(playground):
 *   1. Each page file belongs to the workspace that owns its route
 *      (lib/workspaces/routes.ts workspaceOfRoute). Every file a page imports,
 *      directly or through other components (static imports, import() and
 *      next/dynamic), is rendered in that workspace too; a shared component
 *      used by Engineering and Security pages is in both.
 *   2. A route reference is a string, or the fixed start of a template
 *      literal, that begins with "/" and names a page: `href="/costs"`,
 *      router.push(`/agents/${key}`), { link: "/visibility" }. A function or
 *      constant imported from a module that is not a component (lib/**,
 *      constants/**, a playground .ts file) whose body holds a route counts
 *      as that route wherever it is used (logSpanHref(), LOGS_PATH).
 *   3. A reference to a page owned by workspace B, in a file rendered in
 *      workspace A, fails. A shared component may still link to a page of
 *      one of its workspaces by passing it through the gate on the same line,
 *      `inWorkspace(href)` (or the stricter `ownPage(href)`), or a builder
 *      handed it, `getDetailHref(row, from, inWorkspace)`
 *      (components/(playground)/workspaces/use-workspace-href.ts),
 *      which shows the link only where it stays inside the workspace. A gated
 *      literal no workspace of the file can ever open is dead UI and fails
 *      (a gated builder is not judged: its pages depend on its input).
 *      A cross-workspace hub (the command view, Install everything) may
 *      instead gate with `heldHref(href)` (lib/workspaces/routes.ts
 *      hrefForHolder), which shows the link only when the person holds the
 *      page's workspace.
 *
 * Allowed everywhere (lib/workspaces/routes.ts SHARED_ROUTES): Settings (and
 * the organisation pages under it in the menu), shared by every workspace.
 * The command center (/command) is Engineering's. API paths are not pages.
 *
 * What it does not see: a route assembled from pieces with no fixed "/"
 * start (`${base}/x`), a route held in a variable from another component's
 * props, a route returned by a function defined in a component file and
 * called from another, an export naming more than MAX_LINK_ROUTES pages
 * (taken as a table, such as lib/modules/routes.ts), a name re-exported through a second module
 * (`export { x } from`), and anything reached by window.location or
 * server-side redirect().
 */
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { dirname, join, normalize, relative } from "path";
import { WORKSPACE_IDS, type WorkspaceId } from "@/lib/workspaces/catalog";
import { hrefInWorkspace, WORKSPACE_QUERY_MIRRORS, workspaceOfRoute } from "@/lib/workspaces/routes";

const SRC = join(__dirname, "../../..");
const APP = join(SRC, "app/(playground)");
const COMPONENTS = join(SRC, "components/(playground)");
const NONE = "none" as const;
type Reach = WorkspaceId | typeof NONE;

const walk = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return walk(path);
		return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
	});

const FILES = [...walk(APP), ...walk(COMPONENTS)];
const PLAYGROUND = (path: string) => path.startsWith(APP) || path.startsWith(COMPONENTS);

const sources = new Map<string, string>();
const read = (path: string) => {
	let text = sources.get(path);
	if (text === undefined) {
		text = readFileSync(path, "utf8");
		sources.set(path, text);
	}
	return text;
};

/** The route an app file serves: its folder, without route groups. */
const routeOfAppFile = (path: string) =>
	"/" +
	relative(APP, dirname(path))
		.split("/")
		.filter((part) => part && part !== "." && !(part.startsWith("(") && part.endsWith(")")))
		.join("/");

function resolve(from: string, spec: string): string | null {
	let base: string;
	if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
	else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
	else return null;
	for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

const IMPORT = /(?:from\s+|import\s*\(\s*|require\(\s*)["']([^"']+)["']/g;
const imports = new Map<string, string[]>();
function importsOf(path: string): string[] {
	let list = imports.get(path);
	if (!list) {
		list = [];
		for (const match of read(path).matchAll(IMPORT)) {
			const target = resolve(path, match[1]);
			if (target && PLAYGROUND(target)) list.push(target);
		}
		imports.set(path, list);
	}
	return list;
}

/** Every playground file, with the workspaces whose pages render it. */
function reachOfFiles(): Map<string, Set<Reach>> {
	const reach = new Map<string, Set<Reach>>();
	for (const file of FILES.filter((path) => path.startsWith(APP))) {
		const owner: Reach = workspaceOfRoute(routeOfAppFile(file)) ?? NONE;
		const stack = [file];
		const seen = new Set<string>();
		while (stack.length) {
			const next = stack.pop()!;
			if (seen.has(next)) continue;
			seen.add(next);
			if (!reach.has(next)) reach.set(next, new Set());
			reach.get(next)!.add(owner);
			stack.push(...importsOf(next));
		}
	}
	return reach;
}

// A string or template literal starting with "/", up to its end or its first `${`.
const LITERAL = /(["'`])(\/[A-Za-z0-9\-_/[\].?=&%]*)/g;

/** The page a literal's fixed start names, or null (API paths, "/", anything no workspace owns). */
const routeIn = (literal: string): string | null => {
	if (!literal || literal === "/" || literal.startsWith("//") || literal.startsWith("/api")) return null;
	return workspaceOfRoute(literal) ? literal : null;
};

const commentOrImport = (line: string) => {
	const trimmed = line.trim();
	return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || /^import\s/.test(trimmed) || /^\}\s*from\s/.test(trimmed);
};

/**
 * Modules that describe pages rather than link to them: the workspace tables
 * and gate, and the module, role and permission tables (which page needs
 * which module, which pages a role sees). Their exports are not links.
 */
const TABLE_DIRS = ["lib/workspaces/", "lib/modules/", "lib/rbac/", "lib/navigation/"].map((dir) => join(SRC, dir));
const isTable = (path: string) => TABLE_DIRS.some((dir) => path.startsWith(dir));

/** More distinct pages than this in one export make it a table, not a link builder. */
const MAX_LINK_ROUTES = 8;

/** The routes each export of a module outside the playground holds, by name. */
const exported = new Map<string, Map<string, string[]>>();
function routesExportedBy(path: string): Map<string, string[]> {
	let byName = exported.get(path);
	if (byName) return byName;
	byName = new Map();
	const parts: [string, string][] = [];
	for (const part of read(path).split(/\n(?=export )/)) {
		const name = /^export (?:async )?(?:const|function|let)\s+(\w+)/.exec(part)?.[1];
		if (name) parts.push([name, part]);
	}
	for (const [name, part] of parts) {
		const routes = part
			.split("\n")
			.filter((line) => !commentOrImport(line))
			.flatMap((line) => [...line.matchAll(LITERAL)].map((match) => routeIn(match[2])))
			.filter((route): route is string => Boolean(route));
		if (routes.length) byName.set(name, [...new Set(routes)]);
	}
	// A name the module imports from another link module (LOGS_TRACES_PATH) counts as its routes.
	exported.set(path, byName);
	const imported = new Map<string, string[]>();
	for (const match of read(path).matchAll(NAMED_IMPORT)) {
		const target = resolve(path, match[2]);
		if (!target || target === path || PLAYGROUND(target) || isTable(target)) continue;
		const theirs = routesExportedBy(target);
		for (const raw of match[1].split(",")) {
			const [original, alias] = raw.replace(/^\s*type\s+/, "").split(/\s+as\s+/).map((part) => part.trim());
			if (original && theirs.has(original)) imported.set(alias || original, theirs.get(original)!);
		}
	}
	for (const [name, part] of parts) {
		for (const [local, routes] of imported) {
			if (new RegExp(`\\b${local}\\b`).test(withoutImports(part))) byName.set(name, [...new Set([...(byName.get(name) || []), ...routes])]);
		}
	}
	// An export built from another (detailsHref() calling personHref()) holds its routes too.
	for (let round = 0; round < 3; round++) {
		for (const [name, part] of parts) {
			for (const [other, routes] of [...byName]) {
				if (other === name || !new RegExp(`\\b${other}\\b`).test(part)) continue;
				byName.set(name, [...new Set([...(byName.get(name) || []), ...routes])]);
			}
		}
	}
	// A table of many pages (lib/modules/routes.ts, a menu) describes pages; it is not a link.
	for (const [name, routes] of [...byName]) if (routes.length > MAX_LINK_ROUTES) byName.delete(name);
	exported.set(path, byName);
	return byName;
}

const NAMED_IMPORT = /import\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;

type Reference = { file: string; line: number; route: string; via?: string; gated: boolean };

/** Every route reference in one file. */
/** The source with its import statements blanked, line numbers kept (a multi-line import's names are not uses). */
const withoutImports = (text: string) => text.replace(/^import\s[^;]*?from\s*["'][^"']+["'];?/gm, (statement) => statement.replace(/[^\n]/g, ""));

function referencesIn(path: string): Reference[] {
	const text = read(path);
	const lines = withoutImports(text).split("\n");
	const file = relative(SRC, path);
	const found: Reference[] = [];
	// Gated: the gate is called on the line, or handed to the builder that makes the link.
	const gatedBefore = (line: string, _index: number) => /\b(inWorkspace|ownPage|heldHref)\b/.test(line);
	lines.forEach((line, i) => {
		if (commentOrImport(line)) return;
		for (const match of line.matchAll(LITERAL)) {
			const route = routeIn(match[2]);
			if (route) found.push({ file, line: i + 1, route, gated: gatedBefore(line, match.index ?? 0) });
		}
	});
	for (const match of text.matchAll(NAMED_IMPORT)) {
		const target = resolve(path, match[2]);
		// A component (.tsx) is scanned where it is; a link module (.ts) also at each use.
		if (!target || (PLAYGROUND(target) && !target.endsWith(".ts"))) continue;
		if (isTable(target)) continue;
		const routes = routesExportedBy(target);
		if (!routes.size) continue;
		for (const raw of match[1].split(",")) {
			const [original, alias] = raw.replace(/^\s*type\s+/, "").split(/\s+as\s+/).map((part) => part.trim());
			if (!original || !routes.has(original)) continue;
			const local = new RegExp(`\\b${alias || original}\\b`);
			lines.forEach((line, i) => {
				if (commentOrImport(line)) return;
				const at = line.search(local);
				if (at < 0) return;
				for (const route of routes.get(original)!) found.push({ file, line: i + 1, route, via: original, gated: gatedBefore(line, at) });
			});
		}
	}
	return found;
}

type Crossing = Reference & { renderedIn: Reach[]; owner: WorkspaceId; problem: "crosses" | "dead" };

function crossings(): Crossing[] {
	const reach = reachOfFiles();
	const out: Crossing[] = [];
	const gated: Crossing[] = [];
	for (const path of FILES) {
		const renderedIn = [...(reach.get(path) || [])];
		const workspaces = renderedIn.filter((id): id is WorkspaceId => id !== NONE);
		if (!workspaces.length) continue;
		for (const reference of referencesIn(path)) {
			const owner = workspaceOfRoute(reference.route)!;
			if (!reference.gated) {
				if (workspaces.some((id) => id !== owner)) out.push({ ...reference, renderedIn, owner, problem: "crosses" });
				continue;
			}
			gated.push({ ...reference, renderedIn, owner, problem: "dead" });
		}
	}
	// A gated literal is dead when no workspace the file is rendered in opens
	// it. A gated builder (evidenceHref(), relatedViews()) is not judged: what
	// it returns depends on its input, and it may also return shared pages
	// (Settings) the scan does not count.
	const opens = (c: Crossing) => c.renderedIn.some((id) => hrefInWorkspace(id === NONE ? null : id, c.route) !== null);
	for (const c of gated) if (!c.via && !opens(c)) out.push(c);
	return out;
}

const describeCrossing = (c: Crossing) =>
	`${c.file}:${c.line} ${c.problem === "dead" ? "gates a link no workspace of it opens:" : "links across workspaces:"} ${c.via ? `${c.via} → ` : ""}${c.route} (${c.owner}'s) from ${c.renderedIn.join(", ")}`;

describe("workspace isolation", () => {
	it("finds pages and their workspaces to scan", () => {
		const reach = reachOfFiles();
		for (const id of WORKSPACE_IDS) expect([...reach.values()].some((set) => set.has(id))).toBe(true);
		expect(FILES.length).toBeGreaterThan(500);
	});

	it("keeps every page's links, navigation and embeds inside its own workspace", () => {
		expect(crossings().map(describeCrossing)).toEqual([]);
	});
});

// The scanner itself, on made-up sources, so a regression in it cannot pass silently.
describe("the route scan", () => {
	const scan = (source: string) =>
		source
			.split("\n")
			.filter((line) => !commentOrImport(line))
			.flatMap((line) => [...line.matchAll(LITERAL)].map((match) => routeIn(match[2])))
			.filter(Boolean);

	it("sees hrefs, pushes, template literals and object links", () => {
		expect(scan(`<Link href="/costs?tab=models">`)).toEqual(["/costs?tab=models"]);
		expect(scan("router.push(`/agents/${key}?tab=x`)")).toEqual(["/agents/"]);
		expect(scan(`{ link: '/visibility/people' }`)).toEqual(["/visibility/people"]);
		expect(scan("const href = `/telemetry/traces/${id}`;")).toEqual(["/telemetry/traces/"]);
	});

	it("skips API paths, comments, imports and pages no workspace owns", () => {
		expect(scan(`fetch("/api/costs")`)).toEqual([]);
		expect(scan(`// see /costs`)).toEqual([]);
		expect(scan(`import x from "@/costs"`)).toEqual([]);
		expect(scan(`<Link href="/settings/team">`)).toEqual([]);
		// SHIELD: Engineering command center — /command is Engineering's page now.
		expect(scan(`<Link href="/command">`)).toEqual(["/command"]);
		expect(scan(`<Link href="/home">`)).toEqual([]);
	});
});

// SHIELD: workspace detail drawers — the side panels a workspace opens for a
// record another owns read one API route and never navigate: no page route
// in them at all. And a person's name opens only the workspace's own page.
describe("the detail panels", () => {
	const DRAWERS = join(COMPONENTS, "workspaces");

	it("name no page, only API routes", () => {
		const routes = walk(DRAWERS).flatMap((file) =>
			withoutImports(read(file))
				.split("\n")
				.filter((line) => !commentOrImport(line))
				.flatMap((line) => [...line.matchAll(LITERAL)].map((match) => routeIn(match[2])))
				.filter(Boolean)
				.map((route) => `${relative(SRC, file)}: ${route}`)
		);
		expect(routes).toEqual([]);
	});

	it("open a person on a page their workspace owns", () => {
		for (const [workspace, mirrors] of Object.entries(WORKSPACE_QUERY_MIRRORS)) {
			for (const mirror of mirrors || []) {
				expect([mirror.to, workspaceOfRoute(mirror.to)]).toEqual([mirror.to, workspace]);
				expect(hrefInWorkspace(workspace as WorkspaceId, `${mirror.from}?${mirror.param}=x`)).toBe(`${mirror.to}?${mirror.toParam}=x`);
			}
		}
	});
});

