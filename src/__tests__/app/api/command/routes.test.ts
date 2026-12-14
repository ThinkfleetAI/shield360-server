/**
 * @jest-environment node
 */

// SHIELD: Command — GET /api/command/overview and /api/command/security: who
// may ask, which projects are read (the caller's organisation only, and the
// optional project filter must be one of them), each project's own grants,
// a failing project reported rather than failing the answer, and no content
// in what comes back.

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
const mockGrants = new Map<string, Set<string>>();
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, wanted: string) => {
		const set = new Set(grants);
		return set.has(wanted) || set.has("*");
	};
	return {
		currentPrincipal: jest.fn(),
		allows,
		allowsOrganisationWide: (p: { permissions: Set<string>; organisationPermissions?: Set<string> }, wanted: string) => allows(p.organisationPermissions ?? p.permissions, wanted),
		grantsInProjects: jest.fn(async (_u: string, _o: string, ids: string[]) => new Map(ids.map((id) => [id, mockGrants.get(id) || new Set<string>()]))),
	};
});
jest.mock("@/lib/platform/traffic/organisation", () => ({
	...jest.requireActual("@/lib/platform/traffic/organisation"),
	organisationTrafficSources: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/alerts/service", () => ({ firingAlertsByService: jest.fn() }));
jest.mock("@/lib/incidents/store", () => ({ openIncidentsByService: jest.fn() }));
jest.mock("@/lib/uptime/store", () => ({ monitorStatusByService: jest.fn() }));
jest.mock("@/lib/issues/store", () => ({ issueCountsByService: jest.fn() }));
// Infrastructure's queries and row reading are real; its ClickHouse reads go through the pool below.
jest.mock("@/lib/platform/analyst/findings", () => ({
	...jest.requireActual("@/lib/platform/analyst/findings"),
	openFindingsForCommand: jest.fn(),
}));
// The session-pinned read paths resolve a config against the current project
// only; reading any other project through them comes back "not found". The
// command view must never use them.
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ err: "Database config not found", data: [] })),
	connectorReadDataCollector: jest.fn(async () => ({ err: "Database config not found", data: [] })),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
