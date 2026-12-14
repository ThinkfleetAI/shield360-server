/**
 * @jest-environment node
 *
 * "Test connection" on a ClickHouse row tests that row's own configuration
 * (its host, port and credentials), loaded as the signed-in member and scoped
 * to the current project, not the caller's active configuration.
 */
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/access/connector-route", () => ({
	...jest.requireActual("@/lib/access/connector-route"),
	withConnectorAccess: (_a: string, handler: unknown) => handler,
	withConnectorAudit: (handler: unknown) => handler,
}));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));
jest.mock("@/lib/telemetry-source-crud", () => ({
	healthCheckTelemetrySource: jest.fn(),
	validateTelemetrySourceAISignal: jest.fn(),
}));
jest.mock("@/lib/platform/connectors/memory/crud", () => ({ healthCheckMemoryConnector: jest.fn(), isMemoryConnectorId: () => false }));
jest.mock("@/lib/platform/connectors/scanner/crud", () => ({ healthCheckScannerConnector: jest.fn(), isScannerConnectorId: () => false }));
jest.mock("@/lib/platform/connectors/documents/crud", () => ({ healthCheckDocumentConnector: jest.fn() }));
jest.mock("@/lib/platform/connectors/documents/descriptors", () => ({ isDocumentConnectorId: () => false }));
jest.mock("@/lib/platform/connectors/pull/families", () => ({ familyForId: () => null, testPullConnector: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigById: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { POST } from "@/app/api/connectors/[id]/health/route";
import { getCurrentUser } from "@/lib/session";
import { getDBConfigById } from "@/lib/db-config";
import { dataCollector } from "@/lib/platform/common";
import { healthCheckTelemetrySource } from "@/lib/telemetry-source-crud";

const user = getCurrentUser as jest.Mock;
const loadConfig = getDBConfigById as jest.Mock;
const ping = dataCollector as jest.Mock;

const call = (id: string) => POST({} as Request, { params: Promise.resolve({ id }) });

beforeEach(() => {
	jest.clearAllMocks();
	user.mockResolvedValue({ id: "u1" });
});

describe("POST /api/connectors/database:<id>/health", () => {
	it("pings the row's own configuration, not the active one", async () => {
		loadConfig.mockResolvedValue({ id: "db-2", host: "https://other.example", port: "8443" });
		ping.mockResolvedValue({ err: null, data: true });
		const response = await call("database:db-2");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.health.ok).toBe(true);
		expect(loadConfig).toHaveBeenCalledWith({ id: "db-2" });
		expect(ping).toHaveBeenCalledWith({}, "ping", "db-2");
		expect(healthCheckTelemetrySource).not.toHaveBeenCalled();
	});

	it("reports that row's failure", async () => {
		loadConfig.mockResolvedValue({ id: "db-3" });
		ping.mockResolvedValue({ err: "Connection refused", data: false });
		const body = await (await call("database:db-3")).json();
		expect(body.health).toMatchObject({ ok: false, message: "Connection refused" });
	});

	it("refuses a config the caller cannot see (another project or organization)", async () => {
		loadConfig.mockResolvedValue(null);
		const response = await call("database:someone-elses");
		expect(response.status).toBe(404);
		expect(ping).not.toHaveBeenCalled();
	});

	it("refuses a malformed id without looking anything up", async () => {
		const response = await call("database:../../x");
		expect(response.status).toBe(404);
		expect(loadConfig).not.toHaveBeenCalled();
		expect(ping).not.toHaveBeenCalled();
	});

	it("needs a signed-in member", async () => {
		user.mockResolvedValue(null);
		const response = await call("database:db-2");
		expect(response.status).toBe(401);
		expect(ping).not.toHaveBeenCalled();
	});
});
