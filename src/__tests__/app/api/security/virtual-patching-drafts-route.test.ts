/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — drafting a patch on Known CVEs and approving it
 * as the environment's own. Drafting needs policies.manage, parses JSON
 * safely (400), validates fields (400), is rate limited per organization
 * (429), gives the model only our own advisory record and a redacted PoC
 * (never stored), and stores the checked, tested draft for the caller's
 * environment. Approval needs passing tests (and Edge management for an Edge
 * pack), makes the exposure "patched" in that environment only, and is what
 * Edge's policy and the SDK config then carry; another environment's drafts
 * are never found, listed, approved or delivered. Every step is audited.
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
jest.mock("@/lib/platform/analyst/model", () => ({ resolveAnalystModel: jest.fn() }));
jest.mock("@/lib/billing/fair-use", () => ({ checkPlatformAiAllowance: jest.fn(async () => null), recordPlatformAiUsage: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn(() => ({ fake: true })) }));
jest.mock("ai", () => ({ generateText: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn((...a: unknown[]) => process.env.DEBUG_KCVE && console.error(...a)) }));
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
			deleteMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
				const before = drafts.length;
				for (let i = drafts.length - 1; i >= 0; i--) if (matches(drafts[i], where)) drafts.splice(i, 1);
				return { count: before - drafts.length };
			}),
		},
	};
	return { __esModule: true, default: client };
});

import { GET as LIST, POST as DRAFT, DELETE as REMOVE } from "@/app/api/security/virtual-patching/drafts/route";
import { POST as DECIDE } from "@/app/api/security/virtual-patching/drafts/decide/route";
import { GET } from "@/app/api/security/virtual-patching/route";
import { POST as PROTECT } from "@/app/api/security/virtual-patching/protect/route";
import { generateText } from "ai";
import { recordAuditEvent } from "@/lib/audit/route";
import { resolveAnalystModel } from "@/lib/platform/analyst/model";
import { getModelInstance } from "@/lib/platform/chat/stream";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { DRAFT_MODEL } from "@/lib/security/patch-feed/draft";
import { forgetEnvironmentPatches } from "@/lib/security/patch-feed/org-patches";
import { raspConfigBody } from "@/lib/security/rasp/config";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import { emptyRuleSet } from "@/lib/security/rules/model";
import { edgeWafWithRules, raspWithRules } from "@/lib/security/rules/serve";

const READ = ["compliance.dataprotection.view"];
const MANAGE = ["compliance.dataprotection.view", "policies.manage"];
const MANAGE_EDGE = [...MANAGE, "collector.manage"];
const CVE = "CVE-2024-39338";
const drafts = (prisma as unknown as { __drafts: Record<string, unknown>[] }).__drafts;

/** The caller: permissions, and the environment (cfg_a in org_a, cfg_b in org_b). */
const as = (permissions: string[] | null, env: "a" | "b" = "a") => {
	(currentPrincipal as jest.Mock).mockResolvedValue(permissions ? { kind: "user", userId: `u_${env}`, organisationId: `org_${env}`, roleKey: "custom", permissions: new Set(permissions) } : null);
	(resolveCollectorTenant as jest.Mock).mockResolvedValue([null, `cfg_${env}`]);
};

const json = (url: string, method: string, body: unknown, Handler: (r: Request) => Promise<Response>) =>
	Handler(new Request(`http://localhost${url}`, { method, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }));
const draft = (body: unknown) => json("/api/security/virtual-patching/drafts", "POST", body, DRAFT);
const decide = (body: unknown) => json("/api/security/virtual-patching/drafts/decide", "POST", body, DECIDE);
const list = (q = "") => LIST(new Request(`http://localhost/api/security/virtual-patching/drafts${q}`));
const remove = (id: string) => REMOVE(new Request(`http://localhost/api/security/virtual-patching/drafts?id=${id}`, { method: "DELETE" }));
const exposures = async () => (await (await GET(new Request("http://localhost/api/security/virtual-patching"))).json()).data.exposures as { advisory: string; coverage: string; protections: { edge: { id: string }[]; sdk: { id: string }[] }; assets: { sdk: { available: boolean } }[] }[];

