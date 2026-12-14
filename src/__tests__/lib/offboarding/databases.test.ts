/**
 * @jest-environment node
 */
const findMany = jest.fn();
const count = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findMany: (...a: unknown[]) => findMany(...a), count: (...a: unknown[]) => count(...a) } },
}));

import { organisationDatabases } from "@/lib/offboarding/databases";

const config = (over: Record<string, unknown>) => ({
	id: "cfg1",
	host: "clickhouse",
	port: "8123",
	database: "shield360_t_proja",
	username: "t_proja",
	password: "x",
	query: null,
	projectId: "projA",
	...over,
});

const env = { ...process.env };
afterEach(() => {
	process.env = { ...env };
	jest.clearAllMocks();
});

describe("organisationDatabases", () => {
	it("drops a cloud tenant database no other organization names", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.INIT_DB_PASSWORD = "admin";
		process.env.INIT_DB_HOST = "clickhouse";
		findMany.mockResolvedValue([config({}), config({ id: "cfg2" })]);
		count.mockResolvedValue(0);
		const [db] = await organisationDatabases("org1");
		expect(db).toMatchObject({ database: "shield360_t_proja", disposal: "drop", exclusive: true, configIds: ["cfg1", "cfg2"] });
		// Scoped to the organisation's own projects, and the foreign check
		// excludes only the organisation's own configs.
		expect(findMany.mock.calls[0][0].where).toEqual({ project: { organisationId: "org1" } });
		expect(count.mock.calls[0][0].where).toEqual({ database: "shield360_t_proja", id: { notIn: ["cfg1", "cfg2"] } });
	});

	it("never drops or clears a database another organization also uses", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.INIT_DB_PASSWORD = "admin";
		findMany.mockResolvedValue([config({})]);
		count.mockResolvedValue(1);
		const [db] = await organisationDatabases("org1");
		expect(db).toMatchObject({ disposal: "rows", exclusive: false });
	});

	it("does not drop a database whose name is not its project's tenant name", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.INIT_DB_PASSWORD = "admin";
		findMany.mockResolvedValue([config({ database: "customer_owned" })]);
		count.mockResolvedValue(0);
		const [db] = await organisationDatabases("org1");
		expect(db.disposal).toBe("truncate");
	});

	it("never touches the platform's own or a system database", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		findMany.mockResolvedValue([config({ database: "shield360" }), config({ id: "c3", database: "system", host: "other" })]);
		count.mockResolvedValue(0);
		const dbs = await organisationDatabases("org1");
		expect(dbs.map((d) => d.disposal)).toEqual(["skip", "skip"]);
	});

	it("self-hosted: the organization's own database is cleared, not dropped", async () => {
		delete process.env.SHIELD360_EDITION;
		delete process.env.INIT_DB_PASSWORD;
		findMany.mockResolvedValue([config({ database: "shield360" })]);
		count.mockResolvedValue(0);
		const [db] = await organisationDatabases("org1");
		expect(db.disposal).toBe("truncate");
	});

	it("refuses a database name that is not a plain identifier", async () => {
		findMany.mockResolvedValue([config({ database: "x`; DROP DATABASE y" })]);
		count.mockResolvedValue(0);
		const [db] = await organisationDatabases("org1");
		expect(db.disposal).toBe("skip");
	});
});
