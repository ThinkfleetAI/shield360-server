/**
 * @jest-environment node
 *
 * SHIELD: connector permissions — connectors hold third-party credentials.
 * Every connector route checks the caller's role: reading connectors needs
 * connector.read, adding, changing, testing, removing and binding them needs
 * connector.manage, and the routing summary every member's views read needs
 * only db_config.read (without any connector's settings). Every change is
 * audited, never with the request body.
 */

let principal: Record<string, unknown> | null = null;

jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return {
		...actual,
		currentPrincipal: jest.fn(async () => principal),
		hasPermission: jest.fn(async (wanted: string) =>
			!!principal && actual.allows(principal.permissions as Set<string>, wanted)
		),
	};
});
jest.mock("@/lib/session", () => ({
	getCurrentUser: jest.fn(async () => (principal ? { id: principal.userId, email: "someone@acme.test" } : null)),
}));
jest.mock("@/lib/modules/enforcement", () => ({
	...jest.requireActual("@/lib/modules/enforcement"),
	refuseMissingModule: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/demo/read-only", () => ({
	...jest.requireActual("@/lib/demo/read-only"),
	refuseDemoChange: jest.fn(async () => null),
	withDemoReadOnly: (handler: unknown) => handler,
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ userId: "u1", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org-1" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "proj-1" })),
}));
jest.mock("@/lib/platform/connectors/instances", () => ({
	listProjectConnectorInstances: jest.fn(async () => [
		{ id: "database:db-1", type: "clickhouse", category: "datasource", name: "Default DB", environment: "production", signals: "traces,logs,metrics", isDefault: true, config: "{\"host\":\"ch.internal\"}", secretRef: "vault-1" },
		{ id: "spend:1", type: "openai_costs", category: "spend", name: "OpenAI", environment: "production", config: "{\"orgId\":\"org-secret\"}", secretRef: "vault-2" },
	]),
}));
jest.mock("@/lib/platform/connectors/catalog", () => ({
	availableConnectorTypeDescriptors: jest.fn(() => [{ type: "openai_costs", displayName: "OpenAI costs", category: "spend" }]),
}));
jest.mock("@/lib/platform/connectors/icons", () => ({ connectorIconPath: (type: string) => `/images/connectors/${type}.svg` }));
jest.mock("@/lib/platform/connectors/memory/crud", () => ({
	createMemoryConnector: jest.fn(async (body: Record<string, unknown>) => ({ id: "memory:new", name: body.name, type: "memmesh" })),
	updateMemoryConnector: jest.fn(async (id: string) => ({ id })),
	deleteMemoryConnector: jest.fn(async (id: string) => ({ id })),
	healthCheckMemoryConnector: jest.fn(async () => ({ ok: true })),
	isMemoryConnectorType: (type: string) => type === "memmesh",
	isMemoryConnectorId: (id: string) => String(id).startsWith("memory:"),
}));
jest.mock("@/lib/platform/connectors/scanner/crud", () => ({
	createScannerConnector: jest.fn(),
	updateScannerConnector: jest.fn(),
	deleteScannerConnector: jest.fn(),
	healthCheckScannerConnector: jest.fn(),
	isScannerConnectorType: () => false,
	isScannerConnectorId: () => false,
}));
jest.mock("@/lib/platform/connectors/documents/crud", () => ({
	createDocumentConnector: jest.fn(),
	updateDocumentConnector: jest.fn(),
	deleteDocumentConnector: jest.fn(),
	healthCheckDocumentConnector: jest.fn(),
}));
jest.mock("@/lib/platform/connectors/documents/descriptors", () => ({
	isDocumentConnectorType: () => false,
	isDocumentConnectorId: () => false,
}));
jest.mock("@/lib/platform/connectors/pull/families", () => ({ familyFor: () => null, familyForId: () => null, testPullConnector: jest.fn() }));
jest.mock("@/helpers/server/connector-analytics", () => ({
	fireConnectorCreateTelemetry: jest.fn(),
	fireSignalRoutingChangedTelemetry: jest.fn(),
	clearedRoutingSourceId: () => "",
}));
jest.mock("@/lib/telemetry-source-crud", () => ({
	createTelemetrySource: jest.fn(),
	updateTelemetrySource: jest.fn(),
	listTelemetrySources: jest.fn(async () => [
		{ id: "src-1", name: "Datadog", type: "datadog", signals: "logs", environment: "production", isDefault: false, settings: "{\"site\":\"datadoghq.eu\",\"headers\":{\"x-api-key\":\"leak\"}}", hasSecret: true },
	]),
	listTelemetrySourceBindings: jest.fn(async () => [{ signal: "logs", sourceId: "src-1" }]),
	setTelemetrySourceBinding: jest.fn(async (signal: unknown, sourceId: string) => ({ signal, sourceId })),
	deleteTelemetrySourceBinding: jest.fn(async (signal: unknown) => ({ signal })),
	resolveProjectSignalCapabilities: jest.fn(async () => ({ logs: { supported: true } })),
	availableSourceTypes: jest.fn(() => []),
	availableSourceTypeDescriptors: jest.fn(() => []),
	healthCheckTelemetrySource: jest.fn(async () => ({ ok: true })),
	validateTelemetrySourceAISignal: jest.fn(async () => ({ ok: true })),
	// Project-scoped like the real one: a source of another project is not found.
	deleteTelemetrySource: jest.fn(async (id: string) => {
		if (id !== "src-1") throw new Error("Telemetry source not found");
		return { id };
	}),
}));
jest.mock("@/lib/project-environment", () => ({
	listProjectEnvironments: jest.fn(async () => [{ name: "production" }]),
	createProjectEnvironment: jest.fn(async (name: unknown) => ({ name })),
}));