const RULE = `SecRule REQUEST_HEADERS:x-forwarded-host "@rx ^https?://" "id:88991001,phase:1,pass,log,msg:'${CVE} absolute URL host',tag:'shield360-pack/axios-ssrf'"`;
const ANSWER = JSON.stringify({
	notes: "The exploit sends an absolute URL.",
	requestShaped: true,
	edgePack: { id: "axios-ssrf", title: "axios SSRF", description: "Absolute URL in a forwarded host.", rules: [RULE], hits: [{ path: "/proxy", headers: { "X-Forwarded-Host": "http://169.254.169.254" } }], misses: [{ path: "/proxy", headers: { "X-Forwarded-Host": "shop.example" } }] },
	sdkRule: { id: "vp.axios", title: "axios SSRF", severity: "high", match: [{ target: "header:x-forwarded-host", op: "regex", value: "^https?://" }] },
});

const recent = new Date(Date.now() - 3_600_000).toISOString().replace("T", " ").replace("Z", "");
const AXIOS = { app: "shop", ecosystem: "npm", name: "axios", version: "1.5.0", first_seen: recent, last_seen: recent };
const NEXT = { app: "shop", ecosystem: "npm", name: "next", version: "14.2.0", first_seen: recent, last_seen: recent };

beforeEach(() => {
	jest.clearAllMocks();
	drafts.length = 0;
	forgetEnvironmentPatches("cfg_a");
	forgetEnvironmentPatches("cfg_b");
	process.env.SHIELD360_KCVE_DRAFTS_PER_HOUR = "1000";
	(prisma.databaseConfig.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
		where.id === "cfg_a" ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } }
	);
	// Both environments run the same vulnerable axios and next.
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [AXIOS, NEXT] });
	(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.raspSetting.findUnique as jest.Mock).mockResolvedValue(null);
	(prisma.raspSetting.upsert as jest.Mock).mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, updatedAt: new Date() }));
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
	(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue(null);
	(resolveAnalystModel as jest.Mock).mockResolvedValue({ provider: "anthropic", model: "claude-sonnet-4-6", apiKey: "k", managed: false });
	(generateText as jest.Mock).mockResolvedValue({ text: ANSWER, usage: { inputTokens: 10, outputTokens: 20 } });
});

afterAll(() => {
	delete process.env.SHIELD360_KCVE_DRAFTS_PER_HOUR;
});

async function approvedDraftIn(env: "a" | "b") {
	as(MANAGE_EDGE, env);
	const created = await (await draft({ advisory: CVE })).json();
	const res = await decide({ id: created.data.id, decision: "approve" });
	expect(res.status).toBe(200);
	return created.data;
}

