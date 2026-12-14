/**
 * @jest-environment node
 */
// SHIELD: AI software inventory — installed and configured AI software as
// inventory assets: keyed by identifier, merged with what is seen in use,
// filterable by presence, and read from the tenant's own rows.
const mockPrisma = {
	agentIdentity: { findMany: jest.fn(async () => []) },
	toolResource: { findMany: jest.fn(async () => []) },
	subscription: { findMany: jest.fn(async () => []) },
};
// SHIELD: code security — scans are read by lib/security/code/governance.ts, tested on its own.
jest.mock("@/lib/security/code/governance", () => ({
	readCodeAiComponents: jest.fn(async () => []),
	readCodeScanEvidence: jest.fn(async () => ({ targets: 0, current: 0, stale: [], aiComponents: 0, openSevere: 0, overdue: 0, triageDays: 30, maxAgeDays: 30 })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/spend/key-hygiene", () => ({ ...jest.requireActual("@/lib/platform/spend/key-hygiene"), keyHygiene: jest.fn(async () => ({ items: [] })) }));
jest.mock("@/lib/platform/agent-gateway/least-privilege", () => ({ leastPrivilege: jest.fn(async () => ({ findings: [] })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { intelligenceDataCollector, dataCollector } from "@/lib/platform/common";
import { EMPTY_INPUT, assembleInventory, filterAssets, type InventoryInput } from "@/lib/platform/governance/inventory/assemble";
import { installedAsset, matchesPresence, type InstalledInput } from "@/lib/platform/governance/inventory/installed";
import { describeKey, isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { listRow, parseInventoryFilters } from "@/lib/platform/governance/inventory";
import { readInventorySources } from "@/lib/platform/governance/inventory/sources";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";

const OFF: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };
const input = (patch: Partial<InventoryInput>): InventoryInput => ({ ...EMPTY_INPUT(), ...patch });

const row = (patch: Partial<InstalledInput>): InstalledInput => ({
	kind: "app",
	identifier: "com.openai.chat",
	catalogId: "chatgpt",
	name: "ChatGPT",
	vendor: "openai",
	version: "1.2025.140",
	client: "",
	transport: "",
	target: "",
	models: [],
	path: "/Applications/ChatGPT.app",
	user: "ana",
	host: "ana-mac",
	first: "2026-10-01 09:00:00",
	last: "2026-10-14 09:00:00",
	...patch,
});

describe("installed software in the inventory", () => {
	it("keys by catalog id or identifier, never by the display name a machine reported", () => {
		expect(installedAsset(row({ name: "ChatGPT (renamed)" }))).toEqual({ key: "tool:chatgpt", type: "tool" });
		expect(installedAsset(row({ kind: "ide_extension", identifier: "GitHub.Copilot", catalogId: "github.copilot", name: "Copilot" }))).toEqual({ key: "ext:github.copilot", type: "tool" });
		expect(installedAsset(row({ kind: "mcp_server", identifier: "GitHub", catalogId: "" }))).toEqual({ key: "mcpcfg:github", type: "mcp_server" });
		expect(installedAsset(row({ identifier: "" }))).toBeNull();
		expect(installedAsset(row({ kind: "browser" }))).toBeNull();
		for (const key of ["ext:github.copilot", "mcpcfg:github"]) expect(isAssetKey(key)).toBe(true);
		expect(describeKey("ext:github.copilot")).toEqual({ type: "tool", name: "github.copilot" });
		expect(describeKey("mcpcfg:github")).toEqual({ type: "mcp_server", name: "github" });
	});

	it("merges an installed app with the time spent in it, and shows where it is installed", () => {
		const assets = assembleInventory(
			input({
				installed: [row({}), row({ user: "bo", host: "bo-pc", version: "1.2025.100", path: "C:/Program Files/ChatGPT" })],
				apps: [{ name: "ChatGPT", user: "ana", host: "ana-mac", seconds: 600, first: "2026-10-10 09:00:00", last: "2026-10-12 09:00:00" }],
			}),
			OFF,
			new Map()
		);
		const chatgpt = assets.find((a) => a.key === "tool:chatgpt")!;
		expect(chatgpt.type).toBe("tool");
		expect(chatgpt.vendor).toBe("openai");
		expect(chatgpt.people).toEqual(["ana", "bo"]);
		expect(chatgpt.machines).toEqual(["ana-mac", "bo-pc"]);
		expect(chatgpt.evidence.map((e) => e.source).sort()).toEqual(["app_activity", "installed", "installed"]);
		expect(chatgpt.installs).toEqual([
			expect.objectContaining({ host: "ana-mac", user: "ana", version: "1.2025.140", path: "/Applications/ChatGPT.app", kind: "app" }),
			expect.objectContaining({ host: "bo-pc", user: "bo", version: "1.2025.100" }),
		]);
		expect(matchesPresence(chatgpt, "installed")).toBe(true);
		expect(matchesPresence(chatgpt, "in_use")).toBe(true);
		expect(matchesPresence(chatgpt, "installed_only")).toBe(false);
		// The list carries counts, not the names behind them.
		const listed = listRow(chatgpt) as Record<string, unknown>;
		expect(listed.installs).toBeUndefined();
		expect(listed.installCount).toBe(2);
		expect(listed.sources).toEqual(expect.arrayContaining(["installed", "app_activity"]));
	});

	// SHIELD: agent sandboxes — NVIDIA OpenShell's CLI and gateway are one asset; the gateway says how many sandboxes run.
	it("lists OpenShell's CLI and gateway as one tool, with the sandboxes running", () => {
		const assets = assembleInventory(
			input({
				installed: [
					row({ kind: "app", identifier: "cli:openshell", catalogId: "openshell", name: "NVIDIA OpenShell", vendor: "nvidia", version: "0.1.5", path: "~/.local/bin/openshell" }),
					row({ kind: "runtime", identifier: "openshell-gateway", catalogId: "openshell", name: "NVIDIA OpenShell", vendor: "nvidia", version: "0.1.5", path: "", target: "127.0.0.1:17670", sandboxes: 3 }),
				],
			}),
			OFF,
			new Map()
		);
		const openshell = assets.find((a) => a.key === "tool:openshell")!;
		expect(openshell.type).toBe("tool");
		expect(openshell.installs).toEqual([
			expect.objectContaining({ kind: "app", version: "0.1.5", path: "~/.local/bin/openshell" }),
			expect.objectContaining({ kind: "runtime", target: "127.0.0.1:17670", sandboxes: 3 }),
		]);
		expect(openshell.installs?.[0].sandboxes).toBeUndefined();
	});

	it("lists an extension once across editors, with the editors as an attribute", () => {
		const assets = assembleInventory(
			input({
				installed: [
					row({ kind: "ide_extension", identifier: "github.copilot", catalogId: "github.copilot", name: "GitHub Copilot", vendor: "github", client: "vscode", path: "" }),
					row({ kind: "ide_extension", identifier: "github.copilot", catalogId: "github.copilot", name: "GitHub Copilot", vendor: "github", client: "cursor", path: "" }),
				],
			}),
			OFF,
			new Map()
		);
		const ext = assets.find((a) => a.key === "ext:github.copilot")!;
		expect(ext.name).toBe("GitHub Copilot");
		expect(ext.attributes?.clients).toEqual(["cursor", "vscode"]);
		expect(ext.installs?.map((i) => i.client)).toEqual(["cursor", "vscode"]);
		expect(matchesPresence(ext, "installed_only")).toBe(true);
		expect(assets.find((a) => a.key === "vendor:github")).toBeDefined();
	});

	it("lists a configured MCP server by name with its clients and targets, and checks it against no vendor", () => {
		const assets = assembleInventory(
			input({
				installed: [
					row({ kind: "mcp_server", identifier: "github", catalogId: "", name: "github", vendor: "", client: "claude-desktop", transport: "stdio", target: "npx", path: "" }),
					row({ kind: "mcp_server", identifier: "github", catalogId: "", name: "github", vendor: "", client: "cursor", transport: "http", target: "api.githubcopilot.com", path: "", user: "bo", host: "bo-pc" }),
				],
			}),
			{ enabled: true, providers: ["openai"], models: [] },
			new Map()
		);
		const mcp = assets.find((a) => a.key === "mcpcfg:github")!;
		expect(mcp.type).toBe("mcp_server");
		expect(mcp.approval).toBe("not_covered");
		expect(mcp.attributes?.endpoint).toEqual(["api.githubcopilot.com", "npx"]);
		expect(mcp.attributes?.transports).toEqual(["http", "stdio"]);
		expect(mcp.installs?.every((i) => i.path === undefined)).toBe(true);
	});

	it("turns a local runtime's models into model assets checked with the runtime as their provider", () => {
		const assets = assembleInventory(
			input({
				installed: [row({ kind: "runtime", identifier: "ollama", catalogId: "ollama", name: "Ollama", vendor: "ollama", target: "0.0.0.0:11434", models: ["llama3.2:3b"], path: "" })],
			}),
			{ enabled: true, providers: ["openai"], models: [] },
			new Map()
		);
		const runtime = assets.find((a) => a.key === "tool:ollama")!;
		expect(runtime.attributes?.models).toEqual(["llama3.2:3b"]);
		expect(runtime.related).toContain("model:llama3.2:3b");
		const model = assets.find((a) => a.key === "model:llama3.2:3b")!;
		expect(model.type).toBe("model");
		expect(model.approval).toBe("not_approved");
		expect(model.outside).toEqual([{ vendor: "ollama", model: "llama3.2:3b", reason: "provider" }]);
	});

	it("filters by presence, and refuses a presence it does not know", () => {
		const assets = assembleInventory(
			input({
				installed: [row({ kind: "ide_extension", identifier: "continue.continue", catalogId: "continue.continue", name: "Continue", vendor: "continue", client: "vscode", path: "" })],
				apps: [{ name: "Claude", user: "ana", host: "ana-mac", seconds: 60, first: "2026-10-10 09:00:00", last: "2026-10-10 10:00:00" }],
			}),
			OFF,
			new Map()
		);
		const keys = (presence: "installed" | "in_use" | "installed_only") => filterAssets(assets, { presence }).map((a) => a.key);
		expect(keys("installed_only")).toEqual(expect.arrayContaining(["ext:continue.continue"]));
		expect(keys("installed_only")).not.toContain("tool:claude");
		expect(keys("in_use")).toContain("tool:claude");
		expect(parseInventoryFilters(new URLSearchParams("presence=installed"))).toEqual([null, { presence: "installed" }]);
		const [err, filters] = parseInventoryFilters(new URLSearchParams("presence=everywhere"));
		expect(filters).toBeNull();
		expect(err).toMatch(/presence/);
	});
});

describe("the installed-software read", () => {
	const direct = intelligenceDataCollector as jest.Mock;
	beforeEach(() => {
		jest.clearAllMocks();
		(dataCollector as jest.Mock).mockResolvedValue({ data: [] });
	});

	it("reads only the tenant's rows and maps them", async () => {
		direct.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("FROM shield360_collector_ai_software")
				? {
						data: [
							{ kind: "runtime", identifier: "ollama", catalog_id: "ollama", name: "Ollama", vendor: "ollama", version: "0.6.2", client: "", transport: "", target: "127.0.0.1:11434", models: "llama3.2:3b,qwen3:8b", path: "", user_name: "ana", host_name: "ana-mac", first: "2026-10-01 00:00:00", last: "2026-10-14 00:00:00", sandboxes: 0 },
							// SHIELD: agent sandboxes — only OpenShell's gateway carries a count.
							{ kind: "runtime", identifier: "openshell-gateway", catalog_id: "openshell", name: "NVIDIA OpenShell", vendor: "nvidia", version: "0.1.5", client: "", transport: "", target: "127.0.0.1:17670", models: "", path: "", user_name: "ana", host_name: "ana-mac", first: "2026-10-01 00:00:00", last: "2026-10-14 00:00:00", sandboxes: "2" },
						],
					}
				: { data: [] }
		);
		const { input, unavailable } = await readInventorySources("cfg_a", new Date("2026-10-14T12:00:00Z"));
		const query = direct.mock.calls.map(([p]) => p.query as string).find((q) => q.includes("shield360_collector_ai_software"))!;
		expect(query).toContain("database_config_id = 'cfg_a'");
		expect(query).toContain("LIMIT");
		expect(unavailable).toEqual([]);
		expect(input.installed).toEqual([
			expect.objectContaining({ kind: "runtime", identifier: "ollama", catalogId: "ollama", models: ["llama3.2:3b", "qwen3:8b"], user: "ana", host: "ana-mac", target: "127.0.0.1:11434" }),
			expect.objectContaining({ kind: "runtime", identifier: "openshell-gateway", catalogId: "openshell", sandboxes: 2 }),
		]);
		expect(input.installed?.[0].sandboxes).toBeUndefined();
	});

	it("filters underneath the aggregation, where an aggregate's alias cannot stand for the column", async () => {
		// ClickHouse read `evidence`, `name` and `runtimes` in WHERE as the
		// argMax/groupArray aliases of the same name and refused the query
		// (ILLEGAL_AGGREGATION), so installed software and on-device AI never loaded.
		direct.mockResolvedValue({ data: [] });
		await readInventorySources("cfg_a", new Date("2026-10-14T12:00:00Z"));
		const queries = direct.mock.calls.map(([p]) => p.query as string);
		for (const table of ["shield360_collector_ai_software", "shield360_collector_ai_runtimes"]) {
			const query = queries.find((q) => q.includes(table))!;
			expect(query).toMatch(new RegExp(`FROM \\(\\s*SELECT \\* FROM ${table} FINAL\\s+WHERE`));
			expect(query.slice(query.lastIndexOf(")"))).not.toMatch(/\bWHERE\b/);
		}
	});

	it("names the source when it cannot be read, and reads as empty before the table exists", async () => {
		direct.mockImplementation(async ({ query }: { query: string }) => (query.includes("FROM shield360_collector_ai_software") ? { err: "Code: 60. DB::Exception: Table default.shield360_collector_ai_software doesn't exist" } : { data: [] }));
		const missing = await readInventorySources("cfg_a", new Date());
		expect(missing.unavailable).toEqual([]);
		expect(missing.input.installed).toEqual([]);
		direct.mockImplementation(async ({ query }: { query: string }) => (query.includes("FROM shield360_collector_ai_software") ? { err: "Code: 241. Memory limit exceeded" } : { data: [] }));
		const failed = await readInventorySources("cfg_a", new Date());
		expect(failed.unavailable).toEqual(["installed software"]);
	});

	// SHIELD: AI inside installed apps — every installed app is reported, and
	// the register reads only those that may be AI, then keeps the classified.
	it("reads installed apps only where they may be AI, and keeps each one classified as AI", async () => {
		const base = { catalog_id: "", vendor: "", version: "1", client: "", transport: "", target: "", models: "", path: "/Applications/x.app", user_name: "ana", host_name: "ana-mac", first: "2026-10-01 00:00:00", last: "2026-10-14 00:00:00" };
		direct.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("FROM shield360_collector_ai_software")
				? {
						data: [
							{ ...base, kind: "installed_app", identifier: "com.example.camera", name: "Camera Pro", evidence: "model:coreml,lib:onnxruntime" },
							{ ...base, kind: "installed_app", identifier: "com.tinyspeck.slackmacgap", name: "Slack", evidence: "" },
							// The read's filter would leave this out; if it came back all the same, it is still not AI.
							{ ...base, kind: "installed_app", identifier: "com.example.calc", name: "Calc", evidence: "" },
							{ ...base, kind: "app", identifier: "notion.id", catalog_id: "notion", name: "Notion", vendor: "notion", evidence: "npm:ai-sdk" },
						],
					}
				: { data: [] }
		);
		const { input } = await readInventorySources("cfg_a", new Date("2026-10-14T12:00:00Z"));
		const query = direct.mock.calls.map(([p]) => p.query as string).find((q) => q.includes("shield360_collector_ai_software"))!;
		expect(query).toContain("kind != 'installed_app' OR evidence != ''");
		expect(query).toContain("'com.tinyspeck.slackmacgap'");
		expect(query).toContain("argMax(evidence, detected_at) AS evidence");
		expect(input.installed?.map((r) => [r.identifier, r.aiClass, r.aiClassSource, (r.evidence ?? []).join(",")])).toEqual([
			["com.example.camera", "ai_built_in", "evidence", "lib:onnxruntime,model:coreml"],
			["com.tinyspeck.slackmacgap", "ai_built_in", "catalog", ""],
			["notion.id", "ai_built_in", "catalog", "npm:ai-sdk"],
		]);
		const assets = assembleInventory(input, OFF, new Map(), new Date("2026-10-14T12:00:00Z"));
		expect(assets.filter((a) => a.aiClass === "ai_built_in").map((a) => a.key).sort()).toEqual(["app:bundle:com.example.camera", "app:bundle:com.tinyspeck.slackmacgap", "tool:notion"]);
	});
});
