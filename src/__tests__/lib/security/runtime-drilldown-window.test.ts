/**
 * SHIELD: a link from a finding to Runtime events opens on a window that holds
 * the finding's events. Found 2026-11-09: iSpector's "Deception let through on
 * /login, 149 reports" (last seen two days before) opened an empty last 24
 * hours, though the same filters over the right window return all 149.
 */
import { raspGroupHref } from "@/lib/security/rasp/group-links";
import { windowCovering } from "@/lib/security/runtime-events/shared";

const NOW = Date.parse("2026-11-09T18:00:00Z");

describe("windowCovering", () => {
	it.each([
		["2026-11-09T17:00:00Z", "24h"],
		["2026-11-08T19:30:00Z", "24h"],
		["2026-11-08T17:30:00Z", "7d"],
		["2026-11-06 19:46:16", "7d"],
		["2026-10-20T00:00:00Z", "30d"],
		["2026-08-01T00:00:00Z", "30d"],
	])("%s → %s", (since, window) => {
		expect(windowCovering(since, NOW)).toBe(window);
	});

	it("gives the longest window when it cannot tell", () => {
		expect(windowCovering(undefined, NOW)).toBe("30d");
		expect(windowCovering("not a time", NOW)).toBe("30d");
	});
});

describe("raspGroupHref", () => {
	it("opens an Edge group on its app, decoy category, path and a window that holds it", () => {
		const href = raspGroupHref({ app: "ispector", attack: "deception", route: "/login", source: "edge", key: "k", firstSeen: "2026-11-06T19:46:16.682Z" }, NOW);
		const url = new URL(href, "https://app.example.com");
		expect(url.pathname).toBe("/detections/runtime");
		expect(Object.fromEntries(url.searchParams)).toEqual({ source: "waf", app: "ispector", category: "decoy", path: "/login", window: "7d" });
	});

	it("still opens an app's own group in the decision queue", () => {
		expect(raspGroupHref({ app: "shop", attack: "sql_injection", route: "/pay", source: "app", key: "k1", firstSeen: "2026-11-09T17:00:00Z" }, NOW)).toBe("/compliance/rasp-decisions?group=k1");
	});
});
