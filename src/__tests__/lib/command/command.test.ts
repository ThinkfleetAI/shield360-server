/**
 * @jest-environment node
 */

// SHIELD: Command — the organization-wide summary's aggregation: which
// projects it reads and with which grants, the bounded fan-out, the overview
// rows and totals, the security merge and feed, and the queries it borrows
// from the modules that own the tables (tenant predicate, no content).

const mockMembership = jest.fn();
const mockRole = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationUser: { findUnique: (...a: unknown[]) => mockMembership(...a) },
		role: { findUnique: (...a: unknown[]) => mockRole(...a) },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/traffic/organisation", () => ({
	...jest.requireActual("@/lib/platform/traffic/organisation"),
	organisationTrafficSources: jest.fn(),
}));
jest.mock("@/lib/alerts/service", () => ({ firingAlertsByService: jest.fn() }));
jest.mock("@/lib/incidents/store", () => ({ openIncidentsByService: jest.fn() }));
jest.mock("@/lib/uptime/store", () => ({ monitorStatusByService: jest.fn() }));
jest.mock("@/lib/issues/store", () => ({ issueCountsByService: jest.fn() }));
jest.mock("@/lib/command/clickhouse", () => ({ ...jest.requireActual("@/lib/command/clickhouse"), readConfig: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { grantsInProjects } from "@/lib/rbac/permissions";
import { organisationTrafficSources, type TrafficSource } from "@/lib/platform/traffic/organisation";
import { firingAlertsByService } from "@/lib/alerts/service";
import { openIncidentsByService } from "@/lib/incidents/store";
import { monitorStatusByService } from "@/lib/uptime/store";
import { issueCountsByService } from "@/lib/issues/store";
import { readConfig } from "@/lib/command/clickhouse";
import { commandProjects, eachProject, type CommandProject } from "@/lib/command/projects";
import { compareApps, getCommandOverview } from "@/lib/command/overview";
import { isoOf, mergeSecurity, SECURITY_LIMITS } from "@/lib/command/security";
import { isCommandWindow, type CommandAppHealth } from "@/lib/command/shared";
import { raspCommandQueries } from "@/lib/security/rasp/report";
import { guardCommandQueries } from "@/lib/platform/compliance/guard-events";
import { aiSecurityCommandQueries } from "@/lib/platform/ai-security/events";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const TENANT_A = "cfg-aaaaaaaaaaaa";
const TENANT_B = "cfg-bbbbbbbbbbbb";

function source(id: string, projectId: string, projectName: string, environment = "production"): TrafficSource {
	return { id, projectId, projectName, environment, isCurrentProject: false, config: { id } as never };
}

function project(projectId: string, projectName: string, grants: string[], sources = [source(`cfg-${projectId}`, projectId, projectName)]): CommandProject {
	return { projectId, projectName, sources, grants: new Set(grants) };
}

beforeEach(() => {
	jest.clearAllMocks();
});

describe("windows", () => {
	it("knows 1h, 24h and 7d and nothing else", () => {
		expect(["1h", "24h", "7d"].every(isCommandWindow)).toBe(true);
		expect(["5m", "30d", "toString", "", null].some(isCommandWindow)).toBe(false);
	});
});

describe("grantsInProjects", () => {
	it("gives each project the organisation role, combined with the project role held there", async () => {
		mockMembership.mockResolvedValue({ roleId: null, role: "viewer", projects: [{ projectId: "p-2", roleId: "r-narrow" }] });
		mockRole.mockResolvedValue({ id: "r-narrow", key: "narrow", isSystem: false, organisationId: "org-1", permissions: ["metrics.read"] });
		const grants = await grantsInProjects("u-1", "org-1", ["p-1", "p-2"]);
		expect(grants.get("p-1")?.has("observability.read")).toBe(true);
		expect(grants.get("p-2")?.has("observability.read")).toBe(false);
		expect(grants.get("p-2")?.has("metrics.read")).toBe(true);
		// Organisation-level keys always come from the organisation role.
		expect(grants.get("p-2")?.has("alerts.read")).toBe(true);
		expect(mockMembership).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId_userId: { organisationId: "org-1", userId: "u-1" } } }));
	});

	it("ignores a project role from another organisation", async () => {
		mockMembership.mockResolvedValue({ roleId: null, role: "viewer", projects: [{ projectId: "p-1", roleId: "r-other" }] });
		mockRole.mockResolvedValue({ id: "r-other", key: "other", isSystem: false, organisationId: "org-2", permissions: [] });
		const grants = await grantsInProjects("u-1", "org-1", ["p-1"]);
		expect(grants.get("p-1")?.has("observability.read")).toBe(true);
	});

	it.each(["auditor", "provider"])("gives an %s nothing across projects", async (role) => {
		mockMembership.mockResolvedValue({ roleId: null, role, projects: [] });
		expect((await grantsInProjects("u-1", "org-1", ["p-1"])).size).toBe(0);
	});

	it("gives a non-member nothing", async () => {
		mockMembership.mockResolvedValue(null);
		expect((await grantsInProjects("u-1", "org-1", ["p-1"])).size).toBe(0);
	});
});