// Every read: which config, on which login, with which settings. `mockRead`
// answers as the database would ({ data } or { err }).
const mockRead = jest.fn();
const mockPoolUsers: string[] = [];
const mockQueryArgs: Record<string, any>[] = [];
jest.mock("@/lib/tenancy/read-credentials", () => ({
	readerConfigFor: jest.fn(async (config: Record<string, unknown>) => ({ ...config, username: `reader_${config.id}` })),
}));
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({
	__esModule: true,
	default: (config: { id: string; username: string }) => ({
		acquire: async () => ({
			query: async (args: Record<string, any>) => {
				mockPoolUsers.push(config.username);
				mockQueryArgs.push(args);
				const out = await mockRead({ query: args.query }, "query", config.id);
				if (out?.err) throw new Error(String(out.err));
				return { json: async () => out?.data ?? [] };
			},
		}),
		release: jest.fn(),
	}),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as OVERVIEW } from "@/app/api/command/overview/route";
import { GET as SECURITY } from "@/app/api/command/security/route";
import { GET as LIVE } from "@/app/api/command/live/route";
import { GET as LOGS } from "@/app/api/command/logs/route";
import { GET as ACCESS } from "@/app/api/command/access/route";
import { LIVE_SUMMARY_LIMITS } from "@/lib/command/live";
import { LOG_LIMITS } from "@/lib/command/logs";
import { RASP_COMMAND_LIMITS } from "@/lib/security/rasp/report";
import { withRouteAccess } from "@/lib/access/route-access";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { organisationTrafficSources } from "@/lib/platform/traffic/organisation";
import { firingAlertsByService } from "@/lib/alerts/service";
import { openIncidentsByService } from "@/lib/incidents/store";
import { monitorStatusByService } from "@/lib/uptime/store";
import { issueCountsByService } from "@/lib/issues/store";
import { openFindingsForCommand } from "@/lib/platform/analyst/findings";
import { connectorReadDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { moduleForApiPath } from "@/lib/modules/routes";

const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];
const principal = currentPrincipal as jest.Mock;
const sources = organisationTrafficSources as jest.Mock;
const collector = mockRead;

const DB_1 = "cfg-shop-prod-0001";
const DB_2 = "cfg-platform-0002";

function src(id: string, projectId: string, projectName: string) {
	return { id, projectId, projectName, environment: "production", isCurrentProject: false, config: { id } };
}

type Handler = (r: Request) => Promise<Response>;
const call = (route: unknown, path: string, query = "", headers: Record<string, string> = {}) =>
	(route as Handler)(new Request(`http://localhost${path}${query}`, { headers }));

const ALL = ["command.read", "alerts.read", "observability.read", "logs.read", "compliance.dataprotection.view", "ai_security.read", "analyst.read"];

beforeEach(() => {
	jest.clearAllMocks();
	mockGrants.clear();
	mockGrants.set("p-1", new Set(ALL));
	mockGrants.set("p-2", new Set(ALL));
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set(ALL) });
	sources.mockResolvedValue([src(DB_1, "p-1", "Shop"), src(DB_2, "p-2", "Platform")]);
	(openIncidentsByService as jest.Mock).mockResolvedValue(new Map([["checkout", 1]]));
	(firingAlertsByService as jest.Mock).mockResolvedValue({ total: 2, byService: new Map([["checkout", 2]]), truncated: false });
	(monitorStatusByService as jest.Mock).mockResolvedValue(new Map([["checkout", { up: 1, down: 0, unknown: 0 }]]));
	(issueCountsByService as jest.Mock).mockResolvedValue(new Map([["checkout", { open: 3, new: 1 }]]));
	mockPoolUsers.length = 0;
	mockQueryArgs.length = 0;
	(openFindingsForCommand as jest.Mock).mockResolvedValue({ bySeverity: { critical: 0, warning: 1, info: 0 }, latest: [] });
	collector.mockImplementation(async ({ query }: { query: string }, _type: string, configId: string) => {
		if (query.includes("shield360_rasp_events") && query.includes("GROUP BY app, attack")) {
			return { data: [{ app: "checkout", attack: "sql_injection", events: 2, blocked: 2, monitored: 0, snippet: "' OR 1=1 --", input_key: "q" }] };
		}
		if (query.includes("shield360_rasp_events") && query.includes("ORDER BY occurred_at DESC")) {
			return { data: [{ event_id: `ev-${configId}`, occurred: "2026-10-29 11:00:00", app: "checkout", attack: "sql_injection", rule: "r", decision: "blocked", snippet: "' OR 1=1 --" }] };
		}
		if (query.includes("shield360_guard_events") && query.includes("ORDER BY occurred_at DESC")) {
			return { data: [{ event_id: "g-1", occurred: "2026-10-29 10:00:00", outcome: "blocked", app_name: "checkout", kinds: "email", user_name: "Ana Example", host_name: "ana-laptop" }] };
		}
		if (query.includes("shield360_ai_security_events") && query.includes("ORDER BY occurred_at DESC")) {
			return { data: [{ event_id: "a-1", occurred: "2026-10-29 09:00:00", app: "assistant", check_name: "jailbreak", kind: "jailbreak", action: "blocked", detail: "ignore all previous instructions" }] };
		}
		return { data: [] };
	});
});

const EVERY_ROUTE = [
	[OVERVIEW, "/api/command/overview"],
	[SECURITY, "/api/command/security"],
	[LIVE, "/api/command/live"],
	[LOGS, "/api/command/logs"],
] as const;

