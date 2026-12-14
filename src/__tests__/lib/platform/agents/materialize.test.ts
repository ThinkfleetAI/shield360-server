/**
 * Tests for the agents materializer's SDK + controller dedup.
 *
 * The critical case: an SDK process emits traces under one service.name
 * (e.g. `openai-app`, the compose service key) while the controller
 * catalogues the same workload as `demo-openai-app` (the container_name).
 * Before workload_key dedup these became two rows in
 * shield360_agents_summary and the agents UI showed the same app twice.
 *
 * The fix is to inject `service.workload.key` into the SDK's resource
 * attributes during controller-managed enable. The materializer then
 * merges by `(cluster_id, workload_key)` first, falling back to
 * `(cluster, env, service_name)` for SDK-only / controller-only rows.
 */

jest.mock("@/lib/platform/common", () => {
	const collector = jest.fn();
	return {
		dataCollector: collector,
		intelligenceDataCollector: collector,
		OTEL_TRACES_TABLE_NAME: "otel_traces",
	};
});
jest.mock("@/lib/platform/agents/cache", () => ({
	swr: jest.fn(<T,>(_k: string, _p: unknown, loader: () => Promise<T>) =>
		loader()
	),
	invalidate: jest.fn(),
	invalidatePrefix: jest.fn(),
	POLICY_LIST: {},
	POLICY_DETAIL: {},
	POLICY_VERSIONS: {},
	POLICY_TOOLS: {},
}));
// Bypass the trace-derivation and version-upsert side effects — we only
// care about how summary rows are assembled.
jest.mock("@/lib/platform/agents/snapshot", () => ({
	deriveSnapshot: jest.fn().mockResolvedValue(null),
	upsertVersion: jest.fn(),
	getLatestVersionsBatch: jest.fn().mockResolvedValue(new Map()),
}));
const mockGetTelemetryAdapterForDbConfig = jest.fn();
jest.mock("@/lib/telemetry-source", () => ({
	isSignalServedByBuiltInClickHouse: jest.fn().mockResolvedValue(true),
	getTelemetryAdapterForDbConfig: (...args: unknown[]) =>
		mockGetTelemetryAdapterForDbConfig(...args),
}));
const mockGetDBConfigByIdInternal = jest.fn();
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: (...args: unknown[]) =>
		mockGetDBConfigByIdInternal(...args),
}));
const mockResolveCodingAgentsClickHouseDbConfigId = jest.fn();
jest.mock("@/lib/platform/coding-agents/source", () => ({
	resolveCodingAgentsClickHouseDbConfigId: (...args: unknown[]) =>
		mockResolveCodingAgentsClickHouseDbConfigId(...args),
}));
jest.mock("@/lib/platform/connectors/datasource/clickhouse/direct-read", () => ({
	resolveTracesTableRef: jest.fn().mockResolvedValue("otel_traces"),
	queryConnectorTraces: jest.fn(),
}));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "otel_traces", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(async (query: string, _scope: unknown, dbConfigId?: string) => {
		const { intelligenceDataCollector } = jest.requireMock("@/lib/platform/common");
		return intelligenceDataCollector({ query }, "query", dbConfigId);
	}),
	scopeLegacyOtelTracesSql: jest.fn((query: string) => query),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import {
	codingDiscoveryDue,
	codingDiscoveryIntervalMs,
	materializeAgents,
	resetCodingDiscoveryCadence,
	resetSnapshotMemo,
	snapshotDue,
	snapshotIntervalMs,
	SNAPSHOT_IDLE_REFRESH_MS,
} from "@/lib/platform/agents/materialize";
import { deriveSnapshot, upsertVersion } from "@/lib/platform/agents/snapshot";
import { computeAgentKey } from "@/lib/platform/agents";

const mockedDC = intelligenceDataCollector as jest.MockedFunction<
	typeof intelligenceDataCollector
>;

interface RecordedInsert {
	table: string;
	values: Array<Record<string, unknown>>;
}