import { NextRequest } from "next/server";
import { PROVIDER_PERMISSIONS, systemRole } from "@/lib/rbac/catalog";
import { writeAuditEvent } from "@/lib/audit/record";
import { createMemoryConnector, deleteMemoryConnector, updateMemoryConnector } from "@/lib/platform/connectors/memory/crud";
import { deleteTelemetrySource, setTelemetrySourceBinding } from "@/lib/telemetry-source-crud";
import { createProjectEnvironment } from "@/lib/project-environment";
import { GET as LIST, POST as CREATE } from "@/app/api/connectors/route";
import { PATCH as UPDATE, DELETE as REMOVE } from "@/app/api/connectors/[id]/route";
import { POST as TEST } from "@/app/api/connectors/[id]/health/route";
import { GET as BINDINGS, PUT as BIND, DELETE as UNBIND } from "@/app/api/connectors/bindings/route";
import { GET as TYPES } from "@/app/api/connectors/types/route";
import { GET as SOURCES } from "@/app/api/telemetry-source/route";
import { GET as SOURCE_BINDINGS, PUT as SOURCE_BIND } from "@/app/api/telemetry-source/binding/route";
import { DELETE as SOURCE_REMOVE } from "@/app/api/telemetry-source/[id]/route";
import { GET as ENVIRONMENTS, POST as ADD_ENVIRONMENT } from "@/app/api/project/environment/route";
import { CONNECTOR_ACCESS_KEYS, connectorSummary, isConnectorId } from "@/lib/access/connector-route";

const as = (roleKey: string, permissions?: string[]) => {
	principal = {
		kind: "user",
		userId: "u1",
		organisationId: "org-1",
		roleKey,
		permissions: new Set(permissions ?? systemRole(roleKey)!.permissions),
	};
};
const anonymous = () => {
	principal = null;
};

const SECRET = "sk-live-do-not-log-0123456789";

type Handler = (request: any, context?: any) => Promise<Response>;
const call = (handler: unknown, method: string, path: string, body?: unknown, params?: Record<string, string>) =>
	(handler as Handler)(
		new NextRequest(`http://x${path}`, {
			method,
			headers: { "content-type": "application/json" },
			...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
		}),
		{ params: Promise.resolve(params || {}) }
	);

const createBody = { category: "memory", type: "memmesh", name: "Team memory", credentials: { apiKey: SECRET } };

beforeEach(() => {
	jest.clearAllMocks();
	as("owner");
});