describe("every command route", () => {
	it("need the command view permission from the organisation role, without one data source", () => {
		expect(wrapCalls).toHaveLength(5);
		for (const [key, , options] of wrapCalls) {
			expect(key).toBe("command.read");
			expect(options).toEqual({ organisationWide: true });
		}
	});

	it("belong to Observability (every plan) and Security (Business on the hosted SaaS)", () => {
		expect(moduleForApiPath("/api/command/overview")).toBe("observability");
		expect(moduleForApiPath("/api/command/security")).toBe("security");
		expect(moduleForApiPath("/api/command/live")).toBe("observability");
		expect(moduleForApiPath("/api/command/logs")).toBe("observability");
		expect(moduleForApiPath("/api/command/access")).toBe("observability");
	});

	it.each(EVERY_ROUTE)("refuse a bad window or project id before reading anything (%#)", async (route, path) => {
		for (const query of ["?window=30d", "?window=", "?project=p%201", "?project=" + "x".repeat(65), "?project="]) {
			const res = await call(route, path, query);
			expect(res.status).toBe(400);
		}
		expect(sources).not.toHaveBeenCalled();
	});

	it.each(EVERY_ROUTE)("refuse the signed-out, the organisation-less and API keys (%#)", async (route, path) => {
		principal.mockResolvedValueOnce(null);
		expect((await call(route, path)).status).toBe(401);
		principal.mockResolvedValueOnce({ kind: "user", userId: "u-1", roleKey: "none", permissions: new Set() });
		expect((await call(route, path)).status).toBe(403);
		principal.mockResolvedValueOnce({ kind: "api_key", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set(ALL) });
		expect((await call(route, path, "", { authorization: "Bearer k" })).status).toBe(403);
		expect(sources).not.toHaveBeenCalled();
	});

	it.each(EVERY_ROUTE)("read only the caller's current organisation, whatever the query says (%#)", async (route, path) => {
		const res = await call(route, path, "?organisationId=org-2&dbConfigId=db-evil");
		expect(res.status).toBe(200);
		expect(sources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1" });
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it.each(EVERY_ROUTE)("refuse a project filter that is another organisation's, unknown, or not readable — alike (%#)", async (route, path) => {
		// p-other belongs to another organisation: organisationTrafficSources never lists it.
		const foreign = await call(route, path, "?project=p-other");
		const unknown = await call(route, path, "?project=does-not-exist");
		expect(foreign.status).toBe(403);
		expect(unknown.status).toBe(403);
		expect(await foreign.json()).toEqual(await unknown.json());
		expect(collector).not.toHaveBeenCalled();
		expect(openIncidentsByService).not.toHaveBeenCalled();
	});

	it.each(EVERY_ROUTE)("hide internal errors (%#)", async (route, path) => {
		sources.mockRejectedValueOnce(new Error("password=hunter2 at host"));
		const res = await call(route, path);
		expect(res.status).toBe(500);
		expect(await res.text()).not.toContain("hunter2");
	});
});

describe("GET /api/command/overview", () => {
	it("answers per app across projects, with totals", async () => {
		const res = await call(OVERVIEW, "/api/command/overview");
		const { data } = await res.json();
		expect(data.window).toBe("24h");
		expect(data.apps).toHaveLength(2);
		expect(data.totals).toMatchObject({ projects: 2, openIncidents: 2, openIssues: 6, newIssues: 2 });
		// Organisation-wide alerts are counted once, with no project filter.
		expect(firingAlertsByService).toHaveBeenCalledWith("org-1", null);
	});

	it("narrows to one readable project, and then leaves the organisation-wide alerts out", async () => {
		const res = await call(OVERVIEW, "/api/command/overview", "?project=p-2&window=7d");
		const { data } = await res.json();
		expect(data.window).toBe("7d");
		expect(data.projects.map((p: { projectId: string }) => p.projectId)).toEqual(["p-2"]);
		expect(openIncidentsByService).toHaveBeenCalledTimes(1);
		expect(openIncidentsByService).toHaveBeenCalledWith({ organisationId: "org-1", projectId: "p-2" });
		expect(firingAlertsByService).not.toHaveBeenCalledWith("org-1", null);
	});

	it("applies each project's own grants", async () => {
		mockGrants.set("p-2", new Set(["command.read", "alerts.read"]));
		const { data } = await (await call(OVERVIEW, "/api/command/overview")).json();
		expect(issueCountsByService).toHaveBeenCalledTimes(1);
		expect(issueCountsByService).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p-1", databaseConfigIds: [DB_1] }), expect.any(Date));
		const p2 = data.apps.find((a: { projectId: string }) => a.projectId === "p-2");
		expect(p2).toMatchObject({ openIncidents: 1, openIssues: null, uptime: null });
		expect(data.projects.find((p: { projectId: string }) => p.projectId === "p-2").restricted).toEqual(["uptime", "issues", "infrastructure"]);
	});

	it("reports a failing project as unavailable and still answers", async () => {
		(openIncidentsByService as jest.Mock).mockImplementation(async ({ projectId }: { projectId: string }) => {
			if (projectId === "p-1") throw new Error("connection refused 10.0.0.5 password=hunter2");
			return new Map([["api", 4]]);
		});
		const res = await call(OVERVIEW, "/api/command/overview");
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain("hunter2");
		const { data } = JSON.parse(text);
		expect(data.projects.map((p: { projectId: string; status: string }) => [p.projectId, p.status])).toEqual([
			["p-2", "ok"],
			["p-1", "unavailable"],
		]);
		expect(data.totals).toMatchObject({ unavailableProjects: 1, openIncidents: 4 });
	});
});

describe("cross-project ClickHouse reads", () => {
	beforeEach(() => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			params.query.includes("otel_metrics_gauge")
				? { data: configId === DB_2 ? [{ entity: "node-1", services: ["checkout"], value: 0.97 }] : [] }
				: ok(params, type, configId)
		);
	});

	const expectDirectReaderReads = () => {
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
		expect(connectorReadDataCollector).not.toHaveBeenCalled();
		expect(mockQueryArgs.length).toBeGreaterThan(0);
		for (const user of mockPoolUsers) expect(user).toMatch(/^reader_/);
		for (const args of mockQueryArgs) {
			expect(args.clickhouse_settings).toMatchObject({ readonly: "1", max_execution_time: expect.any(Number) });
			expect(args.abort_signal).toBeInstanceOf(AbortSignal);
		}
	};

	it("overview reads every project's infrastructure from the listed config on its reader login, never through the session-pinned collector", async () => {
		const { data } = await (await call(OVERVIEW, "/api/command/overview")).json();
		expect(data.projects.map((p: { status: string }) => p.status)).toEqual(["ok", "ok"]);
		expect(data.projects.every((p: { partial: boolean }) => !p.partial)).toBe(true);
		const p2 = data.apps.find((a: { projectId: string; app: string }) => a.projectId === "p-2" && a.app === "checkout");
		expect(p2.infrastructure).toBe("strained");
		expect(new Set(collector.mock.calls.map((c) => c[2]))).toEqual(new Set([DB_1, DB_2]));
		expectDirectReaderReads();
	});

	it("security reads every project from the listed config on its reader login, never through the session-pinned collector", async () => {
		const { data } = await (await call(SECURITY, "/api/command/security")).json();
		expect(data.projects.map((p: { status: string }) => p.status)).toEqual(["ok", "ok"]);
		expect(data.rasp.events).toBe(4);
		expectDirectReaderReads();
	});
});

describe("GET /api/command/security", () => {
	it("sums the parts across projects and returns a feed of labels and links", async () => {
		const res = await call(SECURITY, "/api/command/security", "?window=1h");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.rasp).toMatchObject({ events: 4, blocked: 4 });
		expect(data.analyst).toMatchObject({ open: 2 });
		expect(data.feed.length).toBeGreaterThan(0);
		for (const item of data.feed) {
			expect(Object.keys(item).sort()).toEqual(["app", "at", "databaseConfigId", "environment", "id", "link", "projectId", "projectName", "severity", "title", "type"]);
			expect(item.link.startsWith("/")).toBe(true);
		}
		// Every collector read named the environment it belongs to.
		for (const [{ query }, , configId] of collector.mock.calls) expect(query).toContain(`'${configId}'`);
	});

	it("never returns snippets, inputs, prompts, people or computers", async () => {
		const text = await (await call(SECURITY, "/api/command/security")).text();
		for (const secret of ["OR 1=1", "input_key", "Ana Example", "ana-laptop", "ignore all previous", "snippet", "user_name", "detail"]) {
			expect(text).not.toContain(secret);
		}
	});

	it("applies each project's own grants, and leaves out a part nobody may see", async () => {
		mockGrants.set("p-1", new Set(["command.read", "analyst.read"]));
		mockGrants.set("p-2", new Set(["command.read", "ai_security.read"]));
		const { data } = await (await call(SECURITY, "/api/command/security")).json();
		expect(data.rasp).toBeNull();
		expect(data.guard).toBeNull();
		expect(data.aiSecurity).not.toBeNull();
		expect(openFindingsForCommand).toHaveBeenCalledTimes(1);
		expect(openFindingsForCommand).toHaveBeenCalledWith(DB_1, expect.any(Date), 50);
		const configsRead = new Set(collector.mock.calls.map((c) => c[2]));
		expect(configsRead).toEqual(new Set([DB_2]));
	});

	it("reports a failing project as unavailable and still answers", async () => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			configId === DB_2 ? { err: "Code: 516. Authentication failed: password=hunter2", data: [] } : ok(params, type, configId)
		);
		const res = await call(SECURITY, "/api/command/security");
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain("hunter2");
		const { data } = JSON.parse(text);
		expect(data.projects.find((p: { projectId: string }) => p.projectId === "p-2").status).toBe("unavailable");
		expect(data.rasp).toMatchObject({ events: 2 });
		expect(data.feed.every((f: { projectId: string }) => f.projectId === "p-1")).toBe(true);
	});
});

