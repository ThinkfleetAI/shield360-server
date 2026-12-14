/**
 * SHIELD: product modules — every page and every API route belongs to exactly
 * one module or to core.
 *
 * Reads the app directory and fails for each page or route file the module
 * tables (lib/modules/routes.ts) leave unclassified, so a new screen cannot
 * ship without deciding which product it is part of. Also holds the sidebar,
 * the auditor's evidence routes and the runtime exemptions to the same table.
 */
import { readdirSync, statSync } from "fs";
import { join, relative, sep } from "path";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { auditorMayRequest } from "@/lib/auditor/policy";
import {
	API_MODULE_ROUTES,
	FAIL_CLOSED_API_ROUTES,
	PAGE_MODULE_ROUTES,
	RUNTIME_API_ROUTES,
	moduleForApiPath,
	moduleForPagePath,
} from "@/lib/modules/routes";

const APP = join(__dirname, "../../../app");

function files(dir: string, name: string, acc: string[] = []): string[] {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) files(full, name, acc);
		else if (entry === name) acc.push(full);
	}
	return acc;
}

/** The URL a file serves: route groups dropped, dynamic segments given a sample value. */
function urlOf(file: string): string {
	const segments = relative(APP, file)
		.split(sep)
		.slice(0, -1)
		.filter((segment) => !/^\(.*\)$/.test(segment))
		.map((segment) => segment.replace(/^\[\[?(?:\.\.\.)?([^\]]+)\]\]?$/, "sample-$1"));
	return `/${segments.join("/")}`;
}

const pages = files(APP, "page.tsx").map((file) => urlOf(file)).filter((url) => !url.startsWith("/api"));
const apiRoutes = files(join(APP, "api"), "route.ts").map((file) => urlOf(file));

type Item = { link?: string; target?: string; children?: Item[]; groups?: Item[] };
const flatten = (items: Item[]): Item[] =>
	items.flatMap((item) => [item, ...flatten(item.groups || []), ...flatten(item.children || [])]);