describe("the permission each connector action needs", () => {
	it("reads need connector.read, every change connector.manage, the summary db_config.read", () => {
		expect(CONNECTOR_ACCESS_KEYS).toEqual({
			read: "connector.read",
			summary: "db_config.read",
			create: "connector.manage",
			update: "connector.manage",
			delete: "connector.manage",
			test: "connector.manage",
			bind: "connector.manage",
		});
	});

	it("is granted to the right built-in roles", () => {
		for (const role of ["admin", "analyst", "security", "finance"]) {
			expect(systemRole(role)!.permissions).toContain("connector.read");
		}
		expect(systemRole("admin")!.permissions).toContain("connector.manage");
		expect(systemRole("owner")!.permissions).toEqual(["*"]);
		for (const role of ["analyst", "security", "finance", "member", "viewer", "compliance", "auditor", "provider"]) {
			expect(systemRole(role)!.permissions).not.toContain("connector.manage");
		}
		expect(PROVIDER_PERMISSIONS).not.toContain("connector.read");
		expect(PROVIDER_PERMISSIONS).not.toContain("connector.manage");
	});
});

describe("refusals", () => {
	const writes: Array<[string, () => Promise<Response>]> = [
		["POST /api/connectors", () => call(CREATE, "POST", "/api/connectors", createBody)],
		["PATCH /api/connectors/[id]", () => call(UPDATE, "PATCH", "/api/connectors/memory:m1", { name: "x" }, { id: "memory:m1" })],
		["DELETE /api/connectors/[id]", () => call(REMOVE, "DELETE", "/api/connectors/memory:m1", undefined, { id: "memory:m1" })],
		["POST /api/connectors/[id]/health", () => call(TEST, "POST", "/api/connectors/memory:m1/health", undefined, { id: "memory:m1" })],
		["PUT /api/connectors/bindings", () => call(BIND, "PUT", "/api/connectors/bindings", { signal: "logs", connectorId: "src-1" })],
		["DELETE /api/connectors/bindings", () => call(UNBIND, "DELETE", "/api/connectors/bindings?signal=logs")],
		["PUT /api/telemetry-source/binding", () => call(SOURCE_BIND, "PUT", "/api/telemetry-source/binding", { signal: "logs", sourceId: "src-1" })],
		["DELETE /api/telemetry-source/[id]", () => call(SOURCE_REMOVE, "DELETE", "/api/telemetry-source/src-1", undefined, { id: "src-1" })],
		["POST /api/project/environment", () => call(ADD_ENVIRONMENT, "POST", "/api/project/environment", { name: "staging" })],
	];
	const reads: Array<[string, () => Promise<Response>]> = [
		["GET /api/connectors/bindings", () => call(BINDINGS, "GET", "/api/connectors/bindings")],
	];
	const summaries: Array<[string, () => Promise<Response>]> = [
		["GET /api/connectors", () => call(LIST, "GET", "/api/connectors")],
		["GET /api/connectors/types", () => call(TYPES, "GET", "/api/connectors/types")],
		["GET /api/telemetry-source", () => call(SOURCES, "GET", "/api/telemetry-source")],
		["GET /api/telemetry-source/binding", () => call(SOURCE_BINDINGS, "GET", "/api/telemetry-source/binding")],
		["GET /api/project/environment", () => call(ENVIRONMENTS, "GET", "/api/project/environment")],
	];

	it.each([...writes, ...reads, ...summaries])("%s refuses an unauthenticated caller", async (_name, run) => {
		anonymous();
		expect((await run()).status).toBe(401);
	});

	it.each(writes)("%s refuses a member without connector.manage", async (_name, run) => {
		for (const role of ["member", "viewer", "analyst", "security", "finance", "compliance"]) {
			as(role);
			const response = await run();
			expect(response.status).toBe(403);
		}
		expect(createMemoryConnector).not.toHaveBeenCalled();
		expect(updateMemoryConnector).not.toHaveBeenCalled();
		expect(deleteMemoryConnector).not.toHaveBeenCalled();
		expect(setTelemetrySourceBinding).not.toHaveBeenCalled();
		expect(deleteTelemetrySource).not.toHaveBeenCalled();
		expect(createProjectEnvironment).not.toHaveBeenCalled();
	});

	it.each(writes)("%s refuses a managed-service provider session", async (_name, run) => {
		as("provider", PROVIDER_PERMISSIONS);
		expect((await run()).status).toBe(403);
	});

	it.each(reads)("%s refuses a member without connector.read", async (_name, run) => {
		as("member");
		expect((await run()).status).toBe(403);
		as("provider", PROVIDER_PERMISSIONS);
		expect((await run()).status).toBe(403);
	});

	it.each([...writes, ...reads])("%s refuses a custom role that grants nothing about connectors", async (_name, run) => {
		as("custom", ["metrics.read", "dashboard.read"]);
		expect((await run()).status).toBe(403);
	});
});

