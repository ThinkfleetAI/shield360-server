/**
 * @jest-environment node
 */
// SHIELD: AI inside installed apps — every installed application reported
// with the AI signatures found inside it, classified once per fleet as an AI
// tool, an app with AI built in, or not AI (catalog > reviewer > evidence >
// analyst); "AI built in" never shadow AI on presence; reviewers' decisions
// delivered to collectors; installed AI apps in the inventory.
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(async () => ({ data: [] })), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { AI_BUILT_IN_APPS, NO_ADDITIONS, catalogAppClass, type CatalogAdditions } from "@/lib/platform/collector/ai-catalog";
import { classifyInstalledApp, cleanEvidence, NO_VERDICTS, type ClassifierVerdicts } from "@/lib/platform/collector/app-class";
import { sanitiseAiSoftware } from "@/lib/platform/collector/ai-software";
import { AI_SOFTWARE_SCHEMA } from "@/lib/platform/collector/schema";
import { getShadowAI } from "@/lib/platform/collector/shadow-ai";
import { buildDeviceAiCatalog } from "@/lib/platform/collector/device-catalog";
import { classifyByHints, vendorOf, type Candidate } from "@/lib/platform/analyst/classify/hints";
import { EMPTY_INPUT, assembleInventory, filterAssets } from "@/lib/platform/governance/inventory/assemble";
import { installedAppKey, installedAsset, type InstalledInput } from "@/lib/platform/governance/inventory/installed";
import { parseInventoryFilters } from "@/lib/platform/governance/inventory";
import { describeKey, isAssetKey } from "@/lib/platform/governance/inventory/keys";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-14T12:00:00Z");
const OFF = { enabled: false, providers: [], models: [] };
const ON = { enabled: true, providers: ["openai"], models: [] };
const app = (patch: Partial<Parameters<typeof classifyInstalledApp>[0]>) => ({ kind: "installed_app", identifier: "com.example.notes", name: "Notes Pro", ...patch });

