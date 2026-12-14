/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — adding a pack compiled from a public nuclei
 * exploit template as the environment's own patch. The route needs
 * policies.manage, refuses malformed or oversized JSON (400), validates the
 * pack with the feed's own validation, report-only and for the exposure's
 * CVE (422, nothing stored), refuses when this server cannot run the Coraza
 * pack tests (503, nothing stored), re-numbers it into the org range and
 * stores it as a draft whose test engine is Coraza. It is then approved
 * like any draft (Edge management needed), in its own environment only.
 */
// SHIELD: patch verification — the red team context imports the session helper, which loads an ESM-only hashing library.
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn(async () => null) }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined), withAccessLog: (_a: unknown, handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: jest.fn(async () => null) }));
jest.mock("@/lib/security/patch-feed/catalog", () => ({ ensurePatchFeed: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/rules/read", () => ({
	readInventory: jest.fn(async () => ({ apps: new Map(), unavailable: [] })),
	appRoutesOf: jest.fn(() => ({ shop: ["web"] })),
	readHits: jest.fn(async () => ({ window: {}, rules: {}, raspRules: {}, unavailable: [] })),
}));
jest.mock("@/lib/security/rules/http", () => ({ rulesCaller: jest.fn(), commitRuleSet: jest.fn() }));
jest.mock("@/lib/security/patch-feed/draft-tests", () => ({ ...jest.requireActual("@/lib/security/patch-feed/draft-tests"), corazaRunner: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: Edge route → service links from traces (edge-links.test.ts covers the read); none unless a test says so.
const edgeLinks = jest.fn(async () => [] as { route: string; service: string; traces: number }[]);
jest.mock("@/lib/security/patch-feed/edge-links", () => ({ ...jest.requireActual("@/lib/security/patch-feed/edge-links"), readEdgeServiceLinks: () => edgeLinks() }));
jest.mock("@/lib/prisma", () => {
	type Row = Record<string, unknown> & { id: string; databaseConfigId: string; status: string; advisory: string; createdAt: Date };
	const drafts: Row[] = [];
	let n = 0;
	const matches = (r: Row, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => r[k] === v);
	const client = {
		__drafts: drafts,
		databaseConfig: { findUnique: jest.fn() },
		raspSetting: { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn() },
		raspEnvironmentDefaults: { findUnique: jest.fn(async () => null) },
		edgeSettings: { findUnique: jest.fn(async () => null) },
		securityRuleSetVersion: { findFirst: jest.fn(async () => null) },
		policyChangeControl: { findUnique: jest.fn(async () => null) },
		virtualPatchProtection: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn() },
		knownCveImportRun: { findFirst: jest.fn(async () => null) },
		knownCveAdvisory: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
		knownCveSignal: { findMany: jest.fn(async () => []) },
		codeScanComponent: { findMany: jest.fn(async () => []), groupBy: jest.fn(async () => []) },
		virtualPatchDraft: {
			create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
				const row = { status: "draft", notes: "", requestShaped: false, edgePack: null, sdkRule: null, tests: {}, error: null, rawAnswer: "", pocProvided: false, decidedAt: null, decidedByUserId: null, ...data, id: `ckdraft${String(++n).padStart(18, "0")}`, createdAt: new Date() } as unknown as Row;
				drafts.push(row);
				return row;
			}),
			findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => drafts.filter((r) => matches(r, where))),
			findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => drafts.find((r) => matches(r, where)) ?? null),
			count: jest.fn(async ({ where }: { where: Record<string, unknown> }) => drafts.filter((r) => matches(r, where)).length),
			updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
				const hit = drafts.filter((r) => matches(r, where));
				hit.forEach((r) => Object.assign(r, data));
				return { count: hit.length };
			}),
			deleteMany: jest.fn(async () => ({ count: 0 })),
		},
	};
	return { __esModule: true, default: client };
});

