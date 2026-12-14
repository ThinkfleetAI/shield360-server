/**
 * @jest-environment node
 *
 * SHIELD: vendor spend limits on the spend sync framework: a connector's
 * limits are mirrored into each tenant it writes to and the connector card
 * says how many changed; a cloud connector reads budgets only when it can and
 * may, and a failure to read them is reported without touching what is
 * stored; the forms refuse settings that cannot work.
 */
const { createBudgetsDb } = require("../../../fixtures/budgets-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayJson: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/platform/spend/mirror-seats", () => ({
	mirrorVendorSeats: jest.fn(async () => ({ subscriptions: 1, assigned: 1, released: 0, guessed: 0 })),
	describeMirror: () => "1 subscription kept in step",
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj_a" })),
}));
jest.mock("@/lib/project-environment", () => ({ createProjectEnvironment: jest.fn(async () => undefined) }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { gatewayJson } from "@/lib/platform/agent-gateway/http";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { recordAuditEvent } from "@/lib/audit/route";
import { syncSpendConnector } from "@/lib/platform/spend/sync";
import { spendConnectors } from "@/lib/platform/connectors/spend/crud";

const json = gatewayJson as jest.Mock;
let db: any;

const row = (type: string, settings: Record<string, unknown>, secrets: Record<string, string>) => ({
	id: `spend:${type.replace(/_/g, "-")}`,
	type,
	name: type,
	projectId: "proj_a",
	environment: "production",
	settings: JSON.stringify(settings),
	secretRef: `enc:${JSON.stringify(secrets)}`,
	metadata: "{}",
	status: "active",
});

const claudeMember = (id: string, email: string, cents: string, source = "seat_tier") => ({
	scope: { type: "user", user_id: id },
	actor: { user_id: id, email_address: email, name: email },
	amount: cents,
	currency: "USD",
	period: "monthly",
	source: { type: source },
	period_to_date_spend: "10000",
});

beforeEach(() => {
	json.mockReset();
	jest.clearAllMocks();
	db = mockHolder.db = createBudgetsDb();
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production" }, { id: "cfg_other", projectId: "proj_b", environment: "production" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a" });
	db.connectorInstance = { findUnique: jest.fn(async () => ({ settings: "{}", metadata: "{}" })), update: jest.fn(), findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => ({ ...data, createdAt: new Date(), updatedAt: new Date() })) };
});

describe("Claude Enterprise", () => {
	const claude = row("claude_enterprise", { syncHours: "6" }, { adminKey: "k" });

	it("mirrors the limits on the first sync, then follows $500 → $750 and says so on the card", async () => {
		json.mockResolvedValueOnce({ data: [claudeMember("u1", "jane@acme.example", "50000"), claudeMember("u2", "bo@acme.example", "50000")], next_page: null });
		const first = await syncSpendConnector(claude);
		expect(first).toMatchObject({ ok: true, message: "Synced 2 spend limits." });
		expect(db.vendorSpendLimit.rows).toHaveLength(2);
		expect(db.vendorSpendLimit.rows[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", amount: 500 });

		json.mockResolvedValueOnce({ data: [claudeMember("u1", "jane@acme.example", "75000", "user"), claudeMember("u2", "bo@acme.example", "50000")], next_page: null });
		const second = await syncSpendConnector(claude);
		expect(second.message).toBe("Synced 2 spend limits (1 changed since the last sync).");
		expect(db.vendorSpendLimit.rows.find((r: any) => r.scopeId === "u1").amount).toBe(750);
		expect(recordAuditEvent).toHaveBeenCalledTimes(1);
		expect(emitAlertEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "vendor_limit.changed" }));
	});

	it("fails the run when the key is refused, and leaves stored limits alone", async () => {
		json.mockResolvedValueOnce({ data: [claudeMember("u1", "jane@acme.example", "50000")], next_page: null });
		await syncSpendConnector(claude);
		json.mockRejectedValueOnce(new Error("HTTP 403: forbidden"));
		await expect(syncSpendConnector(claude)).rejects.toThrow(/read:spend_limits/);
		expect(db.vendorSpendLimit.rows).toEqual([expect.objectContaining({ amount: 500, removedAt: null })]);
	});
});