describe("classifying an installed app", () => {
	const additions = (patch: Partial<CatalogAdditions>): CatalogAdditions => ({ ...NO_ADDITIONS, ...patch });

	it("without a reviewer's decision, takes the catalog: AI tool or AI built in, by identifier or catalog id, over evidence and the analyst", () => {
		const verdicts: ClassifierVerdicts = { likelyAi: new Map(), notAi: new Set(["notion.id"]) };
		expect(classifyInstalledApp(app({ identifier: "notion.id", name: "Notion" }), NO_ADDITIONS, verdicts)).toMatchObject({ class: "ai_built_in", source: "catalog", vendor: "notion" });
		expect(classifyInstalledApp(app({ identifier: "com.openai.chat", name: "ChatGPT", evidence: ["npm:openai"] }), NO_ADDITIONS)).toMatchObject({ class: "ai_tool", source: "catalog", vendor: "openai" });
		expect(classifyInstalledApp(app({ identifier: "WINWORD.EXE", name: "Microsoft Word" }), NO_ADDITIONS)).toMatchObject({ class: "ai_built_in", source: "catalog" });
		// A collector catalog match (#402's notion entry) is the catalogue's built-in Notion.
		expect(classifyInstalledApp({ kind: "app", identifier: "notion.exe", catalogId: "notion", name: "Notion" }, NO_ADDITIONS)).toMatchObject({ class: "ai_built_in", source: "catalog" });
	});

	it("lets a reviewer's decision override the catalog, by identifier first and then by name", () => {
		const byId: CatalogAdditions = additions({ installed: { "com.grammarly.projectllama": { class: "ai_tool", vendor: "", name: "" }, "com.openai.chat": { class: "not_ai", vendor: "", name: "" } } });
		expect(classifyInstalledApp(app({ identifier: "com.grammarly.ProjectLlama", name: "Grammarly" }), byId)).toMatchObject({ class: "ai_tool", source: "admin", vendor: "grammarly", name: "Grammarly Desktop" });
		expect(classifyInstalledApp(app({ identifier: "com.openai.chat", name: "ChatGPT" }), byId)).toMatchObject({ class: "not_ai", source: "admin" });
		// By name: the name the app reports, or the catalogue's name for it.
		expect(classifyInstalledApp({ kind: "app", identifier: "notion.id", catalogId: "notion", name: "Notion" }, additions({ apps: { Notion: "notion" } }))).toMatchObject({ class: "ai_tool", source: "admin" });
		expect(classifyInstalledApp(app({ identifier: "com.microsoft.Word", name: "Word" }), additions({ notAiApps: { "Microsoft Word": true } }))).toMatchObject({ class: "not_ai", source: "admin" });
		expect(classifyInstalledApp(app({ identifier: "com.anthropic.claudefordesktop", name: "Claude" }), additions({ builtInApps: { Claude: "anthropic" } }))).toMatchObject({ class: "ai_built_in", source: "admin" });
		// The identifier decision wins over a name decision.
		const both = additions({ installed: { "notion.id": { class: "not_ai", vendor: "", name: "" } }, apps: { Notion: "notion" } });
		expect(classifyInstalledApp(app({ identifier: "notion.id", name: "Notion" }), both)).toMatchObject({ class: "not_ai", source: "admin" });
	});

	it("then a reviewer's decision, by identifier and then by name, over evidence and the analyst", () => {
		const verdicts: ClassifierVerdicts = { likelyAi: new Map([["com.example.notes", { vendor: "example" }]]), notAi: new Set() };
		const decided = additions({ installed: { "com.example.notes": { class: "not_ai", vendor: "", name: "" } } });
		expect(classifyInstalledApp(app({ evidence: ["npm:openai"] }), decided, verdicts)).toMatchObject({ class: "not_ai", source: "admin" });
		expect(classifyInstalledApp(app({}), additions({ installed: { "com.example.notes": { class: "ai_tool", vendor: "example", name: "" } } }))).toMatchObject({ class: "ai_tool", source: "admin", vendor: "example" });
		expect(classifyInstalledApp(app({}), additions({ builtInApps: { "Notes Pro": "example" } }))).toMatchObject({ class: "ai_built_in", source: "admin" });
		expect(classifyInstalledApp(app({}), additions({ apps: { "Notes Pro": "example" } }))).toMatchObject({ class: "ai_tool", source: "admin" });
		// An app the collector recognised from a reviewer's decision stays the reviewer's.
		expect(classifyInstalledApp({ kind: "app", identifier: "com.example.notes", catalogId: "notespro", name: "Notes Pro" }, decided)).toMatchObject({ class: "not_ai", source: "admin" });
	});

	it("then AI found inside it, as AI built in, then the analyst's verdict; nothing at all is unclassified", () => {
		const verdicts: ClassifierVerdicts = { likelyAi: new Map([["com.example.chat", { vendor: "example" }]]), notAi: new Set(["com.example.notes"]) };
		expect(classifyInstalledApp(app({ evidence: ["model:onnx"] }), NO_ADDITIONS, verdicts)).toMatchObject({ class: "ai_built_in", source: "evidence" });
		// Evidence that is not a signature ID is no evidence.
		expect(classifyInstalledApp(app({ evidence: ["/Users/ana/model.onnx"] }), NO_ADDITIONS, verdicts)).toMatchObject({ class: "not_ai", source: "classifier" });
		expect(classifyInstalledApp(app({ identifier: "com.example.chat" }), NO_ADDITIONS, verdicts)).toMatchObject({ class: "ai_tool", source: "classifier", vendor: "example" });
		expect(classifyInstalledApp(app({ identifier: "com.example.other" }), NO_ADDITIONS, NO_VERDICTS)).toBeNull();
		// A collector's own catalog id (an AI product the platform's list lacks) is the catalogue's.
		expect(classifyInstalledApp({ kind: "app", identifier: "com.granola.app", catalogId: "granola", name: "Granola" }, NO_ADDITIONS)).toMatchObject({ class: "ai_tool", source: "catalog" });
	});

	it("keeps evidence as signature IDs only", () => {
		expect(cleanEvidence("npm:openai, MODEL:ONNX,lib:llama.cpp,/etc/passwd,py:torch,npm:openai,x")).toEqual(["lib:llama.cpp", "model:onnx", "npm:openai", "py:torch"]);
		expect(cleanEvidence(Array.from({ length: 40 }, (_, i) => `npm:p${i}`))).toHaveLength(32);
		expect(cleanEvidence(undefined)).toEqual([]);
	});

	it("knows cataloged apps by identifier, and seeds the well-known apps with AI built in", () => {
		expect(catalogAppClass({ identifier: "com.microsoft.VSCode" })).toMatchObject({ class: "ai_built_in", name: "Visual Studio Code" });
		expect(catalogAppClass({ identifier: "com.anthropic.claudefordesktop" })).toMatchObject({ class: "ai_tool", name: "Claude" });
		expect(catalogAppClass({ identifier: "com.example.unknown" })).toBeNull();
		const names = AI_BUILT_IN_APPS.flatMap((a) => a.names);
		for (const n of ["Notion", "Slack", "Zoom", "Figma", "Canva", "Grammarly", "Microsoft Word", "Google Chrome", "Adobe Photoshop", "Linear", "Miro", "ClickUp", "Loom", "Superhuman", "Raycast", "Obsidian", "Arc", "Dia"]) {
			expect(names).toContain(n);
		}
	});
});

