/**
 * SHIELD: agent data gateway — the data.query contract, version 1.
 *
 * These tests pin what agents depend on: the request keys, the receipt and
 * answer fields, the reason codes, the field-denial codes and the data
 * classes. If one fails, the change is either additive (add the new entry
 * here and in docs/latest/shield360/data-gateway.mdx) or breaking (it belongs
 * in a new contract version, with v1 kept). Do not just update the list.
 *
 * They also cover version handling: no version means 1, version 1 is
 * accepted, anything else is refused with `unsupported_version` before the
 * rest of the request is read, and a version never widens what the
 * authorizations allow.
 */
jest.mock("@/lib/platform/data-gateway/store", () => ({
	listDictionary: jest.fn(),
	authorizationsFor: jest.fn(),
	recordAccess: jest.fn(async () => "rec_1"),
}));
jest.mock("@/lib/platform/data-gateway/source", () => ({ runPlannedQuery: jest.fn() }));
const consume = jest.fn(async () => ({ allowed: true, resetMs: 0 }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeDataRead: jest.fn(),
}));

import { readFileSync } from "fs";
import { join } from "path";
import { authorizeDataRead } from "@/lib/platform/agent-authorization/enforce";
import {
	DATA_QUERY_CONTRACT_VERSION,
	DATA_QUERY_V1_AGGREGATE_FNS,
	DATA_QUERY_V1_DATA_CLASSES,
	DATA_QUERY_V1_FIELD_DENIAL_CODES,
	DATA_QUERY_V1_FILTER_OPS,
	DATA_QUERY_V1_MASK_METHODS,
	DATA_QUERY_V1_OUTCOMES,
	DATA_QUERY_V1_REASON_CODES,
	DATA_QUERY_V1_RECEIPT_FIELDS,
	DATA_QUERY_V1_RECEIPT_SCHEMA,
	DATA_QUERY_V1_REQUEST_KEYS,
	DATA_QUERY_V1_REQUEST_SCHEMA,
	DATA_QUERY_V1_REQUIRED_KEYS,
	DATA_QUERY_V1_RESULT_KEYS,
	DATA_QUERY_V1_RESULT_SCHEMA,
	SUPPORTED_CONTRACT_VERSIONS,
	dataQueryContract,
	type DataQueryReasonCode,
} from "@/lib/platform/data-gateway/contract";
import { DATA_TOOLS } from "@/lib/platform/data-gateway/mcp";
import { runGovernedQuery } from "@/lib/platform/data-gateway/run";
import { runPlannedQuery } from "@/lib/platform/data-gateway/source";
import { authorizationsFor, listDictionary, recordAccess } from "@/lib/platform/data-gateway/store";
import type { Authorization, QueryAnswer, Receipt } from "@/lib/platform/data-gateway/types";
import { COPILOT, DICTIONARY, SUPPORT } from "../../../../../test-support/data-gateway";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const caller = { tenantId: "cfg_a", agentId: "agent_support", agentName: "support-assistant", channel: "mcp" as const };
const allow = { outcome: "allow", reason: "data_authorized", dimension: "data", message: "", policyVersion: "test", decisionId: null };

let auths: Authorization[] = [SUPPORT];

beforeEach(() => {
	jest.clearAllMocks();
	auths = [SUPPORT];
	consume.mockResolvedValue({ allowed: true, resetMs: 0 });
	mocked(listDictionary).mockResolvedValue(DICTIONARY);
	mocked(authorizationsFor).mockImplementation(async () => auths);
	mocked(authorizeDataRead).mockResolvedValue(allow);
	mocked(runPlannedQuery).mockResolvedValue([{ company: "Acme", region: "EMEA", count: 5, __group_rows: 5 }]);
});

const support = (query: Record<string, unknown> = {}) => runGovernedQuery(caller, { table: "customers", purpose: "customer support", ...query });

/** Every v1 receipt, allowed or refused, has exactly the v1 fields and only v1 values. */
function expectV1Answer(answer: QueryAnswer) {
	expect(Object.keys(answer).sort()).toEqual([...DATA_QUERY_V1_RESULT_KEYS].sort());
	expect(answer.contractVersion).toBe(1);
	const r = answer.receipt;
	expect(Object.keys(r).sort()).toEqual([...DATA_QUERY_V1_RECEIPT_FIELDS].sort());
	expect(r.contractVersion).toBe(1);
	expect(DATA_QUERY_V1_OUTCOMES).toContain(r.outcome);
	if (r.outcome === "ok") {
		expect(r.reasonCode).toBeNull();
		expect(r.reason).toBe("");
	} else {
		expect(DATA_QUERY_V1_REASON_CODES).toContain(r.reasonCode);
		expect(r.reason).not.toBe("");
	}
	for (const d of r.denied) {
		expect(Object.keys(d).sort()).toEqual(["code", "field", "reason"]);
		expect(DATA_QUERY_V1_FIELD_DENIAL_CODES).toContain(d.code);
	}
	for (const x of r.masked) {
		expect(DATA_QUERY_V1_DATA_CLASSES).toContain(x.dataClass);
		expect(DATA_QUERY_V1_MASK_METHODS).toContain(x.method);
	}
}

