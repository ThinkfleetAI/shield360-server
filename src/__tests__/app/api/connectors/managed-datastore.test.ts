/**
 * @jest-environment node
 *
 * The connectors list in the cloud: ClickHouse rows stay (routing targets
 * them) but are marked managed, the option to add one is withheld, and a
 * ClickHouse create is refused. A platform administrator keeps everything.
 */
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));
jest.mock("@/lib/access/connector-route", () => ({
	...jest.requireActual("@/lib/access/connector-route"),
	withConnectorAccess: (_a: string, handler: unknown) => handler,
	withConnectorAudit: (handler: unknown) => handler,
	canReadConnectorDetails: jest.fn(async () => true),
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org-1" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj-1" })),
}));
jest.mock("@/lib/platform/connectors/instances", () => ({
	listProjectConnectorInstances: jest.fn(async () => [
		{ id: "database:db-1", type: "clickhouse", name: "Default DB", environment: "production", settings: "{}" },
		{ id: "spend:1", type: "openai_costs", name: "openai_cost", environment: "production", settings: "{}" },
	]),
}));
jest.mock("@/lib/platform/connectors/catalog", () => ({
	availableConnectorTypeDescriptors: jest.fn(() => [
		{ type: "clickhouse", displayName: "ClickHouse", category: "datasource" },
		{ type: "openai_costs", displayName: "OpenAI costs", category: "spend" },
	]),
}));
jest.mock("@/lib/platform/connectors/icons", () => ({ connectorIconPath: (type: string) => `/images/connectors/${type}.svg` }));
jest.mock("@/lib/telemetry-source-crud", () => ({ createTelemetrySource: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ upsertDBConfig: jest.fn(async () => ({ id: "db-2" })) }));
jest.mock("@/lib/platform/openplait", () => ({ validateOpenPlaitClickHouseConnection: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/connectors/memory/crud", () => ({ createMemoryConnector: jest.fn(), isMemoryConnectorType: () => false }));
jest.mock("@/lib/platform/connectors/scanner/crud", () => ({ createScannerConnector: jest.fn(), isScannerConnectorType: () => false }));
jest.mock("@/lib/platform/connectors/documents/crud", () => ({ createDocumentConnector: jest.fn() }));
jest.mock("@/lib/platform/connectors/documents/descriptors", () => ({ isDocumentConnectorType: () => false }));
jest.mock("@/lib/platform/connectors/pull/families", () => ({ familyFor: () => null }));
jest.mock("@/helpers/server/connector-analytics", () => ({ fireConnectorCreateTelemetry: jest.fn() }));
jest.mock("@/lib/rbac/current", () => ({ requireCurrentOrganisationPermission: jest.fn(async () => null) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) } },
}));
// No real DNS: names resolve to a documentation address, except one that
// stands for a name pointing at the cloud metadata service.
jest.mock("@/lib/platform/clickhouse/endpoint", () => {
	const actual = jest.requireActual("@/lib/platform/clickhouse/endpoint");
	return {
		...actual,
		prepareClickHouseEndpoint: (input: { host: unknown; port: unknown; secure?: unknown }) =>
			actual.prepareClickHouseEndpoint(input, {
				lookup: async (host: string) => [{ address: host === "metadata.attacker.example" ? "169.254.169.254" : "203.0.113.10" }],
			}),
	};
});

import { GET, POST } from "@/app/api/connectors/route";
import { isCloudEdition } from "@/lib/edition";
import { getCurrentUser } from "@/lib/session";
import { upsertDBConfig } from "@/lib/db-config";
import { validateOpenPlaitClickHouseConnection } from "@/lib/platform/openplait";

const cloud = isCloudEdition as jest.Mock;
const user = getCurrentUser as jest.Mock;

const clickhouseCreate = (settings: Record<string, unknown> = {}) =>
	({
		json: async () => ({
			type: "clickhouse",
			category: "datasource",
			name: "Another",
			environment: "production",
			settings: { host: "ch.acme.test", port: "8123", database: "shield360", username: "default", ...settings },
		}),
		headers: { get: () => null },
	}) as any;