describe("ingest", () => {
	const attrs = (patch: Record<string, unknown>) => ({
		"shield360.ai_software.kind": "installed_app",
		"shield360.ai_software.identifier": "com.figma.Desktop",
		"shield360.ai_software.name": "Figma",
		...patch,
	});

	it("keeps an installed app with its path in ~ form and only signature IDs as evidence", () => {
		const out = sanitiseAiSoftware(attrs({ "shield360.ai_software.path": "/Users/ana/Applications/Figma.app", "shield360.ai_software.evidence": "npm:openai,/Users/ana/x.gguf,model:onnx", "shield360.ai_software.catalog_id": "x" }));
		expect(out?.attrs).toMatchObject({ "shield360.ai_software.path": "~/Applications/Figma.app", "shield360.ai_software.evidence": "model:onnx,npm:openai" });
		expect(out?.attrs).not.toHaveProperty("shield360.ai_software.catalog_id");
		expect(out?.changed).toBe(true);
	});

	it("drops evidence on kinds that are not apps, and still refuses unknown kinds", () => {
		const mcp = sanitiseAiSoftware(attrs({ "shield360.ai_software.kind": "mcp_server", "shield360.ai_software.evidence": "npm:openai" }));
		expect(mcp?.attrs).not.toHaveProperty("shield360.ai_software.evidence");
		expect(sanitiseAiSoftware(attrs({ "shield360.ai_software.kind": "browser" }))).toBeNull();
	});

	// SHIELD: agent sandboxes — a runtime's running sandbox count (NVIDIA OpenShell).
	it("keeps a sandbox count on a runtime only, as a bounded whole number", () => {
		const key = "shield360.ai_software.sandboxes";
		const gateway = (n: unknown) => sanitiseAiSoftware(attrs({ "shield360.ai_software.kind": "runtime", "shield360.ai_software.identifier": "openshell-gateway", [key]: n }))?.attrs ?? {};
		expect(gateway(3)[key]).toBe(3);
		expect(gateway("2.7")[key]).toBe(2);
		expect(gateway(10_000_000)[key]).toBe(100_000);
		expect(key in gateway(-1)).toBe(false);
		expect(key in gateway("lots")).toBe(false);
		const app = sanitiseAiSoftware(attrs({ "shield360.ai_software.kind": "app", [key]: 3 }))?.attrs ?? {};
		expect(key in app).toBe(false);
		expect(AI_SOFTWARE_SCHEMA.columns.find((c) => c.name === "sandboxes")).toMatchObject({ attr: key });
	});

	it("stores evidence in its own column of the AI software table", () => {
		expect(AI_SOFTWARE_SCHEMA.columns.find((c) => c.name === "evidence")).toMatchObject({ attr: "shield360.ai_software.evidence", maxLength: 1024 });
	});
});