function captureInsertedRows(): RecordedInsert[] {
	const inserts: RecordedInsert[] = [];
	mockedDC.mockImplementation(async (config: any, op?: string) => {
		if (op === "insert") {
			inserts.push({
				table: String(config.table),
				values: (config.values || []) as Array<Record<string, unknown>>,
			});
			return { data: [] } as any;
		}
		// All "query" callsites should be primed by the test that runs
		// before this — fall through to the queued mock if any.
		return { data: [] } as any;
	});
	return inserts;
}

function queueDiscovery(
	sdkRows: Array<Record<string, unknown>>,
	ctrlRows: Array<Record<string, unknown>>,
	requestCountRows: Array<Record<string, unknown>> = [],
	codingRows: Array<Record<string, unknown>> = [],
	onInsert?: (config: { table?: string; values?: unknown[] }) => void
) {
	mockedDC.mockImplementation(async (config: any, op?: string) => {
		if (op === "insert") {
			onInsert?.(config);
			return { data: [] } as any;
		}
		const query = String(config?.query || "");
		if (query.includes("sdk_seen AS")) {
			return { data: sdkRows } as any;
		}
		if (query.includes("shield360_controller_services")) {
			return { data: ctrlRows } as any;
		}
		if (query.includes("chat_id") && query.includes("coding_agent")) {
			return { data: codingRows } as any;
		}
		if (query.includes("request_count_24h")) {
			return { data: requestCountRows } as any;
		}
		return { data: [] } as any;
	});
}

beforeEach(() => {
	process.env.SHIELD360_EDITION = "enterprise";
	mockedDC.mockReset();
	mockGetTelemetryAdapterForDbConfig.mockReset();
	mockGetDBConfigByIdInternal.mockReset();
	mockGetDBConfigByIdInternal.mockResolvedValue({
		id: "db-1",
		projectId: "p1",
		environment: "production",
	});
	mockResolveCodingAgentsClickHouseDbConfigId.mockReset();
	mockResolveCodingAgentsClickHouseDbConfigId.mockResolvedValue("db-1");
	resetCodingDiscoveryCadence();
	resetSnapshotMemo();
});

afterAll(() => {
	delete process.env.SHIELD360_EDITION;
});

// SHIELD: the cron ticks every minute; the coding rollup (a 24-hour scan of
// coding spans' attribute maps) runs on its own slower cadence.
describe("materializeAgents — coding rollup cadence", () => {
	const codingQueries = () =>
		mockedDC.mock.calls.filter(([cfg]) => String(cfg?.query || "").includes("AS session_count_24h")).length;

	beforeEach(() => {
		mockGetTelemetryAdapterForDbConfig.mockResolvedValue({ isBuiltIn: true, adapter: {}, descriptor: { type: "clickhouse" } });
		mockedDC.mockResolvedValue({ data: [] } as any);
	});
	afterEach(() => {
		jest.restoreAllMocks();
		delete process.env.AGENTS_CODING_DISCOVERY_MINUTES;
	});

	it("recomputes on the first tick, skips ticks inside the interval, and runs again after it", async () => {
		const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000_000_000);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(codingQueries()).toBe(1);
		now.mockReturnValue(1_000_000_000_000 + 60_000);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(codingQueries()).toBe(1);
		// Another database has its own cadence.
		await materializeAgents({ dbConfigId: "db-2" });
		expect(codingQueries()).toBe(2);
		now.mockReturnValue(1_000_000_000_000 + 5 * 60_000);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(codingQueries()).toBe(3);
	});

	it("always recomputes for a single agent's refresh", async () => {
		await materializeAgents({ dbConfigId: "db-1" });
		await materializeAgents({ dbConfigId: "db-1", agentKeyFilter: "k" });
		await materializeAgents({ dbConfigId: "db-1", scope: { serviceName: "cursor", clusterId: "coding" } });
		expect(codingQueries()).toBe(3);
	});

	it("reads its interval from the environment, at least a minute", () => {
		expect(codingDiscoveryIntervalMs({})).toBe(5 * 60_000);
		expect(codingDiscoveryIntervalMs({ AGENTS_CODING_DISCOVERY_MINUTES: "15" })).toBe(15 * 60_000);
		expect(codingDiscoveryIntervalMs({ AGENTS_CODING_DISCOVERY_MINUTES: "0.1" })).toBe(60_000);
		expect(codingDiscoveryIntervalMs({ AGENTS_CODING_DISCOVERY_MINUTES: "nope" })).toBe(5 * 60_000);
		expect(codingDiscoveryDue("never-run")).toBe(true);
	});
});

