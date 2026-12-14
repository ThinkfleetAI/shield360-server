jest.mock("@/lib/telemetry-source", () => ({
	resolveSignalSource: jest.fn(),
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: jest.fn(),
	getDBConfigByIdInternal: jest.fn(),
}));
jest.mock("@/helpers/server/api-key-binding", () => ({
	getVerifiedApiKey: jest.fn().mockResolvedValue(undefined),
	getAPIKeyInfoForRequest: jest.fn(),
}));

import { resolveSignalSource } from "@/lib/telemetry-source";
import { getDBConfigByIdInternal, getDBConfigByUser } from "@/lib/db-config";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { resolveRuleEngineDatabaseConfigId } from "@/lib/platform/rule-engine/source";

function requestWithContext({
	environment,
	databaseConfigId,
}: {
	environment?: string;
	databaseConfigId?: string;
} = {}): Request {
	return {
		headers: {
			get: jest.fn((name: string) => {
				if (name === "x-shield360-environment") return environment || null;
				if (name === "x-shield360-database-config-id") {
					return databaseConfigId || null;
				}
				return null;
			}),
		},
	} as unknown as Request;
}

describe("resolveRuleEngineDatabaseConfigId", () => {
	beforeEach(() => jest.clearAllMocks());

	it("uses the selected environment's intelligence ClickHouse binding", async () => {
		(resolveSignalSource as jest.Mock).mockResolvedValue({
			hasSource: true,
			descriptor: { type: "clickhouse", dbConfigId: "db-production" },
		});

		await expect(
			resolveRuleEngineDatabaseConfigId(requestWithContext({ environment: "production" }))
		).resolves.toBe("db-production");
		expect(resolveSignalSource).toHaveBeenCalledWith("intelligence", {
			environment: "production",
		});
	});

	it("uses environment binding even when an explicit ClickHouse header is present", async () => {
		(resolveSignalSource as jest.Mock).mockResolvedValue({
			hasSource: true,
			descriptor: { type: "clickhouse", dbConfigId: "db-production" },
		});

		await expect(
			resolveRuleEngineDatabaseConfigId(
				requestWithContext({
					environment: "production",
					databaseConfigId: "db-selected",
				})
			)
		).resolves.toBe("db-production");
		expect(resolveSignalSource).toHaveBeenCalledWith("intelligence", {
			environment: "production",
		});
		expect(getDBConfigByUser).not.toHaveBeenCalled();
	});

	it("uses the explicitly selected project ClickHouse when no environment is set", async () => {
		(getDBConfigByUser as jest.Mock).mockResolvedValue([
			{ id: "db-selected" },
			{ id: "db-other" },
		]);

		await expect(
			resolveRuleEngineDatabaseConfigId(
				requestWithContext({
					databaseConfigId: "db-selected",
				})
			)
		).resolves.toBe("db-selected");
		expect(resolveSignalSource).not.toHaveBeenCalled();
	});

	it("rejects an explicit ClickHouse outside the current project", async () => {
		(getDBConfigByUser as jest.Mock).mockResolvedValue([{ id: "db-allowed" }]);

		await expect(
			resolveRuleEngineDatabaseConfigId(
				requestWithContext({ databaseConfigId: "db-forged" })
			)
		).rejects.toThrow("not available in the current project");
	});

	it("fails closed when the selected environment has no ClickHouse", async () => {
		(resolveSignalSource as jest.Mock).mockResolvedValue({
			hasSource: false,
			descriptor: { type: "clickhouse", dbConfigId: undefined },
		});

		await expect(
			resolveRuleEngineDatabaseConfigId(requestWithContext({ environment: "staging" }))
		).rejects.toThrow("requires a ClickHouse datasource");
	});

	it("rejects a forged ClickHouse id when getDBConfigByUser does not return an array", async () => {
		(getDBConfigByUser as jest.Mock).mockResolvedValue(undefined);

		await expect(
			resolveRuleEngineDatabaseConfigId(requestWithContext({ databaseConfigId: "db-forged" }))
		).rejects.toThrow("not available in the current project");
	});

	it("falls back to the project's default intelligence ClickHouse binding when nothing is selected", async () => {
		(resolveSignalSource as jest.Mock).mockResolvedValue({
			hasSource: true,
			descriptor: { type: "clickhouse", dbConfigId: "db-default" },
		});

		await expect(resolveRuleEngineDatabaseConfigId(requestWithContext())).resolves.toBe(
			"db-default"
		);
		expect(resolveSignalSource).toHaveBeenCalledWith("intelligence", {});
	});

	it("fails closed when no environment or header is set and there is no default ClickHouse", async () => {
		(resolveSignalSource as jest.Mock).mockResolvedValue({
			hasSource: false,
			descriptor: { type: "tempo", dbConfigId: undefined },
		});

		await expect(resolveRuleEngineDatabaseConfigId(requestWithContext())).rejects.toThrow(
			"requires a ClickHouse datasource"
		);
	});

	describe("on an API-key request", () => {
		const configs: Record<string, { id: string; projectId: string }> = {
			"db-key": { id: "db-key", projectId: "proj-1" },
			"db-staging": { id: "db-staging", projectId: "proj-1" },
			"db-other": { id: "db-other", projectId: "proj-2" },
		};

		beforeEach(() => {
			(getVerifiedApiKey as jest.Mock).mockResolvedValue({ id: "key-1", databaseConfigId: "db-key" });
			(getDBConfigByIdInternal as jest.Mock).mockImplementation(async ({ id }) => configs[id] ?? null);
		});

		afterEach(() => {
			(getVerifiedApiKey as jest.Mock).mockResolvedValue(undefined);
		});

		it("allows another environment of the key's project", async () => {
			await expect(
				resolveRuleEngineDatabaseConfigId(requestWithContext({ databaseConfigId: "db-staging" }))
			).resolves.toBe("db-staging");
			expect(getDBConfigByUser).not.toHaveBeenCalled();
		});

		it("refuses a database config in another project", async () => {
			await expect(
				resolveRuleEngineDatabaseConfigId(requestWithContext({ databaseConfigId: "db-other" }))
			).rejects.toThrow("not in this API key's project");
		});

		it("refuses a database config that does not exist", async () => {
			await expect(
				resolveRuleEngineDatabaseConfigId(requestWithContext({ databaseConfigId: "db-missing" }))
			).rejects.toThrow("not in this API key's project");
		});
	});
});
