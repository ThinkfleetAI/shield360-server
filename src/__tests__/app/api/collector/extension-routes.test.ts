/**
 * @jest-environment node
 */

// SHIELD: the device routes as the browser extension uses them: enrolment as a
// browser, CORS for extension origins only, the AI enforcement fields in the
// device policy, and guard events that cannot claim another source.

// SHIELD: collector protection — no rules, decoys off.
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn(async () => ({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null })) }));
jest.mock("@/lib/platform/collector/enrollment", () => {
	const actual = jest.requireActual("@/lib/platform/collector/enrollment");
	return { ...actual, authenticateCollector: jest.fn(), enrollCollector: jest.fn() };
});
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getCollectorPolicy: jest.fn(),
	getGuardFingerprintKey: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	// SHIELD: policy targeting — an environment in no organisation has no targets.
	default: { collectionOverride: { findMany: jest.fn(async () => []) }, databaseConfig: { findUnique: jest.fn(async () => null) } },
}));
jest.mock("@/lib/platform/collector/overrides", () => ({
	...jest.requireActual("@/lib/platform/collector/overrides"),
	collectionLookupCached: jest.fn(),
}));
jest.mock("@/lib/platform/collector/ingest", () => ({
	ingestCollectorEvents: jest.fn(),
	MAX_EVENTS_PER_REQUEST: 2000,
}));
jest.mock("@/lib/platform/sequence-policies/store", () => ({ devicePolicyPayload: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/sequence-policies/violations", () => ({ notifyIngestedViolations: jest.fn(async () => undefined) }));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn(async () => ({ allowed: true, resetMs: 0 })) }),
}));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import { OPTIONS as ENROLL_OPTIONS, POST as ENROLL } from "@/app/api/collector/enroll/route";
import { GET as DEVICE_POLICY, OPTIONS as POLICY_OPTIONS } from "@/app/api/collector/device/policy/route";
import { OPTIONS as EVENTS_OPTIONS, POST as EVENTS } from "@/app/api/collector/device/events/route";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
	enrollCollector,
	INSTALL_KEY_PREFIX,
} from "@/lib/platform/collector/enrollment";
import { DEFAULT_COLLECTOR_POLICY, getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";
import prisma from "@/lib/prisma";

class TestResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const EVERYTHING = { browsing: "full", network: "fingerprints", contentCapture: "full" } as const;

function request({ headers = {}, json, text, url = "https://s360.example/api/x" }: { headers?: Record<string, string>; json?: unknown; text?: string; url?: string }) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		url,
		headers: { get: (k: string) => lower[k.toLowerCase()] ?? null },
		json: async () => (json === undefined ? JSON.parse(text ?? "{nope") : json),
		text: async () => text ?? "",
	} as unknown as Request;
}

const browser = { id: "dev-b", databaseConfigId: "db-1", hostname: "browser:r1", kind: "browser" };
const machine = { id: "dev-m", databaseConfigId: "db-1", hostname: "mac-1", kind: "machine" };
const proxy = { id: "dev-p", databaseConfigId: "db-1", hostname: "proxy-1", kind: "proxy" };

beforeEach(() => {
	jest.clearAllMocks();
	(collectionLookupCached as jest.Mock).mockResolvedValue({ org: EVERYTHING, narrowed: false, forPeople: () => EVERYTHING });
	(ingestCollectorEvents as jest.Mock).mockResolvedValue({ accepted: 1, unknown: 0, byTable: {} });
	(getGuardFingerprintKey as jest.Mock).mockResolvedValue("fp-key");
});

describe("CORS on the device routes", () => {
	it("reflects an extension origin, without credentials", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-b", token: "tok" });
		const res = (await ENROLL(
			request({ headers: { origin: EXTENSION }, json: { installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "browser:r1", kind: "browser" } })
		)) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION);
		expect(res.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
		expect(res.headers.get("access-control-allow-headers")).toBe(`content-type, ${COLLECTOR_TOKEN_HEADER}`);
		expect(res.headers.get("vary")).toBe("Origin");
		expect(res.headers.get("access-control-allow-credentials")).toBeNull();
	});

	it("adds CORS headers to refusals too, so the extension can read the reason", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(null);
		const res = (await DEVICE_POLICY(request({ headers: { origin: EXTENSION } }))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION);
	});

	it.each(["https://evil.example", "chrome-extension://short", "null", "moz-extension://abcdefghijklmnopabcdefghijklmnop"])(
		"adds nothing for origin %s",
		async (origin) => {
			(authenticateCollector as jest.Mock).mockResolvedValue(null);
			const res = (await DEVICE_POLICY(request({ headers: { origin } }))) as unknown as TestResponse;
			expect(res.headers.get("access-control-allow-origin")).toBeNull();
			expect(res.headers.get("access-control-allow-credentials")).toBeNull();
		}
	);

	it("answers the preflight on all three routes for an extension, and without CORS for anyone else", () => {
		for (const OPTIONS of [ENROLL_OPTIONS, POLICY_OPTIONS, EVENTS_OPTIONS]) {
			const ok = OPTIONS(request({ headers: { origin: EXTENSION } }) as Request) as unknown as TestResponse;
			expect(ok.status).toBe(204);
			expect(ok.headers.get("access-control-allow-origin")).toBe(EXTENSION);
			expect(ok.headers.get("access-control-allow-headers")).toContain(COLLECTOR_TOKEN_HEADER);
			expect(ok.headers.get("access-control-allow-credentials")).toBeNull();

			const other = OPTIONS(request({ headers: { origin: "https://evil.example" } }) as Request) as unknown as TestResponse;
			expect(other.status).toBe(204);
			expect(other.headers.get("access-control-allow-origin")).toBeNull();
		}
	});
});

