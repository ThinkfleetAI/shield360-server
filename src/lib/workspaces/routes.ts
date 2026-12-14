import { WORKSPACE_MENUS } from "@/constants/workspace-menus";
import { moduleForPagePath, normalisePath } from "@/lib/modules/routes";
import { LOGS_PATH, LOGS_TRACES_PATH, SECURITY_LOGS_PATH, SECURITY_TRACES_PATH } from "@/lib/platform/logs/links";
import { EXPLORE_PATH, SECURITY_EXPLORE_PATH } from "@/lib/platform/explore/links";
import { WORKSPACE_IDS, WORKSPACES, type WorkspaceAvailability, type WorkspaceId } from "@/lib/workspaces/catalog";
import { workspacePages, type WorkspaceMenus } from "@/lib/workspaces/menu";

// SHIELD: workspace isolation — which workspace owns each page (owner,
// 2026-11-17). The three workspaces are products sold on their own: a page in
// one never links to, navigates to or embeds a page another owns. Shared code
// and APIs are fine; shared pages are not.
//
// One source: each workspace's menu (constants/workspace-menus.tsx) names the
// pages it owns, a page covering everything beneath it, the closest match
// winning (/compliance/policies is Security's under Compliance's /compliance).
// A page no menu reaches belongs to the workspace of its module
// (lib/modules/routes.ts PAGE_MODULE_ROUTES), so a detail or legacy page
// (/coding-agents, /d/[id], /dashboard) has an owner too. Core pages no menu
// names (Home, Rex, Connectors) belong to none.
//
// Owned by nobody on purpose, and linkable from anywhere: Settings and the
// organisation pages, shared by all three. SHIELD: Engineering command center —
// /command is Engineering's (its menu), no longer shared.
//
// __tests__/lib/workspaces/workspace-isolation.test.ts scans every page and
// component for route references and fails on one that crosses. Pure and
// client-safe.

/** Pages every workspace may link to (see above). */
export const SHARED_ROUTES: readonly string[] = Object.freeze(["/settings", "/organisation"]);

/**
 * A workspace's own copy of a page another owns, rendered from the same
 * shared components behind its own module: Security reads logs and spans at
 * /security/explore, Engineering at /explore (the old /security/logs,
 * /security/traces, /logs and /logs/traces redirect there). A link to the
 * original becomes a link to the copy.
 */
export const WORKSPACE_MIRRORS: Readonly<Partial<Record<WorkspaceId, Readonly<Record<string, string>>>>> = Object.freeze({
	// SHIELD: unified explore — Engineering's Explore is Security's; the old explorers still map (they redirect).
	security: Object.freeze({ [EXPLORE_PATH]: SECURITY_EXPLORE_PATH, [LOGS_PATH]: SECURITY_LOGS_PATH, [LOGS_TRACES_PATH]: SECURITY_TRACES_PATH }),
});

/**
 * One record's full-screen page another workspace owns, opened instead in the
 * side panel of the workspace's own explorer (`?selected=<id>`, with the
 * trace id when the link carries one): Engineering's /telemetry/traces/<span>
 * is Security's /security/traces?selected=<span>.
 */
export const WORKSPACE_DETAIL_MIRRORS: Readonly<Partial<Record<WorkspaceId, readonly { from: string; to: string }[]>>> = Object.freeze({
	security: Object.freeze([
		{ from: "/telemetry/traces", to: SECURITY_TRACES_PATH },
		{ from: "/telemetry/logs", to: SECURITY_LOGS_PATH },
	]),
});

/**
 * SHIELD: workspace detail drawers — a record's page another workspace owns,
 * opened instead on the workspace's own page narrowed to it by one query
 * value: in Finance a person's or a computer's details (Security's) are their
 * spend, the Costs report narrowed to them (`/costs?user=`, `/costs?host=`); in
 * Compliance a person is their AI interactions, the audit record Compliance
 * keeps (`/compliance/ai-interactions?user=`), under the same name the page
 * already shows (pseudonyms stay pseudonyms).
 */
export const WORKSPACE_QUERY_MIRRORS: Readonly<Partial<Record<WorkspaceId, readonly { from: string; param: string; to: string; toParam: string }[]>>> = Object.freeze({
	finance: Object.freeze([
		{ from: "/visibility/person", param: "user", to: "/costs", toParam: "user" },
		{ from: "/visibility/computer", param: "host", to: "/costs", toParam: "host" },
	]),
});

function queryMirror(workspace: WorkspaceId, href: string): string | null {
	const bare = normalisePath(href);
	const entry = (WORKSPACE_QUERY_MIRRORS[workspace] || []).find((mirror) => mirror.from === bare);
	if (!entry) return null;
	const value = new URLSearchParams(href.includes("?") ? href.slice(href.indexOf("?") + 1).split("#")[0] : "").get(entry.param);
	return value ? `${entry.to}?${new URLSearchParams({ [entry.toParam]: value }).toString()}` : null;
}

