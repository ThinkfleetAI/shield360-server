/**
 * @jest-environment node
 *
 * SHIELD: incidents and on-call — alerts open, join and resolve incidents;
 * escalation levels page in turn until someone acknowledges; schedules say
 * who is on call; notifications carry signed single-use links; PagerDuty gets
 * trigger/acknowledge/resolve with one dedup key per incident; nothing crosses
 * organisations.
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
// The audit writer imports the prisma client lazily; point it at the fake.
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: async (record: Record<string, unknown>, actor: Record<string, unknown>) => {
		mockHolder.db.auditEvent.rows.push({ ...record, ...actor });
	},
}));

import { raiseAlert, resolveAlert } from "@/lib/alerts/store";
import { processDeliveries } from "@/lib/alerts/delivery";
import { formatPagerDuty, formatSlack, type AlertMessage } from "@/lib/alerts/channels/format";
import { choosePolicy, groupKeyOf, parsePolicyInput, policyMatches, stepAfter, escalationDueAt, withinGroupWindow } from "@/lib/incidents/policy";
import { onCallAt, parseOverrideInput, parseScheduleInput } from "@/lib/incidents/schedule";
import { runIncidentEscalations, transition } from "@/lib/incidents/engine";
import { consumeLink, createActionLink, linkKey, signToken, verifyToken } from "@/lib/incidents/links";
import { processIncidentPages } from "@/lib/incidents/pages";
import { acknowledgeIncident, createPolicy, incidentDetail, listIncidents } from "@/lib/incidents/store";
import type { AlertScope } from "@/lib/alerts/scope";
import type { SendResult } from "@/lib/alerts/channels/send";

const ORG = "org_a";
const OTHER = "org_b";
const NOW = new Date("2026-10-29T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const ENV = { NEXTAUTH_SECRET: "test-secret-for-incident-links", NEXTAUTH_URL: "https://app.example.test" };

let db: any;
let savedEnv: NodeJS.ProcessEnv;

const scope = (organisationId = ORG, projectId = "proj_a"): AlertScope => ({
	organisationId,
	projectId,
	databaseConfigId: "cfg_a",
	userId: "user_1",
	email: "oncall@example.test",
	canManage: true,
});

function seed() {
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "Shop" }, { id: "proj_b", organisationId: OTHER, name: "Other" });
	db.user.rows.push({ id: "user_1", email: "oncall@example.test", name: "On Call" }, { id: "user_2", email: "second@example.test", name: "Second" }, { id: "user_x", email: "x@other.test" });
	db.organisationUser.rows.push(
		{ id: "ou1", organisationId: ORG, userId: "user_1" },
		{ id: "ou2", organisationId: ORG, userId: "user_2" },
		{ id: "oux", organisationId: OTHER, userId: "user_x" }
	);
	db.alertChannel.rows.push(
		{ id: "chn_slack", organisationId: ORG, type: "slack", enabled: true, config: {}, secret: null, name: "ops" },
		{ id: "chn_pd", organisationId: ORG, type: "pagerduty", enabled: true, config: {}, secret: null, name: "pd" },
		{ id: "chn_other", organisationId: OTHER, type: "slack", enabled: true, config: {}, secret: null, name: "theirs" }
	);
	db.onCallSchedule.rows.push({
		id: "sch_1",
		organisationId: ORG,
		projectId: "proj_a",
		name: "Primary",
		timeZone: "UTC",
		rotationStart: new Date("2026-10-26T09:00:00Z"),
		rotationDays: 7,
		participants: ["user_2", "user_1"],
		createdAt: NOW,
		updatedAt: NOW,
	});
	db.escalationPolicy.rows.push({
		id: "pol_1",
		organisationId: ORG,
		projectId: "proj_a",
		name: "Production pages",
		enabled: true,
		kinds: ["uptime.down", "log.health"],
		minSeverity: "warning",
		services: [],
		groupBy: "service",
		autoResolve: true,
		levels: [
			{ delayMinutes: 5, targets: [{ type: "channel", id: "chn_slack" }, { type: "channel", id: "chn_pd" }, { type: "schedule", id: "sch_1" }] },
			{ delayMinutes: 10, targets: [{ type: "user", id: "user_1" }] },
		],
		repeat: 0,
		createdAt: new Date("2026-10-01T00:00:00Z"),
		updatedAt: NOW,
	});
}

const raise = (over: Record<string, unknown> = {}) =>
	raiseAlert({
		organisationId: ORG,
		projectId: "proj_a",
		kind: "uptime.down",
		severity: "critical",
		title: "checkout is down",
		dedupeKey: "uptime:mon_1",
		attributes: { service: "checkout" },
		occurredAt: NOW,
		windowMinutes: null,
		...over,
	} as Parameters<typeof raiseAlert>[0]);

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	savedEnv = { ...process.env };
	Object.assign(process.env, ENV);
	seed();
});

afterEach(() => {
	process.env = savedEnv;
});

describe("escalation policies", () => {
	it("validates levels, targets, delays and repeat", () => {
		const ok = parsePolicyInput({ name: "P", levels: [{ delayMinutes: 5, targets: [{ type: "channel", id: "c1" }] }] });
		expect(ok[0]).toBeNull();
		expect(ok[1]).toMatchObject({ kinds: ["*"], minSeverity: "critical", groupBy: "service", autoResolve: true, repeat: 0 });
		expect(parsePolicyInput({ name: "P", levels: [] })[0]).toBeTruthy();
		expect(parsePolicyInput({ name: "P", levels: [{ delayMinutes: 0, targets: [{ type: "user", id: "u" }] }] })[0]).toBeTruthy();
		expect(parsePolicyInput({ name: "P", levels: [{ delayMinutes: 5, targets: [{ type: "sms", id: "u" }] }] })[0]).toBeTruthy();
		expect(parsePolicyInput({ name: "P", repeat: 9, levels: [{ delayMinutes: 5, targets: [{ type: "user", id: "u" }] }] })[0]).toBeTruthy();
		expect(parsePolicyInput({ name: "", levels: [{ delayMinutes: 5, targets: [{ type: "user", id: "u" }] }] })[0]).toBeTruthy();
		// SHIELD: alert grouping — the window is empty (until resolved) or 5 to 1440 minutes.
		const level = [{ delayMinutes: 5, targets: [{ type: "user", id: "u" }] }];
		expect(ok[1]?.groupWindowMinutes).toBeNull();
		expect(parsePolicyInput({ name: "P", groupBy: "signature", groupWindowMinutes: 30, levels: level })[1]).toMatchObject({ groupBy: "signature", groupWindowMinutes: 30 });
		expect(parsePolicyInput({ name: "P", groupWindowMinutes: 2, levels: level })[0]).toBeTruthy();
		expect(parsePolicyInput({ name: "P", groupWindowMinutes: "30", levels: level })[0]).toBeTruthy();
	});

	it("matches kinds, severity and services, and groups by service", () => {
		const policy = { id: "p", enabled: true, kinds: ["uptime.down"], minSeverity: "warning", services: ["checkout"], groupBy: "service" };
		const alert = { id: "a", kind: "uptime.down", severity: "critical", dedupeKey: "k", attributes: { service: "Checkout" } };
		expect(policyMatches(policy, alert)).toBe(true);
		expect(policyMatches(policy, { ...alert, severity: "info" })).toBe(false);
		expect(policyMatches(policy, { ...alert, kind: "log.health" })).toBe(false);
		expect(policyMatches(policy, { ...alert, attributes: { service: "billing" } })).toBe(false);
		expect(groupKeyOf(policy, alert)).toBe("p:p:s:checkout");
		expect(groupKeyOf({ ...policy, groupBy: "alert" }, alert)).toBe("p:p:a:k");
		// SHIELD: alert grouping — signature: error type, finding kind and signal, rule, else kind.
		expect(groupKeyOf({ ...policy, groupBy: "signature" }, { ...alert, attributes: { service: "Checkout", findingKind: "spike", signal: "error_rate" } })).toBe("p:p:g:checkout:spike:error_rate");
		expect(groupKeyOf({ ...policy, groupBy: "signature" }, { ...alert, ruleId: "r9" })).toBe("p:p:g:checkout:rule:r9");
		expect(groupKeyOf({ ...policy, groupBy: "signature" }, alert)).toBe("p:p:g:checkout:kind:uptime.down");
		expect(withinGroupWindow(NOW, null, at(999))).toBe(true);
		expect(withinGroupWindow(NOW, 30, at(30))).toBe(true);
		expect(withinGroupWindow(NOW, 30, at(31))).toBe(false);
		expect(choosePolicy([{ ...policy, enabled: false }, policy], alert)).toBe(policy);
	});

	it("steps through levels, then repeats, then stops", () => {
		const levels = [
			{ delayMinutes: 5, targets: [] },
			{ delayMinutes: 10, targets: [] },
		];
		expect(stepAfter(levels, 0, 0, 1)).toEqual({ level: 1, loop: 0 });
		expect(stepAfter(levels, 1, 0, 1)).toEqual({ level: 0, loop: 1 });
		expect(stepAfter(levels, 1, 1, 1)).toBeNull();
		expect(escalationDueAt(levels, 1, 0, 0, NOW)).toBeNull();
		expect(escalationDueAt(levels, 0, 0, 0, NOW)).toEqual(at(5));
	});
});

describe("on-call schedules", () => {
	const schedule = { rotationStart: new Date("2026-10-26T09:00:00Z"), rotationDays: 7, participants: ["a", "b", "c"] };
	it("rotates weekly and wraps", () => {
		expect(onCallAt(schedule, [], new Date("2026-10-27T00:00:00Z"))).toMatchObject({ userId: "a", until: new Date("2026-11-02T09:00:00Z") });
		expect(onCallAt(schedule, [], new Date("2026-11-03T00:00:00Z"))?.userId).toBe("b");
		expect(onCallAt(schedule, [], new Date("2026-11-17T00:00:00Z"))?.userId).toBe("a");
		// Before the first turn the order runs backwards from it.
		expect(onCallAt(schedule, [], new Date("2026-10-20T00:00:00Z"))?.userId).toBe("c");
		expect(onCallAt({ ...schedule, participants: [] }, [], NOW)).toBeNull();
	});

	it("lets the newest override win while it lasts, and ends a turn early for one", () => {
		const overrides = [
			{ userId: "x", startsAt: at(-60), endsAt: at(60), createdAt: at(-120) },
			{ userId: "y", startsAt: at(-30), endsAt: at(30), createdAt: at(-90) },
		];
		expect(onCallAt(schedule, overrides, NOW)).toMatchObject({ userId: "y", override: true, until: at(30) });
		expect(onCallAt(schedule, overrides, at(45))?.userId).toBe("x");
		const later = [{ userId: "z", startsAt: at(120), endsAt: at(240) }];
		expect(onCallAt(schedule, later, NOW)).toMatchObject({ userId: "a", until: at(120) });
	});

	it("validates schedules and overrides", () => {
		expect(parseScheduleInput({ name: "S", rotationStart: NOW.toISOString(), timeZone: "Mars/Base" })[0]).toBeTruthy();
		expect(parseScheduleInput({ name: "S", rotationStart: NOW.toISOString(), rotationDays: 0 })[0]).toBeTruthy();
		expect(parseScheduleInput({ name: "S", rotationStart: NOW.toISOString(), participants: ["u1"] })[1]).toMatchObject({ rotationDays: 7, timeZone: "UTC" });
		expect(parseOverrideInput({ userId: "u", startsAt: at(10).toISOString(), endsAt: at(5).toISOString() }, NOW)[0]).toBeTruthy();
		expect(parseOverrideInput({ userId: "u", startsAt: at(0).toISOString(), endsAt: at(200 * 24 * 60).toISOString() }, NOW)[0]).toBeTruthy();
		expect(parseOverrideInput({ userId: "u", startsAt: at(0).toISOString(), endsAt: at(60).toISOString() }, NOW)[0]).toBeNull();
	});
});

describe("the incident lifecycle", () => {
	it("opens an incident for a matching alert and pages level 1: channels and whoever is on call", async () => {
		const { alert } = await raise();
		expect(db.incident.rows).toHaveLength(1);
		const incident = db.incident.rows[0];
		expect(incident).toMatchObject({ organisationId: ORG, projectId: "proj_a", policyId: "pol_1", status: "triggered", service: "checkout", severity: "critical", firstAlertId: alert.id, nextEscalationAt: at(5) });
		const deliveries = db.alertDelivery.rows.filter((d: any) => d.incidentId === incident.id);
		expect(deliveries.map((d: any) => [d.channelId, d.action]).sort()).toEqual([
			["chn_pd", "incident_trigger"],
			["chn_slack", "incident_trigger"],
		]);
		// The schedule's first participant is on call this week.
		expect(db.incidentPage.rows.map((p: any) => [p.userId, p.action, p.level])).toEqual([["user_2", "trigger", 0]]);
		expect(db.incidentEvent.rows.map((e: any) => e.type)).toEqual(["triggered", "notified"]);
		expect(db.auditEvent.rows.map((a: any) => a.action)).toContain("incident.triggered");
	});

	it("groups a second alert about the same service into the open incident and raises its severity", async () => {
		await raise({ severity: "warning", kind: "log.health", dedupeKey: "rule:r1" });
		await raise({ dedupeKey: "uptime:mon_2" });
		expect(db.incident.rows).toHaveLength(1);
		expect(db.incident.rows[0]).toMatchObject({ alertCount: 2, severity: "critical" });
		expect(db.incidentAlert.rows).toHaveLength(2);
		expect(db.incidentEvent.rows.map((e: any) => e.type)).toEqual(expect.arrayContaining(["alert_added", "severity_raised"]));
	});

	// SHIELD: alert grouping.
	it("starts a new incident once the group window has passed since the last alert", async () => {
		db.escalationPolicy.rows[0].groupWindowMinutes = 30;
		await raise({ dedupeKey: "uptime:mon_1" });
		await raise({ dedupeKey: "uptime:mon_2", occurredAt: at(20) });
		expect(db.incident.rows).toHaveLength(1);
		await raise({ dedupeKey: "uptime:mon_3", occurredAt: at(60) });
		expect(db.incident.rows).toHaveLength(2);
		const [first, second] = db.incident.rows;
		expect(first).toMatchObject({ alertCount: 2, openKey: null, status: "triggered" });
		expect(second).toMatchObject({ alertCount: 1, openKey: "p:pol_1:s:checkout" });
		expect(db.incidentEvent.rows.filter((e: any) => e.type === "grouping_closed")).toEqual([expect.objectContaining({ incidentId: first.id, detail: { windowMinutes: 30 } })]);
	});

	it("groups by service and signature: the same error together, a different one apart", async () => {
		db.escalationPolicy.rows[0].groupBy = "signature";
		db.escalationPolicy.rows[0].kinds = ["*"];
		await raise({ kind: "issue.new", dedupeKey: "issue:1", attributes: { service: "checkout", exception: "TimeoutError" } });
		await raise({ kind: "issue.regressed", dedupeKey: "issue:2", attributes: { service: "checkout", exception: "TimeoutError" } });
		await raise({ kind: "issue.new", dedupeKey: "issue:3", attributes: { service: "checkout", exception: "TypeError" } });
		expect(db.incident.rows.map((r: any) => [r.groupKey, r.alertCount])).toEqual([
			["p:pol_1:g:checkout:timeouterror", 2],
			["p:pol_1:g:checkout:typeerror", 1],
		]);
	});

	it("opens nothing without a matching policy, in another project, or inside a maintenance window", async () => {
		await raise({ kind: "spend.threshold" });
		await raise({ severity: "info", dedupeKey: "x2" });
		await raise({ projectId: "proj_b", organisationId: OTHER, dedupeKey: "x3" });
		expect(db.incident.rows).toHaveLength(0);
		db.alertMaintenanceWindow.rows.push({ id: "mw1", organisationId: ORG, projectId: "proj_a", name: "deploy", enabled: true, schedule: "once", startsAt: at(-10), endsAt: at(10), scope: "project", ruleIds: [], kinds: [], notifyCritical: false, weekdays: [], timeZone: "UTC" });
		await raise({ dedupeKey: "x4" });
		expect(db.incident.rows).toHaveLength(0);
	});

	it("escalates to the next level when nobody acknowledges, and stops after the last", async () => {
		await raise();
		expect((await runIncidentEscalations({ now: at(4) })).escalated).toBe(0);
		expect((await runIncidentEscalations({ now: at(5) })).escalated).toBe(1);
		const incident = db.incident.rows[0];
		expect(incident).toMatchObject({ escalationLevel: 1, nextEscalationAt: null });
		expect(db.incidentPage.rows.filter((p: any) => p.level === 1).map((p: any) => p.userId)).toEqual(["user_1"]);
		// Running again does nothing more: there is no level after the last.
		expect((await runIncidentEscalations({ now: at(60) })).escalated).toBe(0);
		expect(db.incidentEvent.rows.map((e: any) => e.type)).toContain("escalated");
	});

	it("stops escalating once acknowledged, and tells everyone paged", async () => {
		await raise();
		const view = await acknowledgeIncident(scope(), db.incident.rows[0].id, at(1));
		expect(view).toMatchObject({ status: "acknowledged", acknowledgedByEmail: "oncall@example.test", nextEscalationAt: null });
		expect((await runIncidentEscalations({ now: at(30) })).escalated).toBe(0);
		const acks = db.alertDelivery.rows.filter((d: any) => d.action === "incident_acknowledge");
		expect(acks.map((d: any) => d.channelId).sort()).toEqual(["chn_pd", "chn_slack"]);
		expect(db.incidentPage.rows.filter((p: any) => p.action === "acknowledge").map((p: any) => p.userId)).toEqual(["user_2"]);
		// A second acknowledgement records nothing new.
		const before = db.incidentEvent.rows.length;
		await acknowledgeIncident(scope(), db.incident.rows[0].id, at(2));
		expect(db.incidentEvent.rows.length).toBe(before);
	});

	it("resolves itself when every alert in it has resolved, and a later alert opens a new one", async () => {
		const first = await raise();
		const second = await raise({ dedupeKey: "uptime:mon_2" });
		await resolveAlert(first.alert.id, at(3));
		expect(db.incident.rows[0].status).toBe("triggered");
		await resolveAlert(second.alert.id, at(4));
		expect(db.incident.rows[0]).toMatchObject({ status: "resolved", autoResolved: true, openKey: null });
		expect(db.alertDelivery.rows.filter((d: any) => d.action === "incident_resolve")).toHaveLength(2);
		await raise({ dedupeKey: "uptime:mon_3" });
		expect(db.incident.rows).toHaveLength(2);
	});

	it("keeps another organization's incidents out of reach", async () => {
		await raise();
		const id = db.incident.rows[0].id;
		await expect(incidentDetail(scope(OTHER, "proj_b"), id)).rejects.toMatchObject({ status: 404 });
		await expect(acknowledgeIncident(scope(OTHER, "proj_b"), id)).rejects.toMatchObject({ status: 404 });
		expect((await listIncidents(scope(OTHER, "proj_b"), "all")).items).toHaveLength(0);
		expect((await listIncidents(scope(), "open")).items).toHaveLength(1);
	});

	it("refuses a policy that pages another organization's channel or person", async () => {
		const level = (type: string, id: string) => ({ name: "Bad", levels: [{ delayMinutes: 5, targets: [{ type, id }] }] });
		await expect(createPolicy(scope(), level("channel", "chn_other"))).rejects.toMatchObject({ status: 400 });
		await expect(createPolicy(scope(), level("user", "user_x"))).rejects.toMatchObject({ status: 400 });
		await expect(createPolicy(scope(), level("channel", "chn_slack"))).resolves.toMatchObject({ name: "Bad" });
	});
});

describe("incident notifications", () => {
	it("sends channel notifications with the incident's title, PagerDuty with one dedup key, and skips a trigger once acknowledged", async () => {
		await raise();
		const sent: AlertMessage[] = [];
		const send = jest.fn(async (_channel: unknown, message: AlertMessage): Promise<SendResult> => {
			sent.push(message);
			return { ok: true };
		});
		await processDeliveries({ now: NOW, send });
		expect(sent).toHaveLength(2);
		const slack = sent.find((s) => s.incident && s.action === "incident_trigger" && s.deliveryId === db.alertDelivery.rows.find((d: any) => d.channelId === "chn_slack").id)!;
		expect(slack.incident).toMatchObject({ status: "triggered", service: "checkout" });
		expect(slack.incident?.acknowledgeUrl).toMatch(/^https:\/\/app\.example\.test\/api\/alerting\/incident-action\?token=v1\./);
		const blocks = JSON.stringify(formatSlack(slack));
		expect(blocks).toContain("Acknowledge");
		// PagerDuty is a pager of its own: no Shield360 links, one dedup key per incident.
		const pd = sent.find((s) => s !== slack)!;
		expect(pd.incident?.acknowledgeUrl).toBeUndefined();
		expect(formatPagerDuty(pd, "R".repeat(32))).toMatchObject({ event_action: "trigger", dedup_key: `shield360-incident-${db.incident.rows[0].id}` });
		expect(formatPagerDuty({ ...pd, action: "incident_acknowledge" }, "R".repeat(32))).toEqual({ routing_key: "R".repeat(32), event_action: "acknowledge", dedup_key: `shield360-incident-${db.incident.rows[0].id}` });

		// Escalation queued after an acknowledgement is not sent.
		await runIncidentEscalations({ now: at(5) });
		await transition(db.incident.rows[0], "acknowledge", { type: "user", userId: "user_1", email: "oncall@example.test" }, at(6));
		const summary = await processIncidentPages({ now: at(6), email: { name: "smtp", send: jest.fn(async () => undefined) } });
		expect(summary.skipped).toBeGreaterThan(0);
	});

	it("emails people paged, only while they are members, with their own links", async () => {
		await raise();
		const mails: { to: string[]; text: string }[] = [];
		const email = { name: "smtp" as const, send: jest.fn(async (m: { to: string[]; text: string }) => void mails.push(m)) };
		expect(await processIncidentPages({ now: NOW, email })).toMatchObject({ sent: 1 });
		expect(mails[0].to).toEqual(["second@example.test"]);
		expect(mails[0].text).toContain("/api/alerting/incident-action?token=");
		expect(db.incidentActionToken.rows.filter((t: any) => t.recipientType === "user" && t.recipientId === "user_2")).toHaveLength(2);
		// Someone who left is not paged.
		db.incidentPage.rows.push({ id: "pg_left", organisationId: ORG, incidentId: db.incident.rows[0].id, userId: "user_gone", action: "trigger", level: 0, sequence: 9, status: "pending", attempts: 0, nextAttemptAt: NOW, lockedUntil: null });
		expect(await processIncidentPages({ now: NOW, email })).toMatchObject({ skipped: 1 });
	});
});

describe("signed incident links", () => {
	it("signs, verifies in constant time, expires, and refuses tampering or another key", () => {
		const key = linkKey(ENV)!;
		const payload = { incidentId: "inc_1", action: "acknowledge" as const, nonce: "n".repeat(32), expiresAt: at(60) };
		const token = signToken(payload, key);
		expect(verifyToken(token, key, NOW)).toEqual([null, payload]);
		expect(verifyToken(token, key, at(61))[0]).toBe("expired");
		const [v, body, sig] = token.split(".");
		const forged = `${v}.${Buffer.from(JSON.stringify({ i: "inc_2", a: "resolve", n: "n".repeat(32), e: 9_999_999_999 })).toString("base64url")}.${sig}`;
		expect(verifyToken(forged, key, NOW)[0]).toBe("signature");
		expect(verifyToken(`${v}.${body}.${sig.slice(0, -2)}AA`, key, NOW)[0]).toBe("signature");
		expect(verifyToken(token, linkKey({ NEXTAUTH_SECRET: "another" })!, NOW)[0]).toBe("signature");
		expect(verifyToken("not-a-token", key, NOW)[0]).toBe("malformed");
		expect(linkKey({})).toBeNull();
	});

	it("works once: the second use of a link is refused, and only its hash is stored", async () => {
		await raise();
		const incident = db.incident.rows[0];
		const url = await createActionLink(incident, "acknowledge", { type: "user", id: "user_1" }, NOW, { ...process.env });
		const token = new URL(url!).searchParams.get("token")!;
		expect(JSON.stringify(db.incidentActionToken.rows)).not.toContain(token.split(".")[1]);
		const [, payload] = verifyToken(token, linkKey()!, NOW);
		expect(await consumeLink(payload!, NOW)).toMatchObject({ incidentId: incident.id, action: "acknowledge", recipientId: "user_1" });
		expect(await consumeLink(payload!, NOW)).toBeNull();
	});
});
