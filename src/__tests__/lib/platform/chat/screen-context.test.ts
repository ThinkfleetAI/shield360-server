import {
	describeScreen,
	parseScreenContext,
	screenFromLocation,
	screenLabel,
	screenToLocation,
} from "@/lib/platform/chat/screen-context";

// What Rex is told about the page the person asked from.

const codingSession = screenFromLocation(
	"/agents/edf4a311fbd09793?from=coding&tab=sessions&tr=24H&limit=25&offset=0&selected=b0c93315858fd778&traceId=704900d1c622c02006b5cb1a148f7266&services=claude-code"
)!;

describe("parseScreenContext", () => {
	it("keeps a path and its query string, nothing else", () => {
		expect(parseScreenContext({ path: "/costs", query: { tab: "spend", limit: "25" } })).toEqual({
			path: "/costs",
			query: { tab: "spend", limit: "25" },
		});
	});

	it("drops anything that is not an in-app location", () => {
		expect(parseScreenContext(null)).toBeNull();
		expect(parseScreenContext("/costs")).toBeNull();
		expect(parseScreenContext({ path: "costs" })).toBeNull();
		expect(parseScreenContext({ path: "//evil.example" })).toBeNull();
		expect(parseScreenContext({ path: "https://evil.example/" })).toBeNull();
		expect(parseScreenContext({ path: "/costs<script>" })).toBeNull();
		expect(parseScreenContext({ path: "/" + "a".repeat(600) })).toBeNull();
	});

	it("drops query keys and values it would not put in a prompt", () => {
		const parsed = parseScreenContext({
			path: "/costs",
			query: { "bad key": "x", ok: "y", empty: "", nested: { a: 1 }, long: "z".repeat(1000) },
		});
		expect(parsed).toEqual({ path: "/costs", query: { ok: "y", long: "z".repeat(512) } });
	});

	it("caps the number of parameters", () => {
		const query = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, "v"]));
		expect(Object.keys(parseScreenContext({ path: "/x", query })!.query)).toHaveLength(40);
	});
});

describe("locations", () => {
	it("round-trips a URL", () => {
		expect(screenToLocation(codingSession)).toContain("/agents/edf4a311fbd09793?from=coding");
		expect(screenFromLocation(screenToLocation(codingSession))).toEqual(codingSession);
	});

	it("refuses a location that is not a path", () => {
		expect(screenFromLocation("https://evil.example/agents")).toBeNull();
		expect(screenFromLocation("")).toBeNull();
	});
});

describe("screenLabel", () => {
	it("names the page the way the sidebar does, with the filters that matter", () => {
		expect(screenLabel(codingSession)).toBe("Coding agents › edf4a311fbd09793 · sessions · claude-code · 24H");
		expect(screenLabel({ path: "/costs", query: {} })).toBe("Costs");
		expect(screenLabel({ path: "/telemetry", query: { tab: "traces" } })).toBe("Telemetry · traces");
		expect(screenLabel({ path: "/", query: {} })).toBe("Home");
	});
});

describe("describeScreen", () => {
	it("tells the model the page, its ids, and which tool answers for it", () => {
		const text = describeScreen(codingSession);
		expect(text).toContain("## Current screen");
		expect(text).toContain("**Coding agents**");
		expect(text).toContain("agent id is `edf4a311fbd09793`");
		expect(text).toContain("selected span id: `b0c93315858fd778`");
		expect(text).toContain("trace id: `704900d1c622c02006b5cb1a148f7266`");
		expect(text).toContain("time range: `24H`");
		expect(text).toContain("get_coding_session");
		expect(text).toContain("analyze_trace");
		// Paging is noise.
		expect(text).not.toContain("limit");
		expect(text).not.toContain("offset");
	});

	it("still describes a page it has no entry for", () => {
		const text = describeScreen({ path: "/brand-new", query: { tab: "x" } });
		expect(text).toContain("The person is on /brand-new.");
		expect(text).toContain("tab: `x`");
	});

	it("tells the model what \"this\" means", () => {
		expect(describeScreen({ path: "/costs", query: {} })).toMatch(/they mean the screen above/);
	});
});
