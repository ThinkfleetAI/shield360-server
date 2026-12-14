/**
 * @jest-environment node
 *
 * SHIELD: data lineage — flows are rebuilt from each origin's aggregate rows
 * with the right source, consumer and destination, classifications, counts,
 * outcomes and times; filters, the graph and the summary agree; windows and
 * filters from a query string are validated; and nothing but identifiers,
 * classifications and counts survives into a flow.
 */
import {
	accessFlows,
	buildGraph,
	buildReport,
	filterFlows,
	guardFlows,
	guardRefs,
	isoTime,
	mergeFlows,
	summarise,
	toolCallFlows,
	traceFlows,
	type AccessRecordRow,
	type GuardFlowRow,
} from "@/lib/platform/data-lineage/derive";
import { classOfKind, nodeId, parseLineageFilters, parseLineageWindow, parseNodeId, type LineageFlow } from "@/lib/platform/data-lineage/types";
import type { DictionaryTable } from "@/lib/platform/data-gateway/types";

const guardRow = (patch: Partial<GuardFlowRow> = {}): GuardFlowRow => ({
	source: "extension",
	target: "prompt",
	client: "chatgpt",
	model: "",
	events: 10,
	allowed: 2,
	warned: 3,
	redacted: 1,
	blocked: 4,
	people: 3,
	first_seen: "2026-10-01 09:00:00.000",
	last_seen: "2026-10-05 17:30:00.000",
	...patch,
});

const dictionary: DictionaryTable[] = [
	{
		id: "t1",
		tableName: "customers",
		description: "",
		owner: "",
		updatedAt: null,
		columns: [
			{ name: "email", type: "String", dataClass: "pii", suggestedClass: "pii", confirmed: true, description: "" },
			{ name: "region", type: "String", dataClass: "customer", suggestedClass: "customer", confirmed: true, description: "" },
			{ name: "balance", type: "Float64", dataClass: "financial", suggestedClass: "financial", confirmed: true, description: "" },
		],
	},
];

const record = (patch: Partial<AccessRecordRow> = {}): AccessRecordRow => ({
	principalId: "agent_1",
	principalName: "Support bot",
	channel: "mcp",
	tableName: "customers",
	fieldsClear: ["region"],
	fieldsMasked: [],
	fieldsDenied: [],
	rowCount: 5,
	outcome: "ok",
	createdAt: new Date("2026-10-02T10:00:00.000Z"),
	...patch,
});

describe("guard decisions", () => {
	it("trace browser prompts to the people behind the browser and the AI site, with kinds, classes and outcomes", () => {
		const [flow] = guardFlows(
			[guardRow()],
			[
				{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "email", events: 6 },
				{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "api_key", events: 2 },
			]
		);
		expect(flow).toMatchObject({
			origin: "guard",
			source: { type: "channel", name: "extension/prompt" },
			consumer: { type: "ai_tool", name: "extension" },
			destination: { type: "ai_service", name: "chatgpt" },
			kinds: { email: 6, api_key: 2 },
			classes: ["pii", "secret"],
			events: 10,
			people: 3,
			outcomes: { allowed: 2, warned: 3, masked: 1, blocked: 4, error: 0 },
			firstSeen: "2026-10-01T09:00:00.000Z",
			lastSeen: "2026-10-05T17:30:00.000Z",
		});
	});

	it("name the coding agent or app as the consumer and the model as the destination when one is recorded", () => {
		expect(guardRefs({ source: "coding_agent", target: "file", client: "claude-code", model: "" })).toEqual({
			source: { type: "channel", name: "coding_agent/file" },
			consumer: { type: "ai_tool", name: "claude-code" },
			destination: null,
		});
		expect(guardRefs({ source: "sdk", target: "preflight", client: "billing-api", model: "gpt-4o" })).toEqual({
			source: { type: "channel", name: "sdk/preflight" },
			consumer: { type: "app", name: "billing-api" },
			destination: { type: "model", name: "gpt-4o" },
		});
		expect(guardRefs({ source: "proxy", target: "prompt", client: "openai-api", model: "" }).destination).toEqual({ type: "ai_service", name: "openai-api" });
		expect(guardRefs({ source: "forged", target: "", client: "", model: "" }).source).toEqual({ type: "channel", name: "other/prompt" });
	});

	it("drop malformed kinds rather than carry them", () => {
		const [flow] = guardFlows([guardRow()], [{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "Bad Kind; DROP", events: 1 }]);
		expect(flow.kinds).toEqual({});
		expect(flow.classes).toEqual([]);
	});
});

