jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { collectorDevice: { findMany: jest.fn() } } }));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ effectiveEnforcementPolicy: jest.fn() }));

import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import {
	extensionDecisions,
	extensionDecisionsQuery,
	extensionPolicyFor,
	findExtensionDevice,
	foldDecisions,
} from "@/lib/platform/collector/extension-device";

const findMany = (prisma as unknown as { collectorDevice: { findMany: jest.Mock } }).collectorDevice.findMany;
const collector = intelligenceDataCollector as jest.Mock;
const enforcement = effectiveEnforcementPolicy as jest.Mock;
const TENANT = "cfg_tenant_a";
const HOST = "browser:3f2b6c1e-8a1d-4f7e-9b2a-0c1d2e3f4a5b";
const window = { start: new Date("2026-09-23T00:00:00Z"), end: new Date("2026-09-30T00:00:00Z") };

beforeEach(() => jest.clearAllMocks());

describe("finding the device", () => {
	it("reads within the environment and never selects the token hash", async () => {
		findMany.mockResolvedValue([]);
		expect(await findExtensionDevice(TENANT, HOST)).toBeNull();
		const args = findMany.mock.calls[0][0];
		expect(args.where).toEqual({ databaseConfigId: TENANT, hostname: HOST });
		expect(args.select.tokenHash).toBeUndefined();
	});

	it("prefers the live enrolment over a revoked one", async () => {
		const enrolledAt = new Date("2026-09-01T00:00:00Z");
		findMany.mockResolvedValue([
			{ id: "d2", hostname: HOST, kind: "browser", revokedAt: new Date(), enrolledAt },
			{ id: "d1", hostname: HOST, kind: "browser", revokedAt: null, enrolledAt },
		]);
		expect((await findExtensionDevice(TENANT, HOST))?.id).toBe("d1");
	});
});

describe("the policy it receives", () => {
	it("is the browser channel's view, with the tools default split out and kinds equal to the default dropped", async () => {
		enforcement.mockResolvedValue({
			view: {
				aiGuard: "warn",
				aiGuardKinds: { ssn: "block", email: "warn" },
				aiTools: { default: "warn", openai: "allow", deepseek: "block" },
				aiWarnOverride: false,
			},
		});
		expect(await extensionPolicyFor(TENANT)).toEqual({
			sensitiveDefault: "warn",
			sensitiveKinds: { ssn: "block" },
			aiToolsDefault: "warn",
			aiTools: { openai: "allow", deepseek: "block" },
			warnOverride: false,
		});
		expect(enforcement).toHaveBeenCalledWith(TENANT);
	});

	it("allows unlisted tools when no default is set", async () => {
		enforcement.mockResolvedValue({ view: { aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true } });
		expect((await extensionPolicyFor(TENANT)).aiToolsDefault).toBe("allow");
	});
});

describe("the decisions it sent", () => {
	it("queries this tenant, this device and the extension source only", () => {
		const sql = extensionDecisionsQuery(TENANT, HOST, window);
		expect(sql).toContain(`= '${TENANT}'`);
		expect(sql).toContain(`host_name = '${HOST}'`);
		expect(sql).toContain("source = 'extension'");
		// A ReplacingMergeTree the collector may write twice: read once per event.
		expect(sql).toContain("shield360_guard_events FINAL");
	});

	it("escapes the host", () => {
		expect(extensionDecisionsQuery(TENANT, "browser:a'b", window)).toContain("host_name = 'browser:a\\'b'");
	});

	it("folds rows into outcome and site totals", () => {
		const folded = foldDecisions([
			{ outcome: "warned", client: "chatgpt-web", n: "3", last: "1790000000" },
			{ outcome: "blocked", client: "chatgpt-web", n: 1, last: 1790000100 },
			{ outcome: "masked", client: "claude-web", n: 2, last: 1789990000 },
			{ outcome: "sent_anyway", client: "claude-web", n: 1, last: 0 },
			{ outcome: "something-new", client: "gemini-web", n: 1, last: 0 },
		]);
		expect(folded.total).toBe(8);
		expect(folded.byOutcome).toEqual({ blocked: 1, masked: 2, warned: 4, sent_anyway: 1, allowed: 0 });
		expect(folded.byClient.map((c) => [c.client, c.total])).toEqual([
			["chatgpt-web", 4],
			["claude-web", 3],
			["gemini-web", 1],
		]);
		expect(folded.lastAt).toBe(new Date(1790000100 * 1000).toISOString());
	});

	it("reads as nothing when the table does not exist yet", async () => {
		collector.mockResolvedValue({ err: "Code: 60. DB::Exception: UNKNOWN_TABLE" });
		expect(await extensionDecisions(TENANT, HOST, window)).toEqual(expect.objectContaining({ total: 0, lastAt: null }));
	});

	it("passes any other failure on", async () => {
		collector.mockResolvedValue({ err: "connection refused" });
		await expect(extensionDecisions(TENANT, HOST, window)).rejects.toThrow("connection refused");
	});
});
