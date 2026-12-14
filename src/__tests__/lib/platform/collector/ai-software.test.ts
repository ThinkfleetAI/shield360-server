/**
 * @jest-environment node
 */
// SHIELD: AI software inventory — what ingest writes for an `ai_software`
// record, and what the collection setting and a person's narrowing keep.
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	getGuardFingerprintKey: jest.fn(async () => "k"),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { filterCollectorEvents, narrowCollectorEvent } from "@/lib/platform/collector/collection-filter";
import { commandOnly, hostOnly, mcpTarget, sanitiseAiSoftware, withoutHome } from "@/lib/platform/collector/ai-software";
import type { CollectionLevels } from "@/lib/platform/collector/collection-levels";
import { AI_SOFTWARE_SCHEMA, COLLECTOR_SCHEMA, createTableQuery } from "@/lib/platform/collector/schema";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

const insert = connectorDataCollector as jest.Mock;
const ON: CollectionLevels = { browsing: "off", network: "off", contentCapture: "full", aiSoftware: "on" };
const OFF: CollectionLevels = { ...ON, aiSoftware: "off" };

// Fake credentials, built so no secret-shaped literal sits in the source.
const TOKEN = "gh" + "p_" + "Z".repeat(36);
const KEY = "sk-" + "ant-" + "k".repeat(40);

const item = (attrs: Record<string, unknown>) => ({
	name: COLLECTOR_EVENTS.aiSoftware,
	time: "2026-10-14T09:00:00.000Z",
	attrs: { "shield360.ai_software.scan": "full", ...attrs },
});

const app = item({
	"shield360.ai_software.kind": "app",
	"shield360.ai_software.identifier": "com.openai.chat",
	"shield360.ai_software.catalog_id": "chatgpt",
	"shield360.ai_software.name": "ChatGPT",
	"shield360.ai_software.vendor": "openai",
	"shield360.ai_software.version": "1.2025.140",
	"shield360.ai_software.path": "/Applications/ChatGPT.app",
	"shield360.ai_software.user": "ana",
	"shield360.ai_software.detected_at": "2026-10-14T09:00:00Z",
});

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null });
});

describe("the ai_software table", () => {
	it("is a collector table with a TTL, keyed per machine, person, item and day", () => {
		expect(COLLECTOR_SCHEMA).toContain(AI_SOFTWARE_SCHEMA);
		expect(AI_SOFTWARE_SCHEMA.table).toBe(COLLECTOR_TABLES.aiSoftware);
		const ddl = createTableQuery(AI_SOFTWARE_SCHEMA);
		expect(ddl).toContain("CREATE TABLE IF NOT EXISTS shield360_collector_ai_software");
		expect(ddl).toContain("ORDER BY (database_config_id, host_name, user_name, kind, client, identifier, target, toDate(detected_at))");
		expect(ddl).toMatch(/TTL toDateTime\(detected_at\) \+ INTERVAL 365 DAY DELETE$/);
		// Nothing that could hold an MCP server's arguments, environment or headers.
		for (const column of AI_SOFTWARE_SCHEMA.columns) expect(column.name).not.toMatch(/^(args?|env|environment|headers?|tokens?|secrets?|command_line)$/);
	});

	it("ingests a record into its columns, with the tenant and collector from the token", async () => {
		const outcome = await ingestCollectorEvents({
			events: [app],
			resource: { "host.name": "mac-1", "user.name": "ana", "os.type": "darwin" },
			tenantId: "db-1",
			collectorId: "col-1",
		});
		expect(outcome.byTable).toEqual({ [COLLECTOR_TABLES.aiSoftware]: 1 });
		const [params] = insert.mock.calls[0];
		expect(params.table).toBe(COLLECTOR_TABLES.aiSoftware);
		expect(params.values[0]).toMatchObject({
			detected_at: "2026-10-14 09:00:00.000",
			kind: "app",
			identifier: "com.openai.chat",
			catalog_id: "chatgpt",
			name: "ChatGPT",
			vendor: "openai",
			version: "1.2025.140",
			path: "/Applications/ChatGPT.app",
			os_user: "ana",
			scan: "full",
			host_name: "mac-1",
			user_name: "ana",
			database_config_id: "db-1",
			collector_id: "col-1",
		});
	});
});

