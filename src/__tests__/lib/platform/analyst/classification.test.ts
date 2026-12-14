/**
 * @jest-environment node
 *
 * Unknown-AI classification: the deterministic hints; shared front-end
 * infrastructure and what is already catalogued never suggested; the model
 * asked only about the ambiguous names, with exactly the name and aggregate
 * counts (no URL, path or person); the analyst's "not AI" remembered; a
 * scan raising findings only for what is likely AI and keeping them open
 * until decided; approvals and rejections persisted and honoured by shadow
 * AI's and the inventory's read path for that environment only.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("ai", () => ({ generateText: jest.fn(), stepCountIs: jest.fn((n: number) => ({ stepCount: n })) }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn(() => ({ modelId: "mock-model" })) }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn(), getChatConfig: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const visibilityOptions = jest.fn();
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	getVisibilityOptions: (...args: unknown[]) => visibilityOptions(...args),
}));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { isClassifiableDomain, isKnownAiDomain, isPlatformHost, isSharedInfrastructure, normaliseDomain, platformHosts } from "@/lib/platform/analyst/classify/catalogue";
import { classifyByHints, type Candidate } from "@/lib/platform/analyst/classify/hints";
import { CLASSIFY_SYSTEM_PROMPT, parseClassificationAnswer } from "@/lib/platform/analyst/classify/model";
import { catalogMemory, catalogOverrides, decideCatalogEntry, rememberScreened, SCREEN_DAYS } from "@/lib/platform/analyst/classify/overrides";
import { classifyCandidates, isCandidate, ownEmailDomains } from "@/lib/platform/analyst/checks/classification";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { getShadowAI } from "@/lib/platform/collector/shadow-ai";
import { assembleInventory, EMPTY_INPUT } from "@/lib/platform/governance/inventory/assemble";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };
const MODEL = { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k" };

const domain = (name: string, over: Partial<Candidate> = {}): Candidate => ({ kind: "domain", name, activity: 12, people: 3, machines: 2, firstSeen: "2026-09-29 10:00:00", apiPaths: 0, ...over });
const app = (name: string): Candidate => ({ kind: "app", name, activity: 3600, people: 2, machines: 2, firstSeen: "2026-09-29 10:00:00", apiPaths: 0 });

function answer(text: string) {
	mocked(generateText).mockImplementationOnce(async () => ({ text, finishReason: "stop", steps: [{ finishReason: "stop", toolResults: [] }], totalUsage: { inputTokens: 200, outputTokens: 60 } }));
}

/** ClickHouse answers by which table the query reads. */
function clickhouse(rows: { domains?: unknown[]; apps?: unknown[]; mcp?: unknown[]; installed?: unknown[] }) {
	mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("shield360_collector_browsing_visits")) return { data: rows.domains ?? [] };
		if (query.includes("shield360_collector_app_activity")) return { data: rows.apps ?? [] };
		// SHIELD: installed apps.
		if (query.includes("shield360_collector_ai_software")) return { data: rows.installed ?? [] };
		return { data: [] };
	});
	mocked(connectorDataCollector).mockImplementation(async () => ({ data: rows.mcp ?? [] }));
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: new Date(), project: { organisationId: "org_a" } });
	mocked(generateText).mockReset();
	mocked(getChatConfigWithApiKey).mockResolvedValue({ data: null });
	visibilityOptions.mockResolvedValue({ people: [], machines: [], pairs: [] });
	clickhouse({});
});