describe("what is allowed", () => {
	it("an Administrator and an Owner manage connectors", async () => {
		for (const role of ["admin", "owner"]) {
			as(role);
			expect((await call(CREATE, "POST", "/api/connectors", createBody)).status).toBe(200);
			expect((await call(UPDATE, "PATCH", "/api/connectors/memory:m1", { name: "x" }, { id: "memory:m1" })).status).toBe(200);
			expect((await call(REMOVE, "DELETE", "/api/connectors/memory:m1", undefined, { id: "memory:m1" })).status).toBe(200);
			expect((await call(TEST, "POST", "/api/connectors/memory:m1/health", undefined, { id: "memory:m1" })).status).toBe(200);
			expect((await call(BIND, "PUT", "/api/connectors/bindings", { signal: "logs", connectorId: "src-1" })).status).toBe(200);
			expect((await call(ADD_ENVIRONMENT, "POST", "/api/project/environment", { name: "staging" })).status).toBe(200);
		}
	});

	it("roles that see integrations read connectors and their settings", async () => {
		for (const role of ["analyst", "security", "finance", "admin"]) {
			as(role);
			const body = await (await call(LIST, "GET", "/api/connectors")).json();
			expect(body.connectors.map((c: { type: string }) => c.type)).toEqual(["clickhouse", "openai_costs"]);
			expect((await call(BINDINGS, "GET", "/api/connectors/bindings")).status).toBe(200);
			// SHIELD: the page disables changes for everyone but an Administrator (and Owner).
			expect(body.canManage).toBe(role === "admin");
		}
	});

	it("a member sees the data sources by name and signal, never a connector's settings or credential reference", async () => {
		as("member");
		const list = await call(LIST, "GET", "/api/connectors");
		expect(list.status).toBe(200);
		const body = await list.json();
		expect(body.connectors).toEqual([
			expect.objectContaining({ id: "database:db-1", type: "clickhouse", name: "Default DB", signals: "traces,logs,metrics" }),
		]);
		expect(body.availableTypeDescriptors).toEqual([]);
		expect(body.dataStore.editable).toBe(false);
		expect(body.canManage).toBe(false);
		const text = JSON.stringify(body);
		expect(text).not.toContain("ch.internal");
		expect(text).not.toContain("org-secret");
		expect(text).not.toContain("vault-");

		const sources = await (await call(SOURCES, "GET", "/api/telemetry-source")).json();
		expect(sources.sources).toEqual([{ id: "src-1", name: "Datadog", type: "datadog", category: "datasource", signals: "logs", environment: "production", isDefault: false }]);
		expect(sources.signalCapabilities).toEqual({ logs: { supported: true } });
		expect(JSON.stringify(sources)).not.toContain("leak");

		expect((await call(SOURCE_BINDINGS, "GET", "/api/telemetry-source/binding")).status).toBe(200);
		expect((await call(TYPES, "GET", "/api/connectors/types")).status).toBe(200);
		expect((await call(ENVIRONMENTS, "GET", "/api/project/environment")).status).toBe(200);
	});

	it("a reader with connector.read gets a source's settings", async () => {
		as("analyst");
		const sources = await (await call(SOURCES, "GET", "/api/telemetry-source")).json();
		expect(sources.sources[0].settings).toBeDefined();
	});
});

