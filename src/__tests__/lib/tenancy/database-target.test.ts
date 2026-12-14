import {
	databaseTarget,
	describeDatabaseTargetViolation,
	findDatabaseTargetConflict,
	findDatabaseTargetViolations,
	type DatabaseTargetConfig,
} from "@/lib/tenancy/database-target";

// SHIELD: one database, one project; one config per project and environment.

const cfg = (over: Partial<DatabaseTargetConfig>): DatabaseTargetConfig => ({
	id: "c1",
	name: "Default DB",
	projectId: "p1",
	environment: "production",
	host: "clickhouse",
	port: "8123",
	database: "shield360_t_p1",
	...over,
});

// The production state that let one organisation read another's traces.
const platform = cfg({ id: "platform", projectId: "p-default-org", database: "shield360" });
const thinkfleetTenant = cfg({ id: "tenant", projectId: "p-thinkfleet", database: "shield360_t_thinkfleet" });
const thinkfleetOnPlatform = cfg({ id: "shared", name: "Platform DB (bundled collector)", projectId: "p-thinkfleet", database: "shield360" });

describe("databaseTarget", () => {
	it("compares host, port and database, ignoring case and spacing", () => {
		expect(databaseTarget({ host: " ClickHouse ", port: 8123, database: "Shield360" })).toBe("clickhouse:8123/shield360");
	});
});

describe("findDatabaseTargetConflict", () => {
	it("refuses a config on a database another project already uses, the platform's included", () => {
		const conflict = findDatabaseTargetConflict({ ...thinkfleetOnPlatform, id: undefined, environment: "staging" }, [platform]);
		expect(conflict).toEqual({ kind: "other-project", config: platform });
	});

	it("refuses a second config for the same project and environment", () => {
		const conflict = findDatabaseTargetConflict({ ...thinkfleetOnPlatform, id: undefined, database: "somewhere_else" }, [thinkfleetTenant]);
		expect(conflict).toEqual({ kind: "same-environment", config: thinkfleetTenant });
	});

	it("allows editing a config in place, and a new environment on its own database", () => {
		expect(findDatabaseTargetConflict({ ...thinkfleetTenant }, [thinkfleetTenant, platform])).toBeNull();
		expect(
			findDatabaseTargetConflict({ id: undefined, projectId: "p-thinkfleet", environment: "staging", host: "clickhouse", port: "8123", database: "shield360_t_thinkfleet_staging" }, [thinkfleetTenant, platform])
		).toBeNull();
	});

	it("treats a missing environment as production", () => {
		const conflict = findDatabaseTargetConflict({ ...thinkfleetOnPlatform, id: undefined, environment: null, database: "x" }, [thinkfleetTenant]);
		expect(conflict?.kind).toBe("same-environment");
	});
});

describe("findDatabaseTargetViolations", () => {
	it("finds both violations in the state production was in, and names them without credentials", () => {
		const violations = findDatabaseTargetViolations([platform, thinkfleetTenant, thinkfleetOnPlatform]);
		expect(violations.map((v) => v.kind).sort()).toEqual(["duplicate-environment", "shared-database"]);
		const lines = violations.map(describeDatabaseTargetViolation).join("\n");
		expect(lines).toContain("clickhouse:8123/shield360 is targeted by more than one project");
		expect(lines).toContain('"Platform DB (bundled collector)" (shared, project p-thinkfleet)');
		expect(lines).toContain('Project p-thinkfleet has more than one "production" database config');
	});

	it("finds nothing when every project has its own database", () => {
		expect(findDatabaseTargetViolations([platform, thinkfleetTenant])).toEqual([]);
	});
});