describe("the v1 shapes are pinned", () => {
	it("speaks version 1 only", () => {
		expect(DATA_QUERY_CONTRACT_VERSION).toBe(1);
		expect(SUPPORTED_CONTRACT_VERSIONS).toEqual([1]);
	});

	it("pins the request keys", () => {
		expect(DATA_QUERY_V1_REQUEST_KEYS).toEqual(["version", "table", "purpose", "fields", "filters", "limit", "aggregate"]);
		expect(DATA_QUERY_V1_REQUIRED_KEYS).toEqual(["table", "purpose"]);
		expect(Object.keys(DATA_QUERY_V1_REQUEST_SCHEMA.properties)).toEqual([...DATA_QUERY_V1_REQUEST_KEYS]);
		expect(DATA_QUERY_V1_REQUEST_SCHEMA.required).toEqual(["table", "purpose"]);
		expect(DATA_QUERY_V1_REQUEST_SCHEMA.additionalProperties).toBe(false);
		expect(DATA_QUERY_V1_REQUEST_SCHEMA.properties.version).toEqual(expect.objectContaining({ type: "integer", enum: [1] }));
	});

	it("serves the same request schema as the data.query tool's inputSchema", () => {
		const tool = DATA_TOOLS.find((t) => t.name === "data.query")!;
		expect(tool.inputSchema).toEqual({ type: "object", properties: DATA_QUERY_V1_REQUEST_SCHEMA.properties, required: ["table", "purpose"] });
		expect(tool.description).not.toMatch(/preview/i);
	});

	it("pins the answer and receipt fields", () => {
		expect(DATA_QUERY_V1_RESULT_KEYS).toEqual(["contractVersion", "rows", "receipt"]);
		expect(DATA_QUERY_V1_RECEIPT_FIELDS).toEqual([
			"contractVersion",
			"authorization",
			"purpose",
			"table",
			"clear",
			"masked",
			"denied",
			"rowFilter",
			"limit",
			"aggregate",
			"rowCount",
			"outcome",
			"reason",
			"reasonCode",
			"recordId",
		]);
		expect(Object.keys(DATA_QUERY_V1_RECEIPT_SCHEMA.properties)).toEqual([...DATA_QUERY_V1_RECEIPT_FIELDS]);
		expect(DATA_QUERY_V1_RECEIPT_SCHEMA.required).toEqual([...DATA_QUERY_V1_RECEIPT_FIELDS]);
		expect(DATA_QUERY_V1_RESULT_SCHEMA.required).toEqual([...DATA_QUERY_V1_RESULT_KEYS]);
		// The Receipt type and the list agree: a key added to one but not the other fails to compile here.
		const typed: Record<keyof Receipt, true> = {
			contractVersion: true,
			authorization: true,
			purpose: true,
			table: true,
			clear: true,
			masked: true,
			denied: true,
			rowFilter: true,
			limit: true,
			aggregate: true,
			rowCount: true,
			outcome: true,
			reason: true,
			reasonCode: true,
			recordId: true,
		};
		expect(Object.keys(typed)).toEqual([...DATA_QUERY_V1_RECEIPT_FIELDS]);
		const answer: Record<keyof QueryAnswer, true> = { contractVersion: true, rows: true, receipt: true };
		expect(Object.keys(answer)).toEqual([...DATA_QUERY_V1_RESULT_KEYS]);
	});

	it("pins the reason codes", () => {
		expect(DATA_QUERY_V1_REASON_CODES).toEqual([
			"not_object",
			"unsupported_version",
			"unknown_keys",
			"table_required",
			"purpose_required",
			"invalid_fields",
			"invalid_filter",
			"invalid_limit",
			"invalid_aggregate",
			"no_authorization",
			"purpose_not_authorized",
			"table_not_authorized",
			"table_not_in_dictionary",
			"filter_not_clear",
			"invalid_filter_value",
			"row_filter_misconfigured",
			"group_not_clear",
			"aggregate_field_denied",
			"aggregate_field_not_numeric",
			"masked_min_max",
			"aggregates_only",
			"no_fields_allowed",
			"agent_authorization_denied",
			"rate_limited",
			"source_error",
		]);
		expect(DATA_QUERY_V1_FIELD_DENIAL_CODES).toEqual(["not_in_dictionary", "type_not_offered", "denied_field", "never_released", "class_not_allowed"]);
	});

	it("pins the data classes, operators, functions, mask methods and outcomes", () => {
		expect(DATA_QUERY_V1_DATA_CLASSES).toEqual(["public", "internal", "customer", "pii", "financial", "secret"]);
		expect(DATA_QUERY_V1_FILTER_OPS).toEqual(["eq", "neq", "gt", "gte", "lt", "lte", "in"]);
		expect(DATA_QUERY_V1_AGGREGATE_FNS).toEqual(["count", "sum", "avg", "min", "max"]);
		expect(DATA_QUERY_V1_MASK_METHODS).toEqual(["email", "phone", "card", "national_id", "name", "bucket", "partial", "aggregated"]);
		expect(DATA_QUERY_V1_OUTCOMES).toEqual(["ok", "denied", "error"]);
	});

	it("serves the whole contract in one document, naming no tenant data", () => {
		const contract = dataQueryContract();
		expect(contract).toEqual(
			expect.objectContaining({
				tool: "data.query",
				contractVersion: 1,
				supportedVersions: [1],
				dataClasses: [...DATA_QUERY_V1_DATA_CLASSES],
				reasonCodes: [...DATA_QUERY_V1_REASON_CODES],
				fieldDenialCodes: [...DATA_QUERY_V1_FIELD_DENIAL_CODES],
			})
		);
		expect(contract.schemas.request.$id).toBe("urn:shield360:data-query:v1:request");
		expect(contract.schemas.receipt.$id).toBe("urn:shield360:data-query:v1:receipt");
		expect(contract.schemas.result.$id).toBe("urn:shield360:data-query:v1:result");
		expect(JSON.parse(JSON.stringify(contract))).toEqual(contract);
	});

	it("documents every request key, receipt field and code", () => {
		const docs = readFileSync(join(__dirname, "../../../../../../../docs/latest/shield360/data-gateway.mdx"), "utf8");
		const contract = docs.slice(docs.indexOf("## Contract v1"), docs.indexOf("## Try it"));
		expect(contract.length).toBeGreaterThan(100);
		for (const name of [...DATA_QUERY_V1_REQUEST_KEYS, ...DATA_QUERY_V1_RECEIPT_FIELDS, ...DATA_QUERY_V1_REASON_CODES, ...DATA_QUERY_V1_FIELD_DENIAL_CODES]) {
			expect(contract).toContain(`\`${name}\``);
		}
		expect(contract).toMatch(/at least 12 months after version 2 ships/);
		expect(docs).not.toMatch(/preview/i);
	});
});

