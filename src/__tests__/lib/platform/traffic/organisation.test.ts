/**
 * @jest-environment node
 */
const mockFindMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { databaseConfigUser: { findMany: (...a: unknown[]) => mockFindMany(...a) } };
	},
}));
const mockQuery = jest.fn();
const mockRelease = jest.fn();
const mockPoolFor = jest.fn();
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({
	__esModule: true,
	default: (config: { id: string }) => {
		mockPoolFor(config.id);
		return {
			acquire: async () => ({ query: (args: unknown) => mockQuery(config.id, args) }),
			release: mockRelease,
		};
	},
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(() => {
		throw new Error("the organization map must not use the project-pinned collector");
	}),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/platform/agents/logger", () => ({
	agentsLogger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

import {
	aiProviderForHost,
	liveTargetKind,
	buildComputerDevicesQuery,
	buildComputerNetworkQuery,
	buildComputerSitesQuery,
	buildComputerUsageEventsQuery,
	buildComputerUsageQuery,
	getOrganisationTraffic,
	LIVE_LIMITS,
	mergeOrganisationTraffic,
	organisationTrafficSources,
	type SourceResult,
	type TrafficSource,
} from "@/lib/platform/traffic/organisation";

function link(id: string, projectId: string, projectName: string, organisationId = "org-1", environment = "production") {
	return {
		databaseConfig: {
			id,
			environment,
			host: "ch",
			port: "8123",
			database: `shield360_t_${projectId}`,
			username: "u",
			project: { id: projectId, name: projectName, organisationId },
		},
	};
}

function source(id: string, projectId: string, projectName: string, isCurrentProject = false): TrafficSource {
	return { id, projectId, projectName, environment: "production", isCurrentProject, config: { id } as never };
}

function edgeRow(service: string, kind: string, target: string, calls: number, extra: Record<string, unknown> = {}) {
	return {
		service,
		environment: "production",
		cluster: "",
		collector_id: "",
		host_name: "",
		kind,
		target,
		provider: "",
		calls,
		errors: 0,
		p50_ms: 10,
		input_tokens: 0,
		output_tokens: 0,
		cost: 0,
		first_ms: 1,
		last_ms: 2,
		...extra,
	};
}

beforeEach(() => {
	mockFindMany.mockReset();
	mockQuery.mockReset();
	mockRelease.mockReset();
	mockPoolFor.mockReset();
});

describe("organisationTrafficSources", () => {
	it("asks only for configs the person holds, in projects they belong to, in their organization", async () => {
		mockFindMany.mockResolvedValue([]);
		await organisationTrafficSources({ userId: "u-1", organisationId: "org-1" });
		expect(mockFindMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					userId: "u-1",
					databaseConfig: { project: { organisationId: "org-1", members: { some: { userId: "u-1" } } } },
				},
			})
		);
	});

	it("drops any row from another organization even if the query returned it", async () => {
		mockFindMany.mockResolvedValue([link("db-a", "p-a", "Alpha"), link("db-x", "p-x", "Other org", "org-2")]);
		const sources = await organisationTrafficSources({ userId: "u-1", organisationId: "org-1" });
		expect(sources.map((s) => s.id)).toEqual(["db-a"]);
	});

	it("drops configs with no project, de-duplicates, and marks the current project", async () => {
		mockFindMany.mockResolvedValue([
			link("db-b", "p-b", "Beta"),
			{ databaseConfig: { id: "db-orphan", environment: "production", project: null } },
			link("db-a", "p-a", "Alpha"),
			link("db-a", "p-a", "Alpha"),
		]);
		const sources = await organisationTrafficSources({ userId: "u-1", organisationId: "org-1", currentProjectId: "p-b" });
		expect(sources.map((s) => [s.id, s.isCurrentProject])).toEqual([
			["db-a", false],
			["db-b", true],
		]);
		expect((sources[0].config as unknown as Record<string, unknown>).project).toBeUndefined();
	});
});