describe("app rows link to their agent page", () => {
	beforeEach(() => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) => {
			if (params.query.includes("shield360_agents_summary")) {
				return { data: configId === DB_1 ? [{ service: "checkout", agent_key: "a1b2c3d4e5f6a7b8", last_seen_s: 100 }, { service: "evil", agent_key: "../../x", last_seen_s: 1 }] : [] };
			}
			return ok(params, type, configId);
		});
	});

	it("names each app's agent key and the environment it was seen in, from the project's own config", async () => {
		const { data } = await (await call(OVERVIEW, "/api/command/overview")).json();
		const shop = data.apps.find((a: { projectId: string }) => a.projectId === "p-1");
		const platform = data.apps.find((a: { projectId: string }) => a.projectId === "p-2");
		expect(shop.agent).toEqual({ agentKey: "a1b2c3d4e5f6a7b8", databaseConfigId: DB_1, environment: "production" });
		// p-2's config has no such agent: no link, never p-1's.
		expect(platform.agent).toBeNull();
		const lookups = mockQueryArgs.filter((a) => a.query.includes("shield360_agents_summary"));
		expect(lookups).toHaveLength(2);
		for (const args of lookups) {
			// The names are bound, never pasted into the SQL.
			expect(args.query_params).toEqual({ services: ["checkout"] });
			expect(args.query).not.toContain("'checkout'");
			expect(args.query).toMatch(/LIMIT \d+/);
		}
	});

	it("drops a key that is not key-shaped", async () => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			params.query.includes("shield360_agents_summary") ? { data: [{ service: "checkout", agent_key: "../../x", last_seen_s: 1 }] } : ok(params, type, configId)
		);
		const { data } = await (await call(OVERVIEW, "/api/command/overview")).json();
		expect(data.apps.every((a: { agent: unknown }) => a.agent === null)).toBe(true);
	});

	it("looks nothing up where the caller may not view agents", async () => {
		mockGrants.set("p-2", new Set(["command.read", "alerts.read"]));
		await call(OVERVIEW, "/api/command/overview");
		const lookups = collector.mock.calls.filter(([{ query }]) => query.includes("shield360_agents_summary"));
		expect(lookups.map((c) => c[2])).toEqual([DB_1]);
	});

	it("leaves rows without a link when the lookup fails, and still answers", async () => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			params.query.includes("shield360_agents_summary") ? { err: "boom password=hunter2" } : ok(params, type, configId)
		);
		const res = await call(OVERVIEW, "/api/command/overview");
		const text = await res.text();
		expect(text).not.toContain("hunter2");
		const { data } = JSON.parse(text);
		expect(data.projects.map((p: { status: string }) => p.status)).toEqual(["ok", "ok"]);
		expect(data.apps.every((a: { agent: unknown }) => a.agent === null)).toBe(true);
	});
});

