/**
 * SHIELD: agent data gateway — the planner is the security boundary: only
 * dictionary identifiers reach SQL, every value is a bound parameter, fields
 * come back clear, masked or denied by class, filters cannot probe masked or
 * denied data, and the authorization's purpose, tables, row filter and row
 * cap always hold.
 */
import getMessage from "@/constants/messages";
import { formatCell, fractionalColumns } from "@/lib/platform/data-gateway/display";
import { parseGovernedQuery, planGovernedQuery } from "@/lib/platform/data-gateway/query";
import { COPILOT, DICTIONARY, SUPPORT } from "../../../../../test-support/data-gateway";

const ctx = (auths = [SUPPORT, COPILOT]) => ({ dictionary: DICTIONARY, authorizations: auths });
const support = (query: Record<string, unknown>, extra: Partial<ReturnType<typeof ctx>> & { rowCap?: number } = {}) =>
	planGovernedQuery({ purpose: "customer support", table: "customers", ...query }, { ...ctx([SUPPORT]), ...extra });

describe("the query shape", () => {
	it("refuses SQL and unknown keys", () => {
		expect(parseGovernedQuery({ sql: "SELECT 1", table: "customers", purpose: "x" })).toEqual({ ok: false, code: "unknown_keys", reason: expect.stringContaining("Free-form SQL") });
		expect(parseGovernedQuery("SELECT * FROM customers")).toEqual({ ok: false, code: "not_object", reason: expect.any(String) });
		expect(parseGovernedQuery(null).ok).toBe(false);
	});

	it.each([
		["customers; DROP TABLE customers"],
		["customers`"],
		["system.tables"],
		["../etc"],
		[""],
	])("refuses the table name %p", (table) => {
		const planned = support({ table });
		expect(planned.ok).toBe(false);
	});

	it("refuses field and filter names that are not plain identifiers", () => {
		expect(support({ fields: ["email`, (SELECT 1) AS `x"] }).ok).toBe(false);
		expect(support({ filters: [{ field: "region) OR (1=1", op: "eq", value: "x" }] }).ok).toBe(false);
		expect(support({ filters: [{ field: "region", op: "LIKE", value: "x" }] }).ok).toBe(false);
	});

	it("needs a purpose", () => {
		const planned = planGovernedQuery({ table: "customers" }, ctx());
		expect(planned.ok).toBe(false);
		if (!planned.ok) expect(planned.receipt.reason).toMatch(/purpose/);
	});
});

describe("values are bound, never spliced", () => {
	it("binds every filter value as a typed parameter", () => {
		const evil = "x' OR '1'='1";
		const planned = support({ fields: ["company"], filters: [{ field: "region", op: "eq", value: evil }, { field: "customer_id", op: "in", value: [1, 2] }] });
		expect(planned.ok).toBe(true);
		if (!planned.ok) return;
		expect(planned.plan.sql).not.toContain(evil);
		expect(planned.plan.sql).toContain("toString(`region`) = {p0:String}");
		expect(planned.plan.sql).toContain("has({p1:Array(Float64)}, toFloat64(`customer_id`))");
		expect(planned.plan.params).toEqual({ p0: evil, p1: [1, 2] });
	});

	it("quotes dictionary identifiers and puts only a computed limit in the text", () => {
		const planned = support({ fields: ["company", "region"], limit: 5 });
		if (!planned.ok) throw new Error(planned.receipt.reason);
		expect(planned.plan.sql).toBe("SELECT `company`, `region` FROM `customers` LIMIT 5");
	});

	it("checks a value against the column's kind", () => {
		expect(support({ filters: [{ field: "customer_id", op: "eq", value: "abc" }] }).ok).toBe(false);
		expect(support({ filters: [{ field: "created_at", op: "gte", value: "not a date" }] }).ok).toBe(false);
		expect(support({ filters: [{ field: "created_at", op: "gte", value: "2026-01-01" }] }).ok).toBe(true);
	});
});