describe("commandProjects", () => {
	it("groups the readable data sources by project, attaches each project's grants and sorts by name", async () => {
		(organisationTrafficSources as jest.Mock).mockResolvedValue([
			source("db-1", "p-1", "Zeta"),
			source("db-2", "p-2", "Alpha"),
			source("db-3", "p-1", "Zeta", "staging"),
		]);
		mockMembership.mockResolvedValue({ roleId: null, role: "member", projects: [] });
		const projects = await commandProjects("u-1", "org-1");
		expect(organisationTrafficSources).toHaveBeenCalledWith({ userId: "u-1", organisationId: "org-1" });
		expect(projects.map((p) => [p.projectId, p.sources.map((s) => s.id)])).toEqual([
			["p-2", ["db-2"]],
			["p-1", ["db-1", "db-3"]],
		]);
		expect(projects[0].grants.has("command.read")).toBe(true);
	});
});

describe("eachProject", () => {
	const projects = ["a", "b", "c", "d", "e", "f"].map((id) => project(id, id, []));

	it("never runs more than the cap at once", async () => {
		let running = 0;
		let peak = 0;
		const out = await eachProject(
			projects,
			async (p) => {
				running++;
				peak = Math.max(peak, running);
				await new Promise((r) => setTimeout(r, 5));
				running--;
				return p.projectId;
			},
			{ parallel: 2, projectTimeoutMs: 1000 }
		);
		expect(peak).toBe(2);
		expect(out.map((o) => (o.ok ? o.value : null))).toEqual(["a", "b", "c", "d", "e", "f"]);
	});

	it("reports a failing or slow project as unavailable, aborts it, and keeps the rest", async () => {
		const signals: AbortSignal[] = [];
		const out = await eachProject(
			projects.slice(0, 3),
			async (p, signal) => {
				if (p.projectId === "a") throw new Error("password=hunter2");
				if (p.projectId === "b") {
					signals.push(signal);
					await new Promise((r) => setTimeout(r, 200));
				}
				return p.projectId;
			},
			{ parallel: 3, projectTimeoutMs: 30 }
		);
		expect(out.map((o) => o.ok)).toEqual([false, false, true]);
		expect(signals[0].aborted).toBe(true);
	});
});