describe("MCP gateway tool calls", () => {
	it("run from the connected system through the agent to the tool, redacted results counted as masked", () => {
		const [flow] = toolCallFlows(
			[
				{ agent_id: "a1", agent_name: "Ops agent", tool: "crm.search", resource_kind: "tool_resource", resource_id: "r1", events: 10, ok: 7, redacted: 2, denied: 2, errors: 1, first_seen: "2026-10-01 00:00:00", last_seen: "2026-10-03 00:00:00" },
			],
			new Map([["r1", "Salesforce MCP"]])
		);
		expect(flow).toMatchObject({
			origin: "mcp_gateway",
			source: { type: "connected_system", name: "Salesforce MCP" },
			consumer: { type: "agent", name: "Ops agent" },
			destination: { type: "mcp_tool", name: "crm.search" },
			outcomes: { allowed: 5, masked: 2, blocked: 2, error: 1, warned: 0 },
			events: 10,
		});
	});

	it("never show another environment's resource name: an id it does not know stays an id", () => {
		const [flow] = toolCallFlows(
			[{ agent_id: "a1", agent_name: "", tool: "x", resource_kind: "tool_resource", resource_id: "other_env_res", events: 1, ok: 1, redacted: 0, denied: 0, errors: 0, first_seen: "", last_seen: "" }],
			new Map()
		);
		expect(flow.source).toEqual({ type: "connected_system", name: "other_env_res" });
		expect(flow.consumer).toEqual({ type: "agent", name: "a1" });
	});
});

describe("data gateway access records", () => {
	it("classify each governed read by the dictionary's classes of the fields asked for, and fold reads of one table by one agent", () => {
		const flows = accessFlows(
			[
				record(),
				record({ fieldsClear: ["region"], fieldsMasked: ["email"], rowCount: 3, createdAt: new Date("2026-10-04T10:00:00.000Z") }),
				record({ outcome: "denied", fieldsClear: [], fieldsDenied: ["balance"], rowCount: 0 }),
				record({ channel: "try_it" }),
			],
			dictionary
		);
		const mcp = flows.find((f) => f.destination?.name === "data.query")!;
		expect(mcp).toMatchObject({
			source: { type: "dataset", name: "customers" },
			consumer: { type: "agent", name: "Support bot" },
			classes: ["customer", "financial", "pii"],
			events: 3,
			rows: 8,
			outcomes: { allowed: 1, masked: 1, blocked: 1, warned: 0, error: 0 },
			firstSeen: "2026-10-02T10:00:00.000Z",
			lastSeen: "2026-10-04T10:00:00.000Z",
		});
		expect(flows.find((f) => f.destination?.type === "output")).toMatchObject({ destination: { type: "output", name: "try_it" }, events: 1 });
	});
});

describe("traces", () => {
	it("read databases as sources and models and tools as destinations, unclassified", () => {
		const flows = traceFlows([
			{ app: "checkout", kind: "database", target: "postgresql/orders", provider: "", events: 4, errors: 0, first_seen: "", last_seen: "" },
			{ app: "checkout", kind: "model", target: "gpt-4o", provider: "openai", events: 9, errors: 1, first_seen: "", last_seen: "" },
			{ app: "checkout", kind: "tool", target: "lookup_order", provider: "", events: 2, errors: 0, first_seen: "", last_seen: "" },
			{ app: "checkout", kind: "host", target: "api.example", provider: "", events: 2, errors: 0, first_seen: "", last_seen: "" },
		]);
		expect(flows.map((f) => [f.source && nodeId(f.source), nodeId(f.consumer), f.destination && nodeId(f.destination)])).toEqual([
			["database:postgresql/orders", "app:checkout", null],
			[null, "app:checkout", "model:openai/gpt-4o"],
			[null, "app:checkout", "mcp_tool:lookup_order"],
		]);
		expect(flows[1].outcomes).toMatchObject({ allowed: 8, error: 1 });
		expect(flows.every((f) => !f.classes.length && !Object.keys(f.kinds).length)).toBe(true);
	});
});

describe("minimisation", () => {
	it("keeps no field beyond identifiers, classifications, counts and times, whatever a row carries", () => {
		const poisoned = { ...guardRow(), subject: "cat ~/.aws/credentials AKIA1234567890ABCD", findings: '[{"kind":"api_key","masked":"AKIA…"}]', prompt: "my ssn is 123-45-6789" } as GuardFlowRow;
		const flows = [
			...guardFlows([poisoned], []),
			...accessFlows([{ ...record(), purpose: "SECRET PURPOSE", reason: "row value 42", filterFields: ["email"] } as AccessRecordRow], dictionary),
		];
		const text = JSON.stringify(flows);
		for (const leaked of ["AKIA", "123-45-6789", "SECRET PURPOSE", "row value", "\"subject\"", "\"findings\"", "\"prompt\"", "\"purpose\"", "\"filterFields\""]) expect(text).not.toContain(leaked);
		const keys = new Set(flows.flatMap((f) => Object.keys(f)));
		expect(Array.from(keys).sort()).toEqual(["classes", "consumer", "destination", "events", "firstSeen", "id", "kinds", "lastSeen", "origin", "outcomes", "people", "rows", "source"]);
	});
});

