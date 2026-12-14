/**
 * @jest-environment node
 */
// SHIELD: OpenShell enforcement — the translator against golden files: every
// rule kind, the report of what OpenShell cannot enforce, deny by default and
// determinism. Regenerate the golden files after an intended change with
// UPDATE_OPENSHELL_GOLDEN=1 (and bump OPENSHELL_TRANSLATOR_VERSION).

import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { parse } from "yaml";
import { DEFAULT_ENFORCEMENT_SETTINGS, type EnforcementSettings, effectiveSettings, keyInfo } from "@/lib/platform/collector/enforcement-settings";
import { OPENSHELL_TRANSLATOR_VERSION, type OpenShellSource, translateToOpenShell } from "@/lib/platform/openshell/translate";

const DEFAULT_SOURCE: OpenShellSource = {
	settings: effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS),
	approvedModels: { enabled: false, providers: [], models: [] },
	aiEndpoints: [],
	sequencePolicies: [],
	targets: 0,
};

/** Every kind of rule the translator knows, translated or reported. */
const FULL_SETTINGS: EnforcementSettings = effectiveSettings({
	...DEFAULT_ENFORCEMENT_SETTINGS,
	"sensitive.all.default": "warn",
	"sensitive.coding_agents.private_key": "block",
	"sensitive.proxy.api_key": "mask",
	"sensitive.browser.email": "block",
	"aiTools.default": "warn",
	"aiTools.openai": "allow",
	"aiTools.anthropic": "allow",
	"aiTools.deepseek": "block",
	"aiTools.character": "block",
	approvedModelsMode: "block",
	guardFailClosed: true,
	agentGuardFiles: true,
	injectionMode: "block",
	gatewayInjectionMode: "warn",
	editCostPatterns: "warn",
	personalAiAccounts: "warn",
	fileUploadUninspectable: "block",
	editRules: [{ paths: ["infra/**"], action: "block", autoAcceptOnly: false, reason: "infrastructure" }],
	customAiHosts: [
		{ host: "ai.corp.example.com", action: "allow" },
		{ host: "*.llm.example.org", action: "warn" },
		{ host: "chat.blocked.example.net", action: "block" },
		{ host: "10.20.30.40", action: "allow" },
	],
	sandboxEgress: [
		{
			name: "github",
			hosts: ["api.github.com"],
			ports: [443],
			protocol: "rest",
			allow: [
				{ method: "GET", path: "/repos/**" },
				{ method: "POST", path: "/repos/*/*/issues" },
			],
			deny: [{ method: "GET", path: "/repos/acme/secrets/**" }],
			binaries: ["/usr/bin/gh", "/usr/bin/curl"],
			mode: "block",
		},
		{ name: "npm", hosts: ["registry.npmjs.org"], ports: [443], protocol: "rest", access: "read-only", binaries: [], mode: "block" },
		{ name: "postgres", hosts: ["db.internal.example.com", "10.0.0.5"], ports: [5432, 6432], protocol: "tcp", binaries: ["/usr/bin/psql"], mode: "block" },
		{ name: "docs", hosts: ["**.docs.example.com"], ports: [443], protocol: "rest", access: "full", binaries: [], mode: "warn" },
	],
	sandboxPaths: { readOnly: ["/opt/tools", "/usr"], readWrite: ["/workspace/cache"] },
});

const FULL_SOURCE: OpenShellSource = {
	settings: FULL_SETTINGS,
	approvedModels: { enabled: true, providers: ["anthropic", "OpenAI", "azure-openai"], models: ["claude-*", "gpt-4o"] },
	aiEndpoints: [
		{ host: "acme.openai.azure.com", provider: "azure-openai" },
		{ host: "bedrock-runtime.us-east-1.amazonaws.com", provider: "bedrock" },
		{ host: "llm-gateway.internal.example.com", provider: "custom" },
	],
	sequencePolicies: [
		{ key: "secret-then-egress", name: "Secret read, then data sent out", enabled: true, mode: "block" },
		{ key: "destructive-after-injection", name: "Destructive call after injection", enabled: true, mode: "warn" },
		{ key: "quiet", name: "Switched off", enabled: false, mode: "block" },
		{ key: "off-mode", name: "Mode off", enabled: true, mode: "off" },
	],
	targets: 3,
};