// SHIELD: perf — the broad pass re-derives an agent's snapshot at most every
// few minutes while it is busy, every half hour while it is idle, and a
// version counts only requests it has not counted yet.
describe("materializeAgents — snapshot cadence", () => {
	const T0 = 1_000_000_000_000;
	const sdkRow = (lastSeen: string) => ({
		service_name: "support-bot",
		environment: "default",
		cluster_id: "default",
		workload_key: "",
		sdk_version: "1.2.0",
		sdk_language: "node",
		first_seen: "2026-11-14 09:00:00",
		last_seen: lastSeen,
	});
	const snapshot = (lastSeen: string) => ({
		agent_key: "k",
		service_name: "support-bot",
		environment: "default",
		cluster_id: "default",
		system_prompt: "Be kind",
		tools: [],
		primary_model: "m",
		models: ["m"],
		providers: ["openai"],
		runtime_config: {},
		request_count: 600,
		new_request_count: 10,
		first_seen: "2026-11-14 09:00:00",
		last_seen: lastSeen,
		version_hash: "h1",
	});
	const derive = deriveSnapshot as jest.Mock;
	const upsert = upsertVersion as jest.Mock;

	beforeEach(() => {
		mockGetTelemetryAdapterForDbConfig.mockResolvedValue({ isBuiltIn: true, adapter: {}, descriptor: { type: "clickhouse" } });
		derive.mockReset();
		upsert.mockReset();
		upsert.mockResolvedValue({ versionNumber: 3, isNewVersion: false });
	});
	afterEach(() => {
		jest.restoreAllMocks();
		delete process.env.AGENTS_SNAPSHOT_MINUTES;
	});

	it("derives on the first tick, reuses it inside the interval, and derives again after it", async () => {
		const now = jest.spyOn(Date, "now").mockReturnValue(T0);
		derive.mockResolvedValue(snapshot("2026-11-14 10:00:00"));
		queueDiscovery([sdkRow("2026-11-14 10:00:00")], []);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(1);
		expect(upsert).toHaveBeenCalledTimes(1);

		// Busy, but inside five minutes: the version row is not touched again.
		now.mockReturnValue(T0 + 60_000);
		queueDiscovery([sdkRow("2026-11-14 10:01:00")], []);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(1);
		expect(upsert).toHaveBeenCalledTimes(1);

		now.mockReturnValue(T0 + 5 * 60_000);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(2);
		// Counting starts after the last span already counted.
		expect(derive.mock.calls[1][0].countSince).toBe("2026-11-14 10:00:00");
	});

	it("re-derives an idle agent only every half hour", async () => {
		const now = jest.spyOn(Date, "now").mockReturnValue(T0);
		derive.mockResolvedValue(snapshot("2026-11-14 10:00:00"));
		queueDiscovery([sdkRow("2026-11-14 10:00:00")], []);
		await materializeAgents({ dbConfigId: "db-1" });
		now.mockReturnValue(T0 + 10 * 60_000);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(1);
		now.mockReturnValue(T0 + SNAPSHOT_IDLE_REFRESH_MS);
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(2);
	});

	it("still writes the summary row from the reused snapshot", async () => {
		jest.spyOn(Date, "now").mockReturnValue(T0);
		derive.mockResolvedValue(snapshot("2026-11-14 10:00:00"));
		queueDiscovery([sdkRow("2026-11-14 10:00:00")], []);
		await materializeAgents({ dbConfigId: "db-1" });
		const rows: Array<Record<string, unknown>> = [];
		queueDiscovery([sdkRow("2026-11-14 10:00:00")], [], [], [], (c) => rows.push(...((c.values || []) as Array<Record<string, unknown>>)));
		await materializeAgents({ dbConfigId: "db-1" });
		expect(derive).toHaveBeenCalledTimes(1);
		expect(rows[0]).toMatchObject({ current_version_hash: "h1", current_version_number: 3, primary_model: "m" });
	});

	it("always derives for a single agent's refresh", async () => {
		derive.mockResolvedValue(snapshot("2026-11-14 10:00:00"));
		queueDiscovery([sdkRow("2026-11-14 10:00:00")], []);
		const key = computeAgentKey("default", "default", "support-bot");
		await materializeAgents({ dbConfigId: "db-1" });
		await materializeAgents({ dbConfigId: "db-1", agentKeyFilter: key });
		expect(derive).toHaveBeenCalledTimes(2);
	});

	it("reads its interval from the environment, at least a minute", () => {
		expect(snapshotIntervalMs({})).toBe(5 * 60_000);
		expect(snapshotIntervalMs({ AGENTS_SNAPSHOT_MINUTES: "2" })).toBe(2 * 60_000);
		expect(snapshotIntervalMs({ AGENTS_SNAPSHOT_MINUTES: "0" })).toBe(5 * 60_000);
		expect(snapshotDue(undefined, 0, T0)).toBe(true);
	});
});

