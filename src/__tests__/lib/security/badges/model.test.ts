/**
 * @jest-environment node
 *
 * SHIELD: "Secured by Shield360" badge — the pure rules: settings input, the
 * status an evaluation gives, when a badge verifies publicly, the site check,
 * the embed code and the image.
 */
import {
	BADGE_CHECKS,
	DEFAULT_BADGE_SETTINGS,
	STALE_AFTER_MS,
	domainOf,
	embedSnippets,
	hostAllowed,
	isPublicBadgeId,
	parseBadgeSettings,
	placementOf,
	statusOf,
	verifiesNow,
} from "@/lib/security/badges/model";
import { badgeDate, renderBadgeSvg } from "@/lib/security/badges/svg";
import { newPublicId } from "@/lib/security/badges/store";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

describe("settings input", () => {
	it("defaults to off with every check", () => {
		expect(parseBadgeSettings({})).toEqual([null, { ...DEFAULT_BADGE_SETTINGS, checks: [...BADGE_CHECKS] }]);
		expect(DEFAULT_BADGE_SETTINGS.enabled).toBe(false);
	});

	it("refuses malformed input rather than dropping it", () => {
		expect(parseBadgeSettings(null)[0]).toBe("shape");
		expect(parseBadgeSettings([])[0]).toBe("shape");
		expect(parseBadgeSettings({ enabled: "yes" })[0]).toBe("shape");
		expect(parseBadgeSettings({ checks: [] })[0]).toBe("checks");
		expect(parseBadgeSettings({ checks: ["reporting", "made-up"] })[0]).toBe("checks");
		expect(parseBadgeSettings({ allowedDomains: ["example.com", "not a host"] })[0]).toBe("domains");
		expect(parseBadgeSettings({ allowedDomains: Array.from({ length: 11 }, (_, i) => `s${i}.example.com`) })[0]).toBe("domains");
		expect(parseBadgeSettings({ displayName: "<script>alert(1)</script>" })[0]).toBe("display_name");
		expect(parseBadgeSettings({ displayName: "x".repeat(81) })[0]).toBe("display_name");
	});

	it("keeps checks in catalogue order and normalises domains", () => {
		const [, settings] = parseBadgeSettings({ checks: ["plan", "reporting"], allowedDomains: ["https://WWW.Example.com/pricing", "example.com", "shop.example.org."] });
		expect(settings?.checks).toEqual(["reporting", "plan"]);
		expect(settings?.allowedDomains).toEqual(["example.com", "shop.example.org", "www.example.com"]);
	});

	it("changes only the fields given", () => {
		const current = { ...DEFAULT_BADGE_SETTINGS, enabled: true, displayName: "Checkout" };
		expect(parseBadgeSettings({ showOrganisation: true }, current)[1]).toEqual({ ...current, showOrganisation: true });
		expect(parseBadgeSettings({ displayName: "" }, current)[1]?.displayName).toBeNull();
	});
});

describe("domains", () => {
	it("reads host names only", () => {
		expect(domainOf("example.com")).toBe("example.com");
		expect(domainOf("javascript:alert(1)")).toBe("");
		expect(domainOf("localhost")).toBe("");
		expect(domainOf("exa mple.com")).toBe("");
	});

	it("allows the domain and its subdomains, not look-alikes", () => {
		expect(hostAllowed("example.com", ["example.com"])).toBe(true);
		expect(hostAllowed("www.example.com", ["example.com"])).toBe(true);
		expect(hostAllowed("evilexample.com", ["example.com"])).toBe(false);
		expect(hostAllowed("example.com.evil.io", ["example.com"])).toBe(false);
	});

	it("judges placement from Origin, then Referer, and allows when neither is sent", () => {
		const h = (init: Record<string, string>) => new Headers(init);
		expect(placementOf(h({ referer: "https://www.example.com/" }), ["example.com"])).toBe("allowed");
		expect(placementOf(h({ referer: "https://copycat.io/page" }), ["example.com"])).toBe("denied");
		expect(placementOf(h({ origin: "https://copycat.io", referer: "https://example.com/" }), ["example.com"])).toBe("denied");
		expect(placementOf(h({}), ["example.com"])).toBe("unknown");
		expect(placementOf(h({ referer: "https://copycat.io/" }), [])).toBe("allowed");
		expect(placementOf(h({ referer: "https://app.shield360.ai/agents/x" }), ["example.com"], ["app.shield360.ai"])).toBe("allowed");
	});
});