describe("version handling", () => {
	it("reads a request without a version as version 1, as agents send today", async () => {
		const answer = await support({ fields: ["company", "region"] });
		expectV1Answer(answer);
		expect(answer.receipt.outcome).toBe("ok");
	});

	it("accepts version 1", async () => {
		const answer = await support({ version: 1, fields: ["company", "region"] });
		expectV1Answer(answer);
		expect(answer.receipt.outcome).toBe("ok");
		expect(mocked(runPlannedQuery)).toHaveBeenCalledTimes(1);
	});

	it.each([[2], [0], ["1"], ["v1"], [1.5], [null], [{ major: 1 }], [[1]]])("refuses version %p before reading the source, and records the refusal", async (version) => {
		const answer = await support({ version, fields: ["company"] });
		expectV1Answer(answer);
		expect(answer.receipt).toEqual(expect.objectContaining({ outcome: "denied", reasonCode: "unsupported_version", rowCount: 0, recordId: "rec_1" }));
		expect(answer.receipt.reason).toMatch(/version/);
		expect(answer.rows).toEqual([]);
		expect(mocked(runPlannedQuery)).not.toHaveBeenCalled();
		expect(mocked(recordAccess)).toHaveBeenCalledTimes(1);
		expect(mocked(recordAccess).mock.calls[0][1]).toEqual(expect.objectContaining({ outcome: "denied" }));
	});

	it("checks the version before the keys, so a later version's keys are not reported as unknown", async () => {
		const answer = await support({ version: 2, cursor: "abc" });
		expect(answer.receipt.reasonCode).toBe("unsupported_version");
	});

	it("does not let a version widen what the authorizations allow", async () => {
		const purpose = await runGovernedQuery(caller, { version: 1, table: "customers", purpose: "marketing" });
		expect(purpose.receipt.reasonCode).toBe("purpose_not_authorized");
		const denied = await support({ version: 1, fields: ["phone", "api_token", "company"] });
		expect(denied.receipt.denied.map((d) => [d.field, d.code])).toEqual([
			["phone", "denied_field"],
			["api_token", "never_released"],
		]);
		mocked(authorizeDataRead).mockResolvedValueOnce({ ...allow, outcome: "deny", reason: "kill_switch", message: "This agent is stopped." });
		const stopped = await support({ version: 1, fields: ["company"] });
		expect(stopped.receipt).toEqual(expect.objectContaining({ outcome: "denied", reasonCode: "agent_authorization_denied", reason: "This agent is stopped." }));
		// Only the allowed read above reached the source; the stopped agent did not.
		expect(mocked(runPlannedQuery)).toHaveBeenCalledTimes(1);
	});
});

