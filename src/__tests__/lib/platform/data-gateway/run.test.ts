/**
 * SHIELD: agent data gateway — one governed query end to end: masked before
 * it leaves, small aggregate groups dropped, rate limited, and every call
 * (refused ones too) leaves exactly one access record that holds field names
 * and counts but no row or filter value.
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

// SHIELD: agent authorization — decided and tested in agent-authorization/*; allowed here so these tests keep to the gateway.
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/enforce"),
	authorizeGatewayCall: jest.fn().mockResolvedValue({ outcome: "allow", reason: "granted", dimension: "tool", message: "", policyVersion: "test", decisionId: null }),
	authorizeDataRead: jest.fn().mockResolvedValue({ outcome: "allow", reason: "data_authorized", dimension: "data", message: "", policyVersion: "test", decisionId: null }),
}));
jest.mock("@/lib/platform/agent-authorization/gateway", () => ({
	...jest.requireActual("@/lib/platform/agent-authorization/gateway"),
	elevatedTools: jest.fn().mockResolvedValue(new Map()),
}));
import { runGovernedQuery } from "@/lib/platform/data-gateway/run";
import { authorizationsFor, listDictionary, recordAccess } from "@/lib/platform/data-gateway/store";
import { runPlannedQuery } from "@/lib/platform/data-gateway/source";
import { consoleLog } from "@/utils/log";
import { COPILOT, DICTIONARY, SUPPORT } from "../../../../../test-support/data-gateway";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const caller = { tenantId: "cfg_a", agentId: "agent_support", agentName: "support-assistant", channel: "mcp" as const };
const EMAIL = "jane.doe@acme.example";

beforeEach(() => {
	jest.clearAllMocks();
	consume.mockResolvedValue({ allowed: true, resetMs: 0 });
	mocked(listDictionary).mockResolvedValue(DICTIONARY);
	mocked(authorizationsFor).mockImplementation(async (_tenant: string, agentId: string) => [SUPPORT, COPILOT].filter((a) => a.agentId === agentId));
});

const recorded = () => mocked(recordAccess).mock.calls.map(([tenant, input]) => ({ tenant, ...input }));

it("masks before answering, and records names and counts only", async () => {
	mocked(runPlannedQuery).mockResolvedValue([{ full_name: "Jane Doe", email: EMAIL, company: "Acme", region: "EMEA" }]);
	const answer = await runGovernedQuery(caller, {
		table: "customers",
		purpose: "customer support",
		fields: ["full_name", "email", "company", "region", "phone"],
		filters: [{ field: "region", op: "eq", value: "EMEA-secret-filter" }],
	});
	expect(answer.rows).toEqual([{ full_name: "J••• D•••", email: "j•••@acme.example", company: "Acme", region: "EMEA" }]);
	expect(answer.receipt).toEqual(expect.objectContaining({ outcome: "ok", rowCount: 1, recordId: "rec_1", authorization: "Support" }));
	expect(answer.receipt.denied).toEqual([{ field: "phone", reason: "denied by the authorization", code: "denied_field" }]);
	// The tenant comes from the caller and reaches the read.
	expect(mocked(runPlannedQuery).mock.calls[0][0]).toBe("cfg_a");
	expect(mocked(authorizationsFor)).toHaveBeenCalledWith("cfg_a", "agent_support");

	const [record] = recorded();
	expect(record).toEqual(
		expect.objectContaining({
			tenant: "cfg_a",
			principalId: "agent_support",
			channel: "mcp",
			tableName: "customers",
			fieldsClear: ["company", "region"],
			fieldsMasked: ["full_name", "email"],
			fieldsDenied: ["phone"],
			filterFields: ["region:eq"],
			rowCount: 1,
			outcome: "ok",
		})
	);
	const text = JSON.stringify(record);
	expect(text).not.toContain(EMAIL);
	expect(text).not.toContain("Jane");
	expect(text).not.toContain("EMEA-secret-filter");
});

it("records a refused query and never reads the source", async () => {
	const answer = await runGovernedQuery(caller, { table: "employees", purpose: "customer support" });
	expect(answer.rows).toEqual([]);
	expect(answer.receipt.outcome).toBe("denied");
	expect(runPlannedQuery).not.toHaveBeenCalled();
	expect(recorded()).toEqual([expect.objectContaining({ outcome: "denied", tableName: "employees", rowCount: 0 })]);
});

it("drops aggregate groups smaller than three and says how many", async () => {
	mocked(runPlannedQuery).mockResolvedValue([
		{ department: "Sales", avg_salary: 90_000, __group_rows: 7 },
		{ department: "Finance", avg_salary: 120_000, __group_rows: 3 },
		{ department: "Legal", avg_salary: 150_000, __group_rows: 2 },
	]);
	const answer = await runGovernedQuery(
		{ ...caller, agentId: "agent_copilot", agentName: "analytics-copilot" },
		{ table: "employees", purpose: "sales analytics", aggregate: { groupBy: ["department"], metrics: [{ fn: "count" }, { fn: "avg", field: "salary" }] } }
	);
	expect(answer.rows).toEqual([
		{ department: "Sales", count: 7, avg_salary: 90_000 },
		{ department: "Finance", count: 3, avg_salary: 120_000 },
	]);
	expect(answer.receipt.aggregate).toEqual({ suppressedGroups: 1, minGroupSize: 3 });
	expect(JSON.stringify(answer.rows)).not.toContain("Legal");
});

it("refuses over the rate limit and still records the attempt", async () => {
	consume.mockResolvedValue({ allowed: false, resetMs: 12_000 });
	const answer = await runGovernedQuery(caller, { table: "customers", purpose: "customer support" });
	expect(answer.receipt).toEqual(expect.objectContaining({ outcome: "denied", reason: expect.stringContaining("Too many") }));
	expect(runPlannedQuery).not.toHaveBeenCalled();
	expect(recorded()).toHaveLength(1);
	expect(consume).toHaveBeenCalledWith("data-gateway:agent:agent_support", 30, 60_000);
});

it("limits try-it runs per person and caps them at 25 rows", async () => {
	mocked(runPlannedQuery).mockResolvedValue([]);
	const answer = await runGovernedQuery({ ...caller, channel: "try_it", userId: "user_a" }, { table: "customers", purpose: "customer support", fields: ["company"], limit: 200 });
	expect(consume).toHaveBeenCalledWith("data-gateway:user:user_a", 30, 60_000);
	expect(answer.receipt.limit.applied).toBe(25);
	expect(recorded()[0]).toEqual(expect.objectContaining({ channel: "try_it", userId: "user_a" }));
});

it("hides the source's error text from the answer, the record and the log", async () => {
	mocked(runPlannedQuery).mockRejectedValue(new Error(`Code: 62. Syntax error near '${EMAIL}'`));
	const answer = await runGovernedQuery(caller, { table: "customers", purpose: "customer support", fields: ["company"] });
	expect(answer.receipt.outcome).toBe("error");
	expect(JSON.stringify(answer)).not.toContain(EMAIL);
	expect(JSON.stringify(recorded())).not.toContain(EMAIL);
	expect(JSON.stringify(mocked(consoleLog).mock.calls)).not.toContain(EMAIL);
	expect(mocked(consoleLog).mock.calls[0][0]).toContain("code 62");
});

// SHIELD: agent authorization — the data gateway is an enforcement point: the
// table and the classes it would return are decided (kill switch, run
// context) before the read, and a refusal is recorded like any other.
it("asks agent authorization before reading, and records its refusal without running the query", async () => {
	const { authorizeDataRead } = jest.requireMock("@/lib/platform/agent-authorization/enforce");
	mocked(authorizeDataRead).mockResolvedValueOnce({ outcome: "deny", reason: "kill_switch", dimension: "status", message: "The agent's kill switch is on.", policyVersion: "v1", decisionId: "d1" });
	const answer = await runGovernedQuery(caller, { table: "customers", purpose: "customer support", fields: ["full_name", "company"] });
	expect(mocked(authorizeDataRead)).toHaveBeenCalledWith({ id: "agent_support", name: "support-assistant", tenantId: "cfg_a" }, "customers", expect.arrayContaining(["pii"]), "customer support");
	expect(mocked(runPlannedQuery)).not.toHaveBeenCalled();
	expect(answer.rows).toEqual([]);
	expect(answer.receipt).toEqual(expect.objectContaining({ outcome: "denied", reason: "The agent's kill switch is on." }));
	expect(recorded()[0]).toEqual(expect.objectContaining({ outcome: "denied", principalId: "agent_support" }));
});

it("leaves a person's try-it read to the data authorization alone", async () => {
	const { authorizeDataRead } = jest.requireMock("@/lib/platform/agent-authorization/enforce");
	mocked(runPlannedQuery).mockResolvedValue([]);
	await runGovernedQuery({ ...caller, channel: "try_it", userId: "user_a" }, { table: "customers", purpose: "customer support", fields: ["company"] });
	expect(mocked(authorizeDataRead)).not.toHaveBeenCalled();
});