describe("POST /api/collector/enroll — browsers", () => {
	it("enrolls a browser as a browser", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-b", token: "tok" });
		await ENROLL(request({ json: { installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "browser:r1", username: "ana@example.com", kind: "browser" } }));
		expect(enrollCollector).toHaveBeenCalledWith(expect.objectContaining({ kind: "browser", hostname: "browser:r1", username: "ana@example.com" }));
	});

	it("enrolls the collector as a machine when it names no kind", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-m", token: "tok" });
		await ENROLL(request({ json: { installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "mac-1" } }));
		expect(enrollCollector).toHaveBeenCalledWith(expect.objectContaining({ kind: "machine" }));
	});

	it.each(["phone", "", "Browser", 1, null])("refuses kind %p with 400", async (kind) => {
		const res = (await ENROLL(request({ json: { installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "h", kind } }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(enrollCollector).not.toHaveBeenCalled();
	});
});

describe("GET /api/collector/device/policy — AI enforcement", () => {
	const ORG = {
		...DEFAULT_COLLECTOR_POLICY,
		browsing: "full" as const,
		aiGuard: "block" as const,
		aiGuardKinds: { email: "warn" as const },
		aiTools: { deepseek: "block" as const, default: "warn" as const },
		aiWarnOverride: false,
	};

	it("hands the device the organization's AI settings, the AI hosts and a version", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		(getCollectorPolicy as jest.Mock).mockResolvedValue(ORG);
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		const body = (await res.json()) as Record<string, unknown>;
		expect(body).toMatchObject({
			aiGuard: "block",
			aiGuardKinds: { email: "warn" },
			aiTools: { deepseek: "block", default: "warn" },
			aiWarnOverride: false,
			aiHosts: AI_WEB_HOSTS,
			guardFailClosed: false,
		});
		expect(body.version).toMatch(/^[0-9a-f]{16}$/);
	});

	it("gives the same policy the same version, and a changed one a new version", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		(getCollectorPolicy as jest.Mock).mockResolvedValue(ORG);
		const first = (await ((await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse).json()) as { version: string };
		const again = (await ((await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse).json()) as { version: string };
		(getGuardFingerprintKey as jest.Mock).mockResolvedValue("rotated-key");
		const rotated = (await ((await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse).json()) as { version: string };
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...ORG, aiTools: { deepseek: "allow" } });
		const changed = (await ((await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse).json()) as { version: string };
		expect(again.version).toBe(first.version);
		// The fingerprint key is a secret and not part of what is hashed.
		expect(rotated.version).toBe(first.version);
		expect(changed.version).not.toBe(first.version);
	});

	it("never loosens AI enforcement for a narrowed person", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(machine);
		(getCollectorPolicy as jest.Mock).mockResolvedValue(ORG);
		(prisma as unknown as { collectionOverride: { findMany: jest.Mock } }).collectionOverride.findMany.mockResolvedValue([
			{ personKey: "ana", personName: "ana", browsingLevel: "off", networkLevel: null, contentCapture: null },
		]);
		const res = (await DEVICE_POLICY(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" }, url: "https://s360.example/api/collector/device/policy?users=ana" })
		)) as unknown as TestResponse;
		const body = (await res.json()) as Record<string, unknown>;
		// Collection narrowed for ana; the AI settings are still the organisation's.
		expect(body.browsing).toBe("off");
		expect(body).toMatchObject({ aiGuard: "block", aiTools: { deepseek: "block", default: "warn" }, aiWarnOverride: false });
	});
});