describe("getOrganisationTraffic", () => {
	it("reads each listed database once through its own pool, read-only, and nothing else", async () => {
		mockQuery.mockImplementation(async (id: string, args: { query: string }) => ({
			json: async () => (args.query.includes("GROUP BY") ? [edgeRow(`bot-${id}`, "model", "gpt-4o", 2)] : []),
		}));
		const traffic = await getOrganisationTraffic([source("db-a", "p-a", "Alpha"), source("db-b", "p-b", "Beta")], "5m");
		expect(new Set(mockPoolFor.mock.calls.map((c) => c[0]))).toEqual(new Set(["db-a", "db-b"]));
		for (const [, args] of mockQuery.mock.calls) {
			// Read-only, and stopped on the server once the page stops waiting.
			expect(args.clickhouse_settings).toEqual({ readonly: "1", max_execution_time: 8 });
			expect(args.abort_signal).toBeInstanceOf(AbortSignal);
		}
		expect(mockRelease).toHaveBeenCalledTimes(mockQuery.mock.calls.length);
		expect(traffic.agents.map((a) => a.service).sort()).toEqual(["bot-db-a", "bot-db-b"]);
		expect(traffic.sources.every((s) => s.ok)).toBe(true);
	});

	it("reports a failing database without failing the page", async () => {
		mockQuery.mockImplementation(async (id: string) => {
			if (id === "db-b") throw new Error("connection refused");
			return { json: async () => [] };
		});
		const traffic = await getOrganisationTraffic([source("db-a", "p-a", "Alpha"), source("db-b", "p-b", "Beta")], "1m");
		expect(traffic.sources.map((s) => [s.id, s.ok])).toEqual([
			["db-a", true],
			["db-b", false],
		]);
	});

	it("still draws the map when only the detail reads fail, and marks the database incomplete", async () => {
		mockQuery.mockImplementation(async (id: string, args: { query: string }) => {
			if (args.query.includes("GROUP BY service, environment")) return { json: async () => [edgeRow("bot", "model", "gpt-4o", 2)] };
			throw new Error("Code: 159. DB::Exception: Timeout exceeded. (TIMEOUT_EXCEEDED)");
		});
		const traffic = await getOrganisationTraffic([source("db-a", "p-a", "Alpha")], "7d", { includeComputers: true });
		expect(traffic.sources.map((s) => [s.ok, s.partial])).toEqual([[true, true]]);
		expect(traffic.agents.map((a) => a.service)).toEqual(["bot"]);
		expect(traffic.events).toEqual([]);
	});

	it("reports the database unavailable when the map's own edges fail", async () => {
		mockQuery.mockImplementation(async (id: string, args: { query: string }) => {
			if (args.query.includes("GROUP BY service, environment")) throw new Error("Code: 241. DB::Exception: Memory limit exceeded");
			return { json: async () => [] };
		});
		const traffic = await getOrganisationTraffic([source("db-a", "p-a", "Alpha")], "7d");
		expect(traffic.sources.map((s) => [s.ok, s.partial])).toEqual([[false, false]]);
	});

	it("cancels a read that outlives the window's deadline", async () => {
		jest.useFakeTimers();
		try {
			let seen: AbortSignal | undefined;
			mockQuery.mockImplementation((id: string, args: { query: string; abort_signal: AbortSignal }) => {
				if (args.query.includes("GROUP BY service, environment")) return Promise.resolve({ json: async () => [] });
				seen = args.abort_signal;
				return new Promise(() => undefined);
			});
			const pending = getOrganisationTraffic([source("db-a", "p-a", "Alpha")], "7d");
			await jest.advanceTimersByTimeAsync(30_000);
			const traffic = await pending;
			expect(seen?.aborted).toBe(true);
			expect(traffic.sources.map((s) => [s.ok, s.partial])).toEqual([[true, true]]);
		} finally {
			jest.useRealTimers();
		}
	});

	it("treats a database with no trace table yet as empty, not failed", async () => {
		mockQuery.mockRejectedValue(new Error("Code: 60. DB::Exception: Table otel_traces does not exist. (UNKNOWN_TABLE)"));
		const traffic = await getOrganisationTraffic([source("db-a", "p-a", "Alpha")], "1m");
		expect(traffic.sources[0].ok).toBe(true);
	});
});