describe("getCommandOverview", () => {
	const now = new Date("2026-10-29T12:00:00Z");

	beforeEach(() => {
		(openIncidentsByService as jest.Mock).mockImplementation(async ({ projectId }) => (projectId === "p-1" ? new Map([["checkout", 2]]) : new Map()));
		(firingAlertsByService as jest.Mock).mockImplementation(async (_org, projectId) =>
			projectId === null
				? { total: 3, byService: new Map(), truncated: false }
				: projectId === "p-1"
					? { total: 5, byService: new Map([["checkout", 4], ["", 1]]), truncated: true }
					: { total: 0, byService: new Map(), truncated: false }
		);
		(monitorStatusByService as jest.Mock).mockImplementation(async ({ projectId }) =>
			projectId === "p-1" ? new Map([["checkout", { up: 1, down: 1, unknown: 0 }], ["search", { up: 2, down: 0, unknown: 0 }]]) : new Map([["api", { up: 0, down: 0, unknown: 1 }]])
		);
		(issueCountsByService as jest.Mock).mockImplementation(async ({ projectId }) =>
			projectId === "p-1" ? new Map([["search", { open: 7, new: 2 }]]) : new Map([["api", { open: 1, new: 0 }]])
		);
		(readConfig as jest.Mock).mockImplementation(async (src: TrafficSource) => {
			if (src.id === "cfg-p-2") throw new Error("slow");
			return [
				{ entity: "h1", services: ["search", "worker"], value: 0.95 },
				{ entity: "h2", services: ["idle"], value: 0.2 },
			];
		});
	});

	it("builds a row per app, worst first, with exact totals and the organisation's own alerts", async () => {
		const all = ["alerts.read", "observability.read"];
		const overview = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", "Shop", all), project("p-2", "Platform", all)],
			window: "24h",
			includeOrganisationAlerts: true,
			now,
		});
		const since = new Date(now.getTime() - 86_400_000);
		expect(issueCountsByService).toHaveBeenCalledWith({ organisationId: "org-1", projectId: "p-1", databaseConfigIds: ["cfg-p-1"] }, since);
		expect(overview.apps[0]).toMatchObject({ projectId: "p-1", app: "checkout", uptime: "down", openIncidents: 2, firingAlerts: 4, monitors: { up: 1, down: 1, unknown: 0 } });
		const search = overview.apps.find((a) => a.app === "search")!;
		expect(search).toMatchObject({ uptime: "up", openIssues: 7, newIssues: 2, infrastructure: "strained" });
		// A strained host makes a row on its own; a healthy one does not.
		expect(overview.apps.some((a) => a.app === "worker")).toBe(true);
		expect(overview.apps.some((a) => a.app === "idle")).toBe(false);
		expect(overview.totals).toMatchObject({
			projects: 2,
			unavailableProjects: 0,
			openIncidents: 2,
			firingAlerts: 8,
			organisationAlerts: 3,
			appsDown: 1,
			monitorsDown: 1,
			openIssues: 8,
			newIssues: 2,
		});
		expect(overview.alertsTruncated).toBe(true);
		// Infrastructure of p-2 failed: the project answers, marked partial.
		expect(overview.projects.find((p) => p.projectId === "p-2")).toMatchObject({ status: "ok", partial: true });
		expect(overview.generatedAt).toBe(now.toISOString());
	});

	it("leaves out and marks the parts a project's role may not see", async () => {
		const overview = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", "Shop", ["alerts.read"])],
			window: "1h",
			includeOrganisationAlerts: false,
			now,
		});
		expect(monitorStatusByService).not.toHaveBeenCalled();
		expect(issueCountsByService).not.toHaveBeenCalled();
		expect(readConfig).not.toHaveBeenCalled();
		expect(firingAlertsByService).not.toHaveBeenCalledWith("org-1", null);
		expect(overview.projects[0].restricted).toEqual(["uptime", "issues", "infrastructure"]);
		expect(overview.apps.find((a) => a.app === "checkout")).toMatchObject({ openIncidents: 2, uptime: null, openIssues: null, infrastructure: null });
		expect(overview.totals.organisationAlerts).toBe(0);
	});

	it("reports a project whose store fails as unavailable and still answers for the rest", async () => {
		(openIncidentsByService as jest.Mock).mockImplementation(async ({ projectId }) => {
			if (projectId === "p-2") throw new Error("db down");
			return new Map([["checkout", 2]]);
		});
		const overview = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", "Shop", ["alerts.read"]), project("p-2", "Platform", ["alerts.read"])],
			window: "24h",
			includeOrganisationAlerts: false,
			now,
		});
		expect(overview.projects.map((p) => [p.projectId, p.status])).toEqual([
			["p-1", "ok"],
			["p-2", "unavailable"],
		]);
		expect(overview.totals.unavailableProjects).toBe(1);
		expect(overview.apps.every((a) => a.projectId === "p-1")).toBe(true);
	});

	it("sorts down before incidents before alerts, then by name", () => {
		const row = (app: string, extra: Partial<CommandAppHealth>): CommandAppHealth => ({
			projectId: "p",
			projectName: "P",
			app,
			openIncidents: 0,
			firingAlerts: 0,
			uptime: null,
			monitors: null,
			openIssues: 0,
			newIssues: 0,
			infrastructure: null,
			agent: null,
			...extra,
		});
		const rows = [row("b", {}), row("alerts", { firingAlerts: 3 }), row("a", {}), row("incident", { openIncidents: 1 }), row("down", { uptime: "down" })];
		expect(rows.sort(compareApps).map((r) => r.app)).toEqual(["down", "incident", "alerts", "a", "b"]);
	});
});