describe("collection filter", () => {
	it("drops every record when the setting is off for the person", () => {
		const out = filterCollectorEvents([app], { "user.name": "ana" }, (names) => (names.includes("ana") ? OFF : ON));
		expect(out.events).toEqual([]);
		expect(out.summary.dropped).toBe(1);
		const kept = filterCollectorEvents([app], { "user.name": "bo" }, (names) => (names.includes("ana") ? OFF : ON));
		expect(kept.events).toEqual([app]);
	});

	it("leaves a current collector's record as it is", () => {
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.aiSoftware, app.attrs, ON)).toEqual({ attrs: app.attrs, changed: false });
	});

	it("reduces what an old or modified collector sends about an MCP server to name, transport and host or command", () => {
		const leaky = item({
			"shield360.ai_software.kind": "mcp_server",
			"shield360.ai_software.identifier": "github",
			"shield360.ai_software.client": "cursor",
			"shield360.ai_software.transport": "stdio",
			"shield360.ai_software.target": `/Users/ana/bin/github-mcp --token ${TOKEN}`,
			"shield360.ai_software.path": "/Users/ana/.cursor/mcp.json",
			"shield360.ai_software.version": KEY,
			"shield360.ai_software.models": KEY,
		});
		const out = narrowCollectorEvent(COLLECTOR_EVENTS.aiSoftware, leaky.attrs, ON)!;
		expect(out.changed).toBe(true);
		expect(out.attrs["shield360.ai_software.target"]).toBe("github-mcp");
		expect(JSON.stringify(out.attrs)).not.toContain(TOKEN);
		expect(JSON.stringify(out.attrs)).not.toContain(KEY);
		expect(JSON.stringify(out.attrs)).not.toContain("/Users/ana");

		const remote = narrowCollectorEvent(
			COLLECTOR_EVENTS.aiSoftware,
			item({
				"shield360.ai_software.kind": "mcp_server",
				"shield360.ai_software.identifier": "remote",
				"shield360.ai_software.target": `https://ana:pw@mcp.example.com:8443/sse?key=${KEY}`,
			}).attrs,
			ON
		)!;
		expect(remote.attrs["shield360.ai_software.target"]).toBe("mcp.example.com:8443");
	});

	it("writes an app's install path in a home directory as ~, and keeps paths for apps only", () => {
		const out = sanitiseAiSoftware({ ...app.attrs, "shield360.ai_software.path": "/Users/ana/Applications/Cursor.app" })!;
		expect(out.attrs["shield360.ai_software.path"]).toBe("~/Applications/Cursor.app");
		const ext = sanitiseAiSoftware({
			"shield360.ai_software.kind": "ide_extension",
			"shield360.ai_software.identifier": "github.copilot",
			"shield360.ai_software.path": "/home/ana/.vscode/extensions/github.copilot-1.0.0",
		})!;
		expect(ext.attrs["shield360.ai_software.path"]).toBeUndefined();
	});

	it("drops a record of an unknown kind or without an identifier", () => {
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.aiSoftware, { "shield360.ai_software.kind": "browser_history", "shield360.ai_software.identifier": "x" }, ON)).toBeNull();
		expect(narrowCollectorEvent(COLLECTOR_EVENTS.aiSoftware, { "shield360.ai_software.kind": "app", "shield360.ai_software.identifier": " " }, ON)).toBeNull();
	});

	it("reduces targets and paths", () => {
		expect(hostOnly("https://u:p@Host.example.com/a?b=c")).toBe("host.example.com");
		expect(hostOnly("not a url")).toBe("");
		expect(commandOnly("C:\\Program Files\\nodejs\\node.exe --key x")).toBe("node.exe");
		expect(commandOnly("npx -y @scope/server")).toBe("npx");
		expect(commandOnly(`API_KEY=${KEY} srv`)).toBe("API_KEY");
		expect(mcpTarget(undefined)).toBe("");
		expect(withoutHome("C:\\Users\\ana\\AppData\\Local\\Programs\\cursor")).toBe("~/AppData/Local/Programs/cursor");
		expect(withoutHome("/home/ana/Apps/Jan.AppImage")).toBe("~/Apps/Jan.AppImage");
		expect(withoutHome("/Applications/Claude.app")).toBe("/Applications/Claude.app");
	});
});