beforeEach(() => {
	jest.clearAllMocks();
	cloud.mockReturnValue(false);
	delete process.env.SHIELD360_PLATFORM_ADMINS;
	delete process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS;
	user.mockResolvedValue({ id: "u1", email: "someone@acme.test" });
});

describe("GET /api/connectors", () => {
	it("offers ClickHouse and says the store is the tenant's outside the cloud", async () => {
		const body = await (await GET({} as any)).json();
		expect(body.dataStore).toEqual({ managed: false, editable: true, byoEnvironments: [] });
		expect(body.availableTypeDescriptors.map((d: { type: string }) => d.type)).toEqual(["clickhouse", "openai_costs"]);
		expect(body.connectors.map((c: { type: string }) => c.type)).toEqual(["clickhouse", "openai_costs"]);
	});

	it("keeps the ClickHouse row for routing but marks it managed and withholds the option in the cloud", async () => {
		cloud.mockReturnValue(true);
		const body = await (await GET({} as any)).json();
		expect(body.dataStore).toEqual({ managed: true, editable: false, byoEnvironments: [] });
		expect(body.availableTypeDescriptors.map((d: { type: string }) => d.type)).toEqual(["openai_costs"]);
		expect(body.connectors.map((c: { type: string }) => c.type)).toEqual(["clickhouse", "openai_costs"]);
	});

	it("shows a platform administrator the controls in the cloud, but offers nobody a ClickHouse of their own", async () => {
		cloud.mockReturnValue(true);
		process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.ai";
		process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u2";
		user.mockResolvedValue({ id: "u2", email: "ops@shield360.ai" });
		const body = await (await GET({} as any)).json();
		expect(body.dataStore).toEqual({ managed: true, editable: true, byoEnvironments: [] });
		// SHIELD: Shield360 Cloud keeps telemetry only in Shield360-managed ClickHouse.
		expect(body.availableTypeDescriptors.map((d: { type: string }) => d.type)).not.toContain("clickhouse");
	});
});