describe("mergeOrganisationTraffic", () => {
	const alpha = source("db-a", "p-a", "Alpha", true);
	const beta = source("db-b", "p-b", "Beta");

	it("keeps agents per project and merges shared targets across projects", () => {
		const results: SourceResult[] = [
			{ source: alpha, ok: true, edges: [edgeRow("support-bot", "model", "gpt-4o", 3, { cost: 0.5 })] as never, events: [] },
			{ source: beta, ok: true, edges: [edgeRow("support-bot", "model", "gpt-4o", 2, { cost: 0.25 })] as never, events: [] },
		];
		const out = mergeOrganisationTraffic(results, "5m");
		expect(out.agents).toHaveLength(2);
		expect(out.targets).toHaveLength(1);
		expect(out.targets[0]).toMatchObject({ id: "model:gpt-4o", calls: 5, cost: 0.75 });
		expect(out.edges).toHaveLength(2);
		expect(out.agents.find((a) => a.projectId === "p-a")).toMatchObject({
			isCurrentProject: true,
			agentKey: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
	});

	it("draws a call to another visible agent to that agent's node, same project first", () => {
		const results: SourceResult[] = [
			{ source: alpha, ok: true, edges: [edgeRow("router", "agent", "billing", 4), edgeRow("billing", "model", "m", 1)] as never, events: [] },
			{ source: beta, ok: true, edges: [edgeRow("billing", "model", "m", 1)] as never, events: [] },
		];
		const out = mergeOrganisationTraffic(results, "5m");
		const handoff = out.edges.find((e) => e.kind === "agent")!;
		expect(handoff.to).toBe("agent:db-a:production:billing");
		expect(out.targets.some((t) => t.kind === "agent")).toBe(false);
	});

	it("keeps an unknown peer agent as a plain target and ignores self-calls", () => {
		const results: SourceResult[] = [
			{ source: alpha, ok: true, edges: [edgeRow("router", "agent", "external-crm", 1), edgeRow("router", "agent", "router", 9)] as never, events: [] },
		];
		const out = mergeOrganisationTraffic(results, "5m");
		expect(out.targets.map((t) => t.id)).toEqual(["agent:external-crm"]);
		expect(out.edges).toHaveLength(1);
	});

	it("folds quiet targets and redirects their edges and events to the fold", () => {
		const rows = ["a", "b", "c", "d"].map((h, i) => edgeRow("bot", "host", h, 10 - i));
		const results: SourceResult[] = [
			{
				source: alpha,
				ok: true,
				edges: rows as never,
				events: [
					{ ts_ms: 5, service: "bot", environment: "production", cluster: "", collector_id: "", host_name: "", kind: "host", target: "d", span_name: "GET", trace_id: "t", span_id: "s", is_error: 0 },
				] as never,
			},
		];
		const out = mergeOrganisationTraffic(results, "5m", { perKind: 3 });
		expect(out.targets.map((t) => t.id)).toEqual(["host:a", "host:b", "host:__other__"]);
		const fold = out.edges.find((e) => e.to === "host:__other__")!;
		expect(fold.calls).toBe(8 + 7);
		expect(out.events[0].to).toBe("host:__other__");
		expect(out.events[0].from).toBe("agent:db-a:production:bot");
	});
});

describe("computers", () => {
	const alpha = source("db-a", "p-a", "Alpha", true);

	it("scopes every collector query to the source's own tenant", () => {
		for (const q of [
			buildComputerUsageQuery("db-a", 300),
			buildComputerUsageEventsQuery("db-a", 300, 10),
			buildComputerSitesQuery("db-a", 300),
			buildComputerNetworkQuery("db-a", 300),
			buildComputerDevicesQuery("db-a"),
		]) {
			expect(q).toContain("database_config_id = 'db-a'");
		}
	});

	it("refuses to build a collector query for a malformed tenant", () => {
		expect(() => buildComputerUsageQuery("x' OR 1=1 --", 300)).toThrow();
	});

	it("does not read collector tables unless asked", async () => {
		mockQuery.mockResolvedValue({ json: async () => [] });
		await getOrganisationTraffic([alpha], "5m");
		const queries = mockQuery.mock.calls.map((c) => c[1].query as string);
		expect(queries.some((q) => q.includes("shield360_collector_"))).toBe(false);
		await getOrganisationTraffic([alpha], "5m", { includeComputers: true });
		const after = mockQuery.mock.calls.map((c) => c[1].query as string);
		expect(after.filter((q) => q.includes("shield360_collector_")).length).toBe(5);
	});

	it("draws Windows and macOS machines as origins, from spans, usage, sites and network", () => {
		const results: SourceResult[] = [
			{
				source: alpha,
				ok: true,
				edges: [edgeRow("claude-code", "tool", "github.create_pr", 2, { collector_id: "c-mac", host_name: "ryans-mbp" })] as never,
				events: [],
				devices: [
					{ collector_id: "c-mac", host_name: "ryans-mbp", os_type: "darwin", user_name: "ryan" },
					{ collector_id: "c-win", host_name: "DESKTOP-7", os_type: "windows", user_name: "sam" },
				],
				usage: [
					{ collector_id: "c-mac", host_name: "ryans-mbp", tool: "claude-code", model: "claude-sonnet-5", calls: 4, input_tokens: 100, output_tokens: 10, last_ms: 9 },
					{ collector_id: "c-win", host_name: "DESKTOP-7", os_type: "windows", tool: "cursor", model: "", calls: 1, input_tokens: 0, output_tokens: 0, last_ms: 9 },
				],
				sites: [{ collector_id: "c-win", host_name: "DESKTOP-7", service: "ChatGPT", seconds: 180, last_ms: 9 }],
				network: [{ collector_id: "c-win", host_name: "DESKTOP-7", provider: "openai", processes: ["python.exe"], last_ms: 9 }],
				usageEvents: [{ ts_ms: 8, collector_id: "c-mac", host_name: "ryans-mbp", tool: "claude-code", model: "claude-sonnet-5", record_id: "r1" }],
			},
		];
		const out = mergeOrganisationTraffic(results, "15m", { includesComputers: true });
		const mac = out.agents.find((a) => a.id === "computer:db-a:c-mac")!;
		const win = out.agents.find((a) => a.id === "computer:db-a:c-win")!;
		expect(mac).toMatchObject({ origin: "computer", os: "darwin", userName: "ryan", service: "ryans-mbp", calls: 6 });
		expect(win).toMatchObject({ origin: "computer", os: "windows", userName: "sam" });
		expect(out.agents.some((a) => a.origin === "agent")).toBe(false);
		const ids = out.edges.map((e) => `${e.from}->${e.to}`).sort();
		expect(ids).toEqual(
			[
				"computer:db-a:c-mac->tool:github.create_pr",
				"computer:db-a:c-mac->model:claude-sonnet-5",
				"computer:db-a:c-win->service:cursor",
				"computer:db-a:c-win->service:ChatGPT",
				"computer:db-a:c-win->service:api.openai.com",
			].sort()
		);
		expect(out.edges.find((e) => e.to === "model:claude-sonnet-5")!.via).toEqual(["claude-code"]);
		expect(out.edges.find((e) => e.to === "service:api.openai.com")!.via).toEqual(["python.exe"]);
		expect(out.edges.find((e) => e.to === "service:ChatGPT")!.seconds).toBe(180);
		expect(out.events[0]).toMatchObject({ from: "computer:db-a:c-mac", to: "model:claude-sonnet-5", origin: "computer" });
	});

	it("keeps a feed short and a replay long", () => {
		const events = Array.from({ length: 100 }, (_, i) => ({
			ts_ms: i, service: "bot", environment: "production", cluster: "", collector_id: "", host_name: "",
			kind: "model", target: "m", span_name: "chat", trace_id: "t", span_id: `s${i}`, is_error: 0,
		}));
		const results: SourceResult[] = [{ source: alpha, ok: true, edges: [edgeRow("bot", "model", "m", 100)] as never, events: events as never }];
		expect(mergeOrganisationTraffic(results, "5m").events).toHaveLength(LIVE_LIMITS.events);
		const replay = mergeOrganisationTraffic(results, "5m", { replay: true });
		expect(replay.events).toHaveLength(100);
		expect(replay.replay).toBe(true);
	});

	it("asks for replay-sized batches of calls per database", async () => {
		mockQuery.mockResolvedValue({ json: async () => [] });
		await getOrganisationTraffic([alpha], "1h", { replay: true });
		const events = mockQuery.mock.calls.map((c) => c[1].query as string).find((q) => q.includes("ORDER BY Timestamp DESC"))!;
		expect(events).toContain(`LIMIT ${LIVE_LIMITS.replayEventsPerSource}`);
		expect(events).toContain("INTERVAL 3600 SECOND");
	});
});

describe("violations and fan-out", () => {
	const alpha = source("db-a", "p-a", "Alpha", true);

	it("puts a finding on its agent and connection", () => {
		const out = mergeOrganisationTraffic(
			[
				{
					source: alpha,
					ok: true,
					edges: [edgeRow("dashful", "model", "gpt-5.5", 3)] as never,
					events: [],
					findings: [
						{ ts_ms: 5, span_id: "s1", category: "credential", severity: "critical", service: "dashful", environment: "production", cluster: "", collector_id: "", host_name: "", targets: [["model", "gpt-5.5"]] },
						{ ts_ms: 4, span_id: "s2", category: "email", severity: "warning" },
					] as never,
				},
			],
			"5m"
		);
		expect(out.violations[0]).toMatchObject({ source: "sensitive_data", from: "agent:db-a:production:dashful", to: "model:gpt-5.5", spanId: "s1" });
		// A finding whose span is gone still counts, with nowhere on the map to sit.
		expect(out.violations[1]).toMatchObject({ from: "", to: "" });
	});

	it("caps branches per target and drops a lone model operation", () => {
		const rows = [
			...Array.from({ length: 12 }, (_, i) => ({ kind: "tool", target: "Bash", l1: `prog${i}`, l2: `prog${i} --x`, calls: 20 - i, errors: 0 })),
			{ kind: "model", target: "gpt-5.5", l1: "chat", l2: "", calls: 5, errors: 0 },
		];
		const out = mergeOrganisationTraffic(
			[{ source: alpha, ok: true, edges: [edgeRow("bot", "tool", "Bash", 50), edgeRow("bot", "model", "gpt-5.5", 5)] as never, events: [], fanout: rows as never }],
			"5m"
		);
		expect(out.fanout.filter((f) => f.parentId === "tool:Bash")).toHaveLength(8);
		expect(out.fanout.filter((f) => f.level === 2).every((f) => out.fanout.some((p) => p.id === f.parentId))).toBe(true);
		expect(out.fanout.some((f) => f.parentId === "model:gpt-5.5")).toBe(false);
	});
});

// SHIELD: the counters, the map and the activity feed read the same calls.
describe("counters, map and feed agree", () => {
	const alpha = source("db-a", "p-a", "Alpha", true);
	const ev = (span_id: string, kind: string, target: string, service = "support-bot") => ({
		ts_ms: 5, service, environment: "production", cluster: "", collector_id: "", host_name: "",
		kind, target, span_name: "chat", span_id, is_error: 0,
	});
	const results = (): SourceResult[] => [
		{
			source: alpha,
			ok: true,
			edges: [
				edgeRow("support-bot", "model", "gpt-4o", 2, { cost: 0.01, provider: "openai" }),
				edgeRow("support-bot", "host", "api.anthropic.com", 1),
			] as never,
			events: [ev("s1", "model", "gpt-4o"), ev("s2", "model", "gpt-4o"), ev("s3", "host", "api.anthropic.com")] as never,
			devices: [{ collector_id: "c-win", host_name: "NWD-WIN-008", os_type: "windows", user_name: "sam" }],
			usage: [{ collector_id: "c-win", host_name: "NWD-WIN-008", tool: "chatgpt-desktop", model: "gpt-4o-mini", calls: 1, input_tokens: 10, output_tokens: 5, last_ms: 9 }],
			usageEvents: [{ ts_ms: 6, collector_id: "c-win", host_name: "NWD-WIN-008", tool: "chatgpt-desktop", model: "gpt-4o-mini", record_id: "r1" }],
			// A long-running script: its observation counts 1,744 samples since it was first seen.
			network: [{ collector_id: "c-win", host_name: "NWD-WIN-008", provider: "openai", processes: ["python3"], samples: 1744, last_ms: 9 } as never],
			sites: [{ collector_id: "c-win", host_name: "NWD-WIN-008", service: "ChatGPT", seconds: 240, last_ms: 9 }],
		},
	];

	it("counts only calls, so the Calls counter equals the calls the feed can list", () => {
		const out = mergeOrganisationTraffic(results(), "5m", { replay: true, includesComputers: true });
		const totalCalls = out.agents.reduce((s, a) => s + a.calls, 0);
		expect(totalCalls).toBe(4);
		expect(out.events).toHaveLength(totalCalls);
		// Every connection the feed names is drawn on the map.
		const drawn = new Set([...out.agents.map((a) => a.id), ...out.targets.map((t) => t.id)]);
		for (const e of out.events) expect([e.to, drawn.has(e.to)]).toEqual([e.to, true]);
		// Browser time and a network observation are drawn, without calls.
		expect(out.edges.find((e) => e.to === "service:api.openai.com")).toMatchObject({ calls: 0, via: ["python3"] });
		expect(out.edges.find((e) => e.to === "service:ChatGPT")).toMatchObject({ calls: 0, seconds: 240 });
		expect(out.agents.reduce((s, a) => s + a.cost, 0)).toBeCloseTo(0.01);
	});

	it("draws a known AI provider's API as an AI service, from spans and from the network", () => {
		const out = mergeOrganisationTraffic(results(), "5m", { includesComputers: true });
		expect(out.targets.filter((t) => t.kind === "host")).toEqual([]);
		const services = out.targets.filter((t) => t.kind === "service").map((t) => t.target).sort();
		expect(services).toEqual(["ChatGPT", "api.anthropic.com", "api.openai.com"]);
		expect(out.targets.find((t) => t.target === "api.anthropic.com")).toMatchObject({ id: "service:api.anthropic.com", provider: "anthropic", calls: 1 });
		const call = out.events.find((e) => e.target === "api.anthropic.com")!;
		expect(call).toMatchObject({ kind: "service", to: "service:api.anthropic.com" });
	});

	it("keeps any other host a host", () => {
		const out = mergeOrganisationTraffic(
			[{ source: alpha, ok: true, edges: [edgeRow("bot", "host", "api.stripe.com", 3)] as never, events: [ev("s1", "host", "api.stripe.com", "bot")] as never }],
			"5m"
		);
		expect(out.targets.map((t) => t.id)).toEqual(["host:api.stripe.com"]);
		expect(out.events[0]).toMatchObject({ kind: "host", to: "host:api.stripe.com" });
	});

	it("does not read lifetime network samples or browser samples as calls in the window", () => {
		expect(buildComputerNetworkQuery("db-a", 300)).not.toContain("samples");
		expect(buildComputerSitesQuery("db-a", 300)).not.toContain("samples");
	});
});

describe("aiProviderForHost", () => {
	it.each([
		["api.openai.com", "openai"],
		["API.Anthropic.com", "anthropic"],
		["generativelanguage.googleapis.com", "google"],
		["northwind.openai.azure.com", "azure"],
		["bedrock-runtime.us-east-1.amazonaws.com", "bedrock"],
		["us-central1-aiplatform.googleapis.com", "vertex_ai"],
		["api.stripe.com", ""],
		["openai.com.evil.example", ""],
		["", ""],
	])("%s is %p", (host, provider) => {
		expect(aiProviderForHost(host)).toBe(provider);
		expect(liveTargetKind("host", host)).toBe(provider ? "service" : "host");
	});

	it("never turns a model or a tool into a service", () => {
		expect(liveTargetKind("model", "api.openai.com")).toBe("model");
		expect(liveTargetKind("tool", "api.openai.com")).toBe("tool");
	});
});
