/**
 * @jest-environment node
 *
 * SHIELD: Command — the per-app summaries the organization-wide overview
 * reads from each store, against the in-memory Prisma stand-in: each counts
 * one project of one organisation only (issues: only the data sources named),
 * and never another project's or organisation's rows.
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

import { firingAlertsByService } from "@/lib/alerts/service";
import { openIncidentsByService } from "@/lib/incidents/store";
import { issueCountsByService } from "@/lib/issues/store";
import { monitorStatusByService } from "@/lib/uptime/store";

const NOW = new Date("2026-10-29T12:00:00Z");
let db: any;

beforeEach(() => {
	db = createAlertsDb();
	mockHolder.db = db;
});

const scope = { organisationId: "org-1", projectId: "p-1" };

describe("openIncidentsByService", () => {
	it("counts triggered and acknowledged incidents of the project per app", async () => {
		const incident = (over: Record<string, unknown>) => db.incident.create({ data: { title: "t", severity: "critical", groupKey: Math.random().toString(), service: "checkout", status: "triggered", ...scope, ...over } });
		await incident({});
		await incident({ status: "acknowledged" });
		await incident({ status: "resolved" });
		await incident({ service: "" });
		await incident({ projectId: "p-2" });
		await incident({ organisationId: "org-2" });
		expect(await openIncidentsByService(scope)).toEqual(new Map([["checkout", 2], ["", 1]]));
	});
});

describe("firingAlertsByService", () => {
	const alert = (over: Record<string, unknown>) =>
		db.alertEvent.create({ data: { organisationId: "org-1", projectId: "p-1", kind: "k", severity: "warning", title: "t", dedupeKey: Math.random().toString(), status: "firing", attributes: { service: "checkout" }, firedAt: NOW, ...over } });

	it("counts the project's firing alerts per app from their attributes", async () => {
		await alert({});
		await alert({ attributes: { app: "search" } });
		await alert({ attributes: {} });
		await alert({ status: "resolved" });
		await alert({ projectId: "p-2" });
		await alert({ projectId: null });
		await alert({ organisationId: "org-2" });
		const out = await firingAlertsByService("org-1", "p-1");
		expect(out.total).toBe(3);
		expect(out.byService).toEqual(new Map([["checkout", 1], ["search", 1], ["", 1]]));
		expect(out.truncated).toBe(false);
	});

	it("counts the organisation-wide ones on their own with a null project", async () => {
		await alert({});
		await alert({ projectId: null });
		expect((await firingAlertsByService("org-1", null)).total).toBe(1);
	});
});

describe("monitorStatusByService", () => {
	it("counts the project's enabled monitors per app and status", async () => {
		const monitor = (over: Record<string, unknown>) => db.uptimeMonitor.create({ data: { name: "m", url: "https://x.test", service: "checkout", status: "up", enabled: true, ...scope, ...over } });
		await monitor({});
		await monitor({ status: "down" });
		await monitor({ status: "unknown", service: "" });
		await monitor({ status: "down", enabled: false });
		await monitor({ status: "down", projectId: "p-2" });
		await monitor({ status: "down", organisationId: "org-2" });
		expect(await monitorStatusByService(scope)).toEqual(
			new Map([
				["checkout", { up: 1, down: 1, unknown: 0 }],
				["", { up: 0, down: 0, unknown: 1 }],
			])
		);
	});
});

describe("issueCountsByService", () => {
	it("counts open issues and issues first seen since the window, in the named data sources only", async () => {
		const since = new Date(NOW.getTime() - 86_400_000);
		const issue = (over: Record<string, unknown>) =>
			db.errorIssue.create({
				data: { databaseConfigId: "db-1", fingerprint: Math.random().toString(), service: "checkout", status: "open", count: BigInt(1), firstSeen: NOW, lastSeen: NOW, ...scope, ...over },
			});
		await issue({});
		await issue({ firstSeen: new Date(since.getTime() - 1000) });
		await issue({ status: "resolved" });
		await issue({ databaseConfigId: "db-unreadable" });
		await issue({ projectId: "p-2" });
		await issue({ organisationId: "org-2" });
		const out = await issueCountsByService({ ...scope, databaseConfigIds: ["db-1"] }, since);
		expect(out).toEqual(new Map([["checkout", { open: 2, new: 2 }]]));
		expect((await issueCountsByService({ ...scope, databaseConfigIds: [] }, since)).size).toBe(0);
	});
});
