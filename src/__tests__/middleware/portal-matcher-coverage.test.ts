/**
 * SHIELD: every portal page the host routing rewrites (PORTAL_PAGE_PATHS) must
 * be in the middleware's literal matcher, or the middleware never runs for it
 * and the portal host answers 404. /request-access shipped missing (#433).
 */
import { readFileSync } from "fs";
import { join } from "path";
import { PORTAL_PAGE_PATHS } from "@/lib/portal/host";

const middleware = readFileSync(join(__dirname, "../../middleware.ts"), "utf8");
const matcher = Array.from(middleware.matchAll(/^\s*"(\/[^"]*)",?\s*$/gm), (m) => m[1]);

describe("portal pages in the middleware matcher", () => {
	it("reads the matcher (the check would pass vacuously otherwise)", () => {
		expect(matcher.length).toBeGreaterThan(20);
	});

	it.each(Object.keys(PORTAL_PAGE_PATHS).map((path) => [path]))("%s is matched", (path) => {
		expect(matcher).toContain(path);
	});
});
