// The query helpers reach the database layer; nothing here reads it.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

import { guardStatus, mergeProtection, protectionQueries, runtimeStatus } from "@/lib/command/protection";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import getMessage from "@/constants/messages";
import { commandAppRows, filterAppRows, threatCounts } from "@/lib/command/view";
import type { CommandOverview, CommandSecurity } from "@/lib/command/shared";

// SHIELD: Command center — each app's protection, and the grid and threat map built on it.

const setting = (over: Partial<{ app: string; enabled: boolean; killSwitch: boolean; mode: string; attacks: unknown }> = {}) => ({
	app: "orders",
	enabled: true,
	killSwitch: false,
	mode: "monitor",
	attacks: {},
	...over,
});

describe("runtime protection status", () => {
	it("is off whenever the settings switch it off, reported or not", () => {
		expect(runtimeStatus(true, setting({ killSwitch: true }))).toBe("off");
		expect(runtimeStatus(false, setting({ enabled: false }))).toBe("off");
	});

	it("is not reporting without a report in 24 hours, whatever the mode", () => {
		expect(runtimeStatus(false, setting({ mode: "block" }))).toBe("not_reporting");
		expect(runtimeStatus(false, undefined)).toBe("not_reporting");
	});

	it("blocks when the default or any attack type blocks, else monitors", () => {
		expect(runtimeStatus(true, setting({ mode: "block" }))).toBe("blocking");
		expect(runtimeStatus(true, setting({ attacks: { sql_injection: "block" } }))).toBe("blocking");
		expect(runtimeStatus(true, setting({ attacks: { sql_injection: "monitor" } }))).toBe("monitoring");
		// No settings stored: the SDK's defaults, monitor.
		expect(runtimeStatus(true, undefined)).toBe("monitoring");
	});

	it("reads the AI guard from its heartbeat", () => {
		expect(guardStatus(undefined)).toBe("not_reporting");
		expect(guardStatus({ enforcing: false })).toBe("not_enforcing");
		expect(guardStatus({ enforcing: true })).toBe("enforcing");
	});
});

describe("protection queries", () => {
	it("carry the tenant filter and a 24-hour window, and read names and times only", () => {
		const q = protectionQueries("cfg-1", new Date("2026-10-30T12:00:00Z"));
		for (const query of [q.runtime, q.guard]) {
			expect(query).toContain(tenantPredicate("cfg-1"));
			expect(query).toContain("2026-10-29 12:00:00");
			expect(query).not.toMatch(/name|version|snippet/);
		}
	});
});

describe("mergeProtection", () => {
	const project = { projectId: "p1", projectName: "Alpha" };

	it("joins environments: the latest report, any enforcing guard, and the least protective settings", () => {
		const out = mergeProtection(project, [
			{ runtime: [{ app: "orders", last: "2026-10-30 10:00:00.000" }], guard: [{ app: "orders", last: "2026-10-30 09:00:00", enforcing: 0 }], settings: [setting({ mode: "block" })] },
			{ runtime: [{ app: "orders", last: "2026-10-30 11:00:00.000" }], guard: [{ app: "orders", last: "2026-10-30 08:00:00", enforcing: 1 }], settings: [setting({ killSwitch: true })] },
		]);
		expect(out).toEqual([
			{ ...project, app: "orders", runtime: "off", runtimeLastSeen: "2026-10-30T11:00:00.000Z", guard: "enforcing", guardLastSeen: "2026-10-30T09:00:00.000Z" },
		]);
	});

	// SHIELD: RASP environment defaults — an app with nothing saved runs them.
	it("reads an app with nothing saved as blocking when the environment defaults block", () => {
		const out = mergeProtection(project, [{ runtime: [{ app: "orders", last: "2026-10-30 10:00:00.000" }], guard: [], settings: [], fallback: { mode: "block", attacks: {} } }]);
		expect(out[0].runtime).toBe("blocking");
		const mixed = mergeProtection(project, [
			{ runtime: [{ app: "orders", last: "2026-10-30 10:00:00.000" }], guard: [], settings: [], fallback: { mode: "block", attacks: {} } },
			{ runtime: [], guard: [], settings: [], fallback: { mode: "monitor", attacks: {} } },
		]);
		expect(mixed[0].runtime).toBe("monitoring");
	});

	it("lists an app with settings that never reported, as not reporting", () => {
		const out = mergeProtection(project, [{ runtime: [], guard: [], settings: [setting({ app: "billing" })] }]);
		expect(out.map((a) => [a.app, a.runtime, a.guard])).toEqual([["billing", "not_reporting", "not_reporting"]]);
	});
});

