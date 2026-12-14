/** @jest-environment node */
import fs from "fs";
import path from "path";

// SHIELD: every signed-in page must run the middleware (auth redirect, CSRF,
// rate limits). Next.js only runs it for paths in config.matcher, which has
// to be a literal list, so a new page directory is easy to forget. Read the
// literal from source (importing middleware.ts pulls in next/server) and
// check it against every page.tsx under the (playground) route group.

const CLIENT_SRC = path.join(__dirname, "..", "..");
const PLAYGROUND = path.join(CLIENT_SRC, "app", "(playground)");

function matcherPatterns(): string[] {
	const source = fs.readFileSync(path.join(CLIENT_SRC, "middleware.ts"), "utf8");
	const list = /matcher:\s*\[([\s\S]*?)\]/.exec(source);
	if (!list) throw new Error("config.matcher not found in middleware.ts");
	return Array.from(list[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
}

function pageRoutes(dir: string, route = ""): string[] {
	const routes: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.isFile() && entry.name === "page.tsx") routes.push(route || "/");
		if (!entry.isDirectory()) continue;
		// Route groups such as (overview) add no path segment.
		const segment = /^\(.*\)$/.test(entry.name) ? "" : `/${entry.name.replace(/^\[.*\]$/, "x")}`;
		routes.push(...pageRoutes(path.join(dir, entry.name), route + segment));
	}
	return routes;
}

function covered(route: string, patterns: string[]): boolean {
	return patterns.some((p) => {
		if (p === route) return true;
		if (!p.endsWith("/:path*")) return false;
		const prefix = p.slice(0, -"/:path*".length);
		return route === prefix || route.startsWith(`${prefix}/`);
	});
}

describe("middleware matcher", () => {
	it("covers every signed-in page", () => {
		const patterns = matcherPatterns();
		const routes = pageRoutes(PLAYGROUND);
		expect(routes.length).toBeGreaterThan(20);
		expect(routes.filter((r) => r !== "/" && !covered(r, patterns)).sort()).toEqual([]);
	});
});