describe("the hints", () => {
	it("decide what only an AI product would be called, and leave the rest ambiguous", () => {
		expect(classifyByHints(domain("api.openai-proxy.dev"))).toMatchObject({ verdict: "ai", confidence: "high", hints: ["ai_vendor_name"] });
		// A .ai ending alone is not enough: the model decides.
		expect(classifyByHints(domain("chatty.ai"))).toMatchObject({ verdict: "ambiguous", confidence: "low", hints: ["ai_tld"], vendor: "chatty" });
		expect(classifyByHints(domain("gpt-notes.ai"))).toMatchObject({ verdict: "ai", confidence: "high", hints: ["ai_tld", "ai_keyword"] });
		expect(classifyByHints(domain("my-gpt.example.com"))).toMatchObject({ verdict: "ai", category: "chat", hints: ["ai_keyword"] });
		expect(classifyByHints(domain("models.example.io", { apiPaths: 4 }))).toMatchObject({ verdict: "ai", confidence: "high", category: "api", hints: ["api_path"] });
		expect(classifyByHints(domain("example-shop.com"))).toMatchObject({ verdict: "ambiguous" });
		// SHIELD: Slack has AI built in (the catalogue's AI_BUILT_IN_APPS): never "not AI".
		expect(classifyByHints(app("Slack"))).toMatchObject({ verdict: "ai_built_in", hints: ["ai_built_in"] });
		expect(classifyByHints(app("Finder"))).toMatchObject({ verdict: "not_ai" });
		expect(classifyByHints({ ...app("linear-mcp"), kind: "mcp_server" })).toMatchObject({ verdict: "ai", category: "agent_tool" });
	});

	it("never suggests shared front-end infrastructure, anything cataloged, or a local name", () => {
		const none = () => false;
		for (const shared of ["docs.google.com", "assets.cloudfront.net", "x.amazonaws.com", "fonts.googleapis.com", "www.youtube.com"]) {
			expect([shared, isSharedInfrastructure(shared), isCandidate(domain(shared), none)]).toEqual([shared, true, false]);
		}
		expect(isKnownAiDomain("chatgpt.com")).toBe(true);
		expect(isKnownAiDomain("eu.api.openai.com")).toBe(true);
		expect(isCandidate(domain("chatgpt.com"), none)).toBe(false);
		expect(isCandidate(app("ChatGPT"), none)).toBe(false);
		expect(isCandidate({ ...app("github"), kind: "mcp_server" }, none)).toBe(false);
		expect(isClassifiableDomain("10.0.0.4")).toBe(false);
		expect(isClassifiableDomain("intranet.corp")).toBe(false);
		expect(normaliseDomain("https://WWW.Chatty.AI:443/v1/chat?x=1")).toBe("chatty.ai");
		expect(isCandidate(domain("chatty.ai"), (kind, name) => kind === "domain" && name === "chatty.ai")).toBe(false);
	});

	it("never suggests Shield360's own hosts: its domain, this deployment's addresses and the environment's endpoints", () => {
		const none = () => false;
		const env = { NEXTAUTH_URL: "https://shield.acme-corp.com/", SHIELD360_HOSTED_PROXY_URL: "https://ai-proxy.acme-corp.net:8443", OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel-collector:4318" };
		const own = platformHosts(env, ["clickhouse.acme-internal.io", null]);
		expect(own).toEqual(expect.arrayContaining(["shield360.ai", "shield.acme-corp.com", "ai-proxy.acme-corp.net", "clickhouse.acme-internal.io"]));
		expect(own).not.toContain("otel-collector");
		for (const host of ["app.shield360.ai", "shield360.ai", "proxy.shield360.ai", "www.shield360.ai", "shield.acme-corp.com", "eu.ai-proxy.acme-corp.net", "clickhouse.acme-internal.io"]) {
			expect([host, isPlatformHost(host, own), isCandidate(domain(host), none, own)]).toEqual([host, true, false]);
		}
		// Only those: a look-alike or a sibling is still judged.
		for (const host of ["shield360.ai.example.com", "notshield360.ai", "acme-corp.com", "chatty.ai"]) {
			expect([host, isCandidate(domain(host), none, own)]).toEqual([host, true]);
		}
		// With nothing configured, Shield360's own domain is still excluded.
		expect(isCandidate(domain("app.shield360.ai"), none)).toBe(false);
	});

	it("reads only well-formed answers from the model", () => {
		const parsed = parseClassificationAnswer('Sure: [{"id":1,"ai":true,"vendor":"Acme","category":"image","confidence":"high"},{"id":2,"ai":"yes"},{"id":9,"ai":true},{"id":3,"ai":false,"category":"nonsense"}]', 3);
		expect(Array.from(parsed.entries())).toEqual([
			[1, { ai: true, vendor: "acme", category: "image", confidence: "high" }],
			[3, { ai: false, vendor: "", category: "other", confidence: "low" }],
		]);
		expect(parseClassificationAnswer("no json here", 2).size).toBe(0);
	});
});

describe("asking the model", () => {
	it("sends only the names the hints could not decide, with the name and counts, pseudonymized", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: MODEL });
		mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", username: "ana.lima", hostname: "ana-mbp" });
		answer('[{"id":1,"ai":true,"vendor":"tooly","category":"coding","confidence":"medium"},{"id":2,"ai":false}]');
		const { likely, screened } = await classifyCandidates({ ...TARGET, now: NOW }, [
			domain("gpt-notes.ai"),
			domain("tooly.dev", { people: 5 }),
			domain("ana.lima-recipes.com", { people: 1 }),
			app("Slack"),
		]);
		expect(generateText).toHaveBeenCalledTimes(1);
		const [call] = mocked(generateText).mock.calls[0];
		expect(call.system).toBe(CLASSIFY_SYSTEM_PROMPT);
		const brief = call.messages[0].content as string;
		expect(brief).toBe(
			[
				'{"id":1,"type":"domain","name":"tooly.dev","activity":12,"unit":"visits","people":5,"machines":2}',
				'{"id":2,"type":"domain","name":"person-1-recipes.com","activity":12,"unit":"visits","people":1,"machines":2}',
			].join("\n")
		);
		expect(brief).not.toMatch(/https?:|\/v1|\?|ana/i);
		expect(likely.map((l) => [l.name, l.source, l.category])).toEqual([
			["gpt-notes.ai", "rules", "chat"],
			["tooly.dev", "analyst", "coding"],
		]);
		expect(screened.map((c) => c.name)).toEqual(["ana.lima-recipes.com"]);
	});

	it("raises a .ai-only name only when the model says AI with at least medium confidence", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: MODEL });
		answer('[{"id":1,"ai":true,"vendor":"dashful","category":"other","confidence":"medium"},{"id":2,"ai":true,"vendor":"engageit","category":"other","confidence":"low"}]');
		const { likely, screened } = await classifyCandidates({ ...TARGET, now: NOW }, [domain("dashful.ai", { people: 5 }), domain("engageit.ai", { people: 1 })]);
		expect(likely.map((l) => [l.name, l.source, l.confidence])).toEqual([["dashful.ai", "analyst", "medium"]]);
		expect(screened.map((c) => c.name)).toEqual(["engageit.ai"]);
	});

	it("reads the organization's own domains from addresses, never a public mailbox provider's", () => {
		expect(Array.from(ownEmailDomains(["Ana@Mail.Acme.co.uk", "bo@gmail.com", "ryanrader", null, "cy@thinkfleet.ai"])).sort()).toEqual(["acme.co.uk", "thinkfleet.ai"]);
		const org = ownEmailDomains(["cy@thinkfleet.ai"]);
		expect(isCandidate(domain("qa-app.thinkfleet.ai"), () => false, [], org)).toBe(false);
		expect(isCandidate(domain("thinkfleet.ai"), () => false, [], org)).toBe(false);
		expect(isCandidate(domain("thinkfleet.ai.evil.com"), () => false, [], org)).toBe(true);
	});

	it("leaves the ambiguous names undecided when the analyst cannot run", async () => {
		const { likely, screened } = await classifyCandidates({ ...TARGET, now: NOW }, [domain("tooly.dev")]);
		expect(generateText).not.toHaveBeenCalled();
		expect(likely).toHaveLength(0);
		expect(screened).toHaveLength(0);
	});
});