const GOLDEN = join(__dirname, "golden");
const update = process.env.UPDATE_OPENSHELL_GOLDEN === "1";

function golden(name: string, source: OpenShellSource) {
	const out = translateToOpenShell(source);
	const report = `${JSON.stringify({ translatorVersion: out.translatorVersion, summary: out.summary, report: out.report }, null, 2)}\n`;
	if (update) {
		writeFileSync(join(GOLDEN, `${name}.yaml`), out.yaml);
		writeFileSync(join(GOLDEN, `${name}.report.json`), report);
	}
	expect(out.yaml).toBe(readFileSync(join(GOLDEN, `${name}.yaml`), "utf8"));
	expect(report).toBe(readFileSync(join(GOLDEN, `${name}.report.json`), "utf8"));
	return out;
}

/** The same policy with every list and map in another order. */
function shuffled(source: OpenShellSource): OpenShellSource {
	const reverse = <T,>(list: T[]) => [...list].reverse();
	const settings = Object.fromEntries(reverse(Object.entries(source.settings)).map(([key, value]) => {
		if (key === "sandboxEgress" && Array.isArray(value)) {
			return [key, reverse(value as any[]).map((rule) => ({ ...rule, hosts: reverse(rule.hosts), ports: reverse(rule.ports), binaries: reverse(rule.binaries), ...(rule.allow ? { allow: reverse(rule.allow) } : {}) }))];
		}
		if (key === "sandboxPaths" && value && typeof value === "object") {
			const paths = value as { readOnly: string[]; readWrite: string[] };
			return [key, { readWrite: reverse(paths.readWrite), readOnly: reverse(paths.readOnly) }];
		}
		return [key, Array.isArray(value) ? reverse(value as any[]) : value];
	}));
	return {
		settings,
		approvedModels: { ...source.approvedModels, providers: reverse(source.approvedModels.providers), models: reverse(source.approvedModels.models) },
		aiEndpoints: reverse(source.aiEndpoints),
		sequencePolicies: reverse(source.sequencePolicies),
		targets: source.targets,
	};
}