describe("fields by data class", () => {
	it("returns clear, masks PII and denies the rest with reasons", () => {
		const planned = support({});
		if (!planned.ok) throw new Error(planned.receipt.reason);
		const r = planned.plan.receipt;
		expect(r.clear).toEqual(["customer_id", "company", "region", "created_at"]);
		expect(r.masked).toEqual([
			{ field: "full_name", dataClass: "pii", method: "name" },
			{ field: "email", dataClass: "pii", method: "email" },
		]);
		const denied = Object.fromEntries(r.denied.map((d) => [d.field, d.reason]));
		expect(denied.phone).toBe("denied by the authorization");
		expect(denied.card_number).toMatch(/financial data is not allowed/);
		expect(denied.lifetime_value).toMatch(/financial/);
		expect(denied.api_token).toMatch(/never released/);
		expect(denied.tags).toMatch(/not offered/);
		expect(denied.nope).toBeUndefined();
		// Denied fields never reach the SQL.
		for (const field of ["phone", "card_number", "lifetime_value", "api_token", "tags"]) expect(planned.plan.sql).not.toContain(`\`${field}\``);
	});

	it("never releases secret data even when an authorization lists it", () => {
		const planned = support({ fields: ["api_token"] }, { authorizations: [{ ...SUPPORT, clearClasses: ["secret" as never] }] });
		expect(planned.ok).toBe(false);
	});

	it("denies unknown fields in the receipt and refuses when nothing is left", () => {
		const planned = support({ fields: ["nope", "phone"] });
		expect(planned.ok).toBe(false);
		if (!planned.ok) {
			expect(planned.receipt.denied.map((d) => d.field)).toEqual(["nope", "phone"]);
			expect(planned.receipt.reason).toMatch(/None of the requested fields/);
		}
	});

	it("refuses filtering on a masked or denied field, so a filter cannot guess its value", () => {
		const masked = support({ fields: ["company"], filters: [{ field: "email", op: "eq", value: "ana@acme.example" }] });
		expect(masked.ok).toBe(false);
		if (!masked.ok) expect(masked.receipt.reason).toMatch(/Filtering on "email" is not allowed/);
		expect(support({ fields: ["company"], filters: [{ field: "phone", op: "eq", value: "1" }] }).ok).toBe(false);
	});
});