describe("shadow AI and an app with AI built in", () => {
	const window = { start: new Date("2026-10-01"), end: NOW };

	const appQuery = () => mocked(intelligenceDataCollector).mock.calls.map(([arg]) => (arg as { query: string }).query).find((q) => q.includes("app_activity"))!;

	it("never flags one for time spent in it; only its process reaching an AI provider counts", async () => {
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("app_activity")) return { data: [] };
			if (query.includes("network_observations")) return { data: [{ provider: "openai", process: "Slack Helper", user_name: "ana", host_name: "mbp", samples: 3, first: "2026-10-02", last: "2026-10-03", keys: [] }] };
			return { data: [] };
		});
		const report = await getShadowAI(window, "cfg_a", {}, [], [], { apps: {}, domains: {}, builtInApps: { "Acme Notes": "acme" } });
		for (const name of ["Slack", "Notion", "Grammarly", "Superhuman", "Microsoft Word", "Acme Notes"]) expect(appQuery()).not.toContain(`'${name}'`);
		expect(appQuery()).toContain("'ChatGPT'");
		expect(report.items.map((i) => [i.kind, i.name, i.status])).toEqual([["network", "Slack Helper", "shadow"]]);
	});

	it("follows a reviewer's override: an app with AI built in made an AI tool is flagged on its time, an AI tool made AI built in or not AI is not", async () => {
		mocked(intelligenceDataCollector).mockClear();
		mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) =>
			query.includes("app_activity") ? { data: [{ name: "Grammarly", user_name: "ana", host_name: "mbp", seconds: 900, first: "2026-10-02", last: "2026-10-03" }] } : { data: [] }
		);
		const overridden: CatalogAdditions = { apps: { Grammarly: "grammarly" }, domains: {}, builtInApps: { ChatGPT: "openai" }, notAiApps: { Cursor: true } };
		const report = await getShadowAI(window, "cfg_a", {}, [], [], overridden);
		expect(appQuery()).toContain("'Grammarly'");
		expect(appQuery()).not.toContain("'ChatGPT'");
		expect(appQuery()).not.toContain("'Cursor'");
		expect(appQuery()).toContain("'Claude'");
		expect(report.items.map((i) => [i.kind, i.name, i.vendor, i.status])).toEqual([["app", "Grammarly", "grammarly", "shadow"]]);
		// Another environment, without the override: Grammarly is AI built in again.
		mocked(intelligenceDataCollector).mockClear();
		await getShadowAI(window, "cfg_b", {}, [], [], { apps: {}, domains: {} });
		expect(appQuery()).not.toContain("'Grammarly'");
		expect(appQuery()).toContain("'ChatGPT'");
	});
});

