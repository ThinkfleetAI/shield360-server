/**
 * @jest-environment node
 *
 * SHIELD: security consolidation — every page folded into another screen
 * redirects there, its query kept, so links, alerts and bookmarks keep working.
 */
const redirect = jest.fn((url: string) => {
	throw new Error(`redirect:${url}`);
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));

import PoliciesPage from "@/app/(playground)/compliance/policies/page";
import OpenShellPage from "@/app/(playground)/compliance/openshell/page";
import RuleEnginePage from "@/app/(playground)/rule-engine/page";
import { FOLDED_RULES_TABS, rulesPageTabOf, rulesTabHref } from "@/lib/security/rules/view";

type Page = (props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<unknown>;
const lands = (page: Page, query: Record<string, string | string[]> = {}) => expect(page({ searchParams: Promise.resolve(query) })).rejects.toThrow(/^redirect:/);
const target = async (page: Page, query: Record<string, string | string[]> = {}) => {
	await lands(page, query);
	return String(redirect.mock.calls.at(-1)?.[0]);
};

beforeEach(() => redirect.mockClear());

describe("Rules — one screen", () => {
	it("Detection rules, the AI usage policy and OpenShell open their tab of Security → Rules, query kept", async () => {
		expect(await target(RuleEnginePage)).toBe("/security/rules?tab=detection");
		expect(await target(RuleEnginePage, { q: "ssh", tab: "x" })).toBe("/security/rules?tab=detection&q=ssh");
		expect(await target(OpenShellPage, { env: ["a", "b"] })).toBe("/security/rules?tab=openshell&env=a&env=b");
		expect(await target(PoliciesPage)).toBe("/security/rules?tab=policy");
		expect(await target(PoliciesPage, { tab: "sensitive-data" })).toBe("/security/rules?tab=policy#sensitive-data");
		expect(await target(PoliciesPage, { tab: "violations", channel: "browser_extension" })).toBe("/detections/violations?channel=browser_extension");
	});

	it("the tabs are part of the screen and each has its own address", () => {
		for (const tab of FOLDED_RULES_TABS) {
			expect(rulesPageTabOf(tab)).toBe(tab);
			expect(rulesTabHref(tab)).toBe(`/security/rules?tab=${tab}`);
		}
		expect(rulesTabHref("rules")).toBe("/security/rules");
		expect(rulesPageTabOf("nope")).toBe("rules");
	});
});

describe("Vulnerabilities — one screen", () => {
	it("Known CVEs, Code security and passive IAST open their tab of Security → Vulnerabilities, query kept", async () => {
		const { default: KnownCvesPage } = await import("@/app/(playground)/security/known-cves/page");
		const { default: CodePage } = await import("@/app/(playground)/security/code/page");
		const { default: IastPage } = await import("@/app/(playground)/compliance/vulnerabilities/page");
		expect(await target(KnownCvesPage)).toBe("/security/vulnerabilities");
		expect(await target(KnownCvesPage, { advisory: "CVE-2025-29927" })).toBe("/security/vulnerabilities?advisory=CVE-2025-29927");
		expect(await target(CodePage, { scan: "scan_1" })).toBe("/security/vulnerabilities?tab=code&scan=scan_1");
		expect(await target(IastPage, { fingerprint: "fp1", tab: "x", view: "y" })).toBe("/security/vulnerabilities?tab=code&view=runtime&fingerprint=fp1");
	});

	it("links straight to a tab", async () => {
		const { vulnerabilitiesHref, vulnTabOf, codeViewOf } = await import("@/lib/security/vulnerabilities/links");
		expect(vulnerabilitiesHref("dependencies")).toBe("/security/vulnerabilities");
		expect(vulnerabilitiesHref("os")).toBe("/security/vulnerabilities?tab=os");
		expect(vulnerabilitiesHref("code", { fingerprint: "fp1" }, "runtime")).toBe("/security/vulnerabilities?tab=code&view=runtime&fingerprint=fp1");
		expect(vulnTabOf("nope")).toBe("dependencies");
		expect(codeViewOf("runtime")).toBe("runtime");
		expect(codeViewOf("x")).toBe("scans");
	});
});

describe("Detections — one list", () => {
	const pages = {
		analyst: "@/app/(playground)/analyst/findings/page",
		missed_threats: "@/app/(playground)/security/missed-threats/page",
		email_threats: "@/app/(playground)/security/email-threats/page",
		data_protection: "@/app/(playground)/compliance/data-protection/page",
		prompt_injection: "@/app/(playground)/compliance/prompt-injection/page",
		sandbox: "@/app/(playground)/compliance/sandbox-decisions/page",
		violations: "@/app/(playground)/compliance/policies/violations/page",
	};
	const load = async (key: keyof typeof pages) => (await import(pages[key])).default as Page;

	it.each([
		["analyst", "/detections?source=analyst"],
		["missed_threats", "/detections?source=missed_threat"],
		["email_threats", "/detections?source=email_threat"],
		["data_protection", "/detections?source=data_protection"],
		["prompt_injection", "/detections?source=prompt_injection"],
		["sandbox", "/detections?source=sandbox"],
		["violations", "/detections?source=violation"],
	] as const)("the old %s tab opens the one list narrowed to its source", async (key, to) => {
		expect(await target(await load(key))).toBe(to);
	});

	it.each([
		["analyst", { finding: "f1" }, "/detections/analyst?finding=f1"],
		["email_threats", { id: "e1", days: "30" }, "/detections/email-threats?id=e1&days=30"],
		["data_protection", { event: "ev1", outcome: "blocked" }, "/detections/data-protection?event=ev1&outcome=blocked"],
		["sandbox", { sandbox: "s1", at: "2026-11-20 10:00:00" }, "/detections/sandbox?sandbox=s1&at=2026-11-20+10%3A00%3A00"],
		["violations", { violation: "guard:1", category: ["a", "b"] }, "/detections/violations?violation=guard%3A1&category=a&category=b"],
	] as const)("an old %s link that names a record or filter opens the source's own view with it", async (key, query, to) => {
		expect(await target(await load(key), query as Record<string, string | string[]>)).toBe(to);
	});

	it("Runtime events is the one list narrowed to Edge and Tetragon when bare, and the view with a query", async () => {
		const { default: Runtime } = await import("@/app/(playground)/detections/runtime/page");
		expect(await target(Runtime as Page)).toBe("/detections?source=waf,tetragon");
		redirect.mockClear();
		await expect((Runtime as Page)({ searchParams: Promise.resolve({ source: "waf", route: "api" }) })).resolves.toBeTruthy();
		expect(redirect).not.toHaveBeenCalled();
	});

	it("reads and writes the source filter", async () => {
		const { detectionSourcesOf, detectionsHref, detectionViewHref } = await import("@/lib/detections/links");
		expect(detectionSourcesOf("waf,tetragon,nope,waf")).toEqual(["waf", "tetragon"]);
		expect(detectionSourcesOf("")).toBeNull();
		expect(detectionSourcesOf(null)).toBeNull();
		expect(detectionsHref(["tetragon", "waf"])).toBe("/detections?source=waf,tetragon");
		expect(detectionsHref(null)).toBe("/detections");
		expect(detectionsHref([])).toBe("/detections");
		expect(detectionViewHref("analyst", { finding: "f 1" })).toBe("/detections/analyst?finding=f+1");
		expect(detectionViewHref("behavior")).toBe("/detections");
	});
});

describe("App protection — one Events page", () => {
	it("WAF events, RASP attacks and Hosts open their layer of Events, query kept", async () => {
		const { default: WafPage } = await import("@/app/(playground)/security/waf/page");
		const { default: RaspPage } = await import("@/app/(playground)/security/rasp/page");
		const { default: HostsPage } = await import("@/app/(playground)/security/hosts/page");
		expect(await target(WafPage)).toBe("/security/events");
		expect(await target(WafPage, { route: "checkout", decision: "blocked" })).toBe("/security/events?route=checkout&decision=blocked");
		expect(await target(RaspPage, { app: "shop", attack: "sqli", events: "1", route: "/x", layer: "waf" })).toBe("/security/events?layer=rasp&app=shop&attack=sqli&events=1&route=%2Fx");
		expect(await target(HostsPage)).toBe("/security/events?layer=host");
	});

	it("links straight to a layer", async () => {
		const { protectionEventsHref, protectionLayerOf } = await import("@/lib/security/protection-events");
		expect(protectionEventsHref("waf")).toBe("/security/events");
		expect(protectionEventsHref("rasp", { app: "shop" })).toBe("/security/events?layer=rasp&app=shop");
		expect(protectionLayerOf("nope")).toBe("waf");
	});
});