describe("security queries borrowed from the owning modules", () => {
	const window = { start: new Date("2026-10-28T12:00:00Z"), end: new Date("2026-10-29T12:00:00Z") };
	const queries = [
		...Object.values(raspCommandQueries(TENANT_A, window)),
		...Object.values(guardCommandQueries(TENANT_A, window)),
		...Object.values(aiSecurityCommandQueries(TENANT_A, window)),
	];

	it("all carry the tenant's predicate and the window", () => {
		for (const q of queries) {
			expect(q).toContain(tenantPredicate(TENANT_A));
			expect(q).not.toContain(TENANT_B);
			expect(q).toContain("2026-10-28 12:00:00");
			expect(q).toMatch(/LIMIT \d+/);
		}
	});

	it("never read content, people or computers", () => {
		for (const q of queries) {
			expect(q).not.toMatch(/\b(snippet|input_key|detail|findings|subject|user_name|host_name|override_reason|customer_tenant|customer_user|tool|rules)\b/);
		}
	});
});

describe("mergeSecurity", () => {
	const now = new Date("2026-10-29T12:00:00Z");
	const all = ["compliance.dataprotection.view", "ai_security.read", "analyst.read"];

	function read(src: TrafficSource, overrides: Record<string, unknown> = {}) {
		return {
			source: src,
			rasp: {
				byAppAttack: [
					{ app: "checkout", attack: "sql_injection", events: "5", blocked: "4", monitored: "1" },
					{ app: "search", attack: "ssrf", events: 2, blocked: 0, monitored: 2 },
				],
				topRoutes: [{ app: "checkout", route: "/api/pay", method: "POST", events: 5, blocked: 4 }],
				recent: [
					{ event_id: "r1", occurred: "2026-10-29 11:00:00.123", app: "checkout", attack: "sql_injection", rule: "sqli.1", decision: "blocked", count: 1, snippet: "' OR 1=1" },
					{ event_id: "r2", occurred: "2026-10-29 11:30:00", app: "search", attack: "ssrf", rule: "ssrf.1", decision: "monitored", count: 1 },
				],
			},
			guard: {
				byAppOutcome: [
					{ app_name: "checkout", outcome: "blocked", events: 3 },
					{ app_name: "", outcome: "warned-sent", events: 1 },
				],
				recent: [{ event_id: "g1", occurred: "2026-10-29 10:00:00", outcome: "blocked", app_name: "checkout", kinds: "email,api_key", user_name: "Ana Example" }],
			},
			aiSecurity: {
				byAppCheck: [
					{ app: "assistant", check_name: "jailbreak", action: "blocked", events: 4 },
					{ app: "assistant", check_name: "output", action: "flagged", events: 1 },
				],
				recent: [{ event_id: "a1", occurred: "2026-10-29 09:00:00", app: "assistant", check_name: "output", kind: "secret", action: "redacted", detail: "DETAIL-TEXT-XYZ" }],
			},
			analyst: {
				bySeverity: { critical: 1, warning: 2, info: 0 },
				latest: [
					{
						id: "f1",
						title: "Ana Example sent a customer file to an unapproved model",
						summary: "Ana Example did it",
						subjects: [{ alias: "Ana Example", type: "person", key: "Ana Example" }],
						severity: "critical",
						kind: "investigation",
						confidence: "high",
						evidence: {},
						status: "new",
						feedbackNote: "",
						createdAt: new Date("2026-10-29T11:45:00Z"),
						updatedAt: new Date("2026-10-29T11:45:00Z"),
					},
				],
			},
			...overrides,
		} as never;
	}

	it("adds the parts up across projects and environments, ranks apps and routes, and merges a feed newest first", () => {
		const p1 = project("p-1", "Shop", all, [source(TENANT_A, "p-1", "Shop")]);
		const p2 = project("p-2", "Platform", all, [source(TENANT_B, "p-2", "Platform", "staging")]);
		const out = mergeSecurity(
			[
				{ project: p1, reads: [read(p1.sources[0])] },
				{ project: p2, reads: [read(p2.sources[0], { analyst: null })] },
			],
			"24h",
			now
		);
		expect(out.rasp).toMatchObject({ events: 14, blocked: 8, monitored: 6 });
		expect(out.rasp!.byAttack[0]).toMatchObject({ attack: "sql_injection", label: "SQL injection", events: 10 });
		expect(out.rasp!.topApps[0]).toMatchObject({ app: "checkout", events: 5 });
		expect(out.rasp!.topApps.map((a) => a.projectId).sort()).toEqual(["p-1", "p-1", "p-2", "p-2"]);
		expect(out.rasp!.topRoutes[0]).toMatchObject({ route: "/api/pay", method: "POST" });
		expect(out.guard).toMatchObject({ events: 8, byOutcome: { blocked: 6, warnedSent: 2 } });
		expect(out.aiSecurity).toMatchObject({ events: 10, enforced: 8 });
		expect(out.aiSecurity!.byCheck[0]).toMatchObject({ check: "jailbreak", label: "Jailbreaks" });
		expect(out.analyst).toEqual({ open: 3, bySeverity: { critical: 1, warning: 2, info: 0 } });

		const times = out.feed.map((f) => f.at);
		expect([...times].sort().reverse()).toEqual(times);
		expect(out.feed[0]).toMatchObject({ type: "analyst", severity: "critical", link: "/analyst/findings?finding=f1", projectId: "p-1", databaseConfigId: TENANT_A });
		const monitored = out.feed.find((f) => f.id === `rasp/${TENANT_A}/r2`)!;
		expect(monitored).toMatchObject({ severity: "critical", title: "Server-side request forgery let through (monitor mode)", app: "search" });
		// SHIELD: security event replay — runtime and AI security events open their own page, with the app and time that bound its lookup.
		const link = new URL(monitored.link, "http://x");
		expect(link.pathname).toBe("/detections/event/r2");
		expect(Object.fromEntries(link.searchParams)).toEqual({ source: "rasp", app: "search", at: monitored.at });
		const ai = out.feed.find((f) => f.type === "ai_security")!;
		expect(ai.link).toBe(`/detections/event/a1?source=ai_security&app=assistant&at=${encodeURIComponent(ai.at)}`);
		expect(out.feed.filter((f) => f.link === "/agents")).toEqual([]);
		expect(out.feed.find((f) => f.type === "guard")).toMatchObject({ title: "Sensitive data blocked: email, api_key", link: "/compliance/data-protection?event=g1" });
		expect(out.feed.find((f) => f.type === "ai_security")).toMatchObject({ severity: "critical", title: expect.stringContaining("stopped") });
	});

	it("never carries content or names into the answer", () => {
		const p1 = project("p-1", "Shop", all, [source(TENANT_A, "p-1", "Shop")]);
		const json = JSON.stringify(mergeSecurity([{ project: p1, reads: [read(p1.sources[0])] }], "24h", now));
		for (const secret of ["' OR 1=1", "Ana Example", "DETAIL-TEXT-XYZ", "snippet", "user_name", "detail"]) expect(json).not.toContain(secret);
	});

	it("caps the feed", () => {
		const p1 = project("p-1", "Shop", all, [source(TENANT_A, "p-1", "Shop")]);
		const recent = Array.from({ length: 60 }, (_, i) => ({ event_id: `e${i}`, occurred: `2026-10-29 10:${String(i % 60).padStart(2, "0")}:00`, app: "x", attack: "xss", decision: "blocked" }));
		const base = read(p1.sources[0]) as unknown as { rasp: Record<string, unknown> };
		const out = mergeSecurity([{ project: p1, reads: [read(p1.sources[0], { rasp: { ...base.rasp, recent } })] }], "24h", now);
		expect(out.feed).toHaveLength(SECURITY_LIMITS.feed);
	});

	it("is null for a part no project lets the caller see, and empty for an unavailable project", () => {
		const p1 = project("p-1", "Shop", ["analyst.read"]);
		const out = mergeSecurity([{ project: p1, reads: null }], "24h", now);
		expect(out.rasp).toBeNull();
		expect(out.guard).toBeNull();
		expect(out.aiSecurity).toBeNull();
		expect(out.analyst).toEqual({ open: 0, bySeverity: { critical: 0, warning: 0, info: 0 } });
		expect(out.feed).toEqual([]);
	});

	it("reads ClickHouse times as UTC", () => {
		expect(isoOf("2026-10-29 11:00:00.123456")).toBe("2026-10-29T11:00:00.123Z");
		expect(isoOf("not a time")).toBe("");
		expect(isoOf(null)).toBe("");
	});
});