describe("the AI catalog collectors receive", () => {
	const NONE = { apps: {}, domains: {} };

	it("carries the apps with AI built in apart from the AI products", () => {
		const catalog = buildDeviceAiCatalog({ additions: NONE, endpoints: [] });
		expect(catalog.builtInApps.find((a) => a.name === "Notion")).toEqual({ name: "Notion", vendor: "notion", bundleIds: ["notion.id"], exes: ["Notion.exe"] });
		expect(catalog.apps.some((a) => a.name === "Notion" || a.name === "Grammarly Desktop")).toBe(false);
	});

	it("moves a cataloged app to the list a reviewer put it in, by its identifiers, and drops one made not AI", () => {
		const catalog = buildDeviceAiCatalog({
			additions: { ...NONE, installed: { "com.grammarly.projectllama": { class: "ai_tool", vendor: "", name: "" } }, builtInApps: { ChatGPT: "openai" }, notAiApps: { Zoom: true } },
			endpoints: [],
		});
		expect(catalog.apps).toContainEqual({ name: "com.grammarly.projectllama", vendor: "grammarly", bundleIds: ["com.grammarly.projectllama"] });
		expect(catalog.apps).toContainEqual({ name: "grammarly.desktop.exe", vendor: "grammarly", exes: ["grammarly.desktop.exe"] });
		expect(catalog.builtInApps.some((a) => a.name === "Grammarly Desktop")).toBe(false);
		expect(catalog.apps.some((a) => a.name === "ChatGPT")).toBe(false);
		expect(catalog.builtInApps).toContainEqual({ name: "com.openai.chat", vendor: "openai", bundleIds: ["com.openai.chat"] });
		expect(JSON.stringify(catalog)).not.toContain("us.zoom.xos");
		// Another environment's catalogue is the catalogue's.
		const other = buildDeviceAiCatalog({ additions: NONE, endpoints: [] });
		expect(other.builtInApps.some((a) => a.name === "Grammarly Desktop")).toBe(true);
		expect(other.version).not.toBe(catalog.version);
	});

	it("delivers reviewers' decisions on installed apps by identifier, and changes its version", () => {
		const before = buildDeviceAiCatalog({ additions: NONE, endpoints: [] });
		const after = buildDeviceAiCatalog({
			additions: {
				...NONE,
				builtInApps: { "Acme Notes": "acme" },
				installed: {
					"com.acme.copilot": { class: "ai_tool", vendor: "acme", name: "" },
					"acmedraw.exe": { class: "ai_built_in", vendor: "acme", name: "" },
					"com.acme.calc": { class: "not_ai", vendor: "", name: "" },
					"uninstall:{guid}": { class: "ai_tool", vendor: "acme", name: "" },
				},
			},
			endpoints: [],
		});
		expect(after.version).not.toBe(before.version);
		expect(after.apps).toContainEqual({ name: "com.acme.copilot", vendor: "acme", bundleIds: ["com.acme.copilot"] });
		expect(after.builtInApps).toContainEqual({ name: "acmedraw.exe", vendor: "acme", exes: ["acmedraw.exe"] });
		expect(after.builtInApps).toContainEqual({ name: "Acme Notes", vendor: "acme" });
		const all = JSON.stringify(after);
		expect(all).not.toContain("com.acme.calc");
		expect(all).not.toContain("uninstall:");
	});
});

describe("the analyst's hints for an installed app", () => {
	const inst = (name: string, patch: Partial<Candidate> = {}): Candidate => ({ kind: "installed_app", name, activity: 3, people: 2, machines: 3, firstSeen: "2026-10-10", apiPaths: 0, ...patch });

	it("calls one with AI inside it likely AI, whatever its name, and judges the rest by name and identifier", () => {
		expect(classifyByHints(inst("com.apple.safari", { displayName: "Safari", signatures: ["model:onnx"] }))).toMatchObject({ verdict: "ai", confidence: "high", hints: ["bundled_ai"] });
		expect(classifyByHints(inst("com.apple.safari", { displayName: "Safari" }))).toMatchObject({ verdict: "not_ai" });
		expect(classifyByHints(inst("com.acme.gptwriter", { displayName: "GPT Writer" }))).toMatchObject({ verdict: "ai" });
		// A leading "ai." is a .ai domain reversed: not enough alone.
		expect(classifyByHints(inst("ai.thinkfleet.memory.desktop", { displayName: "ThinkFleet Memory" }))).toMatchObject({ verdict: "ambiguous", hints: ["ai_tld"] });
		expect(classifyByHints(inst("com.nousresearch.hermes.setup", { displayName: "Hermes" }))).toMatchObject({ verdict: "ambiguous" });
		expect(vendorOf(inst("com.figma.Desktop", { displayName: "Figma" }))).toBe("figma");
		expect(vendorOf(inst("slack.exe", { displayName: "Slack" }))).toBe("slack");
	});
});