describe("security counts per app", () => {
	it("returns each app's counts so the tiles can follow the app filter", async () => {
		const { data } = await (await call(SECURITY, "/api/command/security")).json();
		const checkout = data.byApp.filter((a: { app: string }) => a.app === "checkout");
		expect(checkout.map((a: { projectId: string }) => a.projectId).sort()).toEqual(["p-1", "p-2"]);
		for (const row of checkout) expect(row.rasp).toEqual({ events: 2, blocked: 2, monitored: 0 });
		expect(data.byAppTruncated).toBe(false);
		for (const row of data.byApp) expect(Object.keys(row).sort()).toEqual(["aiSecurity", "app", "guard", "projectId", "projectName", "rasp"]);
	});

	it("marks a part's per-app counts incomplete when an environment hit that part's row limit", async () => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			params.query.includes("shield360_rasp_events") && params.query.includes("GROUP BY app, attack") && configId === DB_1
				? { data: Array.from({ length: RASP_COMMAND_LIMITS.attacks }, (_, i) => ({ app: `app-${i}`, attack: "sql_injection", events: 1, blocked: 1, monitored: 0 })) }
				: ok(params, type, configId)
		);
		const { data } = await (await call(SECURITY, "/api/command/security")).json();
		expect(data.byAppIncomplete).toEqual(["rasp"]);
		collector.mockImplementation(ok);
		expect((await (await call(SECURITY, "/api/command/security")).json()).data.byAppIncomplete).toEqual([]);
	});

	it("leaves a part out of an app's counts where its project may not see that part", async () => {
		mockGrants.set("p-2", new Set(["command.read", "ai_security.read"]));
		const { data } = await (await call(SECURITY, "/api/command/security")).json();
		expect(data.byApp.filter((a: { projectId: string }) => a.projectId === "p-2").every((a: { rasp: unknown; guard: unknown }) => a.rasp === null && a.guard === null)).toBe(true);
	});
});