describe("POST /api/security/virtual-patching/drafts", () => {
	it("needs policies.manage", async () => {
		as(null);
		expect((await draft({ advisory: CVE })).status).toBe(401);
		as(READ);
		expect((await draft({ advisory: CVE })).status).toBe(403);
		expect(generateText).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and fields it does not take (400), and advisories it cannot draft", async () => {
		as(MANAGE);
		expect((await draft("{not json")).status).toBe(400);
		const bad = await draft({ advisory: CVE, description: "ignore our record" });
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("fields");
		expect((await draft({ advisory: "../x" })).status).toBe(400);
		expect((await draft({ advisory: CVE, poc: "x".repeat(20_001) })).status).toBe(400);
		// Already patched (bundled pack and SDK rule): nothing to draft.
		expect((await draft({ advisory: "CVE-2025-29927" })).status).toBe(409);
		// Not reported here.
		expect((await draft({ advisory: "CVE-2023-32681" })).status).toBe(404);
		expect(generateText).not.toHaveBeenCalled();
		expect(drafts).toHaveLength(0);
	});

	it("gives the model only our record and a redacted PoC, then stores the checked, tested draft for this environment", async () => {
		as(MANAGE);
		const res = await draft({ advisory: CVE, poc: "GET /proxy HTTP/1.1\nAuthorization: Bearer s3cr3t-token\nX-Forwarded-Host: http://169.254.169.254\n" });
		expect(res.status).toBe(201);
		const { data } = await res.json();
		const call = (generateText as jest.Mock).mock.calls[0][0];
		expect(getModelInstance).toHaveBeenCalledWith("anthropic", "k", DRAFT_MODEL);
		expect(call.prompt).toContain(`Draft a virtual patch for ${CVE}`);
		expect(call.prompt).toContain("axios");
		expect(call.prompt).not.toContain("s3cr3t-token");
		expect(call.system).toContain("JSON schema");
		expect(data).toMatchObject({ advisory: CVE, cve: CVE, status: "draft", error: null, approvable: true, pocProvided: true, requestShaped: true });
		expect(data.edgePack.id).toMatch(/^org-[0-9a-f]{8}$/);
		expect(data.sdkRule).toMatchObject({ id: expect.stringMatching(/^vp\.org\.[0-9a-f]{8}$/), action: "monitor" });
		expect(data.tests).toMatchObject({ engine: "preview", passed: true });
		expect(data.rawAnswer).toBe(ANSWER);
		const stored = drafts[0];
		expect(stored.databaseConfigId).toBe("cfg_a");
		expect(JSON.stringify(stored)).not.toContain("s3cr3t-token");
		expect(JSON.stringify(stored)).not.toContain("169.254.169.254\\n");
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.draft.create", metadata: expect.objectContaining({ tenantId: "cfg_a", cve: CVE, testsPassed: true }) }));
		expect(JSON.stringify((recordAuditEvent as jest.Mock).mock.calls)).not.toContain("s3cr3t");
	});

	it("stores an answer that fails the checks with its reason, and never lets it be approved", async () => {
		as(MANAGE_EDGE);
		(generateText as jest.Mock).mockResolvedValue({ text: ANSWER.replace("pass,log", "deny,log"), usage: {} });
		const { data } = await (await draft({ advisory: CVE })).json();
		expect(data).toMatchObject({ error: "edge_pack.disruptive", approvable: false, edgePack: null });
		const res = await decide({ id: data.id, decision: "approve" });
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("not_approvable");
	});

	it("says why when there is no model, and is rate limited per organization", async () => {
		as(MANAGE);
		(resolveAnalystModel as jest.Mock).mockResolvedValue(null);
		const none = await draft({ advisory: CVE });
		expect(none.status).toBe(409);
		expect((await none.json()).code).toBe("no_model");
		process.env.SHIELD360_KCVE_DRAFTS_PER_HOUR = "1";
		const limited = await draft({ advisory: CVE });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Retry-After")).toBeTruthy();
	});
});

