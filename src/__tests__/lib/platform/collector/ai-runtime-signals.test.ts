/**
 * @jest-environment node
 */
// SHIELD: AI runtime signals — AI hostnames on network observations and
// `ai_runtime` records (on-device AI): what ingest writes, and what the
// collection settings and ingest's own re-check keep.
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	getGuardFingerprintKey: jest.fn(async () => "k"),
}));

import { readFileSync } from "fs";
import path from "path";
import { connectorDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { filterCollectorEvents, narrowCollectorEvent } from "@/lib/platform/collector/collection-filter";
import { AI_RUNTIME_IDS, cleanAiHosts, sanitiseAiRuntime, sanitiseNetworkHosts, splitList } from "@/lib/platform/collector/ai-runtime-signals";
import type { CollectionLevels } from "@/lib/platform/collector/collection-levels";
import { AI_RUNTIME_SCHEMA, COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import AddCollectorAiRuntimeSignalsMigration from "@/clickhouse/migrations/add-collector-ai-runtime-signals-migration";

jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({})) }));
import migrationHelper from "@/clickhouse/migrations/migration-helper";

const insert = connectorDataCollector as jest.Mock;
const ALL: CollectionLevels = { browsing: "off", network: "fingerprints", contentCapture: "full", aiSoftware: "on" };

const runtime = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.aiRuntime,
	time: "2026-10-14T09:00:00.000Z",
	attrs: {
		"process.executable.name": "LM Studio",
		"process.executable.path": "~/Applications/LM Studio.app/Contents/MacOS/LM Studio",
		"process.pid": 4100,
		"process.owner": "ana",
		"shield360.app.bundle_id": "ai.elementlabs.lmstudio",
		"shield360.app.name": "LM Studio",
		"shield360.ai_runtime.ids": "llama.cpp",
		"shield360.ai_runtime.model_formats": "gguf",
		"shield360.ai_runtime.system": false,
		"shield360.ai_runtime.instances": 1,
		"shield360.ai_runtime.detected_at": "2026-10-14T09:00:00Z",
		...attrs,
	},
});

const observation = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.networkObservation,
	time: "2026-10-14T09:00:00.000Z",
	attrs: {
		"process.executable.name": "ai-sync",
		"process.owner": "ana",
		"shield360.provider": "azure-openai",
		"shield360.netobserve.kind": "api",
		"shield360.netobserve.hosts": "contoso.openai.azure.com",
		"shield360.netobserve.evidence": "hostname",
		"shield360.samples": 3,
		...attrs,
	},
});

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null });
});

describe("storage", () => {
	it("adds an ai_runtimes table keyed per machine, person, program and day", () => {
		expect(COLLECTOR_SCHEMA).toContain(AI_RUNTIME_SCHEMA);
		const ddl = createTableQuery(AI_RUNTIME_SCHEMA);
		expect(ddl).toContain(`CREATE TABLE IF NOT EXISTS ${COLLECTOR_TABLES.aiRuntimes}`);
		expect(ddl).toContain("ORDER BY (database_config_id, host_name, user_name, process_path, process, toDate(detected_at))");
		// Nothing that could hold a model's name or path, arguments or environment.
		for (const column of AI_RUNTIME_SCHEMA.columns) expect(column.name).not.toMatch(/^(model|model_path|models|args?|env|command_line)$/);
	});

	it("gives network observations their AI hostnames and attribution", () => {
		const net = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.networkObservations)!;
		expect(net.columns.map((c) => c.name)).toEqual(expect.arrayContaining(["ai_hosts", "attribution"]));
	});

	it("migrates additively: two columns and the new table", async () => {
		await AddCollectorAiRuntimeSignalsMigration("db-1");
		const [args] = (migrationHelper as jest.Mock).mock.calls[0];
		expect(args.clickhouseMigrationId).toBe("add-collector-ai-runtime-signals");
		expect(args.queries).toHaveLength(3);
		expect(args.queries[0]).toContain("ADD COLUMN IF NOT EXISTS ai_hosts String DEFAULT ''");
		expect(args.queries[1]).toContain("ADD COLUMN IF NOT EXISTS attribution LowCardinality(String) DEFAULT ''");
		expect(args.queries[2]).toContain(`CREATE TABLE IF NOT EXISTS ${COLLECTOR_TABLES.aiRuntimes}`);
		for (const q of args.queries) expect(q).not.toMatch(/\bDROP\b|\bMODIFY\b/);
	});
});