const overview = (): CommandOverview =>
	({
		apps: [
			{ projectId: "p1", projectName: "Alpha", app: "orders", openIncidents: 0, firingAlerts: 0, uptime: "up", monitors: null, openIssues: 0, newIssues: 0, infrastructure: "ok", agent: null },
			{ projectId: "p1", projectName: "Alpha", app: "search", openIncidents: 0, firingAlerts: 0, uptime: "up", monitors: null, openIssues: 0, newIssues: 0, infrastructure: "ok", agent: null },
			{ projectId: "p2", projectName: "Beta", app: "hidden", openIncidents: 0, firingAlerts: 0, uptime: "up", monitors: null, openIssues: 0, newIssues: 0, infrastructure: "ok", agent: null },
		],
	}) as unknown as CommandOverview;

const security = (over: Partial<CommandSecurity> = {}): CommandSecurity =>
	({
		rasp: { events: 4, blocked: 1, monitored: 3, byAttack: [{ attack: "sql_injection", label: "", events: 3, blocked: 0, monitored: 3 }, { attack: "ssrf", label: "", events: 1, blocked: 1, monitored: 0 }], topApps: [], topRoutes: [] },
		aiSecurity: null,
		guard: { events: 5, byOutcome: { blocked: 1, redacted: 2, warned: 1, warnedSent: 1, allowed: 9 }, topApps: [] },
		analyst: null,
		feed: [],
		byApp: [{ projectId: "p1", projectName: "Alpha", app: "orders", rasp: { events: 4, blocked: 1, monitored: 3 }, guard: null, aiSecurity: null }],
		protection: [{ projectId: "p1", projectName: "Alpha", app: "orders", runtime: "monitoring", runtimeLastSeen: null, guard: "not_reporting", guardLastSeen: null }],
		protectionProjects: ["p1"],
		...over,
	}) as unknown as CommandSecurity;