describe("materializeAgents — connector routing purity", () => {
	it("fails closed instead of reading ClickHouse traces when the routed external adapter cannot resolve", async () => {
		mockGetTelemetryAdapterForDbConfig.mockRejectedValue(
			new Error("Tempo credentials unavailable")
		);
		mockedDC.mockResolvedValue({ data: [] });
		await expect(materializeAgents({ dbConfigId: "db-1" })).rejects.toThrow(
			"Tempo credentials unavailable"
		);
		const sdkOrControllerQueries = mockedDC.mock.calls.filter(([cfg]) => {
			const q = String(cfg?.query || "");
			return (
				q.includes("sdk_seen") || q.includes("shield360_controller_services")
			);
		});
		expect(sdkOrControllerQueries).toHaveLength(0);
	});

	it("keeps coding-agent discovery on ClickHouse SQL when traces are bound to Tempo", async () => {
		const sampleTracesForGraph = jest.fn();
		mockGetTelemetryAdapterForDbConfig.mockResolvedValue({
			isBuiltIn: false,
			adapter: {
				discoverServices: jest.fn().mockResolvedValue([]),
				sampleTracesForGraph,
				listSpans: jest.fn(),
			},
			descriptor: { type: "tempo" },
		});
		mockResolveCodingAgentsClickHouseDbConfigId.mockResolvedValue("db-intel");

		const queries: string[] = [];
		mockedDC.mockImplementation(async (config: any, op?: string) => {
			if (op === "query" || op === undefined) {
				queries.push(String(config.query || ""));
				return { data: [] } as any;
			}
			return { data: [] } as any;
		});

		await materializeAgents({ dbConfigId: "db-intel" });

		expect(sampleTracesForGraph).not.toHaveBeenCalled();
		expect(queries.some((q) => q.includes("coding_agent.session.id"))).toBe(
			true
		);
		expect(mockResolveCodingAgentsClickHouseDbConfigId).toHaveBeenCalledWith(
			expect.objectContaining({
				dbConfigId: "db-intel",
				projectId: "p1",
			})
		);
		const codingCall = mockedDC.mock.calls.find(([cfg]) =>
			String(cfg?.query || "").includes("coding_agent.session.id")
		);
		expect(codingCall?.[2]).toBe("db-intel");
	});
});