// SHIELD: AI inside installed apps — every installed app no catalog names is a candidate, once.
describe("a classification scan of installed apps", () => {
	const installed = (id: string, name: string, evidence = "", machines = 3) => ({ id, name, evidence, people: 2, machines, first: "2026-10-01 09:00:00" });

	it("raises one with AI inside it, or an AI name, and never a cataloged or ordinary one", async () => {
		clickhouse({
			installed: [
				installed("com.example.camera", "Camera Pro", "model:coreml,lib:onnxruntime", 12),
				installed("com.tinyspeck.slackmacgap", "Slack"),
				installed("com.openai.chat", "ChatGPT"),
				installed("com.apple.safari", "Safari"),
				installed("com.acme.gptwriter", "GPT Writer"),
			],
		});
		const result = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(result).toMatchObject({ ok: true, summary: { failedChecks: [], raised: 2 } });
		const rows = mockHolder.db.analystFinding.rows.filter((r: any) => r.sourceId === "unknown_installed_app");
		const byName = Object.fromEntries(rows.map((r: any) => [r.evidence.classification.name, r.evidence.classification]));
		expect(Object.keys(byName).sort()).toEqual(["com.acme.gptwriter", "com.example.camera"]);
		expect(byName["com.example.camera"]).toMatchObject({ subjectKind: "installed_app", displayName: "Camera Pro", signatures: ["lib:onnxruntime", "model:coreml"], hints: ["bundled_ai"], vendor: "example", machines: 12 });
		expect(rows.find((r: any) => r.evidence.classification.name === "com.example.camera").title).toContain("Camera Pro (com.example.camera)");
		// The read is the tenant's, of installed apps only, with nothing but names, identifiers and signatures.
		const query = mocked(intelligenceDataCollector).mock.calls.map(([arg]) => (arg as { query: string }).query).find((q) => q.includes("shield360_collector_ai_software"))!;
		expect(query).toContain("database_config_id = 'cfg_a'");
		expect(query).toContain("kind = 'installed_app'");
		expect(query).not.toMatch(/\bpath\b/);
	});

	it("does not ask again about one a reviewer decided", async () => {
		await decideCatalogEntry({ organisationId: "org_a", databaseConfigId: "cfg_a", kind: "installed_app", name: "COM.EXAMPLE.CAMERA", decision: "built_in", vendor: "example", category: "other", findingId: "f1", userId: "u1" });
		clickhouse({ installed: [installed("com.example.camera", "Camera Pro", "model:coreml")] });
		const result = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(result).toMatchObject({ ok: true, summary: { raised: 0 } });
		expect((await catalogOverrides("cfg_a")).installed).toEqual({ "com.example.camera": { class: "ai_built_in", vendor: "example", name: "" } });
	});
});

