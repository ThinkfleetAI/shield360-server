import { routeContext } from "@/lib/next/route-params";
// SHIELD: data retention — nothing stored (tokenized actions off as well).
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
	return { ...actual, authenticateCollector: jest.fn(), enrollCollector: jest.fn() };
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
jest.mock("@/lib/platform/collector/ingest", () => ({
	ingestCollectorEvents: jest.fn(),
	MAX_EVENTS_PER_REQUEST: 2000,
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
// SHIELD: Shield360 Edge — the per-key budget an Edge instance reads with the policy.
// SHIELD: response rules — no active challenge or block in these environments.
jest.mock("@/lib/platform/response-rules/store", () => ({ activeDecisions: jest.fn(async () => ({ deny: [], challenge: [] })) }));
// SHIELD: security rules engine — no rule set in these tests.
// SHIELD: identity-aware access — Edge's sign-in section, absent unless a test sets one.
const mockEdgeAuth = jest.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
jest.mock("@/lib/security/rules/edge-auth", () => ({ edgeAuthPolicy: (...a: unknown[]) => mockEdgeAuth(...a) }));
// SHIELD: Edge firewall — the listeners section, absent unless a test sets one.
const mockEdgeFirewall = jest.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
jest.mock("@/lib/platform/edge/firewall-store", () => ({ edgeFirewallFor: (...a: unknown[]) => mockEdgeFirewall(...a), edgeSignInCaFor: async () => undefined }));
const mockEdgeNetworkFirewall = jest.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
jest.mock("@/lib/platform/edge/network-firewall-store", () => ({ edgeNetworkFirewallFor: (...a: unknown[]) => mockEdgeNetworkFirewall(...a) }));
const mockEdgeHoneypots = jest.fn(async (..._a: unknown[]): Promise<unknown> => undefined);
jest.mock("@/lib/platform/edge/honeypots-store", () => ({ edgeHoneypotsFor: (...a: unknown[]) => mockEdgeHoneypots(...a) }));
const mockEdgeCrawlers = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ schema: 1, version: "v", enabled: true }));
jest.mock("@/lib/platform/edge/crawlers-store", () => ({ edgeCrawlersFor: (...a: unknown[]) => mockEdgeCrawlers(...a) }));
jest.mock("@/lib/security/rules/store", () => ({ getRuleSet: jest.fn(async () => ({ set: { rules: [], groups: { packs: {}, crawlerVerify: null } }, version: 0, hash: "", appRoutes: {}, updatedAt: null, changedByUserId: null })) }));
// SHIELD: virtual patching — no environment packs (read only while a rule set is in force).
jest.mock("@/lib/security/patch-feed/org-patches", () => ({ ...jest.requireActual("@/lib/security/patch-feed/org-patches"), environmentEdgePacks: async () => [] }));
jest.mock("@/lib/platform/edge/store", () => ({
	edgeInstanceReads: jest.fn(async () => false),
	getEdgeSettings: jest.fn(async () => ({
		budget: { limitUsd: 5, period: "day", key: "user" },
		waf: {
			defaults: { enabled: true, mode: "block", paranoiaLevel: null, inboundThreshold: null },
			routes: {},
			exclusions: [],
			rulePacks: ["log4shell"],
			access: { allow: [], deny: ["203.0.113.9"] },
		},
	})),
}));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({
	...jest.requireActual("@/lib/platform/governance/approved-models-policy"),
	getApprovedModelsPolicy: jest.fn(),
}));
jest.mock("@/lib/platform/otlp/write", () => ({
	ingestOtlp: jest.fn(),
	otlpResponse: jest.fn((_signal: string, outcome: { ok: boolean }) =>
		Response.json(outcome, { status: outcome.ok ? 200 : 503 })
	),
}));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import { POST as ENROLL } from "@/app/api/collector/enroll/route";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/policy/route";
import { POST as OTLP } from "@/app/api/collector/device/otlp/v1/[signal]/route";
import { POST as EVENTS } from "@/app/api/collector/device/events/route";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
	enrollCollector,
	INSTALL_KEY_PREFIX,
} from "@/lib/platform/collector/enrollment";
import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { ingestOtlp } from "@/lib/platform/otlp/write";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { contentPolicyFor } from "@/lib/platform/retention/store";

