/** @jest-environment node */
// SHIELD: unified explore — every old explorer URL redirects to the Explore
// screen with the parameters it was given, so bookmarks and alert links keep
// working.
import TelemetryPage from "@/app/(playground)/telemetry/page";
import TelemetryQueryPage from "@/app/(playground)/telemetry/query/page";
import LogsPage from "@/app/(playground)/logs/page";
import LogsTracesPage from "@/app/(playground)/logs/traces/page";
import LogsTraceFunnelsPage from "@/app/(playground)/logs/traces/funnels/page";
import LogsTraceComparePage from "@/app/(playground)/logs/traces/compare/page";
import SecurityLogsPage from "@/app/(playground)/security/logs/page";
import SecurityTracesPage from "@/app/(playground)/security/traces/page";
import RequestsPage from "@/app/(playground)/requests/page";
import { legacyExploreHref, parseExploreSource, parseExploreSpanView, telemetryHubHref, exploreHref, LEGACY_EXPLORE_ROUTES } from "@/lib/platform/explore/links";
import { PAGE_MODULE_ROUTES, moduleForPagePath } from "@/lib/modules/routes";
import { config as middlewareConfig } from "@/middleware";

const mockRedirect = jest.fn((href: string) => {
	throw new Error(`NEXT_REDIRECT ${href}`);
});

jest.mock("next/navigation", () => ({ redirect: (href: string) => mockRedirect(href) }));
jest.mock("@/middleware/chain", () => ({ chain: () => () => null }));
jest.mock("@/middleware/check-agent-signer-host", () => ({ __esModule: true, default: () => null }));
jest.mock("@/middleware/check-auth", () => ({ __esModule: true, default: () => null }));
jest.mock("@/middleware/check-csrf", () => ({ __esModule: true, default: () => null }));
jest.mock("@/middleware/check-demo-account", () => ({ __esModule: true, default: () => null }));
jest.mock("@/middleware/check-portal-host", () => ({ __esModule: true, default: () => null }));
jest.mock("@/middleware/check-trust-host", () => ({ __esModule: true, default: () => null }));

type Page = (props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => Promise<unknown>;
const visit = async (page: Page, searchParams: Record<string, string | string[] | undefined> = {}) => {
	await expect(page({ searchParams: Promise.resolve(searchParams) })).rejects.toThrow("NEXT_REDIRECT");
	return mockRedirect.mock.calls.at(-1)?.[0];
};

beforeEach(() => mockRedirect.mockClear());

describe("old explorer pages", () => {
	it("send /logs to Explore on logs, every parameter kept", async () => {
		expect(await visit(LogsPage as Page, { logTrace: "ab12", services: "api", tr: "CUSTOM", selected: "77" })).toBe("/explore?source=logs&logTrace=ab12&services=api&tr=CUSTOM&selected=77");
	});

	it("send /logs/traces to Explore on spans, one row per request", async () => {
		expect(await visit(LogsTracesPage as Page, { selected: "s1", traceId: "t1" })).toBe("/explore?source=spans&view=traces&selected=s1&traceId=t1");
	});

	it("keep funnels and compare as Explore's tabs", async () => {
		expect(await visit(LogsTraceFunnelsPage as Page)).toBe("/explore/funnels");
		expect(await visit(LogsTraceComparePage as Page, { a: "t1", baseline: "typical" })).toBe("/explore/compare?a=t1&baseline=typical");
	});

	it("send Security's logs and traces to Security's own Explore", async () => {
		expect(await visit(SecurityLogsPage as Page, { selected: "77", q: "denied" })).toBe("/security/explore?source=logs&selected=77&q=denied");
		expect(await visit(SecurityTracesPage as Page, { selected: "s1" })).toBe("/security/explore?source=spans&view=traces&selected=s1");
	});

	it("send the Query page to Explore's Query tab", async () => {
		expect(await visit(TelemetryQueryPage as Page, { q: "abc" })).toBe("/explore/query?q=abc");
	});

	it("send each /telemetry tab where it went", async () => {
		expect(await visit(TelemetryPage as Page)).toBe("/explore?source=spans&view=spans");
		expect(await visit(TelemetryPage as Page, { tab: "spans", app: "orders" })).toBe("/explore?source=spans&view=spans&app=orders");
		expect(await visit(TelemetryPage as Page, { tab: "logs", logTrace: "ab 12" })).toBe("/explore?source=logs&logTrace=ab+12");
		expect(await visit(TelemetryPage as Page, { tab: "traces", selected: "s1" })).toBe("/explore?source=spans&view=traces&selected=s1");
		expect(await visit(TelemetryPage as Page, { tab: "exceptions" })).toBe("/explore/exceptions");
		expect(await visit(TelemetryPage as Page, { tab: "metrics", app: "x" })).toBe("/explore/metrics?app=x");
	});

	it("keeps the old requests page pointing at the trace explorer (which redirects on)", () => {
		expect(() => RequestsPage()).toThrow("NEXT_REDIRECT");
		expect(mockRedirect).toHaveBeenCalledWith("/logs/traces");
	});
});

describe("legacyExploreHref", () => {
	it("maps exactly the old paths, trailing slash or not", () => {
		expect(legacyExploreHref("/logs/")).toBe("/explore?source=logs");
		expect(legacyExploreHref("/logs/other")).toBeNull();
		expect(legacyExploreHref("/telemetry/traces/abc")).toBeNull();
		expect(legacyExploreHref("/constructor")).toBeNull();
	});

	it("keeps a repeated parameter, uses the first tab, and lets the new source win", () => {
		expect(telemetryHubHref({ tab: ["logs", "metrics"], services: ["a", "b"], q: undefined })).toBe("/explore?source=logs&services=a&services=b");
		expect(telemetryHubHref({ tab: "sessions" })).toBe("/explore?source=spans&view=traces");
		expect(telemetryHubHref({ tab: "coding_users", app: "x" })).toBe("/explore?source=spans&view=traces&app=x");
		expect(legacyExploreHref("/logs", { source: "spans", view: "spans" })).toBe("/explore?source=logs");
	});

	it("reads the source and spans view, falling back to the defaults", () => {
		expect(parseExploreSource("logs")).toBe("logs");
		expect(parseExploreSource(["spans", "logs"])).toBe("spans");
		expect(parseExploreSource("<script>")).toBe("both");
		expect(parseExploreSource(null)).toBe("both");
		expect(parseExploreSpanView("spans")).toBe("spans");
		expect(parseExploreSpanView("x")).toBe("traces");
		expect(exploreHref("/explore", "both", { view: "spans", tr: "7D" })).toBe("/explore?source=both&tr=7D");
	});

	it("every new page is gated, behind the login middleware, and every old one still is", () => {
		for (const path of ["/explore", "/explore/funnels", "/explore/compare", "/explore/exceptions", "/explore/metrics", "/explore/query"]) {
			expect(moduleForPagePath(path)).toBe("observability");
		}
		expect(moduleForPagePath("/security/explore")).toBe("security");
		expect(PAGE_MODULE_ROUTES.some((r) => r.path === "/explore")).toBe(true);
		const matcher = middlewareConfig.matcher as string[];
		expect(matcher).toEqual(expect.arrayContaining(["/explore", "/explore/:path*", "/logs", "/logs/:path*", "/telemetry", "/telemetry/:path*", "/security/:path*"]));
		expect(Object.keys(LEGACY_EXPLORE_ROUTES).sort()).toEqual(["/logs", "/logs/traces", "/logs/traces/compare", "/logs/traces/funnels", "/security/logs", "/security/traces", "/telemetry", "/telemetry/query"]);
	});
});