function detailMirror(workspace: WorkspaceId, href: string): string | null {
	const query = queryMirror(workspace, href);
	if (query) return query;
	const bare = normalisePath(href);
	for (const { from, to } of WORKSPACE_DETAIL_MIRRORS[workspace] || []) {
		if (bare === from) return to;
		if (!bare.startsWith(`${from}/`)) continue;
		const id = bare.slice(from.length + 1);
		if (!id || id.includes("/")) return null;
		const query = new URLSearchParams(href.includes("?") ? href.slice(href.indexOf("?") + 1).split("#")[0] : "");
		let selected = id;
		try {
			selected = decodeURIComponent(id);
		} catch {
			// Not percent-encoded: kept as it is.
		}
		const params = new URLSearchParams({ selected });
		const traceId = query.get("traceId");
		if (traceId) params.set("traceId", traceId);
		return `${to}?${params.toString()}`;
	}
	return null;
}

/**
 * SHIELD: security consolidation — pages folded into another screen that now
 * only redirect there (with their query). They stay with the workspace whose
 * menu held them, so old links, alerts and bookmarks stay links instead of
 * falling to the workspace of a broader page (/compliance is Compliance's).
 */
export const WORKSPACE_LEGACY_PAGES: Readonly<Partial<Record<WorkspaceId, readonly string[]>>> = Object.freeze({
	security: Object.freeze([
		// Rules (Security → App protection → Rules).
		"/compliance/policies",
		"/compliance/openshell",
		"/rule-engine",
		// Vulnerabilities (Security → App protection → Vulnerabilities).
		"/compliance/vulnerabilities",
		// Detections (Security → Detect → Detections, one list).
		"/compliance/data-protection",
		"/compliance/prompt-injection",
		"/compliance/sandbox-decisions",
	]),
});

const covers = (base: string, path: string) => path === base || path.startsWith(`${base}/`);

const MODULE_WORKSPACE = new Map(WORKSPACE_IDS.flatMap((id) => WORKSPACES[id].modules.map((module) => [module, id] as const)));

/** Every page the menus name, with the one workspace that owns it; a page named twice is refused. */
export function routeOwners(menus: WorkspaceMenus = WORKSPACE_MENUS, legacy: typeof WORKSPACE_LEGACY_PAGES = WORKSPACE_LEGACY_PAGES): Map<string, WorkspaceId> {
	const owners = new Map<string, WorkspaceId>();
	for (const id of WORKSPACE_IDS) {
		for (const page of [...workspacePages(menus[id]), ...(legacy[id] || [])]) {
			const path = normalisePath(page);
			const held = owners.get(path);
			if (held && held !== id) throw new Error(`${path} is in the ${held} and ${id} menus; a page belongs to one workspace`);
			owners.set(path, id);
		}
	}
	return owners;
}

let cached: Map<string, WorkspaceId> | null = null;
const owners = () => (cached ??= routeOwners());

/** Whether any workspace may link to this page (Settings). */
export const isSharedRoute = (path: string) => SHARED_ROUTES.some((base) => covers(base, normalisePath(path)));

/** The workspace that owns a page (a path, with or without a query); null for a shared or core page. */
export function workspaceOfRoute(path: string): WorkspaceId | null {
	if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return null;
	const bare = normalisePath(path);
	if (bare === "/" || bare === "/api" || bare.startsWith("/api/") || isSharedRoute(bare)) return null;
	let best: { base: string; id: WorkspaceId } | null = null;
	for (const [base, id] of owners()) {
		if (covers(base, bare) && (!best || base.length > best.base.length)) best = { base, id };
	}
	if (best) return best.id;
	const pageModule = moduleForPagePath(bare);
	return pageModule && pageModule !== "core" ? (MODULE_WORKSPACE.get(pageModule) ?? null) : null;
}

/**
 * The link to `href` from a page of `workspace`: the href itself when that
 * workspace owns it (or nobody does), the workspace's own copy of it when it
 * has one (WORKSPACE_MIRRORS, WORKSPACE_DETAIL_MIRRORS, WORKSPACE_QUERY_MIRRORS), else null and the caller shows no link. From a
 * page no workspace owns (`workspace` null: Home, Settings) every link stays.
 */
export function hrefInWorkspace(workspace: WorkspaceId | null, href: string): string | null {
	if (typeof href !== "string" || !href) return null;
	const owner = workspaceOfRoute(href);
	if (!workspace || !owner || owner === workspace) return href;
	const detail = detailMirror(workspace, href);
	if (detail) return detail;
	const bare = normalisePath(href);
	const rest = href.slice(href.split(/[?#]/)[0].length);
	const mirrors = WORKSPACE_MIRRORS[workspace] || {};
	const base = Object.keys(mirrors)
		.filter((from) => covers(from, bare) && workspaceOfRoute(from) === owner)
		.sort((a, b) => b.length - a.length)[0];
	if (!base || bare !== base) return null;
	return `${mirrors[base]}${rest}`;
}

/** The gate a component holds: `inWorkspace(href)` is the link from the page it is on, or null. */
export type WorkspaceHref = (href: string) => string | null;

/** The workspaces a person holds: given to them, and open on the plan (a locked one is not held). */
export const heldWorkspaces = (available: readonly WorkspaceAvailability[]): WorkspaceId[] => available.filter((entry) => entry.open).map((entry) => entry.id);

/**
 * SHIELD: the Command Center spans workspaces, but shows only those the
 * person holds: a link to a page of a workspace they do not hold is null.
 * Pages no workspace owns stay.
 */
export function hrefForHolder(held: readonly WorkspaceId[], href: string): string | null {
	if (typeof href !== "string" || !href) return null;
	const owner = workspaceOfRoute(href);
	return !owner || held.includes(owner) ? href : null;
}