describe("the apps grid", () => {
	it("puts attacks waiting for a decision first, fills in not reporting where protection is visible, and leaves it unknown elsewhere", () => {
		const rows = commandAppRows(overview(), security());
		expect(rows.map((r) => [r.app, r.severity, r.protection?.runtime ?? null, r.unprotected])).toEqual([
			["orders", "critical", "monitoring", false],
			["search", "warning", "not_reporting", true],
			// p2's protection is not visible to this caller: unknown, so never counted as not protected.
			["hidden", "info", null, false],
		]);
		expect(rows[0].needsDecision).toBe(true);
	});

	it("filters to each view", () => {
		const rows = commandAppRows(overview(), security());
		const filters = { app: "", severity: "all" as const };
		expect(filterAppRows(rows, "unprotected", filters).map((r) => r.app)).toEqual(["search"]);
		expect(filterAppRows(rows, "attacked", filters).map((r) => r.app)).toEqual(["orders"]);
		expect(filterAppRows(rows, "attention", filters).map((r) => r.app)).toEqual(["orders", "search"]);
	});

	const projectWide = { projectId: "p1", projectName: "Alpha", app: "", openIncidents: 0, firingAlerts: 39, uptime: null, monitors: null, openIssues: 0, newIssues: 0, infrastructure: null, agent: null };

	it("sorts what names no app below apps that need attention and above those that do not", () => {
		const base = overview();
		const rows = commandAppRows({ ...base, apps: [projectWide, ...base.apps] } as unknown as CommandOverview, security());
		expect(rows.map((r) => [r.app, r.attention])).toEqual([
			["orders", true],
			["search", true],
			["", true],
			["hidden", false],
		]);
		// Still a row of its own, with no protection status: it is not an app.
		expect(rows[2].protection).toBeNull();
		expect(rows[2].unprotected).toBe(false);
	});

	it("does not call a coding tool an unprotected app: no SDK runs in it", () => {
		const coding = { ...overview().apps[1], app: "claude-code", agent: { agentKey: "abc", databaseConfigId: "cfg", environment: "default", coding: true } };
		const rows = commandAppRows({ ...overview(), apps: [coding] } as unknown as CommandOverview, security({ byApp: [], protection: [] }));
		expect(rows[0].protection).toBeNull();
		expect(rows[0].unprotected).toBe(false);
	});

	it("still shows protection a coding tool's name did report", () => {
		const coding = { ...overview().apps[1], app: "orders", agent: { agentKey: "abc", databaseConfigId: "cfg", environment: "default", coding: true } };
		const rows = commandAppRows({ ...overview(), apps: [coding] } as unknown as CommandOverview, security());
		expect(rows[0].protection?.runtime).toBe("monitoring");
	});

	it("labels it Project-wide", () => {
		expect(getMessage().COMMAND_VIEW_NO_APP).toBe("Project-wide");
	});

	it("knows no protection at all when the caller cannot see runtime protection", () => {
		const rows = commandAppRows(overview(), security({ protection: null, protectionProjects: [] }));
		expect(rows.every((r) => r.protection === null && !r.unprotected)).toBe(true);
	});
});

describe("the threat map", () => {
	it("counts attack types and guard outcomes into OWASP categories, and shows nothing for a part the caller cannot see", () => {
		const counts = Object.fromEntries(threatCounts(security()).map(({ category, events }) => [category.id, events]));
		expect(counts.A03).toBe(3);
		expect(counts.A10).toBe(1);
		expect(counts.A01).toBe(0);
		// Blocked, redacted and warned (sent anyway included); allowed is not a disclosure stopped.
		expect(counts.LLM02).toBe(5);
		expect(counts.LLM01).toBeNull();
	});
});

describe("protection in the security summary", () => {
	// Imported here so the mocks above apply first.
	const { mergeSecurity } = jest.requireActual<typeof import("@/lib/command/security")>("@/lib/command/security");
	const project = (id: string) => ({ projectId: id, projectName: id, sources: [], grants: new Set(["compliance.dataprotection.view"]) });
	const read = (protection: unknown) => ({ source: { id: "cfg", environment: "production" }, rasp: { byAppAttack: [], topRoutes: [], recent: [] }, guard: { byAppOutcome: [], recent: [] }, aiSecurity: null, analyst: null, protection });

	it("leaves a project's protection unknown when its read failed, and keeps the rest", () => {
		const out = mergeSecurity(
			[
				{ project: project("ok"), reads: [read({ runtime: [{ app: "orders", last: "2026-10-30 10:00:00" }], guard: [], settings: [] })] as never },
				{ project: project("failed"), reads: [read({ failed: true })] as never },
			],
			"24h",
			new Date("2026-10-30T12:00:00Z")
		);
		expect(out.protectionProjects).toEqual(["ok"]);
		expect(out.protection?.map((p) => [p.projectId, p.app, p.runtime])).toEqual([["ok", "orders", "monitoring"]]);
	});

	it("has no protection at all when the caller may see runtime protection nowhere", () => {
		const out = mergeSecurity([{ project: { ...project("p"), grants: new Set<string>() }, reads: [] }], "24h", new Date());
		expect(out.protection).toBeNull();
		expect(out.protectionProjects).toEqual([]);
	});
});