// SHIELD: Claude Enterprise per-member daily costs, with the optional Analytics API key.
describe("Claude Enterprise costs", () => {
	const { dataCollector } = jest.requireMock("@/lib/platform/common") as { dataCollector: jest.Mock };
	const costInserts = () => dataCollector.mock.calls.filter(([arg, kind]) => kind === "insert" && /vendor_costs|costs/i.test(String(arg.table))).flatMap(([arg]) => arg.values);
	const costDeletes = () => dataCollector.mock.calls.filter(([arg, kind]) => kind === "command" && /DELETE FROM \S*costs/i.test(String(arg.query)));
	const costRow = (email: string, cents: string, day: string) => ({
		actor: { user_id: `user_${email}`, email_address: email },
		amount: cents,
		currency: "USD",
		starting_at: `${day}T00:00:00Z`,
		ending_at: `${day}T23:59:59Z`,
		product: "chat",
		model: "claude-opus-5-5",
		requests: 3,
	});
	const respond = (costs: () => unknown) =>
		json.mockImplementation(async (url: string) => (url.includes("/spend_limits/") ? { data: [claudeMember("u1", "jane@acme.example", "50000")], next_page: null } : costs()));
	const costsPage = (rows: unknown[]) => ({ data: rows, data_refreshed_at: "2099-01-01T00:00:00Z", has_more: false, next_page: null });

	it("without an Analytics key stays limit-only: no costs written or removed, and the backfill is kept for later", async () => {
		respond(() => {
			throw new Error("costs must not be read");
		});
		const out = await syncSpendConnector(row("claude_enterprise", { syncHours: "6" }, { adminKey: "k" }));
		expect(out.message).toBe("Synced 1 spend limit.");
		expect(costInserts()).toEqual([]);
		expect(costDeletes()).toEqual([]);
		expect(db.connectorInstance.update).not.toHaveBeenCalled();
	});

	it("with one writes each member's daily costs in dollars and reports them on the card", async () => {
		respond(() => costsPage([costRow("Jane@Acme.example", "41280.000000", "2026-10-10"), costRow("bo@acme.example", "1999", "2026-10-11")]));
		const out = await syncSpendConnector(row("claude_enterprise", { syncHours: "6", backfill: false, lookbackDays: "7" }, { adminKey: "k", analyticsKey: "a" }));
		expect(out).toMatchObject({ ok: true, costs: 2, message: "Synced $432.79 over 7 days, 1 spend limit." });
		expect(costInserts()).toEqual([
			expect.objectContaining({ source: "claude_enterprise", product: "Claude Enterprise", project: "chat", item: "claude-opus-5-5", user: "jane@acme.example", day: "2026-10-10", amount: 412.8, currency: "USD" }),
			expect.objectContaining({ user: "bo@acme.example", day: "2026-10-11", amount: 19.99 }),
		]);
		expect(costDeletes()).toHaveLength(1);
		expect(db.vendorSpendLimit.rows).toHaveLength(1);
	});

	it("reports a failed cost read without failing the limits, keeps stored costs, and tries the history again next time", async () => {
		respond(() => Promise.reject(new Error("HTTP 401: invalid x-api-key")));
		const out = await syncSpendConnector(row("claude_enterprise", { syncHours: "6" }, { adminKey: "k", analyticsKey: "bad" }));
		expect(out.ok).toBe(true);
		expect(out.message).toMatch(/^Synced 1 spend limit, costs not read: Reading Claude Enterprise costs failed \(needs a Claude Enterprise Analytics API key with read:analytics.*HTTP 401/);
		expect(costInserts()).toEqual([]);
		expect(costDeletes()).toEqual([]);
		expect(db.connectorInstance.update).not.toHaveBeenCalled();
	});

	it("imports the history once, from 2026-01-01, then turns the backfill off", async () => {
		const timeout = jest.spyOn(global, "setTimeout").mockImplementation(((fn: () => void) => {
			fn();
			return 0;
		}) as unknown as typeof setTimeout);
		try {
			respond(() => costsPage([costRow("jane@acme.example", "100", "2026-01-05")]));
			const out = await syncSpendConnector(row("claude_enterprise", { syncHours: "6" }, { adminKey: "k", analyticsKey: "a" }));
			const firstStart = new URL(json.mock.calls.find(([url]) => String(url).includes("analytics"))![0]).searchParams.get("starting_at");
			expect(firstStart! >= "2026-01-01").toBe(true);
			expect(out.message).toMatch(/in full history \(since 2026-01-05\)/);
			expect(JSON.parse(db.connectorInstance.update.mock.calls[0][0].data.settings)).toMatchObject({ backfill: false });
		} finally {
			timeout.mockRestore();
		}
	});

	it("takes the Analytics key as optional on the form", async () => {
		await expect(spendConnectors.create({ name: "Claude", type: "claude_enterprise", settings: {}, credentials: { adminKey: "k" } })).resolves.toBeTruthy();
		await expect(spendConnectors.create({ name: "Claude", type: "claude_enterprise", settings: {}, credentials: { analyticsKey: "a" } })).rejects.toThrow(/adminKey/);
	});
});

describe("cloud budgets", () => {
	const awsCosts = (settings: Record<string, unknown>) => row("aws_costs", { accessKeyId: "AKIAEXAMPLEEXAMPLE", ...settings }, { secretAccessKey: "s" });
	const costExplorer = { ResultsByTime: [] };
	const describe_ = (amount: string) => ({ Budgets: [{ BudgetName: "AI", BudgetType: "COST", TimeUnit: "MONTHLY", BudgetLimit: { Amount: amount, Unit: "USD" }, CalculatedSpend: { ActualSpend: { Amount: "10", Unit: "USD" } } }] });

	it("reads AWS budgets only with an account id, and not when switched off", async () => {
		json.mockResolvedValue(costExplorer);
		await syncSpendConnector(awsCosts({}));
		await syncSpendConnector(awsCosts({ accountId: "123456789012", budgets: false }));
		const targets = json.mock.calls.map((c) => c[1]?.headers?.["x-amz-target"]);
		expect(targets).not.toContain("AWSBudgetServiceGateway.DescribeBudgets");
		expect(db.vendorSpendLimit.rows).toHaveLength(0);
	});

	it("mirrors AWS budgets beside the costs, and a later failure to read them is reported, not fatal", async () => {
		json.mockImplementation(async (_url: string, init: any) =>
			init?.headers?.["x-amz-target"] === "AWSBudgetServiceGateway.DescribeBudgets" ? describe_("1500") : costExplorer
		);
		const ok = await syncSpendConnector(awsCosts({ accountId: "123456789012" }));
		expect(ok.message).toMatch(/1 spend limit\b/);
		expect(db.vendorSpendLimit.rows).toEqual([expect.objectContaining({ source: "aws_costs", subject: "AI", amount: 1500 })]);

		json.mockImplementation(async (_url: string, init: any) => {
			if (init?.headers?.["x-amz-target"] === "AWSBudgetServiceGateway.DescribeBudgets") throw new Error("HTTP 400: AccessDeniedException");
			return costExplorer;
		});
		const failed = await syncSpendConnector(awsCosts({ accountId: "123456789012" }));
		expect(failed.ok).toBe(true);
		expect(failed.message).toMatch(/spend limits not read: Reading AWS budgets failed \(needs budgets:ViewBudget\)/);
		expect(db.vendorSpendLimit.rows).toEqual([expect.objectContaining({ amount: 1500, removedAt: null })]);
	});
});

describe("forms", () => {
	it("refuses a LiteLLM connector without its URL, and an AWS account id that is not 12 digits", async () => {
		await expect(spendConnectors.create({ name: "LiteLLM", type: "litellm_budgets", settings: {}, credentials: { adminKey: "k" } })).rejects.toThrow("Set the LiteLLM proxy URL.");
		await expect(
			spendConnectors.create({ name: "AWS", type: "aws_costs", settings: { accessKeyId: "AKIAEXAMPLEEXAMPLE", accountId: "1234" }, credentials: { secretAccessKey: "s" } })
		).rejects.toThrow("An AWS account id is 12 digits.");
	});
});