describe("installed apps in the inventory", () => {
	const row = (patch: Partial<InstalledInput>): InstalledInput => ({
		kind: "installed_app",
		identifier: "com.figma.Desktop",
		catalogId: "",
		name: "Figma",
		vendor: "figma",
		version: "125.1",
		client: "",
		transport: "",
		target: "",
		models: [],
		path: "/Applications/Figma.app",
		user: "ana",
		host: "mbp",
		first: "2026-10-01 09:00:00",
		last: "2026-10-14 09:00:00",
		...patch,
	});

	it("keys an installed app by identifier, as the network does, unless it is a cataloged AI product", () => {
		expect(installedAsset(row({}))).toEqual({ key: "app:bundle:com.figma.desktop", type: "tool" });
		expect(installedAsset(row({ identifier: "Figma.exe" }))).toEqual({ key: "app:installed:figma.exe", type: "tool" });
		expect(installedAsset(row({ identifier: "uninstall:{abc}" }))).toEqual({ key: "app:installed:uninstall:{abc}", type: "tool" });
		expect(installedAsset(row({ identifier: "com.openai.chat" }))).toEqual({ key: "tool:chatgpt", type: "tool" });
		// Recognised by the collector from a reviewer's decision: the same key as before it was.
		expect(installedAsset(row({ kind: "app", catalogId: "comfigmadesktop" }))).toEqual({ key: installedAppKey("com.figma.Desktop"), type: "tool" });
		// A reviewer overriding a catalogued app does not change its key.
		expect(installedAsset(row({ kind: "app", identifier: "notion.id", catalogId: "notion", aiClassSource: "admin" }))).toEqual({ key: "tool:notion", type: "tool" });
		expect(installedAsset(row({ kind: "app", identifier: "notion.id", catalogId: "notion" }))).toEqual({ key: "tool:notion", type: "tool" });
		for (const key of ["app:bundle:com.figma.desktop", "app:installed:figma.exe"]) expect(isAssetKey(key)).toBe(true);
		expect(describeKey("app:installed:figma.exe")).toEqual({ type: "tool", name: "figma.exe" });
	});

	it("lists only the classified ones, flags AI built in, and checks no AI built in app against the approved list", () => {
		const input = EMPTY_INPUT();
		input.installed = [
			row({ aiClass: "ai_built_in", aiClassSource: "evidence", evidence: ["npm:openai"] }),
			row({ identifier: "com.acme.copilot", name: "Acme Copilot", vendor: "acme", aiClass: "ai_tool", aiClassSource: "admin" }),
			row({ identifier: "com.apple.calculator", name: "Calculator", vendor: "" }),
		];
		const assets = assembleInventory(input, ON, new Map(), NOW);
		const figma = assets.find((a) => a.key === "app:bundle:com.figma.desktop")!;
		expect(figma).toMatchObject({ aiClass: "ai_built_in", aiClassSource: "evidence", appIdentifiers: ["com.figma.Desktop"], approval: "not_covered", approvalReason: "nothing_to_check" });
		expect(figma.installs?.[0]).toMatchObject({ kind: "installed_app", evidence: ["npm:openai"], path: "/Applications/Figma.app" });
		expect(figma.attributes?.ai_evidence).toEqual(["npm:openai"]);
		expect(assets.some((a) => a.key === "vendor:figma")).toBe(false);
		const acme = assets.find((a) => a.key === "app:bundle:com.acme.copilot")!;
		expect(acme).toMatchObject({ aiClass: "ai_tool", aiClassSource: "admin", approval: "not_approved" });
		expect(assets.some((a) => a.name === "Calculator")).toBe(false);
		expect(filterAssets(assets, { aiClass: "ai_built_in" }).map((a) => a.key)).toEqual(["app:bundle:com.figma.desktop"]);
		expect(filterAssets(assets, { aiClass: "ai_tool" }).some((a) => a.key === "app:bundle:com.figma.desktop")).toBe(false);
	});

	it("parses the AI class filter and refuses anything else", () => {
		expect(parseInventoryFilters(new URLSearchParams("aiClass=ai_built_in"))).toEqual([null, { aiClass: "ai_built_in" }]);
		const [err] = parseInventoryFilters(new URLSearchParams("aiClass=everything"));
		expect(err).toBeTruthy();
	});

	it("is unchanged for software from before: an app with no class is an AI tool", () => {
		const input = EMPTY_INPUT();
		input.installed = [row({ kind: "app", identifier: "com.openai.chat", catalogId: "chatgpt", name: "ChatGPT", vendor: "openai" })];
		const [asset] = assembleInventory(input, OFF, new Map(), NOW).filter((a) => a.key === "tool:chatgpt");
		expect(asset.aiClass).toBe("ai_tool");
	});
});
