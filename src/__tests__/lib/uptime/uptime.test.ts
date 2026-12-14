/**
 * @jest-environment node
 *
 * SHIELD: uptime monitoring — SSRF-safe probes (private, loopback, metadata
 * and rebinding addresses refused, every redirect hop checked), status and
 * keyword matching, the worker's claims and per-organisation cap, down/up
 * alerts that open and resolve incidents, plan limits and per-organisation
 * isolation.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: async () => undefined }));
const mockLimits = jest.fn(async (): Promise<Record<string, unknown> | null> => null);
jest.mock("@/lib/base316/fair-use", () => ({ fairUseLimits: () => mockLimits() }));

import { probe, resolvePublic, statusMatches, urlProblem, type RequestFn } from "@/lib/uptime/probe";
import { parseMonitorInput } from "@/lib/uptime/monitor";
import { checkMonitor, maxPerOrgPerTick, resetUptimeWorker, runUptimeChecks } from "@/lib/uptime/worker";
import { createMonitor, listMonitors, monitorDetail } from "@/lib/uptime/store";
import { resetAlertEmitMemo } from "@/lib/alerts/emit";
import type { AlertScope } from "@/lib/alerts/scope";

const ORG = "org_a";
const NOW = new Date("2026-10-29T12:00:00Z");
const at = (m: number) => new Date(NOW.getTime() + m * 60_000);
const publicLookup = async () => [{ address: "93.184.216.34" }];

let db: any;
const scope = (organisationId = ORG, projectId = "proj_a"): AlertScope => ({ organisationId, projectId, databaseConfigId: "cfg", userId: "u1", email: "a@example.test", canManage: true });

function respond(status: number, body = "", location: string | null = null, certValidTo: Date | null = null): RequestFn {
	return async () => ({ status, body, location, certValidTo });
}

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "Shop" });
	resetUptimeWorker();
	resetAlertEmitMemo();
	mockLimits.mockReset();
	mockLimits.mockResolvedValue(null);
});

describe("SSRF protection", () => {
	it("refuses private, loopback, link-local and metadata targets before resolving", () => {
		for (const url of [
			"http://localhost/",
			"http://127.0.0.1/",
			"http://10.0.0.5/",
			"http://192.168.1.1/",
			"http://169.254.169.254/latest/meta-data/",
			"http://[::1]/",
			"http://[fd00:ec2::254]/",
			"http://metadata.google.internal/",
			"http://service.internal/",
			"http://printer.local/",
			"https://example.com:22/",
		]) {
			expect([url, urlProblem(url)]).toEqual([url, "blocked"]);
		}
		expect(urlProblem("ftp://example.com/")).toBe("invalid_url");
		expect(urlProblem("https://user:pass@example.com/")).toBe("invalid_url");
		expect(urlProblem("https://example.com:8443/health")).toBeNull();
	});

	it("refuses a host that resolves to any private or metadata address (DNS rebinding included)", async () => {
		await expect(resolvePublic("evil.example", async () => [{ address: "93.184.216.34" }, { address: "10.0.0.1" }])).rejects.toMatchObject({ code: "blocked" });
		await expect(resolvePublic("evil.example", async () => [{ address: "169.254.169.254" }])).rejects.toMatchObject({ code: "blocked" });
		await expect(resolvePublic("evil.example", async () => [{ address: "::ffff:127.0.0.1" }])).rejects.toMatchObject({ code: "blocked" });
		await expect(resolvePublic("nx.example", async () => [])).rejects.toMatchObject({ code: "dns" });
		expect(await resolvePublic("ok.example", publicLookup)).toEqual(["93.184.216.34"]);
	});

	it("connects only to the address it checked, and checks every redirect hop", async () => {
		const calls: { url: string; address: string }[] = [];
		const request: RequestFn = async (url, opts) => {
			calls.push({ url: url.toString(), address: opts.address });
			return url.hostname === "start.example" ? { status: 302, location: "http://169.254.169.254/latest/", body: "", certValidTo: null } : { status: 200, location: null, body: "", certValidTo: null };
		};
		const result = await probe({ url: "https://start.example/", method: "GET", expectedStatus: "200-299", keyword: null, timeoutSeconds: 5 }, { lookup: publicLookup, request });
		expect(result).toMatchObject({ ok: false, error: "blocked" });
		expect(calls).toEqual([{ url: "https://start.example/", address: "93.184.216.34" }]);

		const rebinding = await probe(
			{ url: "https://start.example/", method: "GET", expectedStatus: "200-299", keyword: null, timeoutSeconds: 5 },
			{ lookup: async (h: string) => (h === "start.example" ? [{ address: "93.184.216.34" }] : [{ address: "10.1.2.3" }]), request: async (url) => ({ status: 301, location: "https://next.example/", body: "", certValidTo: null }) }
		);
		expect(rebinding.error).toBe("blocked");
	});

	it("gives up after five redirects", async () => {
		const result = await probe({ url: "https://loop.example/", method: "GET", expectedStatus: "200", keyword: null, timeoutSeconds: 5 }, { lookup: publicLookup, request: respond(302, "", "https://loop.example/") });
		expect(result.error).toBe("redirects");
	});
});

describe("checks", () => {
	it("matches status ranges and lists, and looks for the keyword case-insensitively", async () => {
		expect(statusMatches("200-299", 204)).toBe(true);
		expect(statusMatches("200,301", 301)).toBe(true);
		expect(statusMatches("200-299", 500)).toBe(false);
		const base = { url: "https://ok.example/", method: "GET" as const, expectedStatus: "200-299", timeoutSeconds: 5 };
		expect((await probe({ ...base, keyword: "Healthy" }, { lookup: publicLookup, request: respond(200, "status: healthy") })).ok).toBe(true);
		expect((await probe({ ...base, keyword: "healthy" }, { lookup: publicLookup, request: respond(200, "degraded") })).error).toBe("keyword");
		expect((await probe({ ...base, keyword: null }, { lookup: publicLookup, request: respond(503) })).error).toBe("status");
		const tls = await probe({ ...base, keyword: null }, { lookup: publicLookup, request: async () => Promise.reject(Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" })) });
		expect(tls.error).toBe("tls");
	});

	it("validates monitors", () => {
		expect(parseMonitorInput({ name: "Shop", url: "https://shop.example/health" })[1]).toMatchObject({ intervalMinutes: 5, method: "GET", failAfter: 2 });
		expect(parseMonitorInput({ name: "Shop", url: "http://10.0.0.1/" })[0]).toBeTruthy();
		expect(parseMonitorInput({ name: "Shop", url: "https://shop.example/", intervalMinutes: 2 })[0]).toBeTruthy();
		expect(parseMonitorInput({ name: "Shop", url: "https://shop.example/", method: "HEAD", keyword: "ok" })[0]).toBeTruthy();
		expect(parseMonitorInput({ name: "Shop", url: "https://shop.example/", expectedStatus: "2xx" })[0]).toBeTruthy();
	});
});

function addMonitor(over: Record<string, unknown> = {}) {
	const row = { id: `mon_${db.uptimeMonitor.rows.length + 1}`, organisationId: ORG, projectId: "proj_a", name: "Shop", service: "checkout", url: "https://shop.example/health", nextCheckAt: NOW, createdAt: NOW, updatedAt: NOW, ...over };
	db.uptimeMonitor.rows.push({ ...db.uptimeMonitor.rows[0], ...row });
	return db.uptimeMonitor.create ? row : row;
}

describe("the worker", () => {
	beforeEach(() => {
		// Defaults for rows pushed directly.
		db.uptimeMonitor.rows.length = 0;
	});

	const seedMonitor = async (over: Record<string, unknown> = {}) =>
		db.uptimeMonitor.create({ data: { organisationId: ORG, projectId: "proj_a", name: "Shop", service: "checkout", url: "https://shop.example/health", nextCheckAt: NOW, ...over } });

	it("claims due monitors once and records each check", async () => {
		await seedMonitor();
		await seedMonitor({ enabled: false });
		await seedMonitor({ nextCheckAt: at(10) });
		const summary = await runUptimeChecks({ now: NOW, deps: { lookup: publicLookup, request: respond(200) } });
		expect(summary).toMatchObject({ due: 1, checked: 1, up: 1 });
		expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "up", nextCheckAt: at(5), lockedUntil: null, lastStatusCode: 200 });
		expect(db.uptimeCheck.rows).toHaveLength(1);
		expect(db.uptimeDay.rows[0]).toMatchObject({ checks: 1, failures: 0 });
		// Not due again until the interval passes.
		expect((await runUptimeChecks({ now: at(1), deps: { lookup: publicLookup, request: respond(200) } })).checked).toBe(0);
	});

	it("caps one organization's checks per tick", async () => {
		const cap = maxPerOrgPerTick();
		for (let i = 0; i < cap + 3; i++) await seedMonitor({ name: `m${i}` });
		await seedMonitor({ organisationId: "org_b", projectId: "proj_b" });
		const summary = await runUptimeChecks({ now: NOW, deps: { lookup: publicLookup, request: respond(200) } });
		expect(summary.deferred).toBe(3);
		expect(summary.checked).toBe(cap + 1);
	});

	it("goes down after the failures in a row, raises one alert that opens an incident, and resolves both on recovery", async () => {
		db.escalationPolicy.rows.push({ id: "pol", organisationId: ORG, projectId: "proj_a", name: "P", enabled: true, kinds: ["uptime.down"], minSeverity: "warning", services: [], groupBy: "service", autoResolve: true, levels: [{ delayMinutes: 5, targets: [{ type: "user", id: "u1" }] }], repeat: 0, createdAt: NOW });
		db.organisationUser.rows.push({ id: "ou", organisationId: ORG, userId: "u1" });
		const monitor = await seedMonitor();
		const fail = { lookup: publicLookup, request: respond(503) };
		await checkMonitor(db.uptimeMonitor.rows[0], NOW, fail);
		expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "unknown", consecutiveFailures: 1 });
		expect(db.alertEvent.rows).toHaveLength(0);
		await checkMonitor(db.uptimeMonitor.rows[0], at(5), fail);
		expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "down", consecutiveFailures: 2, downSince: at(5) });
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ kind: "uptime.down", status: "firing", openKey: `uptime:${monitor.id}`, severity: "critical" });
		expect(db.incident.rows).toHaveLength(1);
		expect(db.incident.rows[0]).toMatchObject({ service: "checkout", status: "triggered" });
		// Still down: no second alert.
		await checkMonitor(db.uptimeMonitor.rows[0], at(10), fail);
		expect(db.alertEvent.rows).toHaveLength(1);
		await checkMonitor(db.uptimeMonitor.rows[0], at(15), { lookup: publicLookup, request: respond(200) });
		expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "up", consecutiveFailures: 0, downSince: null });
		expect(db.alertEvent.rows[0].status).toBe("resolved");
		expect(db.incident.rows[0]).toMatchObject({ status: "resolved", autoResolved: true });
	});

	it("warns once a day when the certificate expires soon", async () => {
		await seedMonitor();
		const expiring = respond(200, "", null, new Date(NOW.getTime() + 5 * 86_400_000));
		await checkMonitor(db.uptimeMonitor.rows[0], NOW, { lookup: publicLookup, request: expiring });
		await checkMonitor(db.uptimeMonitor.rows[0], at(5), { lookup: publicLookup, request: expiring });
		const tls = db.alertEvent.rows.filter((a: any) => a.kind === "uptime.tls_expiring");
		expect(tls).toHaveLength(1);
		expect(tls[0]).toMatchObject({ severity: "warning", occurrences: 1 });
	});
});

describe("monitors per plan and per organization", () => {
	it("refuses a monitor past the plan's count, counted across the organization", async () => {
		mockLimits.mockResolvedValue({ uptimeMonitors: 1 });
		await createMonitor(scope(), { name: "A", url: "https://a.example/" }, NOW);
		await expect(createMonitor(scope(ORG, "proj_other"), { name: "B", url: "https://b.example/" }, NOW)).rejects.toMatchObject({ status: 402 });
		mockLimits.mockResolvedValue(null);
		await expect(createMonitor(scope(ORG, "proj_other"), { name: "B", url: "https://b.example/" }, NOW)).resolves.toMatchObject({ name: "B" });
	});

	it("refuses an SSRF address when the monitor is saved", async () => {
		await expect(createMonitor(scope(), { name: "A", url: "http://169.254.169.254/" }, NOW)).rejects.toMatchObject({ status: 400 });
	});

	it("keeps another organization's monitors out of reach", async () => {
		const mine = await createMonitor(scope(), { name: "A", url: "https://a.example/" }, NOW);
		await expect(monitorDetail(scope("org_b", "proj_b"), mine.id, "24h", NOW)).rejects.toMatchObject({ status: 404 });
		expect((await listMonitors(scope("org_b", "proj_b"), NOW)).items).toHaveLength(0);
	});

	it("reports uptime from checks and days", async () => {
		const mine = await createMonitor(scope(), { name: "A", url: "https://a.example/" }, NOW);
		const row = db.uptimeMonitor.rows[0];
		for (const [i, code] of [200, 200, 503, 200].entries()) await checkMonitor({ ...row }, at(-60 + i * 5), { lookup: publicLookup, request: respond(code) });
		const detail = await monitorDetail(scope(), mine.id, "24h", NOW);
		expect(detail.uptime).toBeCloseTo(0.75);
		expect(detail.recent).toHaveLength(4);
		expect(detail.points.reduce((n, p) => n + p.checks, 0)).toBe(4);
		const list = await listMonitors(scope(), NOW);
		expect(list.items[0].uptime24h).toBeCloseTo(0.75);
		expect(list.items[0].uptime30d).toBeCloseTo(0.75);
	});
});

void addMonitor;