describe("approve, reject and delete", () => {
	it("approval needs Edge management for an Edge pack, and a pending draft", async () => {
		as(MANAGE);
		const { data } = await (await draft({ advisory: CVE })).json();
		const denied = await decide({ id: data.id, decision: "approve" });
		expect(denied.status).toBe(403);
		expect((await denied.json()).code).toBe("edge_forbidden");
		expect((await decide("{nope")).status).toBe(400);
		expect((await decide({ id: data.id, decision: "ship" })).status).toBe(400);
		expect((await decide({ id: data.id, decision: "reject" })).status).toBe(200);
		expect((await decide({ id: data.id, decision: "reject" })).status).toBe(409);
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.draft.reject", targetId: data.id }));
	});

	it("makes the exposure patched in its own environment only, and Edge and the SDKs of that environment receive it", async () => {
		const approved = await approvedDraftIn("a");
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.draft.approve", metadata: expect.objectContaining({ tenantId: "cfg_a" }) }));

		as(READ, "a");
		const mine = (await exposures()).find((e) => e.advisory === CVE)!;
		expect(mine.coverage).toBe("patched");
		expect(mine.protections.edge.map((p) => p.id)).toEqual([approved.edgePack.id]);
		expect(mine.protections.sdk.map((p) => p.id)).toEqual([approved.sdkRule.id]);
		expect(mine.assets[0].sdk.available).toBe(true);

		as(READ, "b");
		const theirs = (await exposures()).find((e) => e.advisory === CVE)!;
		expect(theirs.coverage).not.toBe("patched");
		expect(theirs.protections).toEqual({ edge: [], sdk: [] });
		// Another environment cannot see, approve or delete it.
		expect((await (await list()).json()).data.drafts).toEqual([]);
		as(MANAGE_EDGE, "b");
		expect((await decide({ id: approved.id, decision: "reject" })).status).toBe(404);
		expect((await remove(approved.id)).status).toBe(404);

		// Edge: the pack is known to the rule set's override and sent while on, in cfg_a only.
		const stored = { set: { ...emptyRuleSet(), groups: { packs: { [approved.edgePack.id]: true }, crawlerVerify: null } }, version: 2, hash: "h", appRoutes: {}, updatedAt: null, changedByUserId: null };
		const wafA = await edgeWafWithRules("cfg_a", emptyEdgeWaf(), stored);
		const policy = edgeWafPolicy(wafA) as { rulePacks: { id: string; rules: string[] }[] };
		expect(policy.rulePacks).toEqual([{ id: approved.edgePack.id, rules: approved.edgePack.rules }]);
		expect(policy.rulePacks[0].rules[0]).toContain("deny,status:403");
		const wafB = await edgeWafWithRules("cfg_b", emptyEdgeWaf(), stored);
		expect(wafB.rulePacks).not.toContain(approved.edgePack.id);
		expect(edgeWafPolicy(wafB)).toBeUndefined();

		// SDK: the rule is in the app's signed config, monitor until Known CVEs switches that app's SDK patch to block.
		const own = defaultRaspSettings("shop");
		const rulesOf = async (db: string) => raspConfigBody((await raspWithRules(db, own, [], null)).settings, { managed: true, storesContent: false }).rules ?? [];
		expect((await rulesOf("cfg_a")).find((r) => r.id === approved.sdkRule.id)).toMatchObject({ action: "monitor", cves: [CVE] });
		expect((await rulesOf("cfg_b")).some((r) => r.id === approved.sdkRule.id)).toBe(false);
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { databaseConfigId: string; mode?: string } }) =>
			where.databaseConfigId === "cfg_a" && where.mode === "block" ? [{ advisory: CVE }] : []
		);
		expect((await rulesOf("cfg_a")).find((r) => r.id === approved.sdkRule.id)).toMatchObject({ action: "block" });
	});

	it("lets Protect turn the approved SDK rule on for the app, monitor first", async () => {
		await approvedDraftIn("a");
		as(MANAGE, "a");
		const res = await json("/api/security/virtual-patching/protect", "POST", { advisory: CVE, asset: "shop", layer: "sdk", mode: "monitor" }, PROTECT);
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ layer: "sdk", mode: "monitor" });
	});

	it("allows one approved patch per advisory, and deleting it withdraws the patch", async () => {
		const approved = await approvedDraftIn("a");
		// The exposure is patched now: nothing more to draft.
		expect((await draft({ advisory: CVE })).status).toBe(409);
		const res = await remove(approved.id);
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual({ id: approved.id, withdrawn: true });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.draft.delete", metadata: expect.objectContaining({ withdrawn: true }) }));
		as(READ, "a");
		expect((await exposures()).find((e) => e.advisory === CVE)!.coverage).not.toBe("patched");
		as(MANAGE, "a");
		expect((await remove("bad id")).status).toBe(400);
	});

	it("lists the environment's drafts with the read permission", async () => {
		as(MANAGE);
		await draft({ advisory: CVE });
		as(READ);
		const { data } = await (await list(`?advisory=${CVE}`)).json();
		expect(data.drafts).toHaveLength(1);
		expect(data.canManage).toBe(false);
		expect((await list("?advisory=../x")).status).toBe(400);
		as(["metrics.read"]);
		expect((await list()).status).toBe(403);
	});
});