describe("POST /api/collector/device/events — guard source", () => {
	const guard = (attrs: Record<string, unknown>) => ({ name: "shield360.guard.decision", attrs: { "shield360.guard.event_id": "e1", ...attrs } });
	const sentSources = () =>
		((ingestCollectorEvents as jest.Mock).mock.calls[0][0].events as { name: string; attrs: Record<string, unknown> }[])
			.filter((e) => e.name === "shield360.guard.decision")
			.map((e) => e.attrs["shield360.guard.source"]);

	it("keeps the extension's own source from a browser", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		await EVENTS(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" }, text: JSON.stringify({ events: [guard({ "shield360.guard.source": "extension" })] }) }));
		expect(sentSources()).toEqual(["extension"]);
	});

	it("does not let a browser pose as an SDK app or a coding agent", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		await EVENTS(
			request({
				headers: { [COLLECTOR_TOKEN_HEADER]: "t" },
				text: JSON.stringify({
					events: [guard({ "shield360.guard.source": "sdk" }), guard({ "shield360.guard.source": "coding_agent" }), guard({})],
				}),
			})
		);
		expect(sentSources()).toEqual(["extension", "extension", "extension"]);
	});

	it("does not let a machine pose as an SDK app, even through the report's resource", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(machine);
		await EVENTS(
			request({
				headers: { [COLLECTOR_TOKEN_HEADER]: "t" },
				text: JSON.stringify({
					resource: { "shield360.guard.source": "sdk" },
					events: [guard({}), guard({ "shield360.guard.source": "sdk" }), guard({ "shield360.guard.source": "coding_agent" })],
				}),
			})
		);
		expect(sentSources()).toEqual(["coding_agent", "coding_agent", "coding_agent"]);
	});

	it("leaves other events as they came", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		const usage = { name: "shield360.collector.usage", attrs: { "shield360.guard.source": "sdk" } };
		await EVENTS(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" }, text: JSON.stringify({ events: [usage] }) }));
		expect((ingestCollectorEvents as jest.Mock).mock.calls[0][0].events).toEqual([usage]);
	});

	it("answers an extension's report with CORS headers", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		const res = (await EVENTS(
			request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t", origin: EXTENSION }, text: JSON.stringify({ events: [] }) })
		)) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION);
	});
});

// SHIELD: the AI proxy (`shield360 proxy serve`) on the same device routes.
describe("device routes — AI proxy", () => {
	const guard = (attrs: Record<string, unknown>) => ({ name: "shield360.guard.decision", attrs: { "shield360.guard.event_id": "e1", ...attrs } });
	const sentSources = () =>
		((ingestCollectorEvents as jest.Mock).mock.calls[0][0].events as { name: string; attrs: Record<string, unknown> }[])
			.filter((e) => e.name === "shield360.guard.decision")
			.map((e) => e.attrs["shield360.guard.source"]);
	const report = (events: unknown[], resource?: Record<string, unknown>) =>
		EVENTS(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" }, text: JSON.stringify({ events, resource }) }));

	it("enrolls a proxy as a proxy", async () => {
		(enrollCollector as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-p", token: "s360c_x" });
		const res = (await ENROLL(request({ json: { installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "proxy-1", kind: "proxy" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(enrollCollector).toHaveBeenCalledWith(expect.objectContaining({ kind: "proxy", hostname: "proxy-1" }));
	});

	it("hands a proxy the organization's AI settings and a version", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(proxy);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...DEFAULT_COLLECTOR_POLICY, aiGuard: "block", aiTools: { deepseek: "block" } });
		const res = (await DEVICE_POLICY(request({ headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body).toMatchObject({ aiGuard: "block", aiTools: { deepseek: "block" }, aiHosts: AI_WEB_HOSTS });
		expect(body.version).toMatch(/^[0-9a-f]{16}$/);
	});

	it("keeps the proxy's own source from a proxy", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(proxy);
		await report([guard({ "shield360.guard.source": "proxy", "shield360.guard.client": "openai-api" })]);
		expect(sentSources()).toEqual(["proxy"]);
	});

	it("does not let a proxy pose as an SDK app, a coding agent or the extension, even through the resource", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(proxy);
		await report(
			[
				guard({ "shield360.guard.source": "sdk" }),
				guard({ "shield360.guard.source": "coding_agent" }),
				guard({ "shield360.guard.source": "extension" }),
				guard({}),
			],
			{ "shield360.guard.source": "sdk" }
		);
		expect(sentSources()).toEqual(["proxy", "proxy", "proxy", "proxy"]);
	});

	it("lets a machine report the proxy, since the proxy reuses the machine's enrollment", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(machine);
		await report([guard({ "shield360.guard.source": "proxy" }), guard({ "shield360.guard.source": "coding_agent" }), guard({})]);
		expect(sentSources()).toEqual(["proxy", "coding_agent", "coding_agent"]);
	});

	it("does not let a browser report the proxy", async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue(browser);
		await report([guard({ "shield360.guard.source": "proxy" })]);
		expect(sentSources()).toEqual(["extension"]);
	});
});