// Everything at its highest and nobody narrowed: nothing for ingest to take
// out, so these suites see the routes' transport behaviour unchanged. The
// narrowing itself has its own suite (collection-narrowing-routes.test.ts).
const EVERYTHING = { browsing: "full", network: "fingerprints", contentCapture: "full" } as const;

class TestResponse {
	status: number;
	private body: unknown;
	headers: { get: (k: string) => string | null };
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		const h = Object.fromEntries(Object.entries(init?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
		this.headers = { get: (k: string) => h[k.toLowerCase()] ?? null };
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

function request({
	headers = {},
	json,
	bytes,
	text,
}: {
	headers?: Record<string, string>;
	json?: () => Promise<unknown>;
	bytes?: ArrayBuffer;
	text?: string;
}) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		headers: { get: (k: string) => lower[k.toLowerCase()] ?? null },
		json: json ?? (async () => ({})),
		arrayBuffer: async () => bytes ?? new ArrayBuffer(0),
		text: async () => text ?? "",
	} as unknown as Request;
}

const collector = { id: "dev-1", databaseConfigId: "db-1", hostname: "mac-1" };

beforeEach(() => {
	jest.clearAllMocks();
	(collectionLookupCached as jest.Mock).mockResolvedValue({ org: EVERYTHING, narrowed: false, forPeople: () => EVERYTHING });
	process.env.INIT_DB_HOST = "clickhouse";
	process.env.INIT_DB_PORT = "8123";
	process.env.INIT_DB_DATABASE = "shield360";
	delete process.env.SHIELD360_COLLECTOR_OTLP_ENDPOINT;
});

describe("POST /api/collector/enroll", () => {
	it("returns 400 for malformed input", async () => {
		const res = (await ENROLL(
			request({ json: async () => JSON.parse("{nope") })
		)) as unknown as TestResponse;
		expect(res.status).toBe(400);

		const res2 = (await ENROLL(
			request({ json: async () => ({ installKey: "wrong-prefix", hostname: "h" }) })
		)) as unknown as TestResponse;
		expect(res2.status).toBe(400);
		expect(enrollCollector).not.toHaveBeenCalled();
	});

	it("returns 401 with the reason when the key is revoked", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: false, reason: "revoked" });
		const res = (await ENROLL(
			request({ json: async () => ({ installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "h" }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(((await res.json()) as { err: string }).err).toMatch(/revoked/i);
	});

	it("returns the machine's collector id and token", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-1", token: "tok" });
		const res = (await ENROLL(
			request({ json: async () => ({ installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "h" }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ collectorId: "dev-1", token: "tok" });
	});
});

describe("GET /api/collector/device/policy", () => {
	// SHIELD: Shield360 Edge — the budget rides only to Edge instances; ETags let Edge poll cheaply.
	it("gives an Edge instance its environment's per-key budget, and nobody else", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		const edgeBody = (await edge.json()) as { edgeWaf: { version: string; routes: unknown; rulePacks: { id: string }[]; access: unknown } };
		expect(edgeBody).toMatchObject({ edgeBudget: { limitUsd: 5, period: "day", key: "user" } });
		// SHIELD: the console's WAF settings ride along (cli/internal/edge/platform_waf.go).
		expect(edgeBody.edgeWaf.routes).toEqual({ "*": { enabled: true, mode: "block" } });
		expect(edgeBody.edgeWaf.rulePacks.map((p) => p.id)).toEqual(["log4shell"]);
		expect(edgeBody.edgeWaf.access).toEqual({ allow: [], deny: ["203.0.113.9"] });
		expect(edgeBody.edgeWaf.version).toMatch(/^[0-9a-f]{16}$/);
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		const machineBody = (await machine.json()) as Record<string, unknown>;
		expect(machineBody).not.toHaveProperty("edgeBudget");
		expect(machineBody).not.toHaveProperty("edgeWaf");
		expect(machineBody).not.toHaveProperty("edgeDecisions");
	});

	// SHIELD: virtual patching — pack modes go only to an Edge that reads them; any other Edge gets no monitor pack (it would block with it).
	it("sends pack modes to an Edge that reports waf.pack_modes, and leaves monitor packs out for one that does not", async () => {
		const { getRuleSet } = jest.requireMock("@/lib/security/rules/store") as { getRuleSet: jest.Mock };
		const { edgeInstanceReads, getEdgeSettings } = jest.requireMock("@/lib/platform/edge/store") as { edgeInstanceReads: jest.Mock; getEdgeSettings: jest.Mock };
		const { emptyEdgeWaf } = jest.requireActual("@/lib/platform/edge/waf-settings") as typeof import("@/lib/platform/edge/waf-settings");
		// The rule set merges over complete settings.
		getEdgeSettings.mockResolvedValue({ budget: null, waf: { ...emptyEdgeWaf(), defaults: { ...emptyEdgeWaf().defaults, enabled: true, mode: "block" }, rulePacks: ["log4shell"] } });
		getRuleSet.mockResolvedValue({ set: { rules: [], groups: { packs: {}, crawlerVerify: null, packModes: { log4shell: "monitor" } } }, version: 3, hash: "h", appRoutes: {}, updatedAt: null, changedByUserId: null });
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		try {
			type Waf = { edgeWaf: { rulePacks: { id: string }[]; packModes?: unknown } };
			const r0 = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
			const older = (await r0.json()) as Waf;
			expect(older.edgeWaf.rulePacks).toEqual([]);
			expect(older.edgeWaf).not.toHaveProperty("packModes");
			edgeInstanceReads.mockImplementation(async (_id: string, cap: string) => cap === "waf.pack_modes");
			const r1 = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
			const current = (await r1.json()) as Waf;
			expect(edgeInstanceReads).toHaveBeenCalledWith(collector.id, "waf.pack_modes");
			expect(current.edgeWaf.rulePacks.map((p) => p.id)).toEqual(["log4shell"]);
			expect(current.edgeWaf.packModes).toEqual({ log4shell: "monitor" });
		} finally {
			getEdgeSettings.mockReset();
			getEdgeSettings.mockImplementation(async () => ({ budget: { limitUsd: 5, period: "day", key: "user" }, waf: { defaults: { enabled: true, mode: "block", paranoiaLevel: null, inboundThreshold: null }, routes: {}, exclusions: [], rulePacks: ["log4shell"], access: { allow: [], deny: ["203.0.113.9"] } } }));
			edgeInstanceReads.mockImplementation(async () => false);
			getRuleSet.mockResolvedValue({ set: { rules: [], groups: { packs: {}, crawlerVerify: null } }, version: 0, hash: "", appRoutes: {}, updatedAt: null, changedByUserId: null });
		}
	});

	// SHIELD: identity-aware access — sign-in rules and their secrets go to Edge instances only.
	it("gives an Edge instance its sign-in section, and nobody else; unreadable fails the read", async () => {
		mockEdgeAuth.mockImplementation(async () => ({ version: "a1", rules: [{ id: "signin", action: "require" }], secrets: { sessionKey: "k" } }));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await edge.json()) as { edgeAuth: { version: string } }).edgeAuth.version).toBe("a1");
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect((await machine.json()) as Record<string, unknown>).not.toHaveProperty("edgeAuth");
		mockEdgeAuth.mockImplementation(async () => {
			throw new Error("keys unreadable");
		});
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
		mockEdgeAuth.mockImplementation(async () => undefined);
	});

	// SHIELD: Edge firewall — listeners and port rules go to Edge instances only; unreadable fails the read so Edge keeps its last rules.
	it("gives an Edge instance its firewall section, and nobody else; unreadable fails the read", async () => {
		mockEdgeFirewall.mockImplementation(async () => ({ version: "f1", listeners: [{ name: "ssh", port: 22 }], portRules: [] }));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await edge.json()) as { edgeFirewall: { version: string } }).edgeFirewall.version).toBe("f1");
		expect(mockEdgeFirewall).toHaveBeenLastCalledWith(collector.databaseConfigId);
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect((await machine.json()) as Record<string, unknown>).not.toHaveProperty("edgeFirewall");
		mockEdgeFirewall.mockImplementation(async () => {
			throw new Error("settings unreadable");
		});
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
		mockEdgeFirewall.mockImplementation(async () => undefined);
	});

	// SHIELD: Edge network firewall — security-group style rules go to Edge instances only; unreadable fails the read so Edge keeps its last rules.
	it("gives an Edge instance its network firewall section, and nobody else; unreadable fails the read", async () => {
		mockEdgeNetworkFirewall.mockImplementation(async () => ({ version: "n1", inbound: [{ id: "sg-1", action: "allow", protocol: "tcp", fromPort: 443 }] }));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await edge.json()) as { edgeNetworkFirewall: { version: string } }).edgeNetworkFirewall.version).toBe("n1");
		expect(mockEdgeNetworkFirewall).toHaveBeenLastCalledWith(collector.databaseConfigId, collector.id, false);
		// SHIELD: Edge firewall log rules — only an instance that reports the capability gets them.
		const { edgeInstanceReads } = jest.requireMock("@/lib/platform/edge/store") as { edgeInstanceReads: jest.Mock };
		edgeInstanceReads.mockImplementation(async (_id: string, cap: string) => cap === "network_firewall.log");
		await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		expect(mockEdgeNetworkFirewall).toHaveBeenLastCalledWith(collector.databaseConfigId, collector.id, true);
		expect(edgeInstanceReads).toHaveBeenCalledWith(collector.id, "network_firewall.log");
		edgeInstanceReads.mockImplementation(async () => false);
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect((await machine.json()) as Record<string, unknown>).not.toHaveProperty("edgeNetworkFirewall");
		mockEdgeNetworkFirewall.mockImplementation(async () => {
			throw new Error("settings unreadable");
		});
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
		mockEdgeNetworkFirewall.mockImplementation(async () => undefined);
	});

	// SHIELD: dynamic honeypots — the switch, mode and secret go to Edge instances only; unreadable fails the read.
	it("gives an Edge instance its honeypot section, and nobody else; unreadable fails the read", async () => {
		mockEdgeHoneypots.mockImplementation(async () => ({ version: "on-block-abcdef", enabled: true, mode: "block", secret: "s".repeat(43) }));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await edge.json()) as { edgeHoneypots: { mode: string } }).edgeHoneypots.mode).toBe("block");
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect((await machine.json()) as Record<string, unknown>).not.toHaveProperty("edgeHoneypots");
		mockEdgeHoneypots.mockImplementation(async () => {
			throw new Error("unreadable");
		});
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
		mockEdgeHoneypots.mockImplementation(async () => undefined);
	});

	// SHIELD: crawler handling — the edgeCrawlers section goes to Edge instances only; unreadable fails the read.
	it("gives an Edge instance its crawler section, and nobody else; unreadable fails the read", async () => {
		mockEdgeCrawlers.mockImplementation(async () => ({ schema: 1, version: "abc", enabled: true, ranges: [{ set: "anthropic", prefixes: ["203.0.113.0/28"] }] }));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const edge = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await edge.json()) as { edgeCrawlers: { schema: number } }).edgeCrawlers.schema).toBe(1);
		expect(mockEdgeCrawlers).toHaveBeenLastCalledWith(collector.databaseConfigId, false);
		// SHIELD: crawler rules — only an instance that reports crawlers.rules gets them.
		const { edgeInstanceReads } = jest.requireMock("@/lib/platform/edge/store") as { edgeInstanceReads: jest.Mock };
		edgeInstanceReads.mockImplementation(async (_id: string, cap: string) => cap === "crawlers.rules");
		await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		expect(mockEdgeCrawlers).toHaveBeenLastCalledWith(collector.databaseConfigId, true);
		edgeInstanceReads.mockImplementation(async () => false);
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "ana" });
		const machine = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect((await machine.json()) as Record<string, unknown>).not.toHaveProperty("edgeCrawlers");
		mockEdgeCrawlers.mockImplementation(async () => {
			throw new Error("unreadable");
		});
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
		mockEdgeCrawlers.mockImplementation(async () => ({ schema: 1, version: "v", enabled: true }));
	});

	it("fails an Edge instance's policy read when its budget cannot be read, so the instance keeps the budget it had", async () => {
		const { getEdgeSettings } = jest.requireMock("@/lib/platform/edge/store") as { getEdgeSettings: jest.Mock };
		getEdgeSettings.mockRejectedValueOnce(new Error("db down"));
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(res.status).toBe(500);
		expect((await res.json()) as Record<string, unknown>).not.toHaveProperty("version");
	});

	// SHIELD: response rules — active challenges and blocks join the served lists.
	it("adds the environment's active response-rule blocks and challenges to an Edge instance's lists", async () => {
		const { activeDecisions } = jest.requireMock("@/lib/platform/response-rules/store") as { activeDecisions: jest.Mock };
		activeDecisions.mockResolvedValueOnce({ deny: ["198.51.100.7"], challenge: ["198.51.100.8"] });
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		const body = (await res.json()) as { edgeWaf: Record<string, unknown> & { access: unknown }; edgeDecisions: unknown };
		expect(body.edgeWaf.access).toEqual({ allow: [], deny: ["203.0.113.9", "198.51.100.7"], challenge: ["198.51.100.8"] });
		expect(activeDecisions).toHaveBeenLastCalledWith(collector.databaseConfigId);
		// SHIELD: fast delivery — the version of these lists, as GET /api/edge/decisions computes it.
		const { edgeAccessVersion } = jest.requireActual("@/lib/platform/response-rules/delivery") as typeof import("@/lib/platform/response-rules/delivery");
		expect(body.edgeDecisions).toEqual({ version: edgeAccessVersion(body.edgeWaf), everySeconds: 5 });
		// Unreadable fails the read, so the instance keeps the lists it had.
		activeDecisions.mockRejectedValueOnce(new Error("db down"));
		const failed = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(failed.status).toBe(500);
	});

	it("answers 304 to a client that holds the current ETag", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "edge", username: "" });
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		const first = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		const etag = first.headers.get("etag");
		expect(first.status).toBe(200);
		expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
		const again = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t", "If-None-Match": etag as string } })
		)) as unknown as TestResponse;
		expect(again.status).toBe(304);
		const stale = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t", "If-None-Match": '"0000"' } })
		)) as unknown as TestResponse;
		expect(stale.status).toBe(200);
	});

	it("rejects a request without a valid collector token", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await DEVICE_POLICY(request({}))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(getCollectorPolicy).not.toHaveBeenCalled();
	});

	it("returns the policy for the machine's database config", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", netObserve: false, fingerprintKeys: false });
		const res = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } })
		)) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(authenticateCollector).toHaveBeenCalledWith("t");
		expect(getCollectorPolicy).toHaveBeenCalledWith("db-1");
	});

	it("hands the machine its own organization's fingerprint key", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		(getGuardFingerprintKey as jest.Mock).mockResolvedValue("k-db-1");
		const res = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } })
		)) as unknown as TestResponse;
		expect(getGuardFingerprintKey).toHaveBeenCalledWith("db-1");
		expect(await res.json()).toMatchObject({ guardFingerprintKey: "k-db-1" });
	});

	// SHIELD: activity provenance — machines send tokenized actions only when the environment keeps them.
	it("tells the machine whether its environment keeps tokenized actions", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
		const original = (contentPolicyFor as jest.Mock).getMockImplementation();
		(contentPolicyFor as jest.Mock).mockResolvedValue({
			tenantId: "db-1",
			organisationId: "org-1",
			settings: { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true },
			contentCapture: "metadata_only",
		});
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		(contentPolicyFor as jest.Mock).mockImplementation(original);
		expect(await res.json()).toMatchObject({ dataRetention: { storeActions: true, storeContent: false, storeToolContent: false } });
	});

	it("delivers the guard's fail-closed setting in the policy the machine caches", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", agentGuard: "block", guardFailClosed: true });
		const res = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } })
		)) as unknown as TestResponse;
		// SHIELD: Shield Protect — fail closed is managed enforcement with a freshness window.
		expect(await res.json()).toMatchObject({ agentGuard: "block", guardFailClosed: true, guardManaged: true, guardMaxAgeHours: 72 });
	});

	it("marks a guard that does not fail closed as unmanaged, with no freshness window", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", agentGuard: "warn", guardFailClosed: false });
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(await res.json()).toMatchObject({ agentGuard: "warn", guardManaged: false, guardMaxAgeHours: 0 });
	});

	// SHIELD: approved models.
	it("hands the machine its environment's approved list when the policy warns or blocks outside it", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", approvedModelsMode: "block" });
		(getApprovedModelsPolicy as jest.Mock).mockResolvedValue({ enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o"] });
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(getApprovedModelsPolicy).toHaveBeenCalledWith("db-1");
		const body = (await res.json()) as { approvedModels?: unknown; version: string };
		expect(body.approvedModels).toEqual({ mode: "block", providers: ["anthropic", "openai"], models: ["gpt-4o"] });

		// The list changing changes the version, so machines pick it up.
		(getApprovedModelsPolicy as jest.Mock).mockResolvedValue({ enabled: true, providers: ["openai"], models: [] });
		const again = (await (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))).json()) as { version: string };
		expect(again.version).not.toBe(body.version);
	});

	it.each([
		["the mode is off", "off", { enabled: true, providers: ["openai"], models: [] }],
		["the list is off", "block", { enabled: false, providers: ["openai"], models: [] }],
	])("sends no approved list when %s", async (_label, mode, list) => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", approvedModelsMode: mode });
		(getApprovedModelsPolicy as jest.Mock).mockResolvedValue(list);
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(((await res.json()) as { approvedModels?: unknown }).approvedModels).toBeUndefined();
	});

	// SHIELD: collector protection — rules for every device (part of the version), decoys for machines only (outside it).
	describe("collector protection", () => {
		const RULE = { id: "no-prod", name: "No prod", context: "agent_tool", expression: 'tool.command.contains("prod")', action: "block", enabled: true };
		const { getProtection } = jest.requireMock("@/lib/platform/collector/protection-store") as { getProtection: jest.Mock };
		const withProtection = (canaryEnabled: boolean, rules = [RULE]) =>
			getProtection.mockResolvedValue({ rules, canary: { enabled: canaryEnabled, presets: ["aws_credentials"], envPaths: [] }, updatedAt: null });
		const fetchAs = async (kind: string, id = "col-1") => {
			(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, id, kind, username: "" });
			(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
			(getGuardFingerprintKey as jest.Mock).mockResolvedValue("test-fingerprint-key");
			const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
			return { status: res.status, body: (await res.json()) as Record<string, unknown> };
		};
		afterEach(() => getProtection.mockResolvedValue({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null }));

		it("sends enabled collector rules to machines and proxies, and they change the version", async () => {
			withProtection(false, [RULE, { ...RULE, id: "off", enabled: false }]);
			const machine = await fetchAs("machine");
			expect(machine.body.collectorRules).toEqual([{ id: "no-prod", name: "No prod", context: "agent_tool", expression: RULE.expression, action: "block" }]);
			expect((await fetchAs("proxy")).body.collectorRules).toHaveLength(1);
			withProtection(false, []);
			expect((await fetchAs("machine")).body.version).not.toBe(machine.body.version);
		});

		it("sends a machine its own decoy values, outside the version, and nobody else any", async () => {
			withProtection(true);
			const a = await fetchAs("machine", "col_123");
			expect(a.body.canaryTokens).toEqual({
				enabled: true,
				deviceTag: "77595f5510d3",
				tokens: { aws: "s360cnrya77595f5510d397a4e43fabb24c4b9780", dotenv: "s360cnrye77595f5510d30260f0f31af2d85aa5b1", git: "s360cnryg77595f5510d302ca71bc4cba4b52039f" },
				locations: [{ kind: "aws_credentials", path: ".aws/credentials" }],
			});
			const b = await fetchAs("machine", "col_456");
			expect((b.body.canaryTokens as { deviceTag: string }).deviceTag).not.toBe("77595f5510d3");
			expect(b.body.version).toBe(a.body.version);
			for (const kind of ["proxy", "browser", "edge", "ide"]) expect((await fetchAs(kind)).body.canaryTokens).toBeUndefined();
		});

		it("tells a machine to remove decoys when they are off, and says nothing when the key cannot be read", async () => {
			withProtection(false);
			expect((await fetchAs("machine")).body.canaryTokens).toEqual({ enabled: false });
			withProtection(true);
			(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, kind: "machine", username: "" });
			(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off" });
			(getGuardFingerprintKey as jest.Mock).mockRejectedValueOnce(new Error("no key"));
			const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
			expect(res.status).toBe(200);
			expect(((await res.json()) as Record<string, unknown>).canaryTokens).toBeUndefined();
		});

		it("fails the read when the settings cannot be read, so machines keep what they have", async () => {
			getProtection.mockRejectedValueOnce(new Error("db down"));
			const res = await fetchAs("machine");
			expect(res.status).toBe(500);
			expect(res.body).not.toHaveProperty("version");
		});
	});

	it("still delivers the policy when the approved list cannot be read", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", approvedModelsMode: "block" });
		(getApprovedModelsPolicy as jest.Mock).mockRejectedValue(new Error("db down"));
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ approvedModelsMode: "block" });
	});
});