describe("the authorization", () => {
	it("refuses an unauthorized purpose and lists the authorized ones", () => {
		const planned = planGovernedQuery({ table: "customers", purpose: "marketing" }, ctx([SUPPORT]));
		expect(planned.ok).toBe(false);
		if (!planned.ok) expect(planned.receipt.reason).toMatch(/"marketing" is not authorized.*customer support/);
	});

	it("refuses a table the purpose does not cover", () => {
		const planned = planGovernedQuery({ table: "employees", purpose: "customer support" }, ctx([SUPPORT]));
		expect(planned.ok).toBe(false);
		if (!planned.ok) expect(planned.receipt.reason).toMatch(/not authorized/);
	});

	it("refuses everything without an enabled authorization", () => {
		expect(support({}, { authorizations: [] }).ok).toBe(false);
		expect(support({}, { authorizations: [{ ...SUPPORT, enabled: false }] }).ok).toBe(false);
	});

	it("refuses a table that is authorized but not in the dictionary", () => {
		const planned = planGovernedQuery({ table: "invoices", purpose: "customer support" }, ctx([{ ...SUPPORT, tables: ["invoices"] }]));
		expect(planned.ok).toBe(false);
	});

	it("caps rows by the authorization, the gateway and the try-it panel", () => {
		const big = support({ fields: ["company"], limit: 10_000 });
		if (!big.ok) throw new Error();
		expect(big.plan.limit).toBe(25);
		const tryIt = support({ fields: ["company"], limit: 100 }, { rowCap: 5 });
		if (!tryIt.ok) throw new Error();
		expect(tryIt.plan.limit).toBe(5);
		// The receipt keeps the authorization's own maximum beside the cap applied, so Try it can say why they differ.
		expect(tryIt.plan.receipt.limit).toEqual({ requested: 100, applied: 5, max: 5, authorized: 25 });
	});

	it("words the receipt's limit by which cap applied", () => {
		const m = getMessage();
		expect(m.DATA_GATEWAY_RECEIPT_LIMIT(10, 25, 25)).toBe("10 (authorization allows 25)");
		expect(m.DATA_GATEWAY_RECEIPT_LIMIT(10, 25)).toBe("10 (authorization allows 25)");
		expect(m.DATA_GATEWAY_RECEIPT_LIMIT(10, 25, 50)).toBe("10 (at most 25 in Try it; the authorization allows 50 through the MCP gateway)");
	});

	it("shows fractional result columns with two decimals, whole numbers and text as they are", () => {
		const rows = [
			{ region: "LATAM", count: 59, sum_amount: 119644.80999999998 },
			{ region: "NA", count: 45, sum_amount: 83560 },
		];
		const fractional = fractionalColumns(rows);
		expect(Array.from(fractional)).toEqual(["sum_amount"]);
		expect(rows.map((r) => Object.entries(r).map(([k, v]) => formatCell(v, fractional.has(k))))).toEqual([
			["LATAM", "59", "119644.81"],
			["NA", "45", "83560.00"],
		]);
		expect(formatCell(null, true)).toBe("");
	});

	it("always applies the row filter, bound", () => {
		const planned = support({ fields: ["company"] }, { authorizations: [{ ...SUPPORT, rowFilter: { table: "customers", column: "region", value: "EMEA' OR 1=1" } }] });
		if (!planned.ok) throw new Error();
		expect(planned.plan.sql).toContain("toString(`region`) = {rf:String}");
		expect(planned.plan.params.rf).toBe("EMEA' OR 1=1");
		expect(planned.plan.receipt.rowFilter).toBe("region = EMEA' OR 1=1");
	});
});

describe("aggregates", () => {
	const copilot = (query: Record<string, unknown>) => planGovernedQuery({ purpose: "sales analytics", table: "orders", ...query }, ctx([COPILOT]));

	it("refuses rows when the authorization allows aggregates only", () => {
		const planned = copilot({ fields: ["region"] });
		expect(planned.ok).toBe(false);
		if (!planned.ok) expect(planned.receipt.reason).toMatch(/aggregates only/);
	});

	it("totals a masked financial field by a clear field", () => {
		const planned = copilot({ aggregate: { groupBy: ["region"], metrics: [{ fn: "count" }, { fn: "sum", field: "amount" }] } });
		if (!planned.ok) throw new Error(planned.receipt.reason);
		expect(planned.plan.sql).toContain("sum(toFloat64(`amount`)) AS `sum_amount`");
		expect(planned.plan.sql).toContain("GROUP BY `region`");
		expect(planned.plan.receipt.masked).toEqual([{ field: "amount", dataClass: "financial", method: "aggregated" }]);
		expect(planned.plan.receipt.aggregate).toEqual({ suppressedGroups: 0, minGroupSize: 3 });
	});

	it("refuses min or max of a masked field (one record's value)", () => {
		const planned = planGovernedQuery({ purpose: "sales analytics", table: "employees", aggregate: { groupBy: ["department"], metrics: [{ fn: "max", field: "salary" }] } }, ctx([COPILOT]));
		expect(planned.ok).toBe(false);
		if (!planned.ok) expect(planned.receipt.reason).toMatch(/max of "salary" is not allowed/);
	});

	it("refuses grouping by a field that is not clear", () => {
		const planned = planGovernedQuery({ purpose: "sales analytics", table: "employees", aggregate: { groupBy: ["full_name"], metrics: [{ fn: "count" }] } }, ctx([COPILOT]));
		expect(planned.ok).toBe(false);
	});
});
