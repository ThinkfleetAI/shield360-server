/** @jest-environment node */
import { COLLECTION_TABS, collectionTab } from "@/lib/platform/collector/collection-links";
import { moduleAccessOf } from "@/lib/modules/access";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import { WAF_RASP_PATH, WAF_RASP_TABS, wafRaspAppLink, wafRaspRuleLink, wafRaspTab, wafRaspTabLink, wafRaspTabRedirect } from "@/lib/security/waf-rasp-links";

// SHIELD: WAF & RASP — old links reach the new page, only ?tab=edge moves, and
// the subscription decides who sees the page while the routes Edge reads stay open.

const nextConfig = require("../../../next.config.js");

type Redirect = { source: string; has?: { type: string; key: string; value: string }[]; destination: string; permanent: boolean };

describe("the redirect from Deployment", () => {
	const load = async (): Promise<Redirect[]> => nextConfig.redirects();

	it("sends only the Edge tab to /waf-rasp, temporarily", async () => {
		const redirect = (await load()).find((r) => r.source === "/settings/collection");
		expect(redirect).toEqual({ source: "/settings/collection", has: [{ type: "query", key: "tab", value: "edge" }], destination: WAF_RASP_PATH, permanent: false });
	});

	it("keeps the query string, which Next appends only when the destination has none", async () => {
		const redirect = (await load()).find((r) => r.source === "/settings/collection");
		expect(redirect?.destination).not.toContain("?");
		// What arrives: /waf-rasp?tab=edge, which opens the tab the old link meant.
		expect(wafRaspTab("edge")).toBe(WAF_RASP_TABS.edge);
	});

	it("removes the tab from Deployment", () => {
		expect(Object.values(COLLECTION_TABS)).not.toContain("edge");
		expect(collectionTab("edge")).toBe(COLLECTION_TABS.collectors);
	});
});

describe("links into the page", () => {
	it("opens the apps unless told otherwise", () => {
		expect(wafRaspTab(undefined)).toBe("apps");
		expect(wafRaspTab("nope")).toBe("apps");
		expect(wafRaspTab("rasp")).toBe("rasp");
	});

	it("links each tab to the page that now holds it, and to one app, encoded", () => {
		expect(wafRaspTabLink(WAF_RASP_TABS.apps)).toBe("/waf-rasp");
		// SHIELD: one rules engine — WAF and RASP rules & setup are sections of Security → Rules → Protection settings.
		expect(wafRaspTabLink(WAF_RASP_TABS.waf)).toBe("/security/rules?tab=settings&section=waf");
		expect(wafRaspTabLink(WAF_RASP_TABS.edge)).toBe("/security/waf/edge");
		expect(wafRaspTabLink(WAF_RASP_TABS.rasp)).toBe("/security/rules?tab=settings&section=rasp");
		expect(wafRaspAppLink("orders api&x")).toBe("/security/rules?tab=settings&section=rasp&app=orders%20api%26x");
		expect(wafRaspRuleLink("shop", {})).toBe("/security/rules?tab=settings&section=rasp&app=shop");
		expect(wafRaspRuleLink("shop", { route: "/x", attack: "sqli" })).toBe("/security/rules?tab=settings&section=rasp&app=shop&ruleRoute=%2Fx&ruleAttack=sqli");
	});

	it("sends an old ?tab= address on to its new page, keeping the app and rule draft", () => {
		expect(wafRaspTabRedirect("")).toBeNull();
		expect(wafRaspTabRedirect("tab=apps&view=open")).toBeNull();
		expect(wafRaspTabRedirect("tab=edge")).toBe("/security/waf/edge");
		expect(wafRaspTabRedirect("tab=waf&view=open")).toBe("/security/rules?tab=settings&section=waf");
		expect(wafRaspTabRedirect("tab=rasp&app=shop&ruleRoute=%2Fx")).toBe("/security/rules?tab=settings&section=rasp&app=shop&ruleRoute=%2Fx");
	});
});

describe("the subscription gate", () => {
	const access = (granted: string[], channel: "hosted" | "self-hosted" = "hosted") =>
		moduleAccessOf({ enforced: true, channel, granted, grants: [], auditor: false } as unknown as ModuleAccessSnapshot);

	// SHIELD: free app protection — on the hosted SaaS, Observability (which Developer brings) opens the page as the free tool, narrowed.
	it("opens the page on hosted plans through the free tool, narrowed, without Security", () => {
		expect(access(["developer", "finance"]).lockedModuleFor(WAF_RASP_PATH)).toBeNull();
		expect(access(["developer"]).lockedModuleFor(wafRaspTabLink(WAF_RASP_TABS.rasp))).toBeNull();
		expect(access(["developer"]).narrowedModuleFor(WAF_RASP_PATH)).toBe("security");
	});

	it("locks the page without Security where the free tool does not open it", () => {
		// Hosted, but neither Observability nor Developer.
		expect(access(["finance"]).lockedModuleFor(WAF_RASP_PATH)).toBe("security");
		// Self-hosted: the licence decides alone.
		expect(access(["developer", "finance"], "self-hosted").lockedModuleFor(WAF_RASP_PATH)).toBe("security");
		expect(access(["developer"], "self-hosted").lockedModuleFor(wafRaspTabLink(WAF_RASP_TABS.rasp))).toBe("security");
	});

	it("opens the page with Security", () => {
		expect(access(["security"]).lockedModuleFor(WAF_RASP_PATH)).toBeNull();
	});

	it("locks nothing where modules are not sold", () => {
		expect(moduleAccessOf(undefined).lockedModuleFor(WAF_RASP_PATH)).toBeNull();
	});

	it("refuses the RASP routes without Security, and leaves the routes enrolled Edge instances need open", () => {
		// SHIELD: free app protection — hosted: the free tool's routes open, the rest of Security's stay refused.
		const hosted = access(["developer"]);
		expect(hosted.lockedModuleForApi("/api/application-security/protection", "GET")).toBeNull();
		expect(hosted.lockedModuleForApi("/api/app-security/rasp", "PUT")).toBeNull();
		expect(hosted.lockedModuleForApi("/api/app-security/rasp/vulnerabilities", "GET")).toBe("security");
		expect(hosted.lockedModuleForApi("/api/app-security/rasp/learning", "GET")).toBe("security");
		expect(hosted.lockedModuleForApi("/api/edge/settings", "PUT")).toBeNull();
		expect(hosted.lockedModuleFor("/settings/collection")).toBeNull();
		// Self-hosted without Security: refused as before.
		const licensed = access(["developer"], "self-hosted");
		expect(licensed.lockedModuleForApi("/api/application-security/protection", "GET")).toBe("security");
		expect(licensed.lockedModuleForApi("/api/app-security/rasp", "PUT")).toBe("security");
		expect(licensed.lockedModuleForApi("/api/edge/settings", "PUT")).toBeNull();
		expect(licensed.lockedModuleFor("/settings/collection")).toBeNull();
	});
});
