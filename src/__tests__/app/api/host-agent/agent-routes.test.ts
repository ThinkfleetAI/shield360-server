/**
 * @jest-environment node
 *
 * SHIELD: host agent — the routes an agent calls. Only a device enrolled as a
 * host may; its host and environment come from the token; malformed or
 * oversized bodies are 400/413; decisions answer 304 while unchanged; a
 * report is stored and answered (fan-out) and repeats are harmless.
 */
const mockAuth = jest.fn();
jest.mock("@/lib/platform/collector/enrollment", () => ({
	authenticateCollector: (...a: unknown[]) => mockAuth(...a),
	COLLECTOR_TOKEN_HEADER: "x-token",
	hashSecret: (s: string) => require("crypto").createHash("sha256").update(s).digest("hex"),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/audit/record", () => ({ organisationOfConfig: jest.fn(async () => "org1"), writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockStore = {
	hostOf: jest.fn(async () => ({ id: "h1", databaseConfigId: "db1", deviceId: "host-0001", hostname: "web-1", decoyKey: "k", node: "", cluster: "" })),
	recordHeartbeat: jest.fn(async () => undefined),
	getHostSettings: jest.fn(async () => ({ mode: "monitor", threshold: 0.9, actions: [], ttlMinutes: 60, allowProcesses: [], allowAddresses: [], managementAddresses: [], captureArgs: true, honeypots: false, decoyPorts: [], fanOut: true })),
	heartbeatReply: jest.requireActual("@/lib/platform/host-agent/store").heartbeatReply,
	hostDecisions: jest.fn(async () => ({ version: "v1", everySeconds: 5, blocks: [], actions: [] })),
	ingestReport: jest.fn(async () => [{ id: "d1" }]),
};
jest.mock("@/lib/platform/host-agent/store", () => new Proxy({}, { get: (_t, k: string) => (mockStore as Record<string, unknown>)[k] }));
const mockRespond = jest.fn(async () => ({ blocked: 1, traps: 0 }));
jest.mock("@/lib/platform/host-agent/respond", () => ({ respondToDetections: (...a: unknown[]) => (mockRespond as any)(...a), liveFanOutDeps: {} }));
const mockCrumbSecret = jest.fn(async (_db: string) => "S".repeat(43));
jest.mock("@/lib/platform/edge/honeypots-store", () => ({ crumbSecretFor: (db: string) => mockCrumbSecret(db) }));
const mockServedDirs = jest.fn(async (_db: string) => ["/srv/shop/public"]);
jest.mock("@/lib/security/uploads/store", () => ({ servedDirsFor: (db: string) => mockServedDirs(db) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));

import { POST as heartbeat } from "@/app/api/host-agent/heartbeat/route";
import { GET as decisions } from "@/app/api/host-agent/decisions/route";
import { POST as report } from "@/app/api/host-agent/report/route";
import { resetEdgeAuthCache } from "@/lib/platform/edge/edge-auth-cache";

const H = { "x-token": "s360c_host" };
const post = (fn: (r: Request) => Promise<Response>, path: string, body: unknown, headers: Record<string, string> = H) =>
	fn(new Request(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
	jest.clearAllMocks();
	resetEdgeAuthCache();
	mockAuth.mockImplementation(async (t: string) => (t === "s360c_host" ? { id: "dev1", kind: "host", databaseConfigId: "db1", hostname: "web-1", username: "" } : t === "s360c_edge" ? { id: "dev2", kind: "edge", databaseConfigId: "db1", hostname: "", username: "" } : null));
});

describe("authentication", () => {
	it.each([
		["heartbeat", (h: Record<string, string>) => post(heartbeat, "/api/host-agent/heartbeat", {}, h)],
		["report", (h: Record<string, string>) => post(report, "/api/host-agent/report", { detections: [] }, h)],
		["decisions", (h: Record<string, string>) => decisions(new Request("http://localhost/api/host-agent/decisions", { headers: h }))],
	])("%s refuses no token, an unknown one, and a device that is not a host", async (_n, call) => {
		expect((await call({})).status).toBe(401);
		expect((await call({ "x-token": "s360c_nope" })).status).toBe(401);
		expect((await call({ "x-token": "s360c_edge" })).status).toBe(403);
		expect(mockStore.hostOf).not.toHaveBeenCalled();
	});
});

describe("heartbeat", () => {
	it("records the host and answers the organization's settings and the host's decoy key", async () => {
		const res = await post(heartbeat, "/api/host-agent/heartbeat", { version: "1", coverage: { mode: "ebpf", exec: true } });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.settings).toMatchObject({ mode: "monitor", decoyKey: "k", honeypots: { enabled: false } });
		// The environment's crumb secret (shared with Edge) and the host's fingerprint (the Go vector).
		expect(body.settings.crumbs).toEqual({ secret: "S".repeat(43), epochSeconds: 86400, grace: 1, owner: "d1f1382d9c9e" });
		expect(mockCrumbSecret).toHaveBeenCalledWith("db1");
		expect(mockStore.recordHeartbeat).toHaveBeenCalledWith(expect.objectContaining({ id: "h1" }), expect.objectContaining({ coverage: expect.objectContaining({ mode: "ebpf" }) }));
	});
	it("sends the environment's servedDirs (the host watches them for upload backdoors), none when they cannot be read", async () => {
		let body = await (await post(heartbeat, "/api/host-agent/heartbeat", { version: "1", coverage: { mode: "ebpf" } })).json();
		expect(body.settings.uploads).toEqual({ servedDirs: ["/srv/shop/public"] });
		expect(mockServedDirs).toHaveBeenCalledWith("db1");
		mockServedDirs.mockRejectedValueOnce(new Error("down"));
		body = await (await post(heartbeat, "/api/host-agent/heartbeat", { version: "1", coverage: { mode: "ebpf" } })).json();
		expect(body.settings.uploads).toEqual({ servedDirs: [] });
	});
	it("sends no secret when it cannot be read (the host keeps its own key)", async () => {
		mockCrumbSecret.mockRejectedValueOnce(new Error("down"));
		const body = await (await post(heartbeat, "/api/host-agent/heartbeat", { version: "1", coverage: { mode: "ebpf" } })).json();
		expect(body.settings.crumbs).toMatchObject({ secret: "", owner: "d1f1382d9c9e" });
	});
	it("refuses malformed and oversized bodies", async () => {
		expect((await post(heartbeat, "/api/host-agent/heartbeat", "{not json")).status).toBe(400);
		expect((await post(heartbeat, "/api/host-agent/heartbeat", "[]")).status).toBe(400);
		expect((await post(heartbeat, "/api/host-agent/heartbeat", JSON.stringify({ x: "y".repeat(200 * 1024) }))).status).toBe(413);
	});
});

describe("decisions", () => {
	it("answers 304 while the held version is current", async () => {
		const res = await decisions(new Request("http://localhost/api/host-agent/decisions", { headers: H }));
		expect(res.status).toBe(200);
		expect(res.headers.get("etag")).toBe('"v1"');
		const held = await decisions(new Request("http://localhost/api/host-agent/decisions", { headers: { ...H, "if-none-match": '"v1"' } }));
		expect(held.status).toBe(304);
	});
	it("fails loudly, never with an empty list", async () => {
		mockStore.hostDecisions.mockRejectedValueOnce(new Error("db down"));
		expect((await decisions(new Request("http://localhost/api/host-agent/decisions", { headers: H }))).status).toBe(500);
	});
});

describe("report", () => {
	it("stores what parses and answers new detections", async () => {
		const res = await post(report, "/api/host-agent/report", { detections: [{ id: "a1", kind: "decoy_port_touched", confidence: 0.95, remote: "203.0.113.9" }, { id: "bad", kind: "nope", confidence: 1 }] });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ accepted: 1, dropped: 1, blocked: 1 });
		expect(mockStore.ingestReport).toHaveBeenCalledWith(expect.objectContaining({ id: "h1" }), expect.objectContaining({ detections: [expect.objectContaining({ agentDetectionId: "a1" })] }), expect.any(Date));
		expect(mockRespond).toHaveBeenCalledWith(expect.objectContaining({ id: "h1" }), "org1", [{ id: "d1", client: null }], expect.objectContaining({ mode: "monitor" }), {});
	});
	it("refuses a batch over the limit", async () => {
		const detections = Array.from({ length: 201 }, (_, i) => ({ id: `a${i}`, kind: "reverse_shell", confidence: 0.9 }));
		expect((await post(report, "/api/host-agent/report", { detections })).status).toBe(400);
		expect(mockStore.ingestReport).not.toHaveBeenCalled();
	});
});
