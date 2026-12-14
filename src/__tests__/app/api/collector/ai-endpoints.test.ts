// SHIELD: the organisation's own cloud AI endpoints: who may read and change
// them, what is refused, what is recorded.

const OWNER = { kind: "user", userId: "admin-1", organisationId: "org-1", roleKey: "owner", permissions: new Set(["*"]) };
const VIEWER = { kind: "user", userId: "viewer-1", organisationId: "org-1", roleKey: "viewer", permissions: new Set(["collector.read"]) };
const NOBODY = { kind: "user", userId: "u-2", organisationId: "org-1", roleKey: "member", permissions: new Set<string>() };

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/audit/route", () => ({
	...jest.requireActual("@/lib/audit/route"),
	recordAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/ai-endpoints-store", () => ({
	getAiEndpoints: jest.fn(),
	saveAiEndpoints: jest.fn(),
}));

import { GET, PUT } from "@/app/api/collector/ai-endpoints/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { getAiEndpoints, saveAiEndpoints } from "@/lib/platform/collector/ai-endpoints-store";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { aiEndpointsFromStored, endpointProvider, normaliseEndpointHost, parseAiEndpoints } from "@/lib/platform/collector/ai-endpoints";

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

function req(method: string, { body, raw }: { body?: unknown; raw?: string } = {}) {
	return {
		method,
		url: "https://shield360.test/api/collector/ai-endpoints",
		headers: { get: () => null },
		json: async () => (raw !== undefined ? JSON.parse(raw) : body),
		clone() {
			return this;
		},
	} as unknown as Request;
}

const SESSION = { userId: "admin-1", databaseConfigId: "db-current" };
const get = GET as unknown as (r: Request) => Promise<Response>;
const put = PUT as unknown as (r: Request) => Promise<Response>;

beforeEach(() => {
	jest.clearAllMocks();
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
	(getAiEndpoints as jest.Mock).mockResolvedValue([]);
	(saveAiEndpoints as jest.Mock).mockImplementation(async (_id: string, endpoints: unknown) => endpoints);
});

describe("parseAiEndpoints", () => {
	it("reduces pasted URLs to hosts and names the provider", () => {
		const [err, endpoints] = parseAiEndpoints({
			hosts: [
				"https://Contoso.openai.azure.com/openai/deployments/gpt-4o",
				"bedrock-runtime.eu-west-1.amazonaws.com",
				"us-central1-aiplatform.googleapis.com",
				"llm-gateway.internal:4000",
				"10.0.0.5",
				"contoso.openai.azure.com",
				"",
			],
		});
		expect(err).toBeNull();
		expect(endpoints).toEqual([
			{ host: "contoso.openai.azure.com", provider: "azure-openai" },
			{ host: "bedrock-runtime.eu-west-1.amazonaws.com", provider: "bedrock" },
			{ host: "us-central1-aiplatform.googleapis.com", provider: "google" },
			{ host: "llm-gateway.internal", provider: "custom" },
			{ host: "10.0.0.5", provider: "custom" },
		]);
	});

	it.each([
		[{ hosts: ["*.openai.azure.com"] }],
		[{ hosts: ["not a host"] }],
		[{ hosts: ["user@evil.example"] }],
		[{ hosts: [42] }],
		[{ hosts: "contoso.openai.azure.com" }],
		[{ hosts: [], extra: true }],
		[[]],
		[null],
		[{ hosts: Array.from({ length: 51 }, (_, i) => `h${i}.example.com`) }],
	])("refuses %j", (input) => {
		const [err, endpoints] = parseAiEndpoints(input);
		expect(err).toBeTruthy();
		expect(endpoints).toBeNull();
	});

	it("refuses hosts whose addresses carry ordinary traffic", () => {
		for (const host of ["www.googleapis.com", "github.com", "amazonaws.com"]) {
			const [err] = parseAiEndpoints({ hosts: [host] });
			expect(err).toMatch(/ordinary traffic/);
		}
	});

	it("re-validates what is stored before it reaches machines", () => {
		expect(aiEndpointsFromStored('["contoso.openai.azure.com","*.bad","www.googleapis.com"]')).toEqual([{ host: "contoso.openai.azure.com", provider: "azure-openai" }]);
		expect(aiEndpointsFromStored("not json")).toEqual([]);
		expect(endpointProvider("x.cognitiveservices.azure.com")).toBe("azure-openai");
		expect(normaliseEndpointHost("[2001:db8::1]:443")).toBe("2001:db8::1");
	});
});

describe("GET /api/collector/ai-endpoints", () => {
	it("reads the current environment's endpoints with collector.read", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(VIEWER);
		(getAiEndpoints as jest.Mock).mockResolvedValue([{ host: "contoso.openai.azure.com", provider: "azure-openai" }]);
		const res = (await get(req("GET"))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(getAiEndpoints).toHaveBeenCalledWith("db-current");
		expect(await res.json()).toEqual({ endpoints: [{ host: "contoso.openai.azure.com", provider: "azure-openai" }] });
	});

	it("is refused without collector.read", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(NOBODY);
		const res = (await get(req("GET"))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(getAiEndpoints).not.toHaveBeenCalled();
	});
});

describe("PUT /api/collector/ai-endpoints", () => {
	it("is refused to someone who may only read", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(VIEWER);
		const res = (await put(req("PUT", { body: { hosts: ["contoso.openai.azure.com"] } }))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(saveAiEndpoints).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON and for an invalid host, saving nothing", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(OWNER);
		expect(((await put(req("PUT", { raw: "{nope" }))) as unknown as TestResponse).status).toBe(400);
		expect(((await put(req("PUT", { body: { hosts: ["*.openai.azure.com"] } }))) as unknown as TestResponse).status).toBe(400);
		expect(saveAiEndpoints).not.toHaveBeenCalled();
	});

	it("saves to the current environment and records the change", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue(OWNER);
		const res = (await put(req("PUT", { body: { hosts: ["contoso.openai.azure.com"] } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(saveAiEndpoints).toHaveBeenCalledWith("db-current", [{ host: "contoso.openai.azure.com", provider: "azure-openai" }], "admin-1");
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "collector.ai_endpoints.update", targetId: "db-current", metadata: expect.objectContaining({ before: [], after: ["contoso.openai.azure.com"] }) })
		);
	});
});