import { readFileSync } from "fs";
import path from "path";
import { POST as COMPILED } from "@/app/api/security/virtual-patching/drafts/compiled/route";
import { POST as DECIDE } from "@/app/api/security/virtual-patching/drafts/decide/route";
import { GET as LIST } from "@/app/api/security/virtual-patching/drafts/route";
import { GET } from "@/app/api/security/virtual-patching/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { COMPILED_ID_MIN, COMPILED_MODEL } from "@/lib/security/patch-feed/compiled-candidate";
import { corazaRunner } from "@/lib/security/patch-feed/draft-tests";
import { forgetEnvironmentPatches } from "@/lib/security/patch-feed/org-patches";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const MANAGE_EDGE = [...MANAGE, "collector.manage"];
const CVE = "CVE-2024-39338";
const drafts = (prisma as unknown as { __drafts: Record<string, unknown>[] }).__drafts;

// The compiler's own output on its fixtures, re-targeted at the CVE the test environment is exposed to.
const GOLDEN = path.join(__dirname, "..", "..", "..", "..", "..", "..", "..", "cli", "internal", "nucleicompile", "testdata", "golden-candidates.json");
const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as { edgePacks: { id: string; cve: string }[] };
const compiledFor = (id: string, cve = CVE) => {
	const p = golden.edgePacks.find((x) => x.id === id)!;
	return JSON.parse(JSON.stringify(p).split(p.cve).join(cve)) as Record<string, unknown> & { rules: string[] };
};
const PACK = compiledFor("nuclei-cve-2099-10004");

