/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — the check API bound to the enforcement
 * point's environment. The AI proxy proves it with its collector token, the
 * hosted proxy with its service secret and the proxy key the request came in
 * on; an agent of another environment is refused before anything is decided
 * or logged, and a point credential that is not valid is refused with its own
 * code so the proxy reads it as "cannot check". A caller holding only the
 * agent's token is decided as before.
 */
jest.mock("@/lib/platform/agent-authorization/principal", () => ({ resolveAgentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/agent-authorization/enforce", () => ({
	authorize: jest.fn(async () => ({ outcome: "allow", reason: "model_approved", message: "ok", policyVersion: "v1", decisionId: "dec_1" })),
	callContextFromHeaders: jest.fn(() => ({})),
}));
jest.mock("@/lib/platform/agent-authorization/pricing", () => ({
	countedCost: (_p: number | null, e: number | null) => e,
	priceModelCall: jest.fn(async () => null),
	readTokens: () => null,
}));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	COLLECTOR_TOKEN_HEADER: "x-shield360-collector-token",
	authenticateCollector: jest.fn(async (token: string) => (token === "s360c_cfg_a" ? { databaseConfigId: "cfg_a" } : token === "s360c_cfg_b" ? { databaseConfigId: "cfg_b" } : null)),
}));
jest.mock("@/lib/platform/collector/proxy-keys", () => ({
	...jest.requireActual("@/lib/platform/collector/proxy-keys"),
	findActiveProxyKeys: jest.fn(async (keys: string[]) => {
		const tenants: Record<string, string> = { [mockKeyA]: "cfg_a", [mockKeyB]: "cfg_b" };
		return new Map(keys.filter((k) => tenants[k]).map((k) => [k, { id: `pk_${tenants[k]}`, databaseConfigId: tenants[k], expiresAt: null }]));
	}),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }) }));

const mockKeyA = "s360p_" + "A".repeat(43);
const mockKeyB = "s360p_" + "B".repeat(43);
const SECRET = "service-secret-0123456789-abcdefghijklmnop";

import { POST as check } from "@/app/api/agent-authorization/check/route";
import { authorize } from "@/lib/platform/agent-authorization/enforce";
import { resolveAgentPrincipal } from "@/lib/platform/agent-authorization/principal";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const AGENT = { id: "ag_release", name: "release-notes-writer", tenantId: "cfg_a", via: "agent_token" };

const ask = (headers: Record<string, string>, body: unknown = { kind: "model", model: "gpt-4o-mini", estimatedCostUsd: 0.01 }) =>
	check(
		new Request("http://localhost/api/agent-authorization/check", {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: "Bearer s360a_token", ...headers },
			body: typeof body === "string" ? body : JSON.stringify(body),
		})
	);

beforeEach(() => {
	process.env.SHIELD360_HOSTED_PROXY_SECRET = SECRET;
	mocked(resolveAgentPrincipal).mockResolvedValue(AGENT);
	mocked(authorize).mockClear();
});
afterAll(() => {
	delete process.env.SHIELD360_HOSTED_PROXY_SECRET;
});

describe("the check API's enforcement-point binding", () => {
	it("refuses an unknown agent token with its own code", async () => {
		mocked(resolveAgentPrincipal).mockResolvedValue(null);
		const res = await ask({});
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: "agent_token_invalid" });
	});

	it("decides an unbound caller as before", async () => {
		const res = await ask({});
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ outcome: "allow", decisionId: "dec_1" });
	});

	it("binds the AI proxy to its collector token's environment", async () => {
		expect((await ask({ "X-Shield360-Collector-Token": "s360c_cfg_a" })).status).toBe(200);
		const foreign = await ask({ "X-Shield360-Collector-Token": "s360c_cfg_b" });
		expect(foreign.status).toBe(403);
		expect(await foreign.json()).toMatchObject({ code: "agent_tenant_mismatch" });
		const revoked = await ask({ "X-Shield360-Collector-Token": "s360c_revoked" });
		expect(revoked.status).toBe(401);
		expect(await revoked.json()).toMatchObject({ code: "enforcement_point_rejected" });
		// Decided (and logged) only for the agent's own environment.
		expect(mocked(authorize)).toHaveBeenCalledTimes(1);
	});

	it("binds the hosted proxy to the proxy key's environment, with its secret", async () => {
		expect((await ask({ "X-Shield360-Hosted-Proxy-Secret": SECRET, "X-Shield360-Proxy-Key": mockKeyA })).status).toBe(200);
		const foreign = await ask({ "X-Shield360-Hosted-Proxy-Secret": SECRET, "X-Shield360-Proxy-Key": mockKeyB });
		expect(foreign.status).toBe(403);
		expect(await foreign.json()).toMatchObject({ code: "agent_tenant_mismatch" });
		const refused: Record<string, string>[] = [
			{ "X-Shield360-Hosted-Proxy-Secret": "not-the-secret", "X-Shield360-Proxy-Key": mockKeyA },
			{ "X-Shield360-Hosted-Proxy-Secret": SECRET },
			{ "X-Shield360-Hosted-Proxy-Secret": SECRET, "X-Shield360-Proxy-Key": "s360p_" + "Z".repeat(43) },
			{ "X-Shield360-Hosted-Proxy-Secret": SECRET, "X-Shield360-Proxy-Key": "not-a-key" },
		];
		for (const headers of refused) {
			const res = await ask(headers);
			expect(res.status).toBe(401);
			expect(await res.json()).toMatchObject({ code: "enforcement_point_rejected" });
		}
		// No hosted proxy configured here: its secret is never accepted.
		delete process.env.SHIELD360_HOSTED_PROXY_SECRET;
		expect((await ask({ "X-Shield360-Hosted-Proxy-Secret": SECRET, "X-Shield360-Proxy-Key": mockKeyA })).status).toBe(401);
		expect(mocked(authorize)).toHaveBeenCalledTimes(1);
	});

	it("still answers malformed JSON with 400 once bound", async () => {
		expect((await ask({ "X-Shield360-Collector-Token": "s360c_cfg_a" }, "{not json")).status).toBe(400);
	});
});