describe("POST /api/collector/device/otlp/v1/[signal]", () => {
	const fetchMock = jest.fn();
	const logs = { params: { signal: "logs" } };
	const platformDatabase = { id: "db-1", host: "clickhouse", port: "8123", database: "shield360" };
	const tenantDatabase = { id: "db-acme", host: "clickhouse", port: "8123", database: "shield360_t_acme" };
	beforeEach(() => {
		(global as any).fetch = fetchMock;
		fetchMock.mockReset();
		process.env.INIT_DB_HOST = "clickhouse";
		process.env.INIT_DB_PORT = "8123";
		process.env.INIT_DB_DATABASE = "shield360";
		// The enrolled collector in these tests belongs to the platform's own
		// database unless a test says otherwise.
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(platformDatabase);
		(ingestOtlp as jest.Mock).mockReset();
		(ingestOtlp as jest.Mock).mockResolvedValue({ ok: true, format: "protobuf", accepted: 1, rejected: 0, byTable: {} });
	});

	it("writes a tenant machine's telemetry into the tenant's own database, never the platform's", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, databaseConfigId: "db-acme" });
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(tenantDatabase);
		const bytes = new Uint8Array([1, 2, 3]).buffer;

		const res = (await OTLP(
			request({ headers: { "content-type": "application/x-protobuf" }, bytes }),
			{ params: Promise.resolve({ signal: "traces" }) }
		)) as unknown as TestResponse;

		expect(res.status).toBe(200);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(getDBConfigByIdInternal).toHaveBeenCalledWith({ id: "db-acme" });
		expect(ingestOtlp).toHaveBeenCalledWith(
			expect.objectContaining({
				signal: "traces",
				contentType: "application/x-protobuf",
				databaseConfigId: "db-acme",
			})
		);
	});

	it("refuses a machine whose enrollment points at no data source", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ ...collector, databaseConfigId: "db-gone" });
		(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(null);
		const res = (await OTLP(request({}), routeContext(logs))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ingestOtlp).not.toHaveBeenCalled();
	});

	it("rejects an unknown signal before authenticating", async () => {
		const res = (await OTLP(request({}), { params: Promise.resolve({ signal: "profiles" }) })) as unknown as TestResponse;
		expect(res.status).toBe(404);
		expect(authenticateCollector).not.toHaveBeenCalled();
	});

	it("rejects a request without a valid collector token and forwards nothing", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await OTLP(request({}), routeContext(logs))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refuses an oversized report", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		const res = (await OTLP(
			request({ headers: { "content-length": String(64 * 1024 * 1024) } }),
			routeContext(logs)
		)) as unknown as TestResponse;
		expect(res.status).toBe(413);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("forwards a platform-database collector to the bundled OTLP pipeline", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		fetchMock.mockResolvedValue({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(0),
			headers: { get: () => "application/x-protobuf" },
		});
		const res = (await OTLP(request({}), routeContext(logs))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledWith(
			"http://127.0.0.1:4318/v1/logs",
			expect.objectContaining({ method: "POST" })
		);
	});

	it.each(["traces", "metrics", "logs"])("forwards %s to the matching OTLP path", async (signal) => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		fetchMock.mockResolvedValue({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(0),
			headers: { get: () => "application/x-protobuf" },
		});
		const bytes = new ArrayBuffer(0);

		const res = (await OTLP(
			request({ headers: { "content-type": "application/x-protobuf" }, bytes }),
			{ params: Promise.resolve({ signal }) }
		)) as unknown as { status: number };

		expect(res.status).toBe(200);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(`http://127.0.0.1:4318/v1/${signal}`);
		// SHIELD: data retention — decoded, retained and re-encoded.
		expect(ArrayBuffer.isView(init.body)).toBe(true);
		// The collector token is for the platform, not the telemetry pipeline.
		expect(JSON.stringify(init.headers)).not.toContain(COLLECTOR_TOKEN_HEADER);
	});

	it("takes out content the tenant does not store before the collector sees it", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => "application/json" } });
		const payload = {
			resourceSpans: [
				{
					resource: { attributes: [] },
					scopeSpans: [
						{
							spans: [
								{
									traceId: "00000000000000000000000000000001",
									spanId: "0000000000000001",
									name: "coding_agent.tool.call",
									status: { code: 2, message: "failed on: cat ~/.ssh/id_rsa" },
									attributes: [
										{ key: "gen_ai.tool.call.arguments", value: { stringValue: "{\"path\":\"/etc/passwd\"}" } },
										{ key: "claude_code.prompt", value: { stringValue: "rewrite this" } },
										{ key: "gen_ai.tool.name", value: { stringValue: "Read" } },
									],
									events: [{ name: "gen_ai.content.prompt", attributes: [{ key: "gen_ai.prompt", value: { stringValue: "hello" } }] }],
								},
							],
						},
					],
				},
			],
		};
		const bytes = new TextEncoder().encode(JSON.stringify(payload));
		const res = (await OTLP(request({ headers: { "content-type": "application/json" }, bytes: bytes.buffer as ArrayBuffer }), { params: Promise.resolve({ signal: "traces" }) })) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const forwarded = String(fetchMock.mock.calls[0][1].body);
		expect(forwarded).not.toContain("/etc/passwd");
		expect(forwarded).not.toContain("rewrite this");
		expect(forwarded).not.toContain("hello");
		expect(forwarded).not.toContain("id_rsa");
		expect(forwarded).toContain("gen_ai.tool.name");
	});

	it("reports an unavailable pipeline so the collector keeps its data", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		fetchMock.mockResolvedValue({ ok: false, status: 500 });
		const res = (await OTLP(request({}), routeContext(logs))) as unknown as TestResponse;
		expect(res.status).toBe(502);

		fetchMock.mockRejectedValue(new Error("connection refused"));
		const res2 = (await OTLP(request({}), routeContext(logs))) as unknown as TestResponse;
		expect(res2.status).toBe(503);
	});
});

