// What the handler does, not who may call it: authorisation has its own
// suite. An owner is signed in so the route's permission check passes.
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({
		kind: "user",
		userId: "test-user",
		organisationId: "test-org",
		roleKey: "owner",
		permissions: new Set(["*"]),
	})),
}));

jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(),
}));
jest.mock("@/lib/platform/ingest/pipeline", () => {
	const actual = jest.requireActual("@/lib/platform/ingest/pipeline");
	return {
		...actual,
		getIngestPipelinePolicy: jest.fn(),
		updateIngestPipelinePolicy: jest.fn(),
	};
});
jest.mock("@/lib/platform/ingest/sync", () => ({
	collectorPipelineState: jest.fn(),
	syncCollectorPipeline: jest.fn(),
}));

import { GET, PUT } from "@/app/api/ingest/pipeline/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	DEFAULT_INGEST_PIPELINE_POLICY,
	getIngestPipelinePolicy,
	updateIngestPipelinePolicy,
} from "@/lib/platform/ingest/pipeline";
import { collectorPipelineState, syncCollectorPipeline } from "@/lib/platform/ingest/sync";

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

function request(body?: unknown, rawBody?: string) {
	return {
		method: "PUT",
		headers: { get: () => null },
		json: async () => {
			if (rawBody !== undefined) return JSON.parse(rawBody);
			return body;
		},
	} as unknown as Request;
}

const session = requireCollectorSession as jest.Mock;
const getPolicy = getIngestPipelinePolicy as jest.Mock;
const updatePolicy = updateIngestPipelinePolicy as jest.Mock;
const state = collectorPipelineState as jest.Mock;
const sync = syncCollectorPipeline as jest.Mock;

const valid = {
	mapVendorAttributes: true,
	redactSecrets: true,
	priceAtIngest: true,
	overwriteSdkCost: false,
	extraRedactionPatterns: [{ name: "employee-id", regex: "EMP-[0-9]{6}" }],
};

beforeEach(() => {
	jest.clearAllMocks();
	session.mockResolvedValue([null, { userId: "user-1", databaseConfigId: "cfg-1" }]);
	state.mockResolvedValue({ applies: false });
	sync.mockResolvedValue({ applies: true, reachable: true, agents: [], pushed: { ok: true, applied: 1 } });
});

describe("GET /api/ingest/pipeline", () => {
	it("returns the policy and the collectors' state", async () => {
		getPolicy.mockResolvedValue(DEFAULT_INGEST_PIPELINE_POLICY);
		const response = await GET();
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			policy: DEFAULT_INGEST_PIPELINE_POLICY,
			collector: { applies: false },
		});
		expect(getPolicy).toHaveBeenCalledWith("cfg-1");
	});

	it("answers with the session's refusal", async () => {
		session.mockResolvedValue([TestResponse.json({ err: "no" }, { status: 401 }), null]);
		const response = await GET();
		expect(response.status).toBe(401);
		expect(getPolicy).not.toHaveBeenCalled();
	});
});

describe("PUT /api/ingest/pipeline", () => {
	it("returns 400 for malformed JSON and for an invalid policy", async () => {
		const malformed = await PUT(request(undefined, "{not json") as any);
		expect(malformed.status).toBe(400);
		const invalid = await PUT(request({ ...valid, priceAtIngest: "yes" }) as any);
		expect(invalid.status).toBe(400);
		expect(updatePolicy).not.toHaveBeenCalled();
	});

	it("saves the policy for the session's database config and syncs the collectors", async () => {
		updatePolicy.mockResolvedValue(valid);
		const response = await PUT(request(valid) as any);
		expect(response.status).toBe(200);
		expect(updatePolicy).toHaveBeenCalledWith("cfg-1", valid, "user-1");
		expect(sync).toHaveBeenCalledWith("cfg-1");
		await expect(response.json()).resolves.toEqual({
			policy: valid,
			collector: { applies: true, reachable: true, agents: [], pushed: { ok: true, applied: 1 } },
		});
	});

	it("still answers 200 with the failure when the collectors cannot be updated", async () => {
		updatePolicy.mockResolvedValue(valid);
		sync.mockRejectedValue(new Error("control plane away"));
		const response = await PUT(request(valid) as any);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { collector: { pushed?: { ok: boolean; error?: string } } };
		expect(body.collector.pushed).toEqual({ ok: false, error: "control plane away" });
	});
});