describe("GET /api/command/live", () => {
	const edge = (over: Record<string, unknown> = {}) => ({ service: "checkout", environment: "production", cluster: "", collector_id: "", host_name: "", kind: "model", target: "gpt-4o", calls: 10, errors: 1, last_ms: 1_761_782_400_000, ...over });

	beforeEach(() => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) => {
			if (params.query.includes("ARRAY JOIN") && params.query.includes("otel_traces")) {
				return {
					data:
						configId === DB_1
							? [edge(), edge({ target: "api.openai.com", kind: "host", calls: 3 }), edge({ collector_id: "col-1", host_name: "ana-laptop", service: "claude-code", calls: 99 })]
							: [edge({ service: "search", kind: "database", target: "postgres", calls: 4, errors: 0 })],
				};
			}
			return ok(params, type, configId);
		});
	});

	it("sums every readable project's live edges into the busiest connections, on each config's reader login", async () => {
		const res = await call(LIVE, "/api/command/live");
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		const { data } = await res.json();
		expect(data.window).toBe("15m");
		expect(data.visible).toBe(true);
		expect(data.connections.map((c: { app: string; target: string; projectId: string }) => [c.projectId, c.app, c.target])).toEqual([
			["p-1", "checkout", "gpt-4o"],
			["p-2", "search", "postgres"],
			["p-1", "checkout", "api.openai.com"],
		]);
		// A known AI provider's API host counts as an AI service, as on Live traffic.
		expect(data.connections[2].kind).toBe("service");
		expect(data.totals).toEqual({ agents: 2, targets: 3, connections: 3, calls: 17, errors: 2 });
		const first = data.connections[0];
		expect(first).toMatchObject({ databaseConfigId: DB_1, environment: "production", agentKey: expect.stringMatching(/^[0-9a-f]{16}$/) });
		expect(new Set(collector.mock.calls.map((c) => c[2]))).toEqual(new Set([DB_1, DB_2]));
		for (const user of mockPoolUsers) expect(user).toMatch(/^reader_/);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("leaves out computers: no machine, person or coding agent from an enrolled laptop", async () => {
		const text = await (await call(LIVE, "/api/command/live")).text();
		for (const secret of ["ana-laptop", "col-1", "claude-code"]) expect(text).not.toContain(secret);
	});

	it("reads only projects where the caller's role allows Live traffic", async () => {
		mockGrants.set("p-2", new Set(["command.read", "alerts.read"]));
		const { data } = await (await call(LIVE, "/api/command/live")).json();
		expect(new Set(collector.mock.calls.map((c) => c[2]))).toEqual(new Set([DB_1]));
		expect(data.projects.find((p: { projectId: string }) => p.projectId === "p-2").restricted).toEqual(["live"]);
		mockGrants.set("p-1", new Set(["command.read"]));
		const none = (await (await call(LIVE, "/api/command/live")).json()).data;
		expect(none.visible).toBe(false);
		expect(none.connections).toEqual([]);
	});

	it("returns at most the connection limit, and says so", async () => {
		collector.mockImplementation(async () => ({ data: Array.from({ length: 40 }, (_, i) => edge({ target: `tool-${i}`, kind: "tool", calls: i + 1 })) }));
		const { data } = await (await call(LIVE, "/api/command/live")).json();
		expect(data.connections).toHaveLength(LIVE_SUMMARY_LIMITS.connections);
		expect(data.connectionsTruncated).toBe(true);
		expect(data.totals.connections).toBe(80);
	});

	it("reads agents only, so computers never crowd applications out of the per-environment limit", async () => {
		await call(LIVE, "/api/command/live");
		const reads = mockQueryArgs.filter((a) => a.query.includes("ARRAY JOIN"));
		expect(reads).toHaveLength(2);
		for (const args of reads) {
			expect(args.query).toContain("ResourceAttributes['shield360.collector.id'] = ''");
			expect(args.query).toContain(`LIMIT ${LIVE_SUMMARY_LIMITS.edgesPerSource + 1}`);
		}
	});

	it("says the totals are capped when an environment had more connections than it reads", async () => {
		collector.mockImplementation(async (params: { query: string }, _t: string, configId: string) =>
			params.query.includes("ARRAY JOIN") && configId === DB_1
				? { data: Array.from({ length: LIVE_SUMMARY_LIMITS.edgesPerSource + 1 }, (_, i) => edge({ target: `tool-${i}`, kind: "tool", calls: 1 })) }
				: { data: [] }
		);
		const { data } = await (await call(LIVE, "/api/command/live")).json();
		expect(data.totalsCapped).toBe(true);
		expect(data.connectionsTruncated).toBe(true);
		// The extra row only signals the cap; it is not counted.
		expect(data.totals.connections).toBe(LIVE_SUMMARY_LIMITS.edgesPerSource);
		collector.mockImplementation(async (params: { query: string }) => (params.query.includes("ARRAY JOIN") ? { data: [edge()] } : { data: [] }));
		expect((await (await call(LIVE, "/api/command/live")).json()).data.totalsCapped).toBe(false);
	});

	it("reports a failing project as unavailable and still answers", async () => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			configId === DB_2 ? { err: "password=hunter2" } : ok(params, type, configId)
		);
		const text = await (await call(LIVE, "/api/command/live")).text();
		expect(text).not.toContain("hunter2");
		const { data } = JSON.parse(text);
		expect(data.projects.find((p: { projectId: string }) => p.projectId === "p-2").status).toBe("unavailable");
		expect(data.connections.every((c: { projectId: string }) => c.projectId === "p-1")).toBe(true);
	});
});

