/** @jest-environment node */
// SHIELD: demo — Northwind's Microsoft 365 Copilot (scripts/demo/lib/m365-copilot.js):
// licences for the business teams and the engineering lead, some unassigned,
// some idle, use by app, audited interactions with labelled content; the
// connector and the subscription it keeps, all cleared by the nightly reset.
const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateTelemetry } = require("../../../scripts/demo/lib/telemetry");
const { buildRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { demoIds } = require("../../../scripts/demo/seed");
const { M365_CONNECTOR_ID, M365_PURCHASED } = require("../../../scripts/demo/lib/m365-copilot");
import { M365_COPILOT_APPS } from "@/lib/platform/m365-copilot/constants";

type Row = Record<string, any>;
const NOW = Date.UTC(2026, 9, 14, 9, 30);
const TENANT = "demo_cfg_northwind";

describe("demo Microsoft 365 Copilot", () => {
	const world = buildWorld("northwind");
	const telemetry = generateTelemetry(world, { now: NOW, days: 28, tenant: TENANT });
	const ids = demoIds({});
	const records = buildRecords(world, ids, NOW);
	const seats: Row[] = telemetry.shield360_vendor_seats.filter((r: Row) => r.source === "m365_copilot");
	const activity: Row[] = telemetry.shield360_m365_copilot_activity;
	const interactions: Row[] = telemetry.shield360_m365_copilot_interactions;

	it("licenses the business teams and the engineering lead, with licenses left unassigned", () => {
		const departments = new Set(seats.map((s) => world.people.find((p: Row) => p.email === s.user).department));
		expect(departments).toEqual(new Set(["Engineering", "Product", "Marketing", "Sales", "Customer Support", "Finance", "Legal"]));
		expect(seats.filter((s) => world.people.find((p: Row) => p.email === s.user).coder)).toHaveLength(1);
		expect(seats.every((s) => s.monthly_cost === 30 && s.connector_id === M365_CONNECTOR_ID && s.database_config_id === TENANT)).toBe(true);
		const unassigned = telemetry.shield360_vendor_costs_v2.find((r: Row) => r.source === "m365_copilot" && r.item === "unassigned licences");
		expect(unassigned.quantity).toBe(M365_PURCHASED - seats.length);
		expect(unassigned.quantity).toBeGreaterThan(0);
	});

	it("leaves five seats idle for over a month, one never used", () => {
		const idle = seats.filter((s) => !s.last_active_at || NOW - Date.parse(s.last_active_at) > 30 * 86_400_000);
		expect(idle).toHaveLength(5);
		expect(seats.filter((s) => s.last_active_at === null)).toHaveLength(1);
	});

	it("records use by app per person, tied to their user names, and interactions only for active people", () => {
		expect(new Set(activity.map((a) => a.app)).size).toBeGreaterThanOrEqual(6);
		for (const a of activity) expect(M365_COPILOT_APPS).toContain(a.app);
		const userNames = new Set(world.people.map((p: Row) => p.userName));
		expect(activity.every((a) => userNames.has(a.user_name))).toBe(true);
		const idle = new Set(seats.filter((s) => !s.last_active_at || NOW - Date.parse(s.last_active_at) > 30 * 86_400_000).map((s) => s.user));
		expect(interactions.length).toBeGreaterThan(100);
		expect(interactions.some((i) => idle.has(i.user))).toBe(false);
		expect(interactions.every((i) => i.content === "")).toBe(true);
	});

	it("has labeled content in Finance and Legal, one policy restriction and one jailbreak flag", () => {
		const labelled = interactions.filter((i) => i.sensitivity_labels.length);
		expect(labelled.length).toBeGreaterThan(0);
		for (const i of labelled) expect(["Finance", "Legal"]).toContain(world.people.find((p: Row) => p.userName === i.user_name).department);
		expect(interactions.filter((i) => i.policy_hits > 0)).toHaveLength(1);
		expect(interactions.filter((i) => i.jailbreak === 1)).toHaveLength(1);
		expect(new Set(interactions.map((i) => i.record_id)).size).toBe(interactions.length);
	});

	it("keeps the connector and a subscription in step with the seats", () => {
		const connector = records.connectors.find((c: Row) => c.id === M365_CONNECTOR_ID);
		expect(connector).toMatchObject({ category: "spend", type: "m365_copilot", status: "disabled", secretRef: null, organisationId: ids.organisationId, projectId: ids.projectId });
		expect(JSON.parse(connector.settings)).toMatchObject({ auditEvents: true, usageReports: true });
		const sub = records.subscriptions.find((s: Row) => s.managedBy === `${M365_CONNECTOR_ID}:Microsoft 365 Copilot`);
		expect(sub).toMatchObject({ vendor: "microsoft", seatCostMonthly: 30, databaseConfigId: ids.databaseConfigId });
		expect(records.seats.filter((s: Row) => s.subscriptionId === sub.id)).toHaveLength(seats.length);
	});

	it("is cleared by the nightly reset, so seeding twice leaves one copy", () => {
		const where = (model: string) => DEMO_TABLES.find((t: Row) => t.model === model).where(ids);
		expect(where("connectorInstance")).toMatchObject({ organisationId: ids.organisationId, projectId: ids.projectId, category: "spend" });
		expect(where("subscription")).toEqual({ databaseConfigId: ids.databaseConfigId });
		expect(where("subscriptionSeat")).toEqual({ subscription: { databaseConfigId: ids.databaseConfigId } });
		// The ClickHouse tables are truncated and refilled by loadTelemetry, keyed by these names.
		expect(Object.keys(telemetry)).toEqual(expect.arrayContaining(["shield360_m365_copilot_activity", "shield360_m365_copilot_interactions"]));
		expect(JSON.stringify(buildRecords(world, ids, NOW).connectors)).toEqual(JSON.stringify(records.connectors));
		expect(JSON.stringify(generateTelemetry(world, { now: NOW, days: 28, tenant: TENANT }).shield360_m365_copilot_interactions)).toEqual(JSON.stringify(interactions));
	});
});