describe("POST /api/collector/device/events", () => {
	const token = { [COLLECTOR_TOKEN_HEADER]: "s360c_live" };

	it("refuses a request without a recognized collector token", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await EVENTS(
			request({ text: JSON.stringify({ events: [] }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(ingestCollectorEvents).not.toHaveBeenCalled();
	});

	it("takes the tenant and the collector from the token, not the body", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(ingestCollectorEvents as jest.Mock).mockResolvedValue({
			accepted: 1,
			unknown: 0,
			byTable: {},
		});

		const res = (await EVENTS(
			request({
				headers: token,
				text: JSON.stringify({
					tenantId: "victim-db",
					collectorId: "victim-collector",
					resource: { "host.name": "mac-1" },
					events: [{ name: "shield360.collector.usage", attrs: {} }],
				}),
			})
		)) as unknown as TestResponse;

		expect(res.status).toBe(200);
		expect(ingestCollectorEvents).toHaveBeenCalledWith(
			expect.objectContaining({ tenantId: "db-1", collectorId: "dev-1" })
		);
	});

	it("rejects a body that is not a batch of records", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		for (const text of ["{nope", JSON.stringify({}), JSON.stringify({ events: "all" })]) {
			const res = (await EVENTS(
				request({ headers: token, text })
			)) as unknown as TestResponse;
			expect(res.status).toBe(400);
		}
	});

	it("refuses more records than one report should hold", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		const res = (await EVENTS(
			request({
				headers: token,
				text: JSON.stringify({ events: new Array(2001).fill({ name: "x" }) }),
			})
		)) as unknown as TestResponse;
		expect(res.status).toBe(413);
	});

	// The collector keeps what it reported until this returns success, so a
	// failed write has to be reported as one.
	it("reports a failed write rather than acknowledging it", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(collector);
		(ingestCollectorEvents as jest.Mock).mockRejectedValue(new Error("clickhouse down"));
		const res = (await EVENTS(
			request({ headers: token, text: JSON.stringify({ events: [] }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(503);
	});
});
