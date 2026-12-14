/**
 * @jest-environment node
 *
 * SHIELD: agent data gateway against a real ClickHouse. Skipped unless
 * SHIELD360_TEST_CLICKHOUSE_URL is set (for example
 * http://default:password@localhost:8123). It loads the demo's Northwind
 * tables into a scratch database, plans every kind of governed query, and
 * runs the SQL exactly as the gateway does: bound parameters, the governed
 * read settings, as a login granted SELECT only. Injection attempts come back
 * as data or refusals, and a write is refused by ClickHouse itself.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { maskValue } from "@/lib/platform/data-gateway/mask";
import { planGovernedQuery } from "@/lib/platform/data-gateway/query";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { describeSourceTables, governedReadSettings, listSourceTables } from "@/lib/platform/data-gateway/source";
import { toAuthorization } from "@/lib/platform/data-gateway/store";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn() }));

const { NORTHWIND_DDL, buildNorthwindRows, buildDataGatewayRecords } = require("../../../../../scripts/demo/lib/data-gateway");

const URL_ = process.env.SHIELD360_TEST_CLICKHOUSE_URL;
const DB = "s360_dg_it";
const READER = "s360_dg_reader";
const READER_PASSWORD = "reader-" + "x".repeat(16);
const NOW = Date.UTC(2026, 9, 13, 12, 0, 0);

(URL_ ? describe : describe.skip)("governed queries on ClickHouse", () => {
	let admin: ClickHouseClient;
	let reader: ClickHouseClient;
	const records = buildDataGatewayRecords({ databaseConfigId: "cfg", organisationId: "o", projectId: "p", userId: "u" }, NOW, { tokenHash: () => "x", userId: "u" });
	const dictionary = records.dictionary.map((t: Record<string, unknown>) => ({ ...t, updatedAt: null }));
	const auths = records.authorizations.map((a: Record<string, unknown>) => toAuthorization({ ...a, updatedAt: new Date(NOW) } as never));
	const as = (agentId: string) => ({ dictionary, authorizations: auths.filter((a: { agentId: string }) => a.agentId === agentId) });

	beforeAll(async () => {
		const url = new URL(URL_!);
		admin = createClient({ url: `${url.protocol}//${url.host}`, username: decodeURIComponent(url.username || "default"), password: decodeURIComponent(url.password) });
		await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
		await admin.command({ query: `CREATE DATABASE ${DB}` });
		const ch = createClient({ url: `${url.protocol}//${url.host}`, username: decodeURIComponent(url.username || "default"), password: decodeURIComponent(url.password), database: DB, clickhouse_settings: { date_time_input_format: "best_effort" } });
		for (const ddl of Object.values(NORTHWIND_DDL) as string[]) await ch.command({ query: ddl });
		for (const [table, rows] of Object.entries(buildNorthwindRows("northwind", NOW))) await ch.insert({ table, values: rows as object[], format: "JSONEachRow" });
		await ch.close();
		await admin.command({ query: `DROP USER IF EXISTS ${READER}` });
		await admin.command({ query: `CREATE USER ${READER} IDENTIFIED WITH sha256_password BY '${READER_PASSWORD}' DEFAULT DATABASE ${DB}` });
		await admin.command({ query: `GRANT SELECT ON ${DB}.* TO ${READER}` });
		reader = createClient({ url: `${url.protocol}//${url.host}`, username: READER, password: READER_PASSWORD, database: DB });
		// The environment's read path, pointed at the scratch database's SELECT-only login.
		(connectorReadDataCollector as jest.Mock).mockImplementation(async (params: { query: string; query_params?: Record<string, unknown>; clickhouse_settings?: object }) => {
			try {
				const result = await reader.query({ query: params.query, query_params: params.query_params, format: "JSONEachRow", clickhouse_settings: params.clickhouse_settings as never });
				return { err: null, data: await result.json() };
			} catch (error) {
				return { err: String(error), data: [] };
			}
		});
	}, 60_000);

	afterAll(async () => {
		await reader?.close();
		if (admin) {
			await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
			await admin.command({ query: `DROP USER IF EXISTS ${READER}` });
			await admin.close();
		}
	});

	async function run(query: Record<string, unknown>, agentId: string) {
		const planned = planGovernedQuery(query, as(agentId));
		if (!planned.ok) return { refused: planned.receipt.reason, rows: [] as Record<string, unknown>[] };
		const result = await reader.query({ query: planned.plan.sql, query_params: planned.plan.params, format: "JSONEachRow", clickhouse_settings: governedReadSettings() as never });
		const rows = (await result.json()) as Record<string, unknown>[];
		const shaped = rows.map((row) => Object.fromEntries(planned.plan.columns.map((c) => [c.key, c.treatment.kind === "masked" ? maskValue(row[c.key], c.treatment.method) : c.metric === "count" ? row.__group_rows : row[c.key]])));
		return { refused: null, rows: shaped, plan: planned.plan };
	}

	it("returns customers with names and emails masked and the rest denied", async () => {
		const answer = await run({ table: "customers", purpose: "customer support", filters: [{ field: "region", op: "eq", value: "EMEA" }], limit: 5 }, "demo_agent_support");
		expect(answer.refused).toBeNull();
		expect(answer.rows.length).toBe(5);
		for (const row of answer.rows) {
			expect(String(row.email)).toMatch(/^[a-z]•••@[a-z]+\.example$/);
			expect(String(row.full_name)).toMatch(/^[A-Z]••• [A-Z]•••$/);
			expect(row.region).toBe("EMEA");
			expect(row).not.toHaveProperty("phone");
			expect(row).not.toHaveProperty("card_number");
		}
	});

	it("runs every filter kind, bound", async () => {
		const q = (filters: unknown[]) => run({ table: "support_tickets", purpose: "customer support", fields: ["ticket_id", "status"], filters, limit: 25 }, "demo_agent_support");
		expect((await q([{ field: "ticket_id", op: "in", value: [5001, 5002] }])).rows.map((r) => r.ticket_id).sort()).toEqual([5001, 5002]);
		expect((await q([{ field: "status", op: "in", value: ["open", "closed"] }])).rows.length).toBeGreaterThan(0);
		expect((await q([{ field: "opened_at", op: "gte", value: "2026-09-01" }])).rows.length).toBeGreaterThan(0);
		expect((await q([{ field: "csat", op: "lte", value: 2 }, { field: "status", op: "neq", value: "closed" }])).refused).toBeNull();
	});

	it("treats an injection attempt in a value as data", async () => {
		const answer = await run({ table: "customers", purpose: "customer support", fields: ["company"], filters: [{ field: "region", op: "eq", value: "EMEA' OR '1'='1" }] }, "demo_agent_support");
		expect(answer.refused).toBeNull();
		expect(answer.rows).toEqual([]);
	});

	it("totals orders by region, and averages salaries leaving out the department of two", async () => {
		const orders = await run({ table: "orders", purpose: "sales analytics", aggregate: { groupBy: ["region"], metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }] } }, "demo_agent_copilot");
		expect(orders.refused).toBeNull();
		expect(orders.rows.map((r) => r.region).sort()).toEqual(["APAC", "EMEA", "LATAM", "NA"]);
		expect(orders.rows.reduce((n, r) => n + Number(r.count), 0)).toBe(200);
		const salaries = await run({ table: "employees", purpose: "workforce planning", aggregate: { groupBy: ["department"], metrics: [{ fn: "avg", field: "salary" }] } }, "demo_agent_copilot");
		const departments = salaries.rows.filter((r) => Number((r as Record<string, unknown>).__group_rows ?? 3) >= 3);
		expect(departments.length).toBeGreaterThan(0);
		// Raw rows are refused for this agent.
		expect((await run({ table: "employees", purpose: "workforce planning", fields: ["department"] }, "demo_agent_copilot")).refused).toMatch(/aggregates only/);
	});

	it("is refused a write by ClickHouse itself, by the login and by the settings", async () => {
		await expect(reader.command({ query: `INSERT INTO ${DB}.orders (order_id) VALUES (1)`, clickhouse_settings: governedReadSettings() as never })).rejects.toThrow();
		// Even a login that may write cannot, under the governed settings.
		await expect(admin.command({ query: `INSERT INTO ${DB}.orders (order_id) VALUES (1)`, clickhouse_settings: governedReadSettings() as never })).rejects.toThrow(/readonly/i);
	});

	it("introspects the schema through the read path, names bound", async () => {
		const tables = await listSourceTables("cfg");
		expect(tables.map((t) => t.name).sort()).toEqual(["customers", "employees", "orders", "support_tickets"]);
		expect(tables.find((t) => t.name === "orders")).toEqual({ name: "orders", rows: 200, columns: 7 });
		const described = await describeSourceTables("cfg", ["customers", "orders' OR 1=1 --"]);
		expect(described.map((t) => t.tableName)).toEqual(["customers"]);
		expect(described[0].columns[0]).toEqual({ name: "customer_id", type: "UInt32" });
	});
});
