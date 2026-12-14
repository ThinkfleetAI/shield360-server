/**
 * @jest-environment node
 */
// SHIELD: the AI catalog collectors receive with their policy, and the one
// place its lists live.
import { readFileSync } from "fs";
import path from "path";
import { AI_APPS, AI_BUILT_IN_APP_NAMES, AI_BUILT_IN_APPS, AI_DESKTOP_APPS, AI_HOST_PATTERNS, AI_PROVIDER_HOSTS, AI_WEB_SERVICES, SHARED_FRONT_END_HOSTS } from "@/lib/platform/collector/ai-catalog";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";
import { KNOWN_AI_DOMAINS, SHARED_HOSTS } from "@/lib/platform/analyst/classify/catalogue";
import { buildDeviceAiCatalog, deviceCatalogAnswer, heldCatalogVersion } from "@/lib/platform/collector/device-catalog";

const NONE = { additions: { apps: {}, domains: {} }, endpoints: [] };
const CLI = path.resolve(__dirname, "../../../../../../../cli/internal/collector");

describe("the AI catalog is one list", () => {
	it("the browser extension's AI sites are derived from it, unchanged", () => {
		expect(AI_WEB_HOSTS).toEqual({
			openai: ["chatgpt.com", "chat.openai.com"],
			anthropic: ["claude.ai", "claude.com"],
			google: ["gemini.google.com", "aistudio.google.com"],
			microsoft: ["copilot.microsoft.com"],
			perplexity: ["perplexity.ai"],
			quora: ["poe.com"],
			deepseek: ["chat.deepseek.com"],
			mistral: ["chat.mistral.ai"],
			xai: ["grok.com"],
			meta: ["meta.ai"],
			you: ["you.com"],
			character: ["character.ai"],
		});
	});

	it("AI_APPS keeps every AI product it had; the apps with AI built in moved to their own list", () => {
		for (const name of ["ChatGPT", "Claude", "Cursor", "Windsurf", "GitHub Copilot", "Copilot", "Microsoft Copilot", "Perplexity", "Gemini", "LM Studio", "Ollama", "Jan", "Msty", "Poe", "Zed", "Warp", "Granola", "Otter.ai"]) {
			expect(AI_APPS[name]).toBeTruthy();
		}
		expect(AI_APPS.Copilot).toBe("microsoft");
		// SHIELD: still catalogued, as applications with AI built in.
		for (const name of ["Superhuman", "Grammarly", "Grammarly Desktop"]) {
			expect(AI_APPS[name]).toBeUndefined();
			expect(AI_BUILT_IN_APP_NAMES[name]).toBeTruthy();
		}
	});

	it("no application is both an AI product and an app with AI built in, by name or identifier", () => {
		const names = new Set(AI_DESKTOP_APPS.flatMap((a) => a.names.map((n) => n.toLowerCase())));
		const ids = new Set(AI_DESKTOP_APPS.flatMap((a) => [...(a.bundleIds ?? []), ...(a.exes ?? [])].map((i) => i.toLowerCase())));
		for (const app of AI_BUILT_IN_APPS) {
			for (const n of app.names) expect(names.has(n.toLowerCase())).toBe(false);
			for (const i of [...(app.bundleIds ?? []), ...(app.exes ?? [])]) expect(ids.has(i.toLowerCase())).toBe(false);
			for (const u of app.unverified ?? []) expect([...(app.bundleIds ?? []), ...(app.exes ?? [])]).toContain(u);
			expect(app.feature).toBeTruthy();
		}
	});

	it("the analyst knows every host the catalog lists", () => {
		for (const entry of AI_PROVIDER_HOSTS) expect(KNOWN_AI_DOMAINS.has(entry.host)).toBe(true);
		for (const service of AI_WEB_SERVICES) for (const d of service.domains) expect(KNOWN_AI_DOMAINS.has(d)).toBe(true);
		for (const legacy of ["api.claude.ai", "copilot.github.com", "platform.openai.com"]) expect(KNOWN_AI_DOMAINS.has(legacy)).toBe(true);
	});

	it("does not list an address shared with ordinary traffic", () => {
		// windsurf.com is Vercel's shared anycast address.
		expect(AI_PROVIDER_HOSTS.map((e) => e.host)).not.toContain("windsurf.com");
		for (const entry of AI_PROVIDER_HOSTS) expect(SHARED_HOSTS.has(entry.host)).toBe(false);
	});

	// The collector compiles in a fallback copy; it may hold less, never something this list does not.
	it("the collector's built-in hosts, apps and sites are all here", () => {
		const builtin = readFileSync(path.join(CLI, "aicatalog/builtin.go"), "utf8");
		const hosts = new Set(AI_PROVIDER_HOSTS.map((e) => `${e.provider}|${e.host}|${e.app === true}`));
		const goHosts = Array.from(builtin.matchAll(/\{Provider: "([^"]+)", Host: "([^"]+)"(, App: true)?\}/g));
		expect(goHosts.length).toBeGreaterThan(30);
		for (const [, provider, host, app] of goHosts) expect(hosts.has(`${provider}|${host}|${Boolean(app)}`)).toBe(true);

		const bundles = new Set(AI_DESKTOP_APPS.flatMap((a) => a.bundleIds ?? []));
		for (const [, list] of Array.from(builtin.matchAll(/BundleIDs: \[\]string\{([^}]*)\}/g))) {
			for (const [, id] of Array.from(list.matchAll(/"([^"]+)"/g))) expect(bundles.has(id)).toBe(true);
		}
		const domains = new Set(AI_WEB_SERVICES.flatMap((s) => s.domains));
		for (const [, list] of Array.from(builtin.matchAll(/Domains: \[\]string\{([^}]*)\}/g))) {
			for (const [, d] of Array.from(list.matchAll(/"([^"]+)"/g))) expect(domains.has(d)).toBe(true);
		}
	});

	// SHIELD: wildcard hosts — the same patterns on both sides, sent to machines.
	it("the collector's wildcard hosts are the platform's, and machines receive them", () => {
		const go = readFileSync(path.join(CLI, "aicatalog/patterns.go"), "utf8");
		const goPatterns = Array.from(go.matchAll(/\{Provider: "([^"]+)", Pattern: "([^"]+)"\}/g)).map((m) => `${m[1]}|${m[2]}`).sort();
		expect(goPatterns.length).toBeGreaterThan(5);
		expect(AI_HOST_PATTERNS.map((p) => `${p.provider}|${p.pattern}`).sort()).toEqual(goPatterns);
		const sent = buildDeviceAiCatalog({ additions: { apps: {}, domains: {} }, endpoints: [] });
		expect(sent.hostPatterns).toEqual(expect.arrayContaining([{ provider: "azure-openai", pattern: "*.openai.azure.com" }]));
		// Nothing so broad it would match ordinary traffic.
		for (const p of AI_HOST_PATTERNS) expect(p.pattern.split(".").slice(-2).join(".")).not.toContain("*");
	});

	it("the shared hosts are the collector's", () => {
		const go = readFileSync(path.join(CLI, "sharedhosts/sharedhosts.go"), "utf8");
		const goHosts = Array.from(go.matchAll(/"([a-z0-9.-]+\.[a-z]+)"/g)).map((m) => m[1]).sort();
		expect([...SHARED_FRONT_END_HOSTS].sort()).toEqual(goHosts);
	});
});

