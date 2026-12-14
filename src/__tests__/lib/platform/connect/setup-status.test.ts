/**
 * SHIELD: the setup page's live state. Each fact is read in the caller's own
 * tenant, only when the role reaches that area, and a read that fails comes
 * back null rather than as nothing there.
 */
const mockOwn = jest.fn();
const mockShared = jest.fn();
const mockDevices = jest.fn();
const mockEdge = jest.fn();
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: (...a: unknown[]) => mockOwn(...a),
	intelligenceDataCollector: (...a: unknown[]) => mockShared(...a),
}));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	listCollectorDevices: (...a: unknown[]) => mockDevices(...a),
	deviceKindOf: (kind: unknown) => kind || "machine",
}));
jest.mock("@/lib/platform/edge/store", () => ({ listEdgeInstances: (...a: unknown[]) => mockEdge(...a) }));
// SHIELD: install everything — the other layers.
const mockControllers = jest.fn();
const mockHosts = jest.fn();
const mockBrowser = jest.fn();
const mockFeed = jest.fn();
const mockAutoPatch = jest.fn();
let mockControllerProduct = true;
jest.mock("@/lib/platform/controller", () => ({ getControllerInstances: (...a: unknown[]) => mockControllers(...a) }));
jest.mock("@/lib/platform/controller/product", () => ({ isControllerProductEnabled: () => mockControllerProduct }));
jest.mock("@/lib/platform/host-agent/store", () => ({ countHosts: (...a: unknown[]) => mockHosts(...a) }));
jest.mock("@/lib/platform/browser-rum/store", () => ({ keyUsage: (...a: unknown[]) => mockBrowser(...a) }));
jest.mock("@/lib/security/patch-feed/store", () => ({ newestFeedVersion: (...a: unknown[]) => mockFeed(...a) }));
jest.mock("@/lib/security/rasp/defaults", () => ({ getAutoPatch: (...a: unknown[]) => mockAutoPatch(...a) }));

import { readSetupFacts, setupStateQueries } from "@/lib/platform/connect/setup-status";

const now = new Date("2026-11-07T12:00:00Z");
const everything = () => true;
const recent = "2026-11-07T11:00:00Z";

const NO_LAYERS = {
	controllerHosts: null,
	controllerReporting: null,
	controllerAvailable: true,
	hostAgents: null,
	hostAgentsReporting: null,
	browserKeys: null,
	browserKeysUsed: null,
	codingAgentSessions: null,
	patchFeed: null,
	patchFeedRead: false,
	autoPatch: null,
};

beforeEach(() => {
	mockControllerProduct = true;
	mockControllers.mockReset().mockResolvedValue({ data: [{ computed_status: "active" }, { computed_status: "inactive" }] });
	mockHosts.mockReset().mockResolvedValue({ enrolled: 3, reporting: 2 });
	mockBrowser.mockReset().mockResolvedValue({ keys: 2, used: 1 });
	mockFeed.mockReset().mockResolvedValue({ version: "2026.11.30", publishedAt: new Date("2026-11-30T00:00:00Z") });
	mockAutoPatch.mockReset().mockResolvedValue({ mode: "monitor", updatedAt: null });
	mockOwn.mockReset().mockImplementation(async ({ query }: { query: string }) => (query.includes("coding_agent.session") ? { data: [{ total: "4" }] } : { data: [{ app: "orders-api" }, { app: "billing" }] }));
	mockShared.mockReset().mockImplementation(async ({ query }: { query: string }) => (query.includes("guard_heartbeats") ? { data: [{ app: "orders-api", last: "2026-11-07 11:58:00" }, { app: "search", last: "2026-11-07 11:58:00" }] } : { data: [{ total: "2" }] }));
	mockDevices.mockReset().mockResolvedValue([
		{ kind: "machine", lastSeenAt: recent, revokedAt: null },
		{ kind: "machine", lastSeenAt: "2026-10-01T00:00:00Z", revokedAt: null },
		{ kind: "machine", lastSeenAt: recent, revokedAt: recent },
		{ kind: "browser", lastSeenAt: recent, revokedAt: null },
	]);
	mockEdge.mockReset().mockResolvedValue([{ status: "active" }, { status: "stale" }, { status: "revoked" }]);
});

it("scopes the collector table to the tenant and bounds both windows", () => {
	const q = setupStateQueries("cfg_1", now);
	expect(q.raspApps).toContain("database_config_id = 'cfg_1'");
	expect(q.raspApps).toContain("2026-10-08");
	expect(q.apps).toContain("FROM otel_traces");
	expect(q.apps).toContain("2026-10-31");
	expect(q.apps).toContain("LIMIT 500");
});