describe("status", () => {
	it("verifies only when every stated check passed and the module is held", () => {
		const all = BADGE_CHECKS.map((id) => ({ id, passed: true }));
		expect(statusOf(BADGE_CHECKS, all, true)).toBe("verified");
		expect(statusOf(BADGE_CHECKS, all, false)).toBe("unavailable");
		expect(statusOf(BADGE_CHECKS, all.map((r) => (r.id === "guard" ? { ...r, passed: false } : r)), true)).toBe("failing");
		expect(statusOf(["reporting"], [{ id: "reporting", passed: true }], true)).toBe("verified");
		expect(statusOf([], [], true)).toBe("failing");
	});

	it("goes stale an hour after the evaluation, and never verifies when off", () => {
		const now = new Date("2026-10-29T12:00:00Z");
		const at = (ms: number) => new Date(now.getTime() - ms);
		expect(verifiesNow({ enabled: true, status: "verified", evaluatedAt: at(60_000) }, true, now)).toBe(true);
		expect(verifiesNow({ enabled: true, status: "verified", evaluatedAt: at(STALE_AFTER_MS + 1) }, true, now)).toBe(false);
		expect(verifiesNow({ enabled: false, status: "verified", evaluatedAt: at(60_000) }, true, now)).toBe(false);
		expect(verifiesNow({ enabled: true, status: "failing", evaluatedAt: at(60_000) }, true, now)).toBe(false);
		expect(verifiesNow({ enabled: true, status: "verified", evaluatedAt: at(60_000) }, false, now)).toBe(false);
		expect(verifiesNow({ enabled: true, status: "verified", evaluatedAt: null }, true, now)).toBe(false);
	});
});

describe("public ids", () => {
	it("are 24 random base64url characters", () => {
		const ids = new Set(Array.from({ length: 50 }, () => newPublicId()));
		expect(ids.size).toBe(50);
		ids.forEach((id) => expect(isPublicBadgeId(id)).toBe(true));
		expect(isPublicBadgeId("../../etc/passwd")).toBe(false);
		expect(isPublicBadgeId("clx0000000000000000000000")).toBe(false);
	});
});

describe("embed code", () => {
	it("is a link and an image, with no script", () => {
		const s = embedSnippets("https://app.shield360.ai/", "AbCdEfGhIjKlMnOpQrStUvWx", 'Secured "by" <Shield360>', "Verify");
		expect(s.image).toBe(
			'<a href="https://app.shield360.ai/verify/badge/AbCdEfGhIjKlMnOpQrStUvWx" target="_blank" rel="noopener"><img src="https://app.shield360.ai/badge/AbCdEfGhIjKlMnOpQrStUvWx.svg" alt="Secured &quot;by&quot; &lt;Shield360&gt;" height="28"></a>'
		);
		expect(s.text).toContain(">Verify</a>");
		for (const code of [s.image, s.text]) expect(code).not.toMatch(/<script|javascript:|on[a-z]+=/i);
	});
});

describe("image", () => {
	it("is static SVG with its text escaped", () => {
		const svg = renderBadgeSvg({ left: "Secured by Shield360", right: "verified 29 Oct 2026", tone: "verified", title: "<a & b>" });
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg).toContain("verified 29 Oct 2026");
		expect(svg).toContain("&lt;a &amp; b&gt;");
		expect(svg).not.toMatch(/<script|<foreignObject|href=|on[a-z]+=/i);
	});

	it("draws a padlock before the label, green when verified", () => {
		const verified = renderBadgeSvg({ left: "Secured by Shield360", right: "verified 29 Oct 2026", tone: "verified", title: "t" });
		const neutral = renderBadgeSvg({ left: "Secured by Shield360", right: "not verified", tone: "neutral", title: "t" });
		expect(verified).toMatch(/<g aria-hidden="true"><path d="M13 12V9\.5a3 3 0 0 1 6 0V12"/);
		expect(verified).toContain('fill="#34d399"');
		expect(neutral).toContain('fill="#d6d3d1"');
		expect(verified.indexOf("<path")).toBeLessThan(verified.indexOf("<text"));
	});

	it("prints dates in UTC", () => {
		expect(badgeDate(new Date("2026-10-29T23:30:00-05:00"))).toBe("30 Oct 2026");
	});
});
