/**
 * SHIELD: agent data gateway — the demo's dataset and records are
 * deterministic, scoped to the demo's own environment, cleared by the nightly
 * reset, and the dictionary covers every seeded column (so the planner can
 * query them and the ISO/IEC 42001 check reads "met").
 */
import { planGovernedQuery } from "@/lib/platform/data-gateway/query";
import { toAuthorization } from "@/lib/platform/data-gateway/store";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

const { NORTHWIND_DDL, DICTIONARY, buildNorthwindRows, buildDataGatewayRecords } = require("../../../scripts/demo/lib/data-gateway");
const { DEMO_TABLES, buildRecords } = require("../../../scripts/demo/lib/postgres");
const { buildWorld } = require("../../../scripts/demo/lib/world");

const NOW = Date.UTC(2026, 9, 13, 12, 0, 0);
const IDS = { organisationId: "demo_org_00000001", projectId: "demo_project_0001", databaseConfigId: "demo_config_00001", userId: "demo_user_0000001" };

it("builds the same rows for the same seed", () => {
	expect(buildNorthwindRows("northwind", NOW)).toEqual(buildNorthwindRows("northwind", NOW));
	const rows = buildNorthwindRows("northwind", NOW);
	expect(Object.keys(rows).sort()).toEqual(Object.keys(NORTHWIND_DDL).sort());
	expect(rows.customers).toHaveLength(40);
	expect(rows.orders).toHaveLength(200);
	// Test card numbers and never-issued national ids only.
	for (const c of rows.customers) expect(c.card_number).toMatch(/^4242 4242 4242 \d{4}$/);
	for (const e of rows.employees) expect(e.ssn).toMatch(/^900-/);
});

it("classifies every seeded column, confirmed", () => {
	const rows = buildNorthwindRows("northwind", NOW);
	for (const table of DICTIONARY) {
		const seeded = Object.keys(rows[table.tableName][0]).sort();
		expect(table.columns.map((c: { name: string }) => c.name).sort()).toEqual(seeded);
		expect(table.columns.every((c: { confirmed: boolean }) => c.confirmed)).toBe(true);
	}
});

it("keeps every record in the demo environment, and the reset clears them before the agents", () => {
	const records = buildDataGatewayRecords(IDS, NOW, { tokenHash: () => "x".repeat(64), userId: IDS.userId });
	for (const list of [records.agents, records.dictionary, records.authorizations, records.accessRecords]) {
		for (const row of list) expect(row.databaseConfigId).toBe(IDS.databaseConfigId);
	}
	const at = (model: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === model);
	for (const model of ["dataAccessRecord", "dataAuthorization", "dataDictionaryTable"]) {
		expect(at(model)).toBeGreaterThanOrEqual(0);
		expect(at(model)).toBeLessThan(at("agentIdentity"));
		expect(DEMO_TABLES[at(model)].where(IDS)).toEqual({ databaseConfigId: IDS.databaseConfigId });
	}
	// No value in the access history: names and counts only.
	const text = JSON.stringify(records.accessRecords);
	expect(text).not.toMatch(/@|4242|900-/);
});

it("is part of the demo's governance records", () => {
	const records = buildRecords(buildWorld("northwind"), IDS, NOW);
	expect(records.dataGateway.authorizations.map((a: { name: string }) => a.name)).toEqual(["Support: customer service", "Analytics: aggregate reporting"]);
	const agentNames = [...records.agents, ...records.dataGateway.agents].map((a: { name: string }) => a.name);
	expect(new Set(agentNames).size).toBe(agentNames.length);
});

it("answers the demo's two stories through the planner", () => {
	const records = buildDataGatewayRecords(IDS, NOW, { tokenHash: () => "x", userId: IDS.userId });
	const dictionary = records.dictionary.map((t: Record<string, unknown>) => ({ ...t, updatedAt: null }));
	const auths = records.authorizations.map((a: Record<string, unknown>) => toAuthorization({ ...a, updatedAt: new Date(NOW) } as never));

	const support = planGovernedQuery({ table: "customers", purpose: "customer support" }, { dictionary, authorizations: auths.filter((a: { agentId: string }) => a.agentId === "demo_agent_support") });
	if (!support.ok) throw new Error(support.receipt.reason);
	expect(support.plan.receipt.masked.map((x) => x.field)).toEqual(["full_name", "email"]);
	expect(support.plan.receipt.denied.map((x) => x.field)).toEqual(["phone", "card_number", "lifetime_value"]);

	const copilot = auths.filter((a: { agentId: string }) => a.agentId === "demo_agent_copilot");
	const rows = planGovernedQuery({ table: "customers", purpose: "sales analytics", fields: ["region"] }, { dictionary, authorizations: copilot });
	expect(rows.ok).toBe(false);
	const totals = planGovernedQuery({ table: "orders", purpose: "sales analytics", aggregate: { groupBy: ["region"], metrics: [{ fn: "sum", field: "amount" }] } }, { dictionary, authorizations: copilot });
	expect(totals.ok).toBe(true);
	const salaries = planGovernedQuery({ table: "employees", purpose: "workforce planning", aggregate: { groupBy: ["department"], metrics: [{ fn: "avg", field: "salary" }] } }, { dictionary, authorizations: copilot });
	expect(salaries.ok).toBe(true);
});

// SHIELD: data classification catalog.
it("gives the demo organization's sensitive classifications an owner, and clears them on reset", () => {
	const { buildRecords: build, DEMO_TABLES: tables } = require("../../../scripts/demo/lib/postgres");
	const { buildWorld } = require("../../../scripts/demo/lib/world");
	const { demoIds } = require("../../../scripts/demo/seed");
	const ids = demoIds({});
	const recs = build(buildWorld("northwind"), ids, Date.UTC(2026, 9, 11));
	const rows = recs.dataGateway.classifications;
	for (const key of ["customer", "pii", "financial", "secret", "email", "api_key", "payment_card"]) {
		expect(rows.find((r: { key: string; owner: string }) => r.key === key)?.owner).toBeTruthy();
	}
	expect(rows.every((r: { organisationId: string }) => r.organisationId === ids.organisationId)).toBe(true);
	const table = tables.find((t: { model: string }) => t.model === "dataClassification");
	expect(table.where(ids)).toEqual({ organisationId: ids.organisationId });
});