describe("module classification of routes", () => {
	it("finds the pages and API routes", () => {
		expect(pages.length).toBeGreaterThan(100);
		expect(apiRoutes.length).toBeGreaterThan(450);
	});

	it("classifies every page", () => {
		const unclassified = pages.filter((url) => moduleForPagePath(url) === null).sort();
		expect(unclassified).toEqual([]);
	});

	it("classifies every API route", () => {
		const unclassified = apiRoutes.filter((url) => moduleForApiPath(url) === null).sort();
		expect(unclassified).toEqual([]);
	});

	it("lists each path once, so one entry decides", () => {
		for (const table of [PAGE_MODULE_ROUTES, API_MODULE_ROUTES]) {
			const paths = table.map((route) => route.path);
			expect(paths.length).toBe(new Set(paths).size);
			for (const path of paths) expect(path).toMatch(/^\/[a-z0-9/._-]*$/);
		}
	});

	it("classifies every sidebar link, in both navigations", () => {
		const links = flatten([...(SIDEBAR_ITEMS as Item[]), ...(SIDEBAR_ITEMS_V2 as Item[])])
			.filter((item) => item.link && !item.target && item.link.startsWith("/"))
			.map((item) => item.link as string);
		expect(links.length).toBeGreaterThan(30);
		expect(links.filter((link) => moduleForPagePath(link) === null)).toEqual([]);
	});

	it("only has table entries that something still serves", () => {
		const served = (urls: string[], entry: string) =>
			urls.some((url) => (entry === "/" ? url === "/" : url === entry || url.startsWith(`${entry}/`)));
		const pageExtras = ["/auth", "/d"];
		expect(PAGE_MODULE_ROUTES.map((r) => r.path).filter((p) => !served(pages, p) && !pageExtras.includes(p))).toEqual([]);
		expect(API_MODULE_ROUTES.map((r) => r.path).filter((p) => !served(apiRoutes, p))).toEqual([]);
		expect(Object.keys(RUNTIME_API_ROUTES).filter((p) => !served(apiRoutes, p))).toEqual([]);
		expect(FAIL_CLOSED_API_ROUTES.filter((p) => !served(apiRoutes, p))).toEqual([]);
	});

	it("puts the representative screens where the catalog says", () => {
		expect(moduleForPagePath("/coding-agents/users/u1")).toBe("developer");
		expect(moduleForPagePath("/prompt-hub/abc/edit")).toBe("observability");
		expect(moduleForPagePath("/telemetry/traces/t1")).toBe("observability");
		expect(moduleForPagePath("/logs")).toBe("observability");
		expect(moduleForPagePath("/logs/traces")).toBe("observability");
		expect(moduleForPagePath("/dashboards")).toBe("observability");
		expect(moduleForPagePath("/agent-tests")).toBe("observability");
		expect(moduleForPagePath("/settings/evaluation")).toBe("observability");
		expect(moduleForPagePath("/ai-code")).toBe("developer");
		expect(moduleForPagePath("/fleet-hub")).toBe("developer");
		expect(moduleForPagePath("/agents/controller")).toBe("developer");
		expect(moduleForPagePath("/costs?tab=budgets")).toBe("finance");
		expect(moduleForPagePath("/executive")).toBe("finance");
		expect(moduleForPagePath("/compliance/controls")).toBe("compliance");
		expect(moduleForPagePath("/compliance/transports")).toBe("compliance");
		expect(moduleForApiPath("/api/governance/transports/t1/review")).toBe("compliance");
		expect(moduleForPagePath("/compliance")).toBe("compliance");
		// SHIELD: Settings by subscription — basic on every plan; its EU AI Act preset checks Compliance itself.
		expect(moduleForPagePath("/settings/data-retention")).toBe("core");
		expect(moduleForApiPath("/api/data-retention/log-retention")).toBe("core");
		expect(moduleForPagePath("/settings/collection")).toBe("core");
		// SHIELD: WAF & RASP — the page is Security's; the routes enrolled instances read stay core.
		expect(moduleForPagePath("/waf-rasp")).toBe("security");
		expect(moduleForPagePath("/waf-rasp?tab=rasp")).toBe("security");
		expect(moduleForApiPath("/api/edge/settings")).toBe("core");
		expect(moduleForApiPath("/api/application-security/protection")).toBe("security");
		expect(moduleForPagePath("/compliance/data-protection")).toBe("security");
		expect(moduleForPagePath("/visibility/person")).toBe("security");
		expect(moduleForPagePath("/settings/integrations/siem")).toBe("security");
		expect(moduleForPagePath("/compliance/audit-log")).toBe("core");
		expect(moduleForPagePath("/compliance/ai-inventory/asset")).toBe("core");
		expect(moduleForPagePath("/settings/profile")).toBe("core");
		expect(moduleForPagePath("/home")).toBe("core");

		expect(moduleForApiPath("/api/visibility/spend-report/export")).toBe("finance");
		expect(moduleForApiPath("/api/visibility/spend")).toBe("finance");
		expect(moduleForApiPath("/api/visibility/summary")).toBe("security");
		expect(moduleForApiPath("/api/visibility/person-data")).toBe("core");
		expect(moduleForApiPath("/api/governance/inventory/export")).toBe("core");
		expect(moduleForApiPath("/api/governance/approved-models")).toBe("security");
		expect(moduleForApiPath("/api/governance/controls/soa")).toBe("compliance");
		expect(moduleForApiPath("/api/compliance/audit/export")).toBe("core");
		expect(moduleForApiPath("/api/compliance/legal-holds/x/release")).toBe("compliance");
		expect(moduleForApiPath("/api/budgets/forecast")).toBe("finance");
		expect(moduleForApiPath("/api/prompt/get")).toBe("observability");
		expect(moduleForApiPath("/api/telemetry-source")).toBe("core");
		expect(moduleForApiPath("/api/coding-agents/sessions")).toBe("developer");
		expect(moduleForApiPath("/api/mcp")).toBe("developer");
		expect(moduleForApiPath("/api/ingest/otlp/v1/traces")).toBe("core");
	});

	it("keeps an Auditor's evidence routes inside Compliance and core", () => {
		// Every API route an Auditor may read, probed with GET and POST.
		const reachable = apiRoutes.filter((url) => auditorMayRequest(url, "GET") || auditorMayRequest(url, "POST"));
		expect(reachable.length).toBeGreaterThan(5);
		const outside = reachable.filter((url) => !["compliance", "core"].includes(moduleForApiPath(url) as string));
		expect(outside).toEqual([]);
	});
});