describe("scoping and input", () => {
	it("another project's connector is not found and nothing is removed", async () => {
		const response = await call(SOURCE_REMOVE, "DELETE", "/api/telemetry-source/src-other", undefined, { id: "src-other" });
		expect(response.status).toBe(400);
		expect(await response.json()).toContain("not found");
		const viaConnectors = await call(REMOVE, "DELETE", "/api/connectors/telemetry:src-other", undefined, { id: "telemetry:src-other" });
		expect(viaConnectors.status).toBe(400);
	});

	it.each([
		["POST /api/connectors", () => call(CREATE, "POST", "/api/connectors", "{not json")],
		["POST /api/connectors (array)", () => call(CREATE, "POST", "/api/connectors", [1, 2])],
		["POST /api/connectors (bad id)", () => call(CREATE, "POST", "/api/connectors", { ...createBody, id: "../x" })],
		["PATCH /api/connectors/[id]", () => call(UPDATE, "PATCH", "/api/connectors/memory:m1", "{not json", { id: "memory:m1" })],
		["PATCH /api/connectors/[id] (bad id)", () => call(UPDATE, "PATCH", "/api/connectors/x", { name: "x" }, { id: "memory:../m1" })],
		["DELETE /api/connectors/[id] (bad id)", () => call(REMOVE, "DELETE", "/api/connectors/x", undefined, { id: "a b" })],
		["POST /api/connectors/[id]/health (bad id)", () => call(TEST, "POST", "/api/connectors/x/health", undefined, { id: "a/b" })],
		["PUT /api/connectors/bindings", () => call(BIND, "PUT", "/api/connectors/bindings", "{not json")],
		["PUT /api/connectors/bindings (bad id)", () => call(BIND, "PUT", "/api/connectors/bindings", { signal: "logs", connectorId: { $ne: 1 } })],
		["DELETE /api/connectors/bindings (no signal)", () => call(UNBIND, "DELETE", "/api/connectors/bindings")],
		["PUT /api/telemetry-source/binding (bad id)", () => call(SOURCE_BIND, "PUT", "/api/telemetry-source/binding", { signal: "logs", sourceId: "../x" })],
		["POST /api/project/environment", () => call(ADD_ENVIRONMENT, "POST", "/api/project/environment", "{not json")],
	])("%s answers 400 for malformed input", async (_name, run) => {
		expect((await run()).status).toBe(400);
		expect(createMemoryConnector).not.toHaveBeenCalled();
		expect(setTelemetrySourceBinding).not.toHaveBeenCalled();
		expect(createProjectEnvironment).not.toHaveBeenCalled();
	});

	it("accepts the id shapes connectors use", () => {
		for (const id of ["memory:clx1", "telemetry:abc", "database:cfg_1", "builtin:cfg-1", "spend:1", "src-1"]) {
			expect(isConnectorId(id)).toBe(true);
		}
		for (const id of ["", "../x", "a/b", "a b", ":x", 42, null, "x".repeat(200)]) {
			expect(isConnectorId(id)).toBe(false);
		}
	});

	it("a summary carries no settings", () => {
		expect(connectorSummary({ id: "a", name: "b", type: "c", settings: "{}", config: "{}", secretRef: "s" })).toEqual({
			id: "a",
			name: "b",
			type: "c",
			category: "datasource",
			environment: undefined,
			signals: undefined,
			isDefault: undefined,
		});
	});
});

describe("audit", () => {
	const recorded = () => (writeAuditEvent as jest.Mock).mock.calls.map((args) => args[0]);

	it("records every change, refused ones included, and never a credential", async () => {
		await call(CREATE, "POST", "/api/connectors", createBody);
		await call(UPDATE, "PATCH", "/api/connectors/memory:m1", { credentials: { apiKey: SECRET } }, { id: "memory:m1" });
		await call(REMOVE, "DELETE", "/api/connectors/memory:m1", undefined, { id: "memory:m1" });
		await call(BIND, "PUT", "/api/connectors/bindings", { signal: "logs", connectorId: "src-1" });
		as("member");
		await call(CREATE, "POST", "/api/connectors", createBody);

		const events = recorded();
		expect(events.map((e) => [e.action, e.outcome])).toEqual([
			["connectors.create", "success"],
			["connectors.update", "success"],
			["connectors.delete", "success"],
			["connectors.bindings.update", "success"],
			["connectors.create", "denied"],
		]);
		expect(events[1]).toMatchObject({ targetType: "connectors", targetId: "memory:m1" });
		const everything = JSON.stringify((writeAuditEvent as jest.Mock).mock.calls);
		expect(everything).not.toContain(SECRET);
		expect(everything).not.toContain("apiKey");
	});

	it("does not record reads", async () => {
		await call(LIST, "GET", "/api/connectors");
		await call(BINDINGS, "GET", "/api/connectors/bindings");
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});
});