describe("translateToOpenShell", () => {
	it("translates the default policy: AI providers allowed, base paths, nothing else", () => {
		const out = golden("default", DEFAULT_SOURCE);
		expect(out.policy.version).toBe(1);
		expect(out.policy.landlock.compatibility).toBe("best_effort");
		expect(Object.keys(out.policy.network_policies).every((name) => name.startsWith("shield360_ai_"))).toBe(true);
		expect(out.policy.filesystem_policy).toEqual({
			include_workdir: true,
			read_only: ["/bin", "/usr", "/lib", "/proc", "/dev/urandom", "/etc", "/var/log"],
			read_write: ["/tmp", "/dev/null"],
		});
	});

	it("translates every rule kind and reports what it cannot", () => {
		const out = golden("full", FULL_SOURCE);
		const net = out.policy.network_policies;

		// Blocked vendors and providers outside the approved list are absent: denied by default.
		expect(net.shield360_ai_deepseek).toBeUndefined();
		expect(net.shield360_ai_google).toBeUndefined();
		expect(net.shield360_ai_mistral).toBeUndefined();
		// Approved providers allowed, enforced; model APIs inspected as REST.
		expect(net.shield360_ai_openai.endpoints).toContainEqual({ host: "api.openai.com", port: 443, protocol: "rest", enforcement: "enforce", access: "full" });
		expect(net.shield360_ai_openai.endpoints).toContainEqual({ host: "chatgpt.com", port: 443 });
		expect(net.shield360_ai_azureopenai.endpoints.map((e) => e.host)).toContain("*.openai.azure.com");
		expect(net.shield360_ai_openai.binaries).toEqual([{ path: "/**" }]);

		// The organisation's AI sites: allowed, warned (allowed, reported partial), blocked (absent), private IP.
		const custom = net.shield360_custom_ai_hosts.endpoints;
		expect(custom).toContainEqual({ host: "ai.corp.example.com", port: 443 });
		expect(custom).toContainEqual({ host: "**.ai.corp.example.com", port: 443 });
		expect(custom).toContainEqual({ host: "llm.example.org", port: 443 });
		expect(custom).toContainEqual({ host: "10.20.30.40", port: 443, allowed_ips: ["10.20.30.40"] });
		expect(custom.map((e) => e.host)).not.toContain("chat.blocked.example.net");

		// Own endpoints follow their provider: Azure approved, Bedrock not (absent), custom under the default (warn → audit).
		const own = net.shield360_ai_endpoints.endpoints;
		expect(own.map((e) => e.host)).toEqual(["acme.openai.azure.com", "llm-gateway.internal.example.com"]);
		expect(own[1]).toMatchObject({ enforcement: "audit" });

		// Egress rules: methods, paths, deny rules, binaries, ports, tcp, audit.
		expect(net.shield360_egress_github).toEqual({
			name: "shield360_egress_github",
			endpoints: [
				{
					host: "api.github.com",
					port: 443,
					protocol: "rest",
					enforcement: "enforce",
					rules: [{ allow: { method: "GET", path: "/repos/**" } }, { allow: { method: "POST", path: "/repos/*/*/issues" } }],
					deny_rules: [{ method: "GET", path: "/repos/acme/secrets/**" }],
				},
			],
			binaries: [{ path: "/usr/bin/curl" }, { path: "/usr/bin/gh" }],
		});
		expect(net.shield360_egress_npm.endpoints[0]).toMatchObject({ access: "read-only", enforcement: "enforce" });
		expect(net.shield360_egress_postgres.endpoints).toEqual([
			{ host: "10.0.0.5", ports: [5432, 6432], allowed_ips: ["10.0.0.5"] },
			{ host: "db.internal.example.com", ports: [5432, 6432] },
		]);
		expect(net.shield360_egress_docs.endpoints[0]).toMatchObject({ host: "**.docs.example.com", enforcement: "audit" });

		// Files and fail-closed.
		expect(out.policy.filesystem_policy.read_only).toContain("/opt/tools");
		expect(out.policy.filesystem_policy.read_write).toContain("/workspace/cache");
		expect(out.policy.filesystem_policy.read_only.filter((p) => p === "/usr")).toHaveLength(1);
		expect(out.policy.landlock.compatibility).toBe("hard_requirement");

		// The report: unsupported rules are named, none dropped.
		const by = (rule: string) => out.report.filter((e) => e.rule === rule);
		expect(by("approvedModels.models")).toEqual([{ rule: "approvedModels.models", status: "unsupported", reason: "model_names", value: "claude-*, gpt-4o" }]);
		expect(by("sensitive.coding_agents.private_key")[0]).toMatchObject({ status: "unsupported", reason: "content_inspection" });
		expect(by("sensitive.browser.email")[0]).toMatchObject({ status: "not_applicable", reason: "browser_only" });
		expect(by("injectionMode")[0]).toMatchObject({ status: "unsupported", reason: "prompt_injection" });
		expect(by("editRules[0]")[0]).toMatchObject({ status: "unsupported", reason: "edit_paths", value: "block: infra/**" });
		expect(by("personalAiAccounts")[0]).toMatchObject({ status: "unsupported" });
		expect(by("sequencePolicies[secret-then-egress]")[0]).toMatchObject({ status: "unsupported", reason: "sequence" });
		expect(by("sequencePolicies[quiet]")).toEqual([]);
		expect(by("sequencePolicies[off-mode]")).toEqual([]);
		expect(by("targets")[0]).toMatchObject({ status: "not_applicable", value: "3" });
		expect(by("aiTools.character")[0]).toMatchObject({ status: "not_applicable", reason: "no_api_hosts" });
		expect(by("aiTools.default")[0]).toMatchObject({ status: "partial", reason: "warn_as_audit" });
		expect(by("customAiHosts[chat.blocked.example.net]")[0]).toMatchObject({ status: "translated", reason: "denied_by_default" });
		expect(by("sandboxEgress[docs]")[0]).toMatchObject({ status: "partial", reason: "egress_rule_audit" });
		expect(by("agentGuardFiles")[0]).toMatchObject({ status: "partial", reason: "credential_stores" });
		expect(out.summary.unsupported).toBeGreaterThan(5);
	});

	it("reports every enforcing setting of the policy: nothing is dropped silently", () => {
		const out = translateToOpenShell(FULL_SOURCE);
		const reported = new Set(out.report.map((e) => e.rule.replace(/\[.*$/, "")));
		const quiet: Record<string, unknown> = { off: true, false: true, "[]": true };
		for (const [key, value] of Object.entries(FULL_SOURCE.settings)) {
			if (quiet[Array.isArray(value) && !value.length ? "[]" : String(value)]) continue;
			const info = keyInfo(key);
			if (!info) continue;
			// Settings that only switch on a check another reported rule performs.
			if (["aiWarnOverride", "agentGuardFiles", "fileUploadScan", "approvedModelsMode", "guardFailClosed"].includes(key) && reported.has(key)) continue;
			expect([key, reported.has(key)]).toEqual([key, true]);
		}
	});

	it("is deterministic: the same policy in another order gives the same file", () => {
		const a = translateToOpenShell(FULL_SOURCE);
		const b = translateToOpenShell(shuffled(FULL_SOURCE));
		expect(b.yaml).toBe(a.yaml);
		expect(b.report).toEqual(a.report);
		expect(translateToOpenShell(FULL_SOURCE).yaml).toBe(a.yaml);
	});

	it("keeps deny by default: blocking every tool leaves only what is listed", () => {
		const settings = effectiveSettings({
			...DEFAULT_ENFORCEMENT_SETTINGS,
			"aiTools.default": "block",
			"aiTools.anthropic": "allow",
			sandboxEgress: [{ name: "pypi", hosts: ["pypi.org"], ports: [443], protocol: "rest", access: "read-only", binaries: [], mode: "block" }],
		});
		const out = translateToOpenShell({ ...DEFAULT_SOURCE, settings });
		expect(Object.keys(out.policy.network_policies)).toEqual(["shield360_ai_anthropic", "shield360_egress_pypi"]);
		const hosts = Object.values(out.policy.network_policies).flatMap((rule) => rule.endpoints.map((e) => e.host));
		expect(hosts).not.toContain("api.openai.com");
	});

	it("warns outside the approved list with audit rather than enforcement", () => {
		const settings = effectiveSettings({ ...DEFAULT_ENFORCEMENT_SETTINGS, approvedModelsMode: "warn" });
		const out = translateToOpenShell({ ...DEFAULT_SOURCE, settings, approvedModels: { enabled: true, providers: ["anthropic"], models: [] } });
		expect(out.policy.network_policies.shield360_ai_anthropic.endpoints[0]).toMatchObject({ enforcement: "enforce" });
		expect(out.policy.network_policies.shield360_ai_openai.endpoints).toContainEqual(expect.objectContaining({ host: "api.openai.com", enforcement: "audit" }));
		expect(out.report.find((e) => e.rule === "approvedModelsMode")).toMatchObject({ status: "partial", reason: "warn_as_audit" });
	});

	it("writes a file that parses back to the policy, with the translator version in its header", () => {
		const out = translateToOpenShell(FULL_SOURCE);
		expect(parse(out.yaml)).toEqual(out.policy);
		expect(out.yaml.split("\n")[1]).toContain(OPENSHELL_TRANSLATOR_VERSION);
		expect(out.yaml).not.toMatch(/sk-|password|token/i);
	});
});