it("reads every fact from the caller's tenant, counting computers and live Edge only", async () => {
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toEqual({
		apps: 3,
		raspApps: 2,
		edgeEnrolled: 2,
		edgeActive: 1,
		computersEnrolled: 2,
		computersReporting: 1,
		controllerHosts: 2,
		controllerReporting: 1,
		controllerAvailable: true,
		hostAgents: 3,
		hostAgentsReporting: 2,
		browserKeys: 2,
		browserKeysUsed: 1,
		codingAgentSessions: 4,
		patchFeed: { version: "2026.11.30", publishedAt: "2026-11-30T00:00:00.000Z" },
		patchFeedRead: true,
		autoPatch: "monitor",
	});
	for (const call of [...mockOwn.mock.calls, ...mockShared.mock.calls]) expect(call[2]).toBe("cfg_1");
	expect(mockDevices).toHaveBeenCalledWith("cfg_1");
	expect(mockEdge.mock.calls[0][0]).toBe("cfg_1");
	// SHIELD: install everything — every layer read in the caller's own tenant.
	expect(mockControllers).toHaveBeenCalledWith("cfg_1");
	expect(mockHosts.mock.calls[0][0]).toBe("cfg_1");
	expect(mockBrowser.mock.calls[0][0]).toEqual({ databaseConfigId: "cfg_1" });
	expect(mockAutoPatch).toHaveBeenCalledWith("cfg_1");
});

it("does not read an area the role does not reach", async () => {
	await expect(readSetupFacts("cfg_1", () => false, now)).resolves.toEqual({
		apps: null,
		raspApps: null,
		edgeEnrolled: null,
		edgeActive: null,
		computersEnrolled: null,
		computersReporting: null,
		...NO_LAYERS,
	});
	expect(mockOwn).not.toHaveBeenCalled();
	for (const read of [mockControllers, mockHosts, mockBrowser, mockFeed, mockAutoPatch]) expect(read).not.toHaveBeenCalled();
	expect(mockShared).not.toHaveBeenCalled();
	expect(mockDevices).not.toHaveBeenCalled();
	expect(mockEdge).not.toHaveBeenCalled();
});

it("gates each area by its own permission", async () => {
	const facts = await readSetupFacts("cfg_1", (access) => access === "collector.read", now);
	expect(facts).toMatchObject({ apps: null, raspApps: null, computersEnrolled: 2, edgeEnrolled: 2 });
});

it("reports a failed read as unknown, not as nothing there", async () => {
	mockOwn.mockResolvedValue({ err: "boom" });
	mockShared.mockImplementation(async ({ query }: { query: string }) => (query.includes("guard_heartbeats") ? { data: [] } : { err: "boom" }));
	mockDevices.mockRejectedValue(new Error("boom"));
	mockEdge.mockRejectedValue(new Error("boom"));
	mockControllers.mockResolvedValue({ err: "boom" });
	mockHosts.mockRejectedValue(new Error("boom"));
	mockBrowser.mockRejectedValue(new Error("boom"));
	mockFeed.mockRejectedValue(new Error("boom"));
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toEqual({
		apps: null,
		raspApps: null,
		edgeEnrolled: null,
		edgeActive: null,
		computersEnrolled: null,
		computersReporting: null,
		...NO_LAYERS,
	});
});

it("reads a table that does not exist yet as nothing arrived", async () => {
	mockOwn.mockResolvedValue({ err: "Table otel_traces doesn't exist" });
	mockShared.mockImplementation(async ({ query }: { query: string }) => (query.includes("guard_heartbeats") ? { data: [] } : { err: "UNKNOWN_TABLE" }));
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toMatchObject({ apps: 0, raspApps: 0 });
});

it("still counts a heartbeat when the trace read fails", async () => {
	mockOwn.mockRejectedValue(new Error("boom"));
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toMatchObject({ apps: 2 });
});

// SHIELD: install everything — each layer by its own page's permission.
it("gates each install layer by the permission its own page checks", async () => {
	const only = (key: string) => (access: string) => access === key;
	await expect(readSetupFacts("cfg_1", only("controller.read"), now)).resolves.toMatchObject({ controllerHosts: 2, hostAgents: null, browserKeys: null, codingAgentSessions: null, patchFeedRead: false });
	await expect(readSetupFacts("cfg_1", only("api_key.read"), now)).resolves.toMatchObject({ browserKeys: 2, browserKeysUsed: 1, controllerHosts: null });
	await expect(readSetupFacts("cfg_1", only("coding_agents.read"), now)).resolves.toMatchObject({ codingAgentSessions: 4, apps: null });
	await expect(readSetupFacts("cfg_1", only("collector.read"), now)).resolves.toMatchObject({ hostAgents: 3, hostAgentsReporting: 2 });
	await expect(readSetupFacts("cfg_1", only("compliance.dataprotection.view"), now)).resolves.toMatchObject({ patchFeedRead: true, autoPatch: "monitor" });
});

it("does not read controllers where the edition has none", async () => {
	mockControllerProduct = false;
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toMatchObject({ controllerAvailable: false, controllerHosts: null });
	expect(mockControllers).not.toHaveBeenCalled();
});

it("counts coding-agent sessions in the tenant's own traces, over a bounded window", () => {
	const q = setupStateQueries("cfg_1", now);
	expect(q.codingSessions).toContain("FROM otel_traces");
	expect(q.codingSessions).toContain("SpanName = 'coding_agent.session'");
	expect(q.codingSessions).toContain("2026-10-31");
});

it("reports no feed as nothing there, not as unknown", async () => {
	mockFeed.mockResolvedValue(null);
	await expect(readSetupFacts("cfg_1", everything, now)).resolves.toMatchObject({ patchFeed: null, patchFeedRead: true });
});