describe("ingest", () => {
	it("writes an ai_runtime record into its columns", async () => {
		const outcome = await ingestCollectorEvents({
			events: [runtime()],
			resource: { "host.name": "mac-1", "user.name": "ana", "os.type": "darwin" },
			tenantId: "db-1",
			collectorId: "col-1",
		});
		expect(outcome.byTable).toEqual({ [COLLECTOR_TABLES.aiRuntimes]: 1 });
		const [params] = insert.mock.calls[0];
		expect(params.values[0]).toMatchObject({
			process: "LM Studio",
			process_path: "~/Applications/LM Studio.app/Contents/MacOS/LM Studio",
			pid: 4100,
			os_user: "ana",
			bundle_id: "ai.elementlabs.lmstudio",
			runtimes: "llama.cpp",
			model_formats: "gguf",
			system_process: 0,
			instances: 1,
			host_name: "mac-1",
			database_config_id: "db-1",
		});
	});

	it("writes a network observation's AI hostnames", async () => {
		await ingestCollectorEvents({ events: [observation()], resource: { "host.name": "mac-1", "user.name": "ana" }, tenantId: "db-1", collectorId: "col-1" });
		const [params] = insert.mock.calls[0];
		expect(params.table).toBe(COLLECTOR_TABLES.networkObservations);
		expect(params.values[0]).toMatchObject({ ai_hosts: "contoso.openai.azure.com", attribution: "hostname", provider: "azure-openai" });
	});
});

describe("collection settings", () => {
	it("drops on-device AI when AI software collection is off for the person", () => {
		const off = (names: unknown[]) => (names.includes("ana") ? { ...ALL, aiSoftware: "off" as const } : ALL);
		const out = filterCollectorEvents([runtime()], { "user.name": "ana" }, off);
		expect(out.events).toEqual([]);
		expect(filterCollectorEvents([runtime()], { "user.name": "bo" }, off).events).toHaveLength(1);
	});

	it("drops AI hostnames with the observation when network collection is off", () => {
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.networkObservation, observation().attrs, { ...ALL, network: "off" })).toBeNull();
	});

	it("keeps hostnames at the connections level and strips key fingerprints", () => {
		const out = narrowCollectorEvent(COLLECTOR_EVENTS.networkObservation, observation({ "shield360.key_fingerprints": "[]" }).attrs, { ...ALL, network: "connections" })!;
		expect(out.attrs["shield360.netobserve.hosts"]).toBe("contoso.openai.azure.com");
		expect(out.attrs["shield360.key_fingerprints"]).toBeUndefined();
	});

	it("leaves a current collector's records as they are", () => {
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.aiRuntime, runtime().attrs, ALL)).toEqual({ attrs: runtime().attrs, changed: false });
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.networkObservation, observation().attrs, ALL)).toEqual({ attrs: observation().attrs, changed: false });
	});
});

describe("ingest's re-check of what an old or modified collector sends", () => {
	it("keeps only well-formed hostnames, at most eight, and a known attribution", () => {
		const many = Array.from({ length: 12 }, (_, i) => `r${i}.openai.azure.com`).join(",");
		const out = sanitiseNetworkHosts(observation({ "shield360.netobserve.hosts": `https://x.example/path?q=1,API.OpenAI.com., ,${many}`, "shield360.netobserve.evidence": "guess" }).attrs);
		const hosts = splitList(out.attrs["shield360.netobserve.hosts"]);
		expect(hosts[0]).toBe("api.openai.com");
		expect(hosts).toHaveLength(8);
		expect(hosts.join(",")).not.toContain("/");
		expect(out.attrs["shield360.netobserve.evidence"]).toBeUndefined();
		expect(cleanAiHosts("not a host,also bad")).toBe("");
	});

	it("drops a runtime record that names no runtime, and cuts a home directory to ~", () => {
		expect(sanitiseAiRuntime(runtime({ "shield360.ai_runtime.ids": "" }).attrs)).toBeNull();
		expect(sanitiseAiRuntime(runtime({ "shield360.ai_runtime.ids": "../../etc/passwd" }).attrs)).toBeNull();
		const out = sanitiseAiRuntime(
			runtime({
				"process.executable.path": "/Users/ana/models/run.py",
				"shield360.ai_runtime.model_formats": "/Users/ana/models/secret-project.gguf,gguf",
			}).attrs
		)!;
		expect(out.changed).toBe(true);
		expect(out.attrs["process.executable.path"]).toBe("~/models/run.py");
		expect(out.attrs["shield360.ai_runtime.model_formats"]).toBe("gguf");
		expect(JSON.stringify(out.attrs)).not.toContain("secret-project");
	});
});

describe("the collector's signature list", () => {
	it("names the same runtimes the platform labels", () => {
		const go = readFileSync(path.join(__dirname, "../../../../../../../cli/internal/collector/airuntime/signatures.go"), "utf8");
		const ids = Array.from(go.matchAll(/\{ID: "([^"]+)"/g)).map((m) => m[1]);
		expect(ids.length).toBeGreaterThan(10);
		expect([...ids].sort()).toEqual([...AI_RUNTIME_IDS].sort());
	});
});
