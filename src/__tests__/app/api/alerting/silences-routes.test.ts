/**
 * @jest-environment node
 *
 * SHIELD: the alert-silence routes — maintenance windows, snooze, acknowledge
 * options and unacknowledge, bulk actions and the routing explain. Who may
 * read and change what (401/403), that malformed bodies are refused (400),
 * that nothing reaches another project or organisation (404, or counted as
 * missing), and that changes reach the audit log while the explain does not.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/alerts/channels/send", () => ({ sendToChannel: jest.fn(async () => ({ ok: true })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Maintenance from "@/app/api/alerting/maintenance/route";
import * as MaintenanceItem from "@/app/api/alerting/maintenance/[id]/route";
import * as Snooze from "@/app/api/alerting/events/[id]/snooze/route";
import * as Acknowledge from "@/app/api/alerting/events/[id]/acknowledge/route";
import * as Bulk from "@/app/api/alerting/events/bulk/route";
import * as Explain from "@/app/api/alerting/explain/route";
import * as ExplainSend from "@/app/api/alerting/explain/send/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";
import { sendToChannel } from "@/lib/alerts/channels/send";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

let db: any;

function as(permissions: string[], organisationId: string | null = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: "user_admin",
		organisationId: organisationId ?? undefined,
		roleKey: "custom",
		permissions: new Set(permissions),
	});
}

function req(method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) {
	const text = raw ?? (body === undefined ? "" : JSON.stringify(body));
	const request = {
		method,
		url: `https://app.shield360.ai${path}`,
		headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
		json: async () => JSON.parse(text),
		clone: () => request,
	};
	return request as unknown as Request;
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	return { status: response.status as number, body: (await response.json()) as any };
}

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const windowBody = (over: Record<string, unknown> = {}) => ({ name: "Upgrade", reason: "DB upgrade", schedule: "once", startsAt: later(10), endsAt: later(70), ...over });

function alertRow(over: Record<string, unknown> = {}) {
	const row = {
		id: `evt_${db.alertEvent.rows.length + 1}`,
		organisationId: "org_a",
		projectId: "proj_a",
		kind: "budget.exceeded",
		severity: "warning",
		title: "T",
		dedupeKey: "k",
		status: "firing",
		occurrences: 1,
		notifications: 0,
		attributes: {},
		firedAt: new Date(),
		lastSeenAt: new Date(),
		resolvedAt: null,
		acknowledgedAt: null,
		acknowledgedByEmail: null,
		acknowledgedSticky: false,
		acknowledgedUntil: null,
		snoozedUntil: null,
		...over,
	};
	db.alertEvent.rows.push(row);
	return row;
}

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push(
		{ id: "proj_a", organisationId: "org_a", name: "A" },
		{ id: "proj_a2", organisationId: "org_a", name: "A2" },
		{ id: "proj_b", organisationId: "org_b", name: "B" }
	);
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a2" }, { id: "cfg_b", projectId: "proj_b" });
	db.user.rows.push({ id: "user_admin", email: "admin@a.example" });
	db.alertChannel.rows.push(
		{ id: "chn_a", organisationId: "org_a", name: "Ops", type: "slack", enabled: true, config: {} },
		{ id: "chn_b", organisationId: "org_b", name: "Theirs", type: "slack", enabled: true, config: {} }
	);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as(["*"]);
});

describe("permissions", () => {
	const changes = () =>
		[
			[Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody()), {}],
			[MaintenanceItem.PATCH, req("PATCH", "/api/alerting/maintenance/x", { name: "N" }), { id: "x" }],
			[MaintenanceItem.DELETE, req("DELETE", "/api/alerting/maintenance/x"), { id: "x" }],
			[Snooze.POST, req("POST", "/api/alerting/events/x/snooze", { minutes: 60 }), { id: "x" }],
			[Snooze.DELETE, req("DELETE", "/api/alerting/events/x/snooze"), { id: "x" }],
			[Acknowledge.POST, req("POST", "/api/alerting/events/x/acknowledge", {}), { id: "x" }],
			[Acknowledge.DELETE, req("DELETE", "/api/alerting/events/x/acknowledge"), { id: "x" }],
			[Bulk.POST, req("POST", "/api/alerting/events/bulk", { action: "acknowledge", ids: ["x"] }), {}],
			[ExplainSend.POST, req("POST", "/api/alerting/explain/send", { kind: "custom", severity: "info", channelId: "chn_a" }), {}],
		] as const;
	const reads = () =>
		[
			[Maintenance.GET, req("GET", "/api/alerting/maintenance")],
			[Explain.POST, req("POST", "/api/alerting/explain", { kind: "custom", severity: "info" })],
		] as const;

	it("refuses callers who are not signed in (401) or have no organization (403)", async () => {
		mocked(currentPrincipal).mockResolvedValue(null);
		for (const [handler, request] of reads()) expect((await call(handler, request)).status).toBe(401);
		for (const [handler, request, params] of changes()) expect((await call(handler, request, params)).status).toBe(401);
		as(["alerts.read", "alerts.manage"], null);
		for (const [handler, request] of reads()) expect((await call(handler, request)).status).toBe(403);
		for (const [handler, request, params] of changes()) expect((await call(handler, request, params)).status).toBe(403);
	});

	it("refuses a role without alerts.read", async () => {
		as(["metrics.read"]);
		for (const [handler, request] of reads()) {
			const { status, body } = await call(handler, request);
			expect(status).toBe(403);
			expect(body.err).toMatch(/view alerts/);
		}
	});

	it("lets alerts.read list windows and explain routing, but change nothing", async () => {
		as(["alerts.read"]);
		for (const [handler, request] of reads()) expect((await call(handler, request)).status).toBe(200);
		for (const [handler, request, params] of changes()) {
			const { status, body } = await call(handler, request, params);
			expect(status).toBe(403);
			expect(body.err).toMatch(/manage alerts/);
		}
		expect(db.alertMaintenanceWindow.rows).toHaveLength(0);
		expect(sendToChannel).not.toHaveBeenCalled();
	});

	it("refuses a caller whose data source belongs to another organization", async () => {
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		expect((await call(Maintenance.GET, req("GET", "/api/alerting/maintenance"))).status).toBe(403);
		expect((await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody()))).status).toBe(403);
	});
});

describe("malformed input", () => {
	const JSON_TYPE = { "content-type": "application/json" };

	it.each([
		["create a window", () => [Maintenance.POST, req("POST", "/api/alerting/maintenance", undefined, "{nope"), {}]],
		["change a window", () => [MaintenanceItem.PATCH, req("PATCH", "/api/alerting/maintenance/x", undefined, "{nope"), { id: "x" }]],
		["snooze", () => [Snooze.POST, req("POST", "/api/alerting/events/x/snooze", undefined, "{nope"), { id: "x" }]],
		["acknowledge", () => [Acknowledge.POST, req("POST", "/api/alerting/events/x/acknowledge", undefined, "{nope", JSON_TYPE), { id: "x" }]],
		["bulk", () => [Bulk.POST, req("POST", "/api/alerting/events/bulk", undefined, "{nope"), {}]],
		["explain", () => [Explain.POST, req("POST", "/api/alerting/explain", undefined, "{nope"), {}]],
		["send for real", () => [ExplainSend.POST, req("POST", "/api/alerting/explain/send", undefined, "{nope"), {}]],
	] as const)("refuses invalid JSON to %s with 400", async (_name, make) => {
		const [handler, request, params] = make() as unknown as [unknown, Request, Record<string, string>];
		const { status, body } = await call(handler, request, params);
		expect(status).toBe(400);
		expect(body.err).toMatch(/not valid JSON/);
	});

	it("refuses invalid windows, snoozes and bulk requests with 400", async () => {
		expect((await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody({ reason: "" })))).status).toBe(400);
		expect((await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody({ timeZone: "Nowhere/Land" })))).status).toBe(400);
		alertRow({ id: "evt_1" });
		expect((await call(Snooze.POST, req("POST", "/api/alerting/events/evt_1/snooze", { minutes: 99999999 }), { id: "evt_1" })).status).toBe(400);
		expect((await call(Acknowledge.POST, req("POST", "/api/alerting/events/evt_1/acknowledge", { sticky: "yes" }), { id: "evt_1" })).status).toBe(400);
		const ids = Array.from({ length: 101 }, (_, i) => `evt_${i}`);
		expect((await call(Bulk.POST, req("POST", "/api/alerting/events/bulk", { action: "acknowledge", ids }))).status).toBe(400);
		expect((await call(Bulk.POST, req("POST", "/api/alerting/events/bulk", { action: "purge", ids: ["evt_1"] }))).status).toBe(400);
	});

	it("treats a malformed id as not found", async () => {
		expect((await call(Snooze.POST, req("POST", "/api/alerting/events/x/snooze", { minutes: 60 }), { id: "../etc" })).status).toBe(404);
		expect((await call(MaintenanceItem.DELETE, req("DELETE", "/api/alerting/maintenance/x"), { id: "a b" })).status).toBe(404);
	});

	it("still acknowledges with no body, as before", async () => {
		alertRow({ id: "evt_1" });
		const { status, body } = await call(Acknowledge.POST, req("POST", "/api/alerting/events/evt_1/acknowledge"), { id: "evt_1" });
		expect(status).toBe(200);
		expect(body.data).toMatchObject({ id: "evt_1", acknowledgedByEmail: "admin@a.example", acknowledgedSticky: false, acknowledgedUntil: null });
	});
});

describe("maintenance windows", () => {
	it("are created, listed, changed and removed in the caller's project, and audited", async () => {
		const created = await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody()));
		expect(created.status).toBe(201);
		expect(created.body.data).toMatchObject({ name: "Upgrade", reason: "DB upgrade", createdByEmail: "admin@a.example", active: false });
		expect(db.alertMaintenanceWindow.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", createdByUserId: "user_admin" });
		const id = created.body.data.id;
		const listed = await call(Maintenance.GET, req("GET", "/api/alerting/maintenance"));
		expect(listed.body.data.map((w: any) => w.id)).toEqual([id]);
		const changed = await call(MaintenanceItem.PATCH, req("PATCH", `/api/alerting/maintenance/${id}`, { enabled: false }), { id });
		expect(changed.body.data).toMatchObject({ enabled: false, name: "Upgrade" });
		expect((await call(MaintenanceItem.DELETE, req("DELETE", `/api/alerting/maintenance/${id}`), { id })).status).toBe(200);
		expect(db.alertMaintenanceWindow.rows).toHaveLength(0);
		const actions = mocked(writeAuditEvent).mock.calls.map((c) => c[0].action);
		expect(actions).toEqual(["alerting.maintenance.create", "alerting.maintenance.update", "alerting.maintenance.delete"]);
	});

	it("never reach another project or organization", async () => {
		db.alertMaintenanceWindow.rows.push(
			{ id: "mw_a2", organisationId: "org_a", projectId: "proj_a2", name: "Other project", reason: "r", schedule: "once", enabled: true, weekdays: [], ruleIds: [], kinds: [], timeZone: "UTC", scope: "project", notifyCritical: false, startsAt: new Date(), endsAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date() },
			{ id: "mw_b", organisationId: "org_b", projectId: "proj_b", name: "Other org", reason: "r", schedule: "once", enabled: true, weekdays: [], ruleIds: [], kinds: [], timeZone: "UTC", scope: "project", notifyCritical: false, startsAt: new Date(), endsAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date() }
		);
		expect((await call(Maintenance.GET, req("GET", "/api/alerting/maintenance"))).body.data).toEqual([]);
		for (const id of ["mw_a2", "mw_b"]) {
			expect((await call(MaintenanceItem.PATCH, req("PATCH", `/api/alerting/maintenance/${id}`, { enabled: false }), { id })).status).toBe(404);
			expect((await call(MaintenanceItem.DELETE, req("DELETE", `/api/alerting/maintenance/${id}`), { id })).status).toBe(404);
		}
		expect(db.alertMaintenanceWindow.rows.every((w: any) => w.enabled)).toBe(true);
	});

	it("may only name the project's own rules", async () => {
		db.alertRule.rows.push(
			{ id: "rule_a", organisationId: "org_a", projectId: "proj_a", name: "Mine" },
			{ id: "rule_a2", organisationId: "org_a", projectId: "proj_a2", name: "Other project" }
		);
		expect((await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody({ scope: "rules", ruleIds: ["rule_a"] })))).status).toBe(201);
		const refused = await call(Maintenance.POST, req("POST", "/api/alerting/maintenance", windowBody({ scope: "rules", ruleIds: ["rule_a", "rule_a2"] })));
		expect(refused.status).toBe(400);
		expect(refused.body.err).toMatch(/does not exist in this project/);
	});
});

describe("snooze, acknowledge and bulk", () => {
	it("snooze and unsnooze an alert, audited", async () => {
		alertRow({ id: "evt_1" });
		const snoozed = await call(Snooze.POST, req("POST", "/api/alerting/events/evt_1/snooze", { minutes: 60 }), { id: "evt_1" });
		expect(snoozed.status).toBe(200);
		expect(snoozed.body.data.snoozedUntil).toBeTruthy();
		expect(db.alertEvent.rows[0]).toMatchObject({ snoozedByUserId: "user_admin", snoozedByEmail: "admin@a.example" });
		const ended = await call(Snooze.DELETE, req("DELETE", "/api/alerting/events/evt_1/snooze"), { id: "evt_1" });
		expect(ended.body.data.snoozedUntil).toBeNull();
		expect(mocked(writeAuditEvent).mock.calls.map((c) => [c[0].action, c[0].targetId])).toEqual([
			["alerting.events.snooze.create", "evt_1"],
			["alerting.events.snooze.delete", "evt_1"],
		]);
	});

	it("acknowledge with options, and take it back", async () => {
		alertRow({ id: "evt_1" });
		const expiresAt = later(120);
		const acked = await call(Acknowledge.POST, req("POST", "/api/alerting/events/evt_1/acknowledge", { sticky: true, expiresAt }), { id: "evt_1" });
		expect(acked.body.data).toMatchObject({ acknowledgedSticky: true, acknowledgedUntil: expiresAt });
		const undone = await call(Acknowledge.DELETE, req("DELETE", "/api/alerting/events/evt_1/acknowledge"), { id: "evt_1" });
		expect(undone.body.data).toMatchObject({ acknowledgedAt: null, acknowledgedSticky: false });
	});

	it("never reach another project's or organization's alerts", async () => {
		alertRow({ id: "evt_a2", projectId: "proj_a2" });
		alertRow({ id: "evt_b", organisationId: "org_b", projectId: "proj_b" });
		for (const id of ["evt_a2", "evt_b", "evt_missing"]) {
			expect((await call(Snooze.POST, req("POST", `/api/alerting/events/${id}/snooze`, { minutes: 60 }), { id })).status).toBe(404);
			expect((await call(Acknowledge.POST, req("POST", `/api/alerting/events/${id}/acknowledge`, {}), { id })).status).toBe(404);
			expect((await call(Acknowledge.DELETE, req("DELETE", `/api/alerting/events/${id}/acknowledge`), { id })).status).toBe(404);
		}
		const bulk = await call(Bulk.POST, req("POST", "/api/alerting/events/bulk", { action: "acknowledge", ids: ["evt_a2", "evt_b"] }));
		expect(bulk.status).toBe(200);
		expect(bulk.body.data).toEqual({ items: [], missing: 2 });
		expect(db.alertEvent.rows.every((a: any) => a.snoozedUntil === null && a.acknowledgedAt === null)).toBe(true);
	});

	it("bulk acknowledges the caller's alerts, audited once", async () => {
		alertRow({ id: "evt_1" });
		alertRow({ id: "evt_2", projectId: null });
		const { status, body } = await call(Bulk.POST, req("POST", "/api/alerting/events/bulk", { action: "acknowledge", ids: ["evt_1", "evt_2"] }));
		expect(status).toBe(200);
		expect(body.data.items.map((a: any) => a.id).sort()).toEqual(["evt_1", "evt_2"]);
		expect(mocked(writeAuditEvent).mock.calls.map((c) => c[0].action)).toEqual(["alerting.events.bulk.create"]);
	});
});

describe("routing explain", () => {
	beforeEach(() => {
		db.alertRule.rows.push({
			id: "rule_ev",
			organisationId: "org_a",
			projectId: "proj_a",
			name: "Everything",
			type: "event",
			params: { kinds: ["*"], minSeverity: "info" },
			enabled: true,
			channelIds: ["chn_a"],
			cooldownMinutes: 60,
			quietHours: null,
			lastNotifiedAt: null,
			flapping: false,
			escalationChannelIds: [],
			createdAt: new Date(),
		});
		db.alertRule.rows.push({ id: "rule_other", organisationId: "org_a", projectId: "proj_a2", name: "Elsewhere", type: "event", params: { kinds: ["*"] }, enabled: true, channelIds: ["chn_a"], createdAt: new Date() });
	});

	it("explains the caller's project's rules only, sends nothing and is not audited", async () => {
		const { status, body } = await call(Explain.POST, req("POST", "/api/alerting/explain", { kind: "custom", severity: "warning" }));
		expect(status).toBe(200);
		expect(body.data.rules.map((r: any) => r.ruleId)).toEqual(["rule_ev"]);
		expect(body.data.channelIds).toEqual(["chn_a"]);
		expect(sendToChannel).not.toHaveBeenCalled();
		expect(db.alertDelivery.rows).toHaveLength(0);
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});

	it("refuses another project, and another organization's alert", async () => {
		expect((await call(Explain.POST, req("POST", "/api/alerting/explain", { kind: "custom", severity: "warning", projectId: "proj_b" }))).status).toBe(400);
		alertRow({ id: "evt_b", organisationId: "org_b", projectId: "proj_b" });
		expect((await call(Explain.POST, req("POST", "/api/alerting/explain", { alertId: "evt_b" }))).status).toBe(404);
	});

	it("sends for real to one of the organization's channels only, audited", async () => {
		const sent = await call(ExplainSend.POST, req("POST", "/api/alerting/explain/send", { kind: "custom", severity: "critical", channelId: "chn_a" }));
		expect(sent.status).toBe(200);
		expect(sent.body.data).toEqual({ ok: true, error: null });
		expect(mocked(sendToChannel).mock.calls[0][1]).toMatchObject({ kind: "custom", severity: "critical", action: "test" });
		const foreign = await call(ExplainSend.POST, req("POST", "/api/alerting/explain/send", { kind: "custom", severity: "critical", channelId: "chn_b" }));
		expect(foreign.status).toBe(404);
		expect(sendToChannel).toHaveBeenCalledTimes(1);
		expect(mocked(writeAuditEvent).mock.calls.map((c) => c[0].action)).toEqual(["alerting.explain.send.create", "alerting.explain.send.create"]);
	});
});