describe("materializeAgents — workload_key dedup", () => {
	it("merges an SDK row and a controller row sharing (cluster, workload_key) into a single 'both' row", async () => {
		// SDK emits as `openai-app` (compose service key); the controller
		// catalogues the same container as `demo-openai-app` (container_name).
		// Both carry workload_key='docker:demo-openai-app' — the SDK because
		// the controller injected it via OTEL_RESOURCE_ATTRIBUTES.
		const inserts: RecordedInsert[] = [];
		queueDiscovery(
			[
				{
					service_name: "openai-app",
					environment: "default",
					cluster_id: "default",
					workload_key: "docker:demo-openai-app",
					sdk_version: "1.34.0",
					sdk_language: "python",
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[
				{
					id: "ctrl-svc-1",
					controller_instance_id: "inst-1",
					cluster_id: "default",
					service_name: "demo-openai-app",
					workload_key: "docker:demo-openai-app",
					instrumentation_status: "instrumented",
					resource_attributes: {
						"deployment.environment": "default",
					},
					first_seen: "2026-05-11 21:50:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[],
			[],
			(c) => {
				inserts.push({
					table: String(c.table),
					values: (c.values || []) as Array<Record<string, unknown>>,
				});
			}
		);

		await materializeAgents();

		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toHaveLength(1);
		const merged = inserts[0].values[0];
		expect(merged.source).toBe("both");
		// Canonical service_name is the controller's (the SDK's
		// `openai-app` collapses into `demo-openai-app`).
		expect(merged.service_name).toBe("demo-openai-app");
		expect(merged.workload_key).toBe("docker:demo-openai-app");
		expect(merged.controller_service_id).toBe("ctrl-svc-1");
		// The merged row is keyed by the controller's agent_key.
		expect(merged.agent_key).toBe(
			computeAgentKey("default", "default", "demo-openai-app")
		);
	});

	it("keeps SDK-only and controller-only rows as separate agents when their workload_key doesn't match", async () => {
		const inserts: RecordedInsert[] = [];
		queueDiscovery(
			[
				{
					service_name: "sdk-only",
					environment: "default",
					cluster_id: "default",
					workload_key: "",
					sdk_version: "",
					sdk_language: "python",
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[
				{
					id: "ctrl-svc-2",
					controller_instance_id: "inst-1",
					cluster_id: "default",
					service_name: "controller-only",
					workload_key: "docker:controller-only",
					instrumentation_status: "discovered",
					resource_attributes: {},
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[],
			[],
			(c) => {
				inserts.push({
					table: String(c.table),
					values: (c.values || []) as Array<Record<string, unknown>>,
				});
			}
		);

		await materializeAgents();

		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toHaveLength(2);
		const byName: Record<string, Record<string, unknown>> = {};
		for (const v of inserts[0].values) {
			byName[String(v.service_name)] = v;
		}
		expect(byName["sdk-only"].source).toBe("sdk");
		expect(byName["sdk-only"].workload_key).toBe("");
		expect(byName["controller-only"].source).toBe("controller");
		expect(byName["controller-only"].workload_key).toBe("docker:controller-only");
	});

	it("excludes OBI/eBPF-emitted spans from SDK discovery so they don't materialize phantom rows", async () => {
		// When LLM O11y is enabled before Agent O11y, OBI briefly emits a
		// few spans with telemetry.sdk.name='shield360' under the original
		// compose service name (e.g. `anthropic-app`) before the controller
		// recreates the container with OTEL_SERVICE_NAME set. Those spans
		// must NOT generate an SDK row in shield360_agents_summary, otherwise
		// the workload_key dedup cannot merge them with the controller row
		// (their workload_key is empty) and the agent shows up twice.
		const queries: string[] = [];
		mockedDC.mockImplementation(async (config: any, op?: string) => {
			if (op === "query") {
				queries.push(String(config.query));
				return { data: [] } as any;
			}
			return { data: [] } as any;
		});

		await materializeAgents();

		// First SDK discovery query (coding-agent discovery may run in parallel).
		expect(queries.length).toBeGreaterThan(0);
		const sdkQuery = queries.find((q) => q.includes("sdk_seen AS")) || "";
		expect(sdkQuery).toContain("telemetry.distro.name");
		expect(sdkQuery).toContain("opentelemetry-ebpf-instrumentation");
		expect(sdkQuery).toMatch(
			/telemetry\.distro\.name'\]\s*!=\s*'opentelemetry-ebpf-instrumentation'/
		);
	});

	it("still merges SDK + controller on matching (cluster, env, service_name) when workload_key is empty (controller hasn't injected yet)", async () => {
		// Backwards-compat path: enabling Agent O11y is in flight, the
		// controller hasn't restarted the container with the workload_key
		// env var yet, so the SDK's traces have no workload_key. We fall
		// back to the legacy service_name match so we don't briefly
		// double-list the agent during rollout.
		const inserts: RecordedInsert[] = [];
		queueDiscovery(
			[
				{
					service_name: "mixed-app",
					environment: "default",
					cluster_id: "default",
					workload_key: "",
					sdk_version: "1.34.0",
					sdk_language: "python",
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[
				{
					id: "ctrl-svc-3",
					controller_instance_id: "inst-1",
					cluster_id: "default",
					service_name: "mixed-app",
					workload_key: "docker:mixed-app",
					instrumentation_status: "instrumented",
					resource_attributes: { "deployment.environment": "default" },
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[],
			[],
			(c) => {
				inserts.push({
					table: String(c.table),
					values: (c.values || []) as Array<Record<string, unknown>>,
				});
			}
		);

		await materializeAgents();

		expect(inserts[0].values).toHaveLength(1);
		expect(inserts[0].values[0].source).toBe("both");
		// Once the controller side reports a workload_key, the merged row
		// adopts it even if the SDK side didn't have one yet.
		expect(inserts[0].values[0].workload_key).toBe("docker:mixed-app");
	});

	it("propagates controller-detected llm_providers into the summary's providers when no trace-derived providers exist", async () => {
		// Regression test: before this fix, the agents table showed no
		// provider logo for freshly-discovered controller-only agents (e.g.
		// a Python process that just imported `openai` and `anthropic`)
		// because the materializer derived providers exclusively from
		// GenAI spans. The controller already detects providers via its
		// import-scan and surfaces them in shield360_controller_services
		// .llm_providers — we union those into providers so the table
		// renders the logos even before the first request lands.
		const inserts: RecordedInsert[] = [];
		queueDiscovery(
			[],
			[
				{
					id: "ctrl-svc-4",
					controller_instance_id: "inst-1",
					cluster_id: "default",
					service_name: "fresh-controller-app",
					workload_key: "docker:fresh-controller-app",
					instrumentation_status: "discovered",
					resource_attributes: { "deployment.environment": "default" },
					llm_providers: ["openai", "anthropic"],
					first_seen: "2026-05-11 22:00:00",
					last_seen: "2026-05-11 22:10:00",
				},
			],
			[],
			[],
			(c) => {
				inserts.push({
					table: String(c.table),
					values: (c.values || []) as Array<Record<string, unknown>>,
				});
			}
		);

		await materializeAgents();

		expect(inserts).toHaveLength(1);
		expect(inserts[0].values).toHaveLength(1);
		const row = inserts[0].values[0];
		expect(row.source).toBe("controller");
		expect(row.providers).toEqual(
			expect.arrayContaining(["openai", "anthropic"])
		);
	});

	it("reads controller llm_providers in the discovery query", async () => {
		// The select must project llm_providers so we can carry it through
		// to the summary. Without this, the column is undefined and
		// provider logos disappear even when the controller has detected
		// imports.
		const queries: string[] = [];
		mockedDC.mockImplementation(async (config: any, op?: string) => {
			if (op === "query") {
				queries.push(String(config.query));
				return { data: [] } as any;
			}
			return { data: [] } as any;
		});

		await materializeAgents();

		// Discovery now fires three concurrent queries (SDK, coding-agent,
		// controller) so positional indexing is unstable. Find the
		// controller query by its distinctive
		// `shield360_controller_services` source table.
		expect(queries.length).toBeGreaterThanOrEqual(2);
		const ctrlQuery = queries.find((q) =>
			q.includes("shield360_controller_services")
		);
		expect(ctrlQuery).toBeDefined();
		expect(ctrlQuery!).toMatch(/argMax\(s\.llm_providers,\s*s\.last_seen\)/);
		expect(ctrlQuery!).toMatch(/latest\.llm_providers\s+AS\s+llm_providers/);
	});

	it("skips the controller discovery query when edition is oss", async () => {
		process.env.SHIELD360_EDITION = "oss";
		const queries: string[] = [];
		mockedDC.mockImplementation(async (config: any, op?: string) => {
			if (op === "query") {
				queries.push(String(config.query));
				return { data: [] } as any;
			}
			return { data: [] } as any;
		});

		await materializeAgents();

		expect(
			queries.some((q) => q.includes("shield360_controller_services"))
		).toBe(false);
	});
});
