import { autoProvisionsTenants, tenantDatabaseName } from "@/lib/tenancy/provision";

jest.mock("server-only", () => ({}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/clickhouse/migrations", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("@clickhouse/client", () => ({ createClient: jest.fn() }));

describe("tenantDatabaseName", () => {
	it("derives the name from the project id, not anything a person typed", () => {
		expect(tenantDatabaseName("cmubj61l3000dcade7m1tzmmm")).toBe(
			"shield360_t_cmubj61l3000dcade7m1tzmmm"
		);
	});

	it("strips anything that is not a plain identifier character", () => {
		expect(tenantDatabaseName("abc-123_XY.z")).toBe("shield360_t_abc123xyz");
	});

	it("lower-cases, because ClickHouse identifiers are case-sensitive", () => {
		expect(tenantDatabaseName("ABCdef")).toBe("shield360_t_abcdef");
	});

	it("gives two projects two databases", () => {
		expect(tenantDatabaseName("projectone")).not.toBe(tenantDatabaseName("projecttwo"));
	});
});

describe("autoProvisionsTenants", () => {
	const edition = process.env.SHIELD360_EDITION;
	const password = process.env.INIT_DB_PASSWORD;

	afterEach(() => {
		if (edition === undefined) delete process.env.SHIELD360_EDITION;
		else process.env.SHIELD360_EDITION = edition;
		if (password === undefined) delete process.env.INIT_DB_PASSWORD;
		else process.env.INIT_DB_PASSWORD = password;
	});

	it("provisions in the cloud edition when ClickHouse credentials are present", () => {
		process.env.SHIELD360_EDITION = "cloud";
		process.env.INIT_DB_PASSWORD = "something";
		expect(autoProvisionsTenants()).toBe(true);
	});

	it("leaves an installed deployment to connect its own database", () => {
		process.env.INIT_DB_PASSWORD = "something";
		for (const value of ["oss", "enterprise"]) {
			process.env.SHIELD360_EDITION = value;
			expect(autoProvisionsTenants()).toBe(false);
		}
	});

	it("does not claim to provision when it has no credentials to do it with", () => {
		process.env.SHIELD360_EDITION = "cloud";
		delete process.env.INIT_DB_PASSWORD;
		expect(autoProvisionsTenants()).toBe(false);
	});
});