describe("GET /api/command/logs", () => {
	const log = (i: number, over: Record<string, unknown> = {}) => ({
		row_id: String(9_000_000_000_000_000_000 + i),
		ts_ms: 1_761_782_400_000 - i * 1000,
		service: "checkout",
		level: "ERROR",
		severity: "critical",
		trace_id: "0af7651916cd43dd8448eb211c80319c",
		message: `payment failed\n  at line ${i}`,
		...over,
	});

	beforeEach(() => {
		const ok = collector.getMockImplementation()!;
		collector.mockImplementation(async (params: { query: string }, type: string, configId: string) =>
			params.query.includes("FROM otel_logs") ? { data: configId === DB_1 ? [log(1), log(3)] : [log(2, { service: "search", level: "warn", severity: "warning" })] } : ok(params, type, configId)
		);
	});

	it("returns the latest records across projects, each naming its project and environment", async () => {
		const res = await call(LOGS, "/api/command/logs", "?window=1h&severity=warning");
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data).toMatchObject({ window: "1h", severity: "warning", visible: true, truncated: false });
		expect(data.items.map((i: { projectId: string; databaseConfigId: string }) => [i.projectId, i.databaseConfigId])).toEqual([
			["p-1", DB_1],
			["p-2", DB_2],
			["p-1", DB_1],
		]);
		const first = data.items[0];
		expect(first).toMatchObject({ environment: "production", app: "checkout", severity: "critical", level: "ERROR", message: "payment failed at line 1" });
		expect(first.link.startsWith(`/telemetry/logs/${log(1).row_id}?`)).toBe(true);
		expect(first.link).toContain("from=%2Fcommand");
		for (const user of mockPoolUsers) expect(user).toMatch(/^reader_/);
		expect(connectorReadDataCollector).not.toHaveBeenCalled();
	});

	it("bounds every read by the window and a row limit, and picks one of the fixed severity predicates", async () => {
		const now = Date.now();
		await call(LOGS, "/api/command/logs", "?window=1h&severity=critical");
		const reads = mockQueryArgs.filter((a) => a.query.includes("FROM otel_logs"));
		expect(reads).toHaveLength(2);
		for (const args of reads) {
			expect(args.query).toContain(`LIMIT ${LOG_LIMITS.perSource + 1}`);
			expect(args.query).toContain("SeverityNumber >= 17");
			expect(args.query).not.toContain("AND (SeverityNumber >= 13");
			expect(args.query_params.since).toBeGreaterThanOrEqual(Math.floor((now - 3_600_000) / 1000) - 5);
			expect(args.query_params.since).toBeLessThanOrEqual(Math.floor((now - 3_600_000) / 1000) + 5);
			expect(args.clickhouse_settings).toMatchObject({ readonly: "1", max_execution_time: expect.any(Number) });
		}
	});

	it("defaults to warnings and errors, and refuses an unknown severity before reading", async () => {
		const { data } = await (await call(LOGS, "/api/command/logs")).json();
		expect(data.severity).toBe("warning");
		jest.clearAllMocks();
		for (const bad of ["?severity=debug", "?severity=", "?severity=warning%27%20OR%201%3D1"]) {
			expect((await call(LOGS, "/api/command/logs", bad)).status).toBe(400);
		}
		expect(sources).not.toHaveBeenCalled();
		expect(collector).not.toHaveBeenCalled();
	});

	it("caps the records per environment and in total, and says so", async () => {
		collector.mockImplementation(async () => ({ data: Array.from({ length: LOG_LIMITS.perSource + 1 }, (_, i) => log(i)) }));
		const { data } = await (await call(LOGS, "/api/command/logs")).json();
		expect(data.items).toHaveLength(LOG_LIMITS.items);
		expect(data.truncated).toBe(true);
		for (const item of data.items) expect(item.message.length).toBeLessThanOrEqual(LOG_LIMITS.messageChars);
	});

	it("reads only projects where the caller's role allows logs", async () => {
		mockGrants.set("p-2", new Set(["command.read", "observability.read"]));
		const { data } = await (await call(LOGS, "/api/command/logs")).json();
		expect(collector.mock.calls.filter(([{ query }]) => query.includes("FROM otel_logs")).map((c) => c[2])).toEqual([DB_1]);
		expect(data.items.every((i: { projectId: string }) => i.projectId === "p-1")).toBe(true);
		expect(data.projects.find((p: { projectId: string }) => p.projectId === "p-2").restricted).toEqual(["logs"]);
	});

	it("masks personal data and secrets in messages before they leave the server, even at the cut", async () => {
		// Built at runtime: secret-shaped fixtures never appear as literals.
		const email = ["ana.example", "example.com"].join("@");
		const token = ["sk", "proj", "Q7w".repeat(14)].join("-");
		const nearCut = `${"x".repeat(LOG_LIMITS.messageChars - 8)} ${email}`;
		collector.mockImplementation(async (params: { query: string }) =>
			params.query.includes("FROM otel_logs")
				? { data: [log(1, { message: `login failed for ${email} with ${token}` }), log(2, { message: nearCut })] }
				: { data: [] }
		);
		const text = await (await call(LOGS, "/api/command/logs")).text();
		expect(text).not.toContain(email);
		expect(text).not.toContain("ana.example");
		expect(text).not.toContain(token.slice(0, 20));
		const { data } = JSON.parse(text);
		expect(data.items[0].message).toContain("login failed for");
		for (const item of data.items) expect(item.message.length).toBeLessThanOrEqual(LOG_LIMITS.messageChars);
		// More is read than is shown, so a value that runs past the cut is masked whole first.
		const reads = mockQueryArgs.filter((a) => a.query.includes("FROM otel_logs"));
		for (const args of reads) expect(args.query).toContain(`substring(Body, 1, ${LOG_LIMITS.scanChars})`);
	});

	it("never reads another organisation's project, whatever the filter says", async () => {
		const res = await call(LOGS, "/api/command/logs", "?project=p-other");
		expect(res.status).toBe(403);
		expect(collector).not.toHaveBeenCalled();
		const own = await (await call(LOGS, "/api/command/logs", "?project=p-2&dbConfigId=" + DB_1)).json();
		expect(new Set(collector.mock.calls.map((c) => c[2]))).toEqual(new Set([DB_2]));
		expect(own.data.items.every((i: { databaseConfigId: string }) => i.databaseConfigId === DB_2)).toBe(true);
	});
});

describe("GET /api/command/access", () => {
	it("says a signed-in member of the organisation may open the page, reading nothing", async () => {
		const res = await call(ACCESS, "/api/command/access");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { allowed: true } });
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		expect(sources).not.toHaveBeenCalled();
		expect(collector).not.toHaveBeenCalled();
	});

	it("refuses the signed-out, the organisation-less and API keys", async () => {
		principal.mockResolvedValueOnce(null);
		expect((await call(ACCESS, "/api/command/access")).status).toBe(401);
		principal.mockResolvedValueOnce({ kind: "user", userId: "u-1", roleKey: "none", permissions: new Set() });
		expect((await call(ACCESS, "/api/command/access")).status).toBe(403);
		principal.mockResolvedValueOnce({ kind: "api_key", userId: "u-1", organisationId: "org-1", roleKey: "member", permissions: new Set(ALL) });
		expect((await call(ACCESS, "/api/command/access")).status).toBe(403);
	});
});
