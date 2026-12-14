/**
 * @jest-environment node
 */
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/platform/collector/bundled", () => ({ isBundledCollectorDatabase: jest.fn() }));
jest.mock("@/lib/platform/ingest/pipeline", () => ({
	getIngestPipelinePolicy: jest.fn(),
}));

import { getDBConfigByIdInternal } from "@/lib/db-config";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import { getIngestPipelinePolicy } from "@/lib/platform/ingest/pipeline";
import { fetchFleetState, opampApiUrl, pushFleetConfig } from "@/lib/platform/ingest/opamp";
import { collectorPipelineState, syncCollectorPipeline } from "@/lib/platform/ingest/sync";

const dbConfig = getDBConfigByIdInternal as jest.Mock;
const bundled = isBundledCollectorDatabase as jest.Mock;
const policy = getIngestPipelinePolicy as jest.Mock;

function response(status: number, body: unknown): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
	} as unknown as Response;
}

beforeEach(() => {
	jest.clearAllMocks();
	jest.restoreAllMocks();
});

describe("opampApiUrl", () => {
	it("defaults to localhost and strips a trailing slash", () => {
		expect(opampApiUrl({})).toBe("http://127.0.0.1:8080");
		expect(opampApiUrl({ SHIELD360_OPAMP_API_URL: "http://s-control:8080/" })).toBe("http://s-control:8080");
	});
});

describe("pushFleetConfig", () => {
	it("posts the configuration with the API credential when one is set", async () => {
		const fetchImpl = jest.fn().mockResolvedValue(response(200, { applied: 2 }));
		const env = { SHIELD360_OPAMP_API_URL: "http://s-control:8080", OPAMP_API_TOKEN: "abc" };
		await expect(pushFleetConfig("processors: {}\n", { env, fetchImpl })).resolves.toEqual({ ok: true, applied: 2 });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe("http://s-control:8080/api/fleet/config");
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body)).toEqual({ config: "processors: {}\n" });
		expect(init.headers.Authorization).toBe("Bearer abc");
	});

	it("reports a rejection with the server's message, and an unreachable server", async () => {
		const rejecting = jest.fn().mockResolvedValue(response(400, "Configuration must be a YAML object"));
		await expect(pushFleetConfig("x", { env: {}, fetchImpl: rejecting })).resolves.toEqual({
			ok: false,
			error: "Configuration must be a YAML object",
		});
		const down = jest.fn().mockRejectedValue(new Error("ECONNREFUSED"));
		await expect(pushFleetConfig("x", { env: {}, fetchImpl: down })).resolves.toEqual({
			ok: false,
			error: "ECONNREFUSED",
		});
	});
});

describe("fetchFleetState", () => {
	it("returns the configuration and agents, or null when the server cannot answer", async () => {
		const ok = jest.fn().mockResolvedValue(response(200, { config: "a: 1\n", agents: [{ id: "x", status: "applied" }] }));
		await expect(fetchFleetState({ env: {}, fetchImpl: ok })).resolves.toEqual({
			config: "a: 1\n",
			agents: [{ id: "x", status: "applied" }],
		});
		const down = jest.fn().mockRejectedValue(new Error("nope"));
		await expect(fetchFleetState({ env: {}, fetchImpl: down })).resolves.toBeNull();
		const unauthorized = jest.fn().mockResolvedValue(response(401, "Unauthorized"));
		await expect(fetchFleetState({ env: {}, fetchImpl: unauthorized })).resolves.toBeNull();
	});
});

describe("sync", () => {
	it("does not apply to a database the platform writes itself", async () => {
		dbConfig.mockResolvedValue({ host: "ch.acme", port: "9000", database: "acme" });
		bundled.mockReturnValue(false);
		await expect(collectorPipelineState("cfg-acme")).resolves.toEqual({ applies: false });
		await expect(syncCollectorPipeline("cfg-acme")).resolves.toEqual({ applies: false });
		expect(policy).not.toHaveBeenCalled();
	});

	it("renders the bundled database's policy and pushes it, reporting each collector", async () => {
		dbConfig.mockResolvedValue({ host: "clickhouse", port: "8123", database: "shield360" });
		bundled.mockReturnValue(true);
		policy.mockResolvedValue({
			mapVendorAttributes: true,
			redactSecrets: true,
			priceAtIngest: true,
			overwriteSdkCost: true,
			extraRedactionPatterns: [],
		});
		const calls: { url: string; init?: RequestInit }[] = [];
		jest.spyOn(global, "fetch").mockImplementation(async (url, init) => {
			calls.push({ url: String(url), init });
			if (init?.method === "POST") return response(200, { applied: 1 });
			return response(200, { config: "x", agents: [{ id: "a1", status: "applied", current: true, healthy: true, instanceOverride: false }] });
		});
		const state = await syncCollectorPipeline("cfg-platform");
		expect(state).toEqual({
			applies: true,
			reachable: true,
			agents: [{ id: "a1", status: "applied", current: true, healthy: true, instanceOverride: false }],
			pushed: { ok: true, applied: 1 },
		});
		const posted = JSON.parse(String(calls[0].init?.body)) as { config: string };
		expect(posted.config).toContain("overwrite: true");
	});

	it("says when the OpAMP server is unreachable", async () => {
		dbConfig.mockResolvedValue({ host: "clickhouse", port: "8123", database: "shield360" });
		bundled.mockReturnValue(true);
		jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
		await expect(collectorPipelineState("cfg-platform")).resolves.toEqual({
			applies: true,
			reachable: false,
			agents: [],
		});
	});
});
