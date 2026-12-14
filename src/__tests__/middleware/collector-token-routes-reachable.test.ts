/**
 * SHIELD: every API route that authenticates a collector token itself must be
 * reachable through the middleware without a session. /api/budgets/decision
 * was not, so the middleware answered 401 before the handler ran: the AI
 * proxy, coding-agent hooks and browser extension all failed open and no
 * budget was ever enforced. Handler tests could not see it, because they call
 * the handler directly.
 */
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, sep } from "path";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN } from "@/constants/route";

const API = join(__dirname, "../../app/api");

function routes(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return routes(path);
		return name === "route.ts" ? [path] : [];
	});
}

/** /api/collector/device/otlp/v1/[signal] → a concrete path the middleware would see. */
const urlOf = (file: string) =>
	"/api/" +
	relative(API, file)
		.split(sep)
		.slice(0, -1)
		.map((segment) => segment.replace(/^\[\.\.\.[^\]]+\]$/, "x").replace(/^\[[^\]]+\]$/, "x"))
		.join("/");

const reachable = (path: string) =>
	ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN.some((prefix) => path.startsWith(prefix));

describe("routes that authenticate a collector token", () => {
	const collectorRoutes = routes(API).filter((file) => /authenticateCollector\s*\(/.test(readFileSync(file, "utf8")));

	it("are found (the check would pass vacuously otherwise)", () => {
		expect(collectorRoutes.length).toBeGreaterThan(2);
	});

	it.each(collectorRoutes.map((file) => [urlOf(file)]))("%s is reachable without a session", (path) => {
		expect(reachable(path)).toBe(true);
	});
});
