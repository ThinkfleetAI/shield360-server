jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import {
	OTHER,
	browserOf,
	buildFlow,
	foldColumn,
	getVisibilityFlow,
	splitBrowserTime,
} from "@/lib/platform/collector/flow";

const collector = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-08T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") };

beforeEach(() => jest.clearAllMocks());

describe("folding a column", () => {
	it("keeps the largest and groups the rest as Other, without losing any value", () => {
		const rows = ["a", "b", "c", "d"].map((name, i) => ({ values: [name, "claude"], value: i + 1 }));
		const folded = foldColumn(rows, 0, 2);
		expect(folded.map((r) => r.values[0]).sort()).toEqual([OTHER, "c", "d"].sort());
		expect(folded.find((r) => r.values[0] === OTHER)!.value).toBe(3); // a(1) + b(2)
		expect(folded.reduce((s, r) => s + r.value, 0)).toBe(10);
	});
});

describe("building a Sankey", () => {
	it("keeps same-named nodes in different columns apart", () => {
		// A person and a tool both called "codex" are two nodes, not a loop.
		const flow = buildFlow("responses", ["person", "tool"], [{ values: ["codex", "codex"], value: 5 }]);
		expect(flow.nodes).toEqual([
			{ name: "codex", column: "person" },
			{ name: "codex", column: "tool" },
		]);
		expect(flow.links).toEqual([{ source: 0, target: 1, value: 5 }]);
	});

	it("merges links that share both ends and totals the rows", () => {
		const flow = buildFlow("tokens", ["person", "tool", "model"], [
			{ values: ["alice", "claude-code", "opus"], value: 10 },
			{ values: ["alice", "claude-code", "sonnet"], value: 5 },
			{ values: ["bob", "codex", "gpt-5"], value: 0 },
		]);
		const alice = flow.nodes.findIndex((n) => n.name === "alice");
		const tool = flow.nodes.findIndex((n) => n.name === "claude-code");
		expect(flow.links.find((l) => l.source === alice && l.target === tool)!.value).toBe(15);
		// A zero row would draw a node with nothing flowing through it.
		expect(flow.nodes.some((n) => n.name === "bob")).toBe(false);
		expect(flow.total).toBe(15);
	});
});

describe("reading the flow", () => {
	it("is scoped to the tenant and the person, and starts from their computers", async () => {
		collector.mockResolvedValue({ data: [{ a: "mbp-7", b: "claude-code", c: "opus", value: "3" }], err: null });
		const flow = await getVisibilityFlow(window, "db-1", "responses", { userName: "alice" });
		const { query } = collector.mock.calls[0][0];
		expect(query).toContain("database_config_id = 'db-1'");
		expect(query).toContain("user_name = 'alice'");
		expect(query).toContain("if(host_name = ''");
		expect(flow.columns).toEqual(["machine", "tool", "model"]);
		expect(flow.total).toBe(3);
	});

	it("flows time from people through applications to the websites in browsers", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => ({
			err: null,
			data: query.includes("browsing_visits")
				? [
						{ a: "ryan", browser: "chrome", site: "github.com", visits: "30" },
						{ a: "ryan", browser: "chrome", site: "gitlab.com", visits: "10" },
					]
				: query.includes("collector_usage")
					? [{ host: "mac", bucket: "2026-09-18 10:00:00", tool: "claude-code", model: "claude-opus-5", requests: "4" }]
					: [
							{ a: "ryan", host: "mac", bucket: "2026-09-18 10:00:00", app_id: "com.google.Chrome", app_name: "Google Chrome", hours: "2" },
							{ a: "ryan", host: "mac", bucket: "2026-09-18 10:00:00", app_id: "com.todesktop.230313mzl4w4u92", app_name: "Cursor", hours: "3" },
							{ a: "ryan", host: "mac", bucket: "2026-09-18 11:00:00", app_id: "com.todesktop.230313mzl4w4u92", app_name: "Cursor", hours: "1" },
							{ a: "ryan", host: "mac", bucket: "2026-09-18 10:00:00", app_id: "com.apple.MobileSMS", app_name: "Messages", hours: "0.5" },
						],
		}));
		const flow = await getVisibilityFlow(window, "db-1", "hours");
		expect(flow.columns).toEqual(["person", "app", "site"]);
		const name = (i: number) => flow.nodes[i].name;
		const links = flow.links.map((l) => [name(l.source), name(l.target), l.value]);
		expect(links).toEqual(
			expect.arrayContaining([
				["ryan", "Google Chrome", 2],
				["ryan", "Cursor", 4],
				["Google Chrome", "github.com", 1.5],
				["Google Chrome", "gitlab.com", 0.5],
				// An AI tool's app: its time goes to the model called in the same
				// ten minutes, and the rest is "No AI requests".
				["Cursor", "claude-opus-5", 3],
				["Cursor", "No AI requests", 1],
				// Neither: "Outside a browser", so it stays in the application column.
				["Messages", "Outside a browser", 0.5],
			])
		);
		expect(flow.total).toBe(6.5);
		for (const [{ query }] of collector.mock.calls) expect(query).toContain("database_config_id = 'db-1'");
	});

	it("flows visits from people through browsers to websites", async () => {
		collector.mockResolvedValue({
			data: [{ a: "ryan", browser: "chrome", site: "github.com", visits: "30" }],
			err: null,
		});
		const flow = await getVisibilityFlow(window, "db-1", "visits");
		expect(flow.columns).toEqual(["person", "browser", "site"]);
		expect(flow.nodes.map((n) => n.name)).toEqual(["ryan", "Google Chrome", "github.com"]);
		expect(flow.total).toBe(30);
	});
});

describe("apps and websites", () => {
	it("recognizes browsers by bundle id or executable, whatever the case", () => {
		expect(browserOf("com.google.Chrome")).toBe("chrome");
		expect(browserOf("msedge.exe")).toBe("edge");
		expect(browserOf("com.apple.Safari")).toBe("safari");
		expect(browserOf("com.todesktop.cursor")).toBeUndefined();
	});

	it("leaves a browser's time on the browser when it has no history", () => {
		expect(
			splitBrowserTime([{ a: "ryan", app_id: "com.google.chrome", app_name: "Google Chrome", value: 2 }], [])
		).toEqual([{ values: ["ryan", "Google Chrome", "Sites not recorded"], value: 2 }]);
	});

	it("does not give one person's browser time to another person's sites", () => {
		const rows = splitBrowserTime(
			[{ a: "ryan", app_id: "com.google.chrome", app_name: "Google Chrome", value: 2 }],
			[{ a: "sam", browser: "chrome", site: "github.com", visits: 5 }]
		);
		expect(rows).toEqual([{ values: ["ryan", "Google Chrome", "Sites not recorded"], value: 2 }]);
	});
});