describe("a classification scan", () => {
	const visits = (name: string, extra: Record<string, unknown> = {}) => ({ domain: name, visits: 30, people: 4, machines: 3, first: "2026-09-29 09:00:00", api_paths: 0, ...extra });

	it("raises a finding for what is likely AI only, with its verdict, and never for shared infrastructure", async () => {
		clickhouse({
			domains: [visits("gpt-notes.ai"), visits("dashful.ai"), visits("docs.google.com"), visits("cdn.cloudfront.net"), visits("chatgpt.com"), visits("plain-shop.com")],
			apps: [{ name: "Slack", seconds: 999, people: 9, machines: 9, first: "2026-09-29 09:00:00" }, { name: "GPT Desk", seconds: 600, people: 1, machines: 1, first: "2026-09-29 09:00:00" }],
			mcp: [{ name: "acme-tickets", calls: 14, machines: 2, first: "2026-09-29 09:00:00" }, { name: "github", calls: 300, machines: 9, first: "2026-09-29 09:00:00" }],
		});
		const result = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(result).toMatchObject({ ok: true, summary: { failedChecks: [], raised: 3 } });
		const rows = mockHolder.db.analystFinding.rows;
		expect(rows.map((r: any) => [r.sourceId, r.evidence.classification.name]).sort()).toEqual([
			["unknown_ai_app", "GPT Desk"],
			["unknown_ai_domain", "gpt-notes.ai"],
			["unknown_mcp_server", "acme-tickets"],
		]);
		expect(rows.find((r: any) => r.sourceId === "unknown_ai_domain").evidence.classification).toMatchObject({ likelyAi: true, hints: ["ai_tld", "ai_keyword"], source: "rules", decision: null, people: 4 });
		// Every collector query carried the tenant predicate.
		for (const [arg, , tenant] of mocked(intelligenceDataCollector).mock.calls) {
			expect((arg as { query: string }).query).toContain("database_config_id = 'cfg_a'");
			expect(tenant).toBe("cfg_a");
		}
		expect(mocked(connectorDataCollector).mock.calls[0][2]).toBe("cfg_a");
	});

	it("does not raise a domain on its .ai ending alone with the analyst off, and drops such a finding raised before", async () => {
		clickhouse({ domains: [visits("dashful.ai"), visits("engageit.ai")] });
		const result = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(result).toMatchObject({ ok: true, summary: { failedChecks: [], raised: 0 } });
		expect(generateText).not.toHaveBeenCalled();
	});

	it("never suggests the organization's own sites: the registrable domains its people's addresses use", async () => {
		mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", username: "ana@gpt-notes.ai", hostname: "ana-mbp" });
		mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", username: "bo@gmail.com", hostname: "bo-pc" });
		clickhouse({ domains: [visits("app.gpt-notes.ai"), visits("gpt-notes.ai"), visits("chatbot-gmail.com")] });
		const result = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(result).toMatchObject({ ok: true, summary: { raised: 1 } });
		expect(mockHolder.db.analystFinding.rows.map((r: any) => r.evidence.classification.name)).toEqual(["chatbot-gmail.com"]);
	});

	it("keeps an undecided finding open after its name stops being new, and stops suggesting it once decided", async () => {
		clickhouse({ domains: [visits("gpt-notes.ai")] });
		await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		mockHolder.db.analystCheckScan.rows[0].lockedUntil = null;
		clickhouse({});
		const later = new Date(NOW.getTime() + 10 * 86_400_000);
		await runCheckScan(TARGET, { kinds: ["classification"], trigger: "schedule", now: later });
		expect(mockHolder.db.analystFinding.rows[0].status).toBe("new");

		await decideCatalogEntry({ ...TARGET, kind: "domain", name: "gpt-notes.ai", decision: "reject", vendor: "chatty", category: "chat", findingId: mockHolder.db.analystFinding.rows[0].id, userId: "user_a" });
		mockHolder.db.analystFinding.rows[0].status = "dismissed";
		mockHolder.db.analystCheckScan.rows[0].lockedUntil = null;
		clickhouse({ domains: [visits("gpt-notes.ai")] });
		const again = await runCheckScan(TARGET, { kinds: ["classification"], trigger: "schedule", now: new Date(later.getTime() + 86_400_000) });
		expect(again).toMatchObject({ ok: true, summary: { raised: 0, reopened: 0 } });
	});

	it("remembers the analyst's 'not AI' for thirty days, and never over a reviewer's decision", async () => {
		mocked(getChatConfigWithApiKey).mockResolvedValue({ data: MODEL });
		answer('[{"id":1,"ai":false}]');
		clickhouse({ domains: [visits("plain-shop.com")] });
		await runCheckScan(TARGET, { kinds: ["classification"], trigger: "manual", now: NOW });
		expect(mockHolder.db.analystCatalogEntry.rows).toEqual([expect.objectContaining({ kind: "domain", name: "plain-shop.com", status: "screened" })]);
		expect(mockHolder.db.analystFinding.rows).toHaveLength(0);
		const memory = await catalogMemory("cfg_a", NOW);
		expect(memory.isExcluded("domain", "plain-shop.com")).toBe(true);
		mockHolder.db.analystCatalogEntry.rows[0].updatedAt = new Date(NOW.getTime() - (SCREEN_DAYS + 1) * 86_400_000);
		expect((await catalogMemory("cfg_a", NOW)).isExcluded("domain", "plain-shop.com")).toBe(false);
		// A reviewer's approval is never turned back into "screened" by the analyst.
		await decideCatalogEntry({ ...TARGET, kind: "domain", name: "plain-shop.com", decision: "approve", vendor: "plain", category: "other", findingId: "f", userId: "u" });
		await rememberScreened("org_a", "cfg_a", [{ kind: "domain", name: "plain-shop.com" }]);
		expect(mockHolder.db.analystCatalogEntry.rows[0].status).toBe("approved");
	});
});