describe("buildDeviceAiCatalog", () => {
	it("carries the catalog with a version that follows its content", () => {
		const a = buildDeviceAiCatalog(NONE);
		const b = buildDeviceAiCatalog(NONE);
		expect(a.version).toMatch(/^[0-9a-f]{16}$/);
		expect(a.version).toBe(b.version);
		expect(a.providers).toEqual(expect.arrayContaining([{ provider: "openai", host: "api.openai.com", app: false }, { provider: "openai", host: "chatgpt.com", app: true }]));
		expect(a.apps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "ChatGPT", vendor: "openai", bundleIds: ["com.openai.chat", "com.openai.codex"] })]));
		expect(a.webServices).toEqual(expect.arrayContaining([{ name: "OpenAI Platform", vendor: "openai", domains: ["platform.openai.com"], metered: true }]));
		expect(a.endpoints).toEqual([]);
	});

	it("adds the environment's approved apps and domains, and its endpoints", () => {
		const c = buildDeviceAiCatalog({
			additions: { apps: { "Acme Assistant": "Acme", ChatGPT: "someone-else" }, domains: { "acme-ai.example": { vendor: "acme" } } },
			endpoints: [
				{ host: "contoso.openai.azure.com", provider: "azure-openai" },
				// Already a catalog host: not repeated.
				{ host: "api.openai.com", provider: "custom" },
			],
		});
		expect(c.apps).toEqual(expect.arrayContaining([{ name: "Acme Assistant", vendor: "acme" }]));
		expect(c.apps.filter((a) => a.name === "ChatGPT")).toHaveLength(1);
		expect(c.apps.find((a) => a.name === "ChatGPT")?.vendor).toBe("openai");
		expect(c.webServices).toEqual(expect.arrayContaining([{ name: "acme-ai.example", vendor: "acme", domains: ["acme-ai.example"] }]));
		expect(c.providers).toEqual(expect.arrayContaining([{ provider: "acme", host: "acme-ai.example", app: true }]));
		expect(c.endpoints).toEqual([{ host: "contoso.openai.azure.com", provider: "azure-openai" }]);
		expect(c.version).not.toBe(buildDeviceAiCatalog(NONE).version);
	});

	it("answers a machine that holds the version with the version alone", () => {
		const c = buildDeviceAiCatalog(NONE);
		expect(deviceCatalogAnswer(c, c.version)).toEqual({ version: c.version, unchanged: true });
		expect(deviceCatalogAnswer(c, "0000000000000000")).toBe(c);
		expect(deviceCatalogAnswer(c, null)).toBe(c);
		expect(heldCatalogVersion(`http://x/api/collector/device/policy?catalog=${c.version}`)).toBe(c.version);
		expect(heldCatalogVersion("http://x/api/collector/device/policy?catalog=../../etc")).toBeNull();
		expect(heldCatalogVersion(undefined)).toBeNull();
	});
});
