/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findMany: jest.fn() },
		connectorInstance: { findUnique: jest.fn().mockResolvedValue({ metadata: "{}" }), update: jest.fn().mockResolvedValue({}), findMany: jest.fn() },
	},
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn().mockResolvedValue({ data: [{ user_name: "ryanrader", hosts: ["Ryans-MacBook-Pro.local"] }], err: null }),
}));
jest.mock("@/lib/platform/identity/sources/microsoft", () => ({
	syncEntra: jest.fn().mockResolvedValue({
		people: [
			{
				externalId: "u1", upn: "ryan.rader@contoso.com", email: "", accountName: "", displayName: "Ryan Rader",
				department: "Engineering", jobTitle: "CTO", managerName: "", managerUpn: "", office: "", employeeId: "", enabled: true,
			},
		],
		devices: [],
	}),
	syncDefender: jest.fn(),
}));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: jest.fn(async (_n: string, _t: number, task: () => unknown) => ({ ran: true, result: await task() })) }));

import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { directoryForPerson } from "@/lib/platform/identity/read";
import { registerSyncer, runDueSyncs, syncNow } from "@/lib/platform/connectors/pull/schedule";
import { syncIdentityConnector } from "@/lib/platform/identity/sync";

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const dc = dataCollector as jest.Mock;

const ROW = {
	id: "identity:abc-123",
	type: "entra_id",
	name: "Entra",
	projectId: "p1",
	environment: "production",
	settings: JSON.stringify({ tenantId: "t", clientId: "c", syncHours: "6" }),
	secretRef: null,
	metadata: "{}",
};

beforeEach(() => {
	jest.clearAllMocks();
	db.databaseConfig.findMany.mockResolvedValue([{ id: "tenantA" }]);
	dc.mockImplementation(async (params: { query?: string; table?: string }, mode: string) => {
		if (mode === "query" && params.query?.includes("shield360_directory_people")) {
			return { data: [{ connector_id: ROW.id, external_id: "u1", upn: "ryan.rader@contoso.com", email: "", account_name: "", display_name: "Ryan Rader", department: "Engineering", job_title: "CTO", manager_name: "" }], err: null };
		}
		if (mode === "command") return { data: "ok", err: null };
		return { data: [], err: null };
	});
});

describe("syncing an identity connector", () => {
	it("writes only to its own project's tenants, tagging and deleting by tenant", async () => {
		const outcome = await syncIdentityConnector(ROW);
		expect(outcome.ok).toBe(true);
		expect(db.databaseConfig.findMany).toHaveBeenCalledWith({ where: { projectId: "p1", environment: "production" }, select: { id: true } });

		const inserts = dc.mock.calls.filter(([, mode]) => mode === "insert");
		expect(inserts.length).toBeGreaterThan(0);
		for (const [params, , tenant] of inserts) {
			expect(tenant).toBe("tenantA");
			for (const row of params.values) expect(row.database_config_id).toBe("tenantA");
		}
		const commands = dc.mock.calls.filter(([, mode]) => mode === "command").map(([p]) => p.query as string);
		expect(commands.length).toBeGreaterThan(0);
		for (const q of commands) expect(q).toContain("database_config_id = 'tenantA'");
	});

	it("matches the collector's user to the directory person", async () => {
		await syncIdentityConnector(ROW);
		const map = dc.mock.calls.find(([p, mode]) => mode === "insert" && p.table === "shield360_directory_user_map");
		expect(map?.[0].values[0]).toMatchObject({ user_name: "ryanrader", department: "Engineering", match_method: "name" });
	});

	it("records how a run went on the connector, success or not", async () => {
		registerSyncer("identity", syncIdentityConnector);
		await syncNow({ ...ROW, status: "active" }, "identity");
		const saved = JSON.parse(db.connectorInstance.update.mock.calls[0][0].data.metadata);
		expect(saved.lastSync).toMatchObject({ ok: true, people: 1 });
		db.databaseConfig.findMany.mockResolvedValue([]);
		await syncNow({ ...ROW, status: "active" }, "identity");
		expect(db.connectorInstance.update.mock.calls[1][0].data.status).toBe("error");
	});

	it("reports a connector with nowhere to write, without fetching", async () => {
		db.databaseConfig.findMany.mockResolvedValue([]);
		expect(await syncIdentityConnector(ROW)).toMatchObject({ ok: false });
		expect(dc).not.toHaveBeenCalled();
	});

	it("runs only connectors whose interval has passed", async () => {
		const recent = { ...ROW, category: "identity", id: "identity:recent", metadata: JSON.stringify({ lastSync: { at: new Date().toISOString() } }) };
		const due = { ...ROW, category: "identity", id: "identity:due", metadata: JSON.stringify({ lastSync: { at: new Date(Date.now() - 7 * 3600_000).toISOString() } }) };
		db.connectorInstance.findMany.mockResolvedValue([recent, due]);
		registerSyncer("identity", syncIdentityConnector);
		expect(await runDueSyncs()).toEqual({ ran: ["identity:due"], skipped: 1 });
	});
});

describe("reading directory details", () => {
	it("filters every directory query by the tenant", async () => {
		await directoryForPerson("tenantA", "ryanrader");
		const queries = dc.mock.calls.filter(([, mode]) => mode === "query").map(([p]) => p.query as string);
		expect(queries.length).toBeGreaterThan(0);
		for (const q of queries) expect(q).toContain("database_config_id = 'tenantA'");
	});
});