const as = (permissions: string[] | null, env: "a" | "b" = "a") => {
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: `u_${env}`, organisationId: `org_${env}`, roleKey: "custom", permissions: new Set(permissions) } : null);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, `cfg_${env}`]);
};
const post = (body: unknown) =>
	COMPILED(new Request("http://localhost/api/security/virtual-patching/drafts/compiled", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const decide = (body: unknown) => DECIDE(new Request("http://localhost/api/security/virtual-patching/drafts/decide", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const coraza = jest.fn();

const recent = new Date(Date.now() - 3_600_000).toISOString().replace("T", " ").replace("Z", "");
const AXIOS = { app: "shop", ecosystem: "npm", name: "axios", version: "1.5.0", first_seen: recent, last_seen: recent };

beforeEach(() => {
	jest.clearAllMocks();
	drafts.length = 0;
	forgetEnvironmentPatches("cfg_a");
	forgetEnvironmentPatches("cfg_b");
	process.env.SHIELD360_KCVE_COMPILED_PER_HOUR = "1000";
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [AXIOS] });
	(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue(null);
	coraza.mockResolvedValue({ ok: true, errors: [] });
	(corazaRunner as jest.Mock).mockReturnValue(coraza);
});

afterAll(() => {
	delete process.env.SHIELD360_KCVE_COMPILED_PER_HOUR;
});

describe("POST /api/security/virtual-patching/drafts/compiled", () => {
	it("needs policies.manage", async () => {
		as(null);
		expect((await post({ advisory: CVE, pack: PACK })).status).toBe(401);
		as(READ);
		expect((await post({ advisory: CVE, pack: PACK })).status).toBe(403);
		expect(coraza).not.toHaveBeenCalled();
		expect(drafts).toHaveLength(0);
	});

	it("refuses malformed, oversized and unexpected input (400)", async () => {
		as(MANAGE);
		expect((await post("{not json")).status).toBe(400);
		expect((await post("x".repeat(300 * 1024))).status).toBe(400);
		const extra = await post({ advisory: CVE, pack: PACK, poc: "x" });
		expect(extra.status).toBe(400);
		expect((await extra.json()).field).toBe("fields");
		expect((await post({ advisory: "../x", pack: PACK })).status).toBe(400);
		expect((await post({ advisory: CVE, pack: [PACK] })).status).toBe(400);
		expect(coraza).not.toHaveBeenCalled();
		expect(drafts).toHaveLength(0);
	});

	it("refuses a pack that fails the feed checks, blocks, or is for another CVE (422), storing nothing", async () => {
		as(MANAGE);
		for (const [pack, reason] of [
			[{ ...PACK, rules: PACK.rules.map((r) => r.replace(",pass,", ",deny,")) }, "edge_pack.disruptive"],
			[{ ...PACK, rules: PACK.rules.map((r) => r.replace(",pass,", ",pass,ctl:ruleEngine=Off,")) }, "edge_pack.rules[0].forbidden_action"],
			[compiledFor("nuclei-cve-2099-10004", "CVE-2099-10004"), "edge_pack.cve.other_advisory"],
			[{ ...PACK, misses: [] }, "edge_pack.misses.too_few"],
		] as const) {
			const res = await post({ advisory: CVE, pack });
			expect(res.status).toBe(422);
			expect((await res.json()).reason).toBe(reason);
		}
		expect(coraza).not.toHaveBeenCalled();
		expect(drafts).toHaveLength(0);
	});

	it("refuses when this server cannot run the Coraza pack tests (503), storing nothing", async () => {
		as(MANAGE);
		(corazaRunner as jest.Mock).mockReturnValue(null);
		const res = await post({ advisory: CVE, pack: PACK });
		expect(res.status).toBe(503);
		expect((await res.json()).code).toBe("validator_unavailable");
		// A runner that could not run (no report) is the same: the preview never stands in.
		(corazaRunner as jest.Mock).mockReturnValue(coraza);
		coraza.mockResolvedValue(null);
		expect((await post({ advisory: CVE, pack: PACK })).status).toBe(503);
		expect(drafts).toHaveLength(0);
	});

	it("stores the pack re-numbered into the org range, tested in Coraza, and it is approved like any draft", async () => {
		as(MANAGE_EDGE);
		const res = await post({ advisory: CVE, pack: { edgePacks: [PACK] } });
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(data).toMatchObject({ advisory: CVE, cve: CVE, status: "draft", model: COMPILED_MODEL, requestShaped: true, error: null, approvable: true, sdkRule: null, notes: CVE });
		expect(data.edgePack.id).toMatch(/^org-[0-9a-f]{8}$/);
		expect(data.edgePack.rules[0]).toContain(`id:${COMPILED_ID_MIN},`);
		expect(data.edgePack.rules[0]).toContain("deny,status:403");
		expect(data.tests).toMatchObject({ engine: "coraza", passed: true });
		// Coraza got the pack as delivered.
		expect(coraza).toHaveBeenCalledWith(expect.objectContaining({ id: data.edgePack.id, rules: data.edgePack.rules }));
		expect(drafts[0].databaseConfigId).toBe("cfg_a");
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.draft.create", metadata: expect.objectContaining({ tenantId: "cfg_a", source: "nuclei", testEngine: "coraza", testsPassed: true }) }));

		// A second compiled pack while the first is pending takes the next block.
		const second = await (await post({ advisory: CVE, pack: compiledFor("nuclei-cve-2099-10002") })).json();
		expect(second.data.edgePack.rules[0]).toContain(`id:${COMPILED_ID_MIN + 10},`);

		const approved = await decide({ id: data.id, decision: "approve" });
		expect(approved.status).toBe(200);
		as(READ, "a");
		const exposures = (await (await GET(new Request("http://localhost/api/security/virtual-patching"))).json()).data.exposures as { advisory: string; coverage: string; protections: { edge: { id: string }[] } }[];
		const mine = exposures.find((e) => e.advisory === CVE)!;
		expect(mine.coverage).toBe("patched");
		expect(mine.protections.edge.map((p) => p.id)).toEqual([data.edgePack.id]);

		// Another environment does not see it.
		as(READ, "b");
		expect((await (await LIST(new Request("http://localhost/api/security/virtual-patching/drafts"))).json()).data.drafts).toEqual([]);
	});

	it("stores a pack whose Coraza tests fail, and it cannot be approved", async () => {
		as(MANAGE_EDGE);
		coraza.mockResolvedValue({ ok: false, errors: ["hits[0] GET /api/v2/status: no rule of the pack matched"] });
		const { data } = await (await post({ advisory: CVE, pack: PACK })).json();
		expect(data).toMatchObject({ approvable: false, tests: { engine: "coraza", passed: false } });
		const res = await decide({ id: data.id, decision: "approve" });
		expect(res.status).toBe(409);
	});

	it("is rate limited per organization", async () => {
		as(MANAGE);
		process.env.SHIELD360_KCVE_COMPILED_PER_HOUR = "1";
		await post({ advisory: CVE, pack: PACK });
		const limited = await post({ advisory: CVE, pack: PACK });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Retry-After")).toBeTruthy();
	});

	it("refuses an advisory the environment is not exposed to", async () => {
		as(MANAGE);
		expect((await post({ advisory: "CVE-2023-32681", pack: compiledFor("nuclei-cve-2099-10004", "CVE-2023-32681") })).status).toBe(404);
	});
});