describe("merging, filtering, graph and summary", () => {
	const flows: LineageFlow[] = [
		...guardFlows([guardRow()], [{ source: "extension", target: "prompt", client: "chatgpt", model: "", kind: "email", events: 6 }]),
		...accessFlows([record({ fieldsMasked: ["email"] })], dictionary),
		...traceFlows([{ app: "checkout", kind: "model", target: "gpt-4o", provider: "openai", events: 50, errors: 0, first_seen: "", last_seen: "" }]),
	];

	it("merge flows of one id: counts add, people take the larger, times widen", () => {
		const [a] = guardFlows([guardRow({ people: 3, events: 1, first_seen: "2026-10-02 00:00:00" })], []);
		const [b] = guardFlows([guardRow({ people: 5, events: 2, last_seen: "2026-10-09 00:00:00" })], []);
		const [merged] = mergeFlows([a, b]);
		expect(merged).toMatchObject({ events: 3, people: 5, firstSeen: "2026-10-01T09:00:00.000Z", lastSeen: "2026-10-09T00:00:00.000Z" });
	});

	it("filter by source, consumer, destination, classification and origin", () => {
		expect(filterFlows(flows, { classification: "pii" }).map((f) => f.origin).sort()).toEqual(["data_gateway", "guard"]);
		expect(filterFlows(flows, { classification: "email" }).map((f) => f.origin)).toEqual(["guard"]);
		expect(filterFlows(flows, { classification: "unclassified" }).map((f) => f.origin)).toEqual(["traces"]);
		expect(filterFlows(flows, { consumer: "agent:Support bot" })).toHaveLength(1);
		expect(filterFlows(flows, { source: "dataset:customers", consumer: "app:checkout" })).toHaveLength(0);
		expect(filterFlows(flows, { destination: "model:openai/gpt-4o" })).toHaveLength(1);
		expect(filterFlows(flows, { origin: "guard" })).toHaveLength(1);
	});

	it("draw one node per role and name, and mark lines that carried classified data", () => {
		const { nodes, links } = buildGraph(flows);
		expect(nodes.filter((n) => n.role === "consumer").map((n) => n.name).sort()).toEqual(["Support bot", "checkout", "extension"]);
		expect(links.find((l) => l.from === "source/dataset:customers")).toMatchObject({ to: "consumer/agent:Support bot", sensitive: true });
		expect(links.find((l) => l.from === "consumer/app:checkout")).toMatchObject({ to: "destination/model:openai/gpt-4o", sensitive: false });
	});

	it("summarize counts, sensitive flows and events by classification", () => {
		const s = summarise(flows);
		expect(s).toMatchObject({ flows: 3, events: 61, sensitiveFlows: 2, consumers: 3, byOrigin: { guard: 1, data_gateway: 1, traces: 1, mcp_gateway: 0 } });
		expect(s.byClassification.find((c) => c.key === "email" && c.family === "kind")).toEqual({ key: "email", family: "kind", flows: 1, events: 6 });
	});

	it("keep the busiest flows, say when it truncated, and list every option seen", () => {
		const report = buildReport(flows, { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-10T00:00:00Z") }, {}, ["mcp_gateway"], 2);
		expect(report.flows.map((f) => f.origin)).toEqual(["traces", "guard"]);
		expect(report.truncated).toBe(true);
		expect(report.summary.flows).toBe(3);
		expect(report.unavailable).toEqual(["mcp_gateway"]);
		expect(report.options.classifications).toEqual(["customer", "email", "pii"]);
	});
});

describe("query parameters", () => {
	const now = new Date("2026-10-14T00:00:00.000Z");
	it("accept 1 to 92 days or a bounded from/to, and refuse anything else", () => {
		expect(parseLineageWindow(new URLSearchParams(""), now)).toEqual({ ok: true, window: { start: new Date("2026-09-14T00:00:00.000Z"), end: now } });
		expect(parseLineageWindow(new URLSearchParams("period=7d"), now)).toEqual({ ok: true, window: { start: new Date("2026-10-07T00:00:00.000Z"), end: now } });
		for (const bad of ["period=0d", "period=93d", "period=week", "from=2026-01-01", "from=2026-10-02&to=2026-10-01", "from=x&to=y", "from=2026-01-01&to=2026-10-01"]) {
			expect(parseLineageWindow(new URLSearchParams(bad), now).ok).toBe(false);
		}
	});

	it("keep only well-formed filters", () => {
		expect(parseLineageFilters(new URLSearchParams("source=dataset:customers&consumer=nope&classification=pii&origin=guard&destination=model:x"))).toEqual({
			source: "dataset:customers",
			classification: "pii",
			origin: "guard",
			destination: "model:x",
		});
		expect(parseLineageFilters(new URLSearchParams("classification=DROP TABLE&origin=evil&source=unknown_type:x"))).toEqual({});
		expect(parseNodeId("agent:a:b")).toEqual({ type: "agent", name: "a:b" });
		expect(parseNodeId("x".repeat(400))).toBeNull();
	});

	it("map kinds to the dictionary's classes", () => {
		expect([classOfKind("email"), classOfKind("iban"), classOfKind("api_key"), classOfKind("custom_kind")]).toEqual(["pii", "financial", "secret", null]);
		expect(isoTime("2026-10-01 09:00:00")).toBe("2026-10-01T09:00:00.000Z");
		expect(isoTime("garbage")).toBe("");
	});
});
