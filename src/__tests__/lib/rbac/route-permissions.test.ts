/**
 * @jest-environment node
 *
 * Guards against two failures that both look like nothing is wrong.
 *
 * A route naming a permission the catalog does not declare is refused for
 * everybody, owners included, because the check short-circuits before any role
 * is consulted. The page just says "This is not available."
 *
 * A route that puts the permission check through `asaw` refuses nobody at all:
 * `requireRouteAccess` and `requireCurrentOrganisationPermission` RETURN a
 * refusal Response rather than throwing, so `asaw` hands it back in the value
 * slot and the error slot is always null. The handler then runs whatever the
 * caller's role is.
 *
 * Neither shows up in an ordinary test of the handler, so they are checked
 * here against the source.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { isDeclared } from "@/lib/rbac/catalog";

const API_ROOT = join(__dirname, "../../../app/api");
const RBAC_ROUTES = join(__dirname, "../../../lib/rbac/routes");

function routeFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) return routeFiles(path);
		return entry === "route.ts" ? [path] : [];
	});
}

const { existsSync } = require("fs") as typeof import("fs");
const roots = [API_ROOT, RBAC_ROUTES].filter((dir) => existsSync(dir));
const routes = roots.flatMap((root) => routeFiles(root)).map((path) => ({
	path: path.slice(path.indexOf("app/api")),
	source: readFileSync(path, "utf8"),
}));

describe("the permissions routes ask for", () => {
	it("finds the routes to check", () => {
		expect(routes.length).toBeGreaterThan(50);
	});

	it("are all declared in the catalog", () => {
		// Every wrapper and helper that takes a permission key. `withPermission`
		// was missing from this list, and four undeclared keys on the
		// organisation screens went out to production past it.
		// SHIELD: withAddinAccess — Shield360 for Microsoft 365.
		const asked = /(?:withCurrentOrganisationPermission|withRouteAccess|requireRouteAccess|requireCurrentOrganisationPermission|withPermission|hasPermission|withAddinAccess)\(\s*"([^"]+)"/g;
		const entitled = /requireCurrentOrganisationEntitledPermission\(\s*"[^"]+"\s*,\s*"([^"]+)"/g;
		const undeclared: string[] = [];
		for (const { path, source } of routes) {
			for (const pattern of [asked, entitled]) {
				pattern.lastIndex = 0;
				for (const match of Array.from(source.matchAll(pattern))) {
					if (!isDeclared(match[1])) undeclared.push(`${match[1]} <- ${path}`);
				}
			}
		}
		// A route asking for an undeclared permission is unreachable.
		expect(undeclared).toEqual([]);
	});

	it("are not passed through asaw, which would discard the refusal", () => {
		const discarded = routes
			.filter(({ source }) =>
				/asaw\(\s*(?:requireRouteAccess|requireCurrentOrganisationPermission)/.test(source)
			)
			.map(({ path }) => path);
		expect(discarded).toEqual([]);
	});
});