describe("POST /api/connectors with a ClickHouse body", () => {
	it("refuses a customer in the cloud before validating anything", async () => {
		cloud.mockReturnValue(true);
		const response = await POST(clickhouseCreate());
		expect(response.status).toBe(403);
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("still saves outside the cloud", async () => {
		const response = await POST(clickhouseCreate());
		expect(response.status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalled();
	});
});

// SHIELD: four-pillar billing (OWNER 2026-11-18) — Shield360 Cloud keeps telemetry only in Shield360-managed ClickHouse.
describe("Shield360 Cloud and a customer's own ClickHouse", () => {
	const ORIGINAL_ENV = process.env;
	const prismaMock = () => (jest.requireMock("@/lib/prisma") as { default: { databaseConfig: { findMany: jest.Mock } } }).default;
	beforeEach(() => {
		process.env = { ...ORIGINAL_ENV, INIT_DB_HOST: "clickhouse", INIT_DB_PORT: "8123", INIT_DB_PASSWORD: "configured", SHIELD360_PLATFORM_ADMIN_USER_IDS: "u2" };
		cloud.mockReturnValue(true);
		user.mockResolvedValue({ id: "u2", email: "ops@shield360.ai" });
	});
	afterAll(() => {
		process.env = ORIGINAL_ENV;
	});

	it("refuses a platform administrator's ClickHouse connector on a customer's server, before connecting to it", async () => {
		const response = await POST(clickhouseCreate());
		expect(response.status).toBe(403);
		expect((await response.json()).code).toBe("byo_clickhouse_not_in_cloud");
		expect(validateOpenPlaitClickHouseConnection).not.toHaveBeenCalled();
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("saves one on a Shield360 server", async () => {
		const response = await POST(clickhouseCreate({ host: "clickhouse" }));
		expect(response.status).toBe(200);
		expect(upsertDBConfig).toHaveBeenCalled();
	});

	it("names the environments still on a customer's ClickHouse for the admin notice, never their server; they stay listed", async () => {
		prismaMock().databaseConfig.findMany.mockResolvedValueOnce([
			{ id: "db-1", name: "Default DB", environment: "production", host: "clickhouse", port: "8123" },
			{ id: "db-own", name: "Acme CH", environment: "production", host: "ch.acme.test", port: "8123" },
		]);
		const body = await (await GET({} as any)).json();
		expect(body.dataStore.byoEnvironments).toEqual([{ id: "db-own", name: "Acme CH", environment: "production" }]);
		expect(JSON.stringify(body.dataStore)).not.toContain("ch.acme.test");
		expect(body.connectors.map((c: { type: string }) => c.type)).toContain("clickhouse");
	});

	it("does not name them to someone who may not manage data sources", async () => {
		const { requireCurrentOrganisationPermission } = jest.requireMock("@/lib/rbac/current") as { requireCurrentOrganisationPermission: jest.Mock };
		requireCurrentOrganisationPermission.mockResolvedValueOnce(new Response(null, { status: 403 }));
		prismaMock().databaseConfig.findMany.mockResolvedValueOnce([{ id: "db-own", name: "Acme CH", environment: "production", host: "ch.acme.test", port: "8123" }]);
		const body = await (await GET({} as any)).json();
		expect(body.dataStore.byoEnvironments).toEqual([]);
	});
});

describe("POST /api/connectors: ClickHouse over TLS, and its tables", () => {
	const validated = () => (validateOpenPlaitClickHouseConnection as jest.Mock).mock.calls.at(-1)[0];
	const saved = () => (upsertDBConfig as jest.Mock).mock.calls.at(-1)[0];

	it("connects to an https:// host (ClickHouse Cloud) over TLS", async () => {
		const response = await POST(clickhouseCreate({ host: "https://abc.eu-west-1.aws.clickhouse.cloud:8443", port: "" }));
		expect(response.status).toBe(200);
		expect(validated()).toMatchObject({ host: "https://abc.eu-west-1.aws.clickhouse.cloud", port: "8443" });
		expect(saved()).toMatchObject({ host: "https://abc.eu-west-1.aws.clickhouse.cloud", port: "8443" });
	});

	it("uses TLS when the port implies it, or the switch says so, and plain http otherwise", async () => {
		await POST(clickhouseCreate({ host: "ch.acme.test", port: "8443" }));
		expect(validated().host).toBe("https://ch.acme.test");
		await POST(clickhouseCreate({ host: "ch.acme.test", port: "9440" }));
		expect(validated().host).toBe("https://ch.acme.test");
		await POST(clickhouseCreate({ host: "ch.acme.test", port: "8123", secure: true }));
		expect(validated().host).toBe("https://ch.acme.test");
		await POST(clickhouseCreate({ host: "ch.acme.test", port: "8123" }));
		expect(validated().host).toBe("ch.acme.test");
	});

	it("refuses a metadata address before connecting to anything", async () => {
		for (const host of ["https://169.254.169.254", "metadata.google.internal", "metadata.attacker.example"]) {
			const response = await POST(clickhouseCreate({ host, port: "8443" }));
			expect(response.status).toBe(400);
		}
		expect(validateOpenPlaitClickHouseConnection).not.toHaveBeenCalled();
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("refuses a URL with a path or credentials, and contradictory TLS settings", async () => {
		for (const settings of [
			{ host: "https://ch.acme.test/path", port: "8443" },
			{ host: "https://user:pw@ch.acme.test", port: "8443" },
			{ host: "http://ch.acme.test", port: "8123", secure: true },
			{ host: "https://ch.acme.test:8443", port: "9000" },
		]) {
			const response = await POST(clickhouseCreate(settings));
			expect(response.status).toBe(400);
		}
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});

	it("saves the Traces, Logs and Metrics tables, and refuses one that is not a table name", async () => {
		await POST(clickhouseCreate({ tracesTable: "spans", logsTable: "app_logs", metricsTable: "otel_metrics" }));
		expect(saved()).toMatchObject({ tracesTable: "spans", logsTable: "app_logs", metricsTable: "otel_metrics" });
		(upsertDBConfig as jest.Mock).mockClear();
		const response = await POST(clickhouseCreate({ logsTable: "logs`; DROP TABLE x" }));
		expect(response.status).toBe(400);
		expect(upsertDBConfig).not.toHaveBeenCalled();
	});
});