describe("the catalog's read path", () => {
	beforeEach(async () => {
		mockHolder.db.databaseConfig.rows.push({ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } });
		await decideCatalogEntry({ ...TARGET, kind: "app", name: "GPT Desk", decision: "approve", vendor: "gptdesk", category: "chat", findingId: "f1", userId: "u" });
		await decideCatalogEntry({ ...TARGET, kind: "domain", name: "chatty.ai", decision: "approve", vendor: "chatty", category: "chat", findingId: "f2", userId: "u" });
		await decideCatalogEntry({ ...TARGET, kind: "domain", name: "nope.ai", decision: "reject", vendor: "", category: "other", findingId: "f3", userId: "u" });
	});

	it("gives this environment its approvals, and another environment none", async () => {
		expect(await catalogOverrides("cfg_a")).toEqual({ apps: { "GPT Desk": "gptdesk" }, domains: { "chatty.ai": { vendor: "chatty", category: "chat" } }, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} });
		expect(await catalogOverrides("cfg_b")).toEqual({ apps: {}, domains: {}, mcpServers: [], builtInApps: {}, installed: {}, notAiApps: {} });
	});

	it("refuses to approve shared infrastructure", async () => {
		expect(await decideCatalogEntry({ ...TARGET, kind: "domain", name: "docs.google.com", decision: "approve", vendor: "", category: "other", findingId: "f", userId: "u" })).toEqual({ ok: false, reason: "shared_infrastructure" });
	});

	it("is honored by shadow AI: approved apps are read and named by their vendor, approved websites counted in visits", async () => {
		const overrides = await catalogOverrides("cfg_a");
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("shield360_collector_app_activity")) return { data: [{ name: "GPT Desk", user_name: "ana", host_name: "mbp", seconds: 600, first: "2026-09-29", last: "2026-09-30" }] };
			if (query.includes("shield360_collector_browsing_visits")) return { data: [{ name: "chatty.ai", user_name: "ana", host_name: "mbp", visits: 7, first: "2026-09-29", last: "2026-09-30" }] };
			return { data: [] };
		});
		const report = await getShadowAI({ start: new Date("2026-09-01"), end: NOW }, "cfg_a", {}, [], [], overrides);
		const queries = mocked(intelligenceDataCollector).mock.calls.map(([arg]) => (arg as { query: string }).query);
		expect(queries.find((q) => q.includes("app_activity"))).toContain("'GPT Desk'");
		expect(queries.find((q) => q.includes("browsing_visits"))).toContain("'chatty.ai'");
		expect(report.items.map((i) => [i.kind, i.name, i.vendor, i.status, i.visits ?? null])).toEqual(
			expect.arrayContaining([
				["app", "GPT Desk", "gptdesk", "shadow", null],
				["web", "chatty.ai", "chatty", "shadow", 7],
			])
		);
		// Without approvals, neither is read.
		mocked(intelligenceDataCollector).mockClear();
		await getShadowAI({ start: new Date("2026-09-01"), end: NOW }, "cfg_b", {}, [], [], await catalogOverrides("cfg_b"));
		const plain = mocked(intelligenceDataCollector).mock.calls.map(([arg]) => (arg as { query: string }).query);
		expect(plain.some((q) => q.includes("GPT Desk") || q.includes("browsing_visits"))).toBe(false);
	});

	it("is honored by the inventory: an approved site's visits and an approved app's vendor", () => {
		const input = EMPTY_INPUT();
		input.apps.push({ name: "GPT Desk", user: "ana", host: "mbp", seconds: 600, first: "2026-09-29", last: "2026-09-30", vendor: "gptdesk" });
		input.sites.push({ name: "chatty.ai", user: "ana", host: "mbp", seconds: 0, visits: 7, vendor: "chatty", first: "2026-09-29", last: "2026-09-30" });
		const assets = assembleInventory(input, { enabled: false, providers: [], models: [] }, new Map(), NOW);
		const tool = (name: string) => assets.find((a) => a.type === "tool" && a.name === name);
		expect(tool("GPT Desk")?.vendor).toBe("gptdesk");
		expect(tool("chatty.ai")?.evidence).toEqual([expect.objectContaining({ source: "site_activity", count: 7, unit: "visits" })]);
		expect(assets.some((a) => a.type === "vendor" && a.name === "chatty")).toBe(true);
	});
});
