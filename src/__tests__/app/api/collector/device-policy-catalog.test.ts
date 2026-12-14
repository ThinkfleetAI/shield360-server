/**
 * @jest-environment node
 */
// SHIELD: AI catalog — the device policy carries what collectors match AI by,
// built from the machine's own environment only.
// SHIELD: collector protection — no rules, decoys off.
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn(async () => ({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null })) }));
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({
		tenantId,
		organisationId: "org-1",
		settings: { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: false, maskPii: true },
		contentCapture: "metadata_only",
	})),
}));
jest.mock("@/lib/platform/collector/enrollment", () => {
	const actual = jest.requireActual("@/lib/platform/collector/enrollment");
	return { ...actual, authenticateCollector: jest.fn() };
});
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getCollectorPolicy: jest.fn(),
	getGuardFingerprintKey: jest.fn(),
}));
jest.mock("@/lib/platform/collector/overrides", () => ({
	...jest.requireActual("@/lib/platform/collector/overrides"),
	collectionLookupCached: jest.fn(),
}));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({
	...jest.requireActual("@/lib/platform/governance/approved-models-policy"),
	getApprovedModelsPolicy: jest.fn(),
}));
jest.mock("@/lib/platform/analyst/classify/overrides", () => ({
	...jest.requireActual("@/lib/platform/analyst/classify/overrides"),
	catalogOverrides: jest.fn(),
}));
jest.mock("@/lib/platform/collector/ai-endpoints-store", () => ({
	getAiEndpoints: jest.fn(),
	saveAiEndpoints: jest.fn(),
}));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import { GET as DEVICE_POLICY } from "@/app/api/collector/device/policy/route";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { catalogOverrides } from "@/lib/platform/analyst/classify/overrides";
import { getAiEndpoints } from "@/lib/platform/collector/ai-endpoints-store";

class TestResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const EVERYTHING = { browsing: "full", network: "fingerprints", contentCapture: "full" } as const;

function request(query = "", token: string | null = "t") {
	return {
		url: `http://localhost/api/collector/device/policy?hostname=mac-1${query}`,
		headers: { get: (k: string) => (k.toLowerCase() === COLLECTOR_TOKEN_HEADER.toLowerCase() ? token : null) },
	} as unknown as Request;
}

// Two environments' data; the machine belongs to db-1.
const ADDITIONS: Record<string, unknown> = {
	"db-1": { apps: { "Acme Assistant": "acme" }, domains: { "acme-ai.example": { vendor: "acme", category: "chat" } }, mcpServers: [] },
	"db-2": { apps: { "Other Org App": "other" }, domains: { "other-ai.example": { vendor: "other", category: "chat" } }, mcpServers: [] },
};
const ENDPOINTS: Record<string, unknown> = {
	"db-1": [{ host: "contoso.openai.azure.com", provider: "azure-openai" }],
	"db-2": [{ host: "fabrikam.openai.azure.com", provider: "azure-openai" }],
};

type Catalog = {
	version: string;
	unchanged?: boolean;
	providers?: { host: string }[];
	apps?: { name: string }[];
	webServices?: { name: string }[];
	endpoints?: { host: string }[];
};

beforeEach(() => {
	jest.clearAllMocks();
	(collectionLookupCached as jest.Mock).mockResolvedValue({ org: EVERYTHING, narrowed: false, forPeople: () => EVERYTHING });
	(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", netObserve: true, fingerprintKeys: false });
	(catalogOverrides as jest.Mock).mockImplementation(async (id: string) => ADDITIONS[id]);
	(getAiEndpoints as jest.Mock).mockImplementation(async (id: string) => ENDPOINTS[id]);
});

describe("GET /api/collector/device/policy — aiCatalog", () => {
	it("is not given to a request without a valid collector token", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await DEVICE_POLICY(request("", null))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(catalogOverrides).not.toHaveBeenCalled();
		expect(getAiEndpoints).not.toHaveBeenCalled();
	});

	it("carries the catalog with the machine's own environment's additions and endpoints, and no other's", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "mac-1" });
		const res = (await DEVICE_POLICY(request())) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const body = (await res.json()) as { aiCatalog: Catalog; version: string };
		expect(catalogOverrides).toHaveBeenCalledWith("db-1");
		expect(getAiEndpoints).toHaveBeenCalledWith("db-1");
		expect(catalogOverrides).not.toHaveBeenCalledWith("db-2");

		const c = body.aiCatalog;
		expect(c.version).toMatch(/^[0-9a-f]{16}$/);
		const hosts = (c.providers ?? []).map((p) => p.host);
		expect(hosts).toEqual(expect.arrayContaining(["api.openai.com", "chatgpt.com", "acme-ai.example"]));
		expect((c.apps ?? []).map((a) => a.name)).toContain("Acme Assistant");
		expect(c.endpoints).toEqual([{ host: "contoso.openai.azure.com", provider: "azure-openai" }]);

		const text = JSON.stringify(c);
		for (const foreign of ["Other Org App", "other-ai.example", "fabrikam.openai.azure.com"]) expect(text).not.toContain(foreign);
		// The catalog does not move the enforcement policy's version.
		expect(body.version).toMatch(/^[0-9a-f]{16}$/);
	});

	it("answers a machine that already holds the catalog with its version alone", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "mac-1" });
		const first = (await DEVICE_POLICY(request())) as unknown as TestResponse;
		const { aiCatalog, version } = (await first.json()) as { aiCatalog: Catalog; version: string };
		const again = (await DEVICE_POLICY(request(`&catalog=${aiCatalog.version}`))) as unknown as TestResponse;
		const body = (await again.json()) as { aiCatalog: Catalog; version: string };
		expect(body.aiCatalog).toEqual({ version: aiCatalog.version, unchanged: true });
		expect(body.version).toBe(version);
	});

	// SHIELD: custom AI hosts — the organisation's own AI sites reach the extension
	// through aiHosts, alongside the collector's catalog, not instead of it.
	it("carries the organization's own AI sites in aiHosts next to the catalog", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "mac-1" });
		(getCollectorPolicy as jest.Mock).mockResolvedValue({
			browsing: "off",
			netObserve: true,
			fingerprintKeys: false,
			customAiHosts: [{ host: "ai.corp.example.com", action: "warn" }],
		});
		const res = (await DEVICE_POLICY(request())) as unknown as TestResponse;
		const body = (await res.json()) as { aiCatalog?: Catalog; aiHosts: Record<string, string[]>; customAiHosts: string[] };
		expect(body.aiCatalog?.version).toMatch(/^[0-9a-f]{16}$/);
		expect(Object.values(body.aiHosts).flat()).toContain("ai.corp.example.com");
		expect(body.customAiHosts).toContain("ai.corp.example.com");
	});

	it("leaves the catalog out when the environment's additions or endpoints cannot be read", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "dev-1", databaseConfigId: "db-1", hostname: "mac-1" });
		(getAiEndpoints as jest.Mock).mockRejectedValue(new Error("db down"));
		const res = (await DEVICE_POLICY(request())) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const body = (await res.json()) as { aiCatalog?: Catalog; netObserve: boolean };
		expect(body.aiCatalog).toBeUndefined();
		expect(body.netObserve).toBe(true);
	});
});