describe("every reason code is reachable and answers in the v1 shape", () => {
	const customers = (query: Record<string, unknown>) => ({ table: "customers", purpose: "customer support", ...query });
	const orders = (query: Record<string, unknown>) => ({ table: "orders", purpose: "sales analytics", ...query });

	const cases: [DataQueryReasonCode, unknown, (() => void)?][] = [
		["not_object", "SELECT * FROM customers"],
		["unsupported_version", customers({ version: 2 })],
		["unknown_keys", customers({ sql: "SELECT 1" })],
		["table_required", { purpose: "customer support" }],
		["purpose_required", { table: "customers" }],
		["invalid_fields", customers({ fields: ["a b"] })],
		["invalid_filter", customers({ filters: [{ field: "region", op: "like", value: "x" }] })],
		["invalid_limit", customers({ limit: 0 })],
		["invalid_aggregate", customers({ aggregate: { metrics: [{ fn: "median", field: "x" }] } })],
		["no_authorization", customers({}), () => (auths = [])],
		["purpose_not_authorized", { table: "customers", purpose: "marketing" }],
		["table_not_authorized", { table: "orders", purpose: "customer support" }],
		["table_not_in_dictionary", customers({ table: "ghosts" }), () => (auths = [{ ...SUPPORT, tables: ["customers", "ghosts"] }])],
		["filter_not_clear", customers({ filters: [{ field: "email", op: "eq", value: "a@b.c" }] })],
		["invalid_filter_value", customers({ filters: [{ field: "customer_id", op: "eq", value: "abc" }] })],
		["row_filter_misconfigured", customers({}), () => (auths = [{ ...SUPPORT, rowFilter: { table: "customers", column: "tenant", value: "x" } }])],
		["group_not_clear", customers({ aggregate: { groupBy: ["email"], metrics: [{ fn: "count" }] } })],
		["aggregate_field_denied", customers({ aggregate: { metrics: [{ fn: "sum", field: "lifetime_value" }] } })],
		["aggregate_field_not_numeric", customers({ aggregate: { metrics: [{ fn: "sum", field: "company" }] } })],
		["masked_min_max", orders({ aggregate: { metrics: [{ fn: "max", field: "amount" }] } }), () => (auths = [COPILOT])],
		["aggregates_only", orders({ fields: ["region"] }), () => (auths = [COPILOT])],
		["no_fields_allowed", customers({ fields: ["phone", "api_token"] })],
		["agent_authorization_denied", customers({ fields: ["company"] }), () => mocked(authorizeDataRead).mockResolvedValueOnce({ ...allow, outcome: "deny", message: "Stopped." })],
		["rate_limited", customers({}), () => consume.mockResolvedValueOnce({ allowed: false, resetMs: 30_000 })],
		["source_error", customers({ fields: ["company"] }), () => mocked(runPlannedQuery).mockRejectedValueOnce(new Error("Code: 60. DB::Exception"))],
	];

	it("covers every code", () => {
		expect(cases.map(([code]) => code).sort()).toEqual([...DATA_QUERY_V1_REASON_CODES].sort());
	});

	// Always three entries: with two, jest would hand the test a done callback.
	it.each(cases.map(([code, query, arrange]) => [code, query, arrange ?? null] as const))("%s", async (code, query, arrange) => {
		arrange?.();
		const answer = await runGovernedQuery(caller, query);
		expectV1Answer(answer);
		expect(answer.receipt.reasonCode).toBe(code);
		expect(answer.receipt.outcome).toBe(code === "source_error" ? "error" : "denied");
		expect(answer.rows).toEqual([]);
	});
});
