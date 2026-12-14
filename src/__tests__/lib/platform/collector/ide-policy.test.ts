// SHIELD: VS Code's AllowedExtensions policy, generated from the AI tools policy.
import * as fs from "fs";
import * as path from "path";
import {
	IDE_AI_EXTENSIONS,
	IDE_INSTALL_KEY_PLACEHOLDER,
	ideActionFor,
	ideExtensionsPolicy,
	ideManagedSettingsJson,
	vscodeMacosPlist,
	vscodeSettingsJson,
	vscodeWindowsRegFile,
} from "@/lib/platform/collector/ide-policy";

const REPO = path.resolve(process.cwd(), "../..");

describe("the IDE AI extension catalog", () => {
	it("is the collector's VSCodeExtensions list, id for id", () => {
		const go = fs.readFileSync(path.join(REPO, "cli/internal/collector/aisoftware/catalog.go"), "utf8");
		const block = go.slice(go.indexOf("var VSCodeExtensions"), go.indexOf("var JetBrainsPlugins"));
		const fromGo = Array.from(block.matchAll(/\{ID: "([^"]+)", Name: "([^"]+)", Vendor: "([^"]+)"\}/g)).map(([, id, name, vendor]) => ({ id, name, vendor }));
		expect(fromGo.length).toBeGreaterThan(10);
		expect(IDE_AI_EXTENSIONS).toEqual(fromGo);
	});

	it("is the VS Code extension's own copy", () => {
		const ts = fs.readFileSync(path.join(REPO, "ide/vscode/src/core/enforcement/aiExtensions.ts"), "utf8");
		const ids = Array.from(ts.matchAll(/\{ id: "([^"]+)", name: "[^"]+", vendor: "([^"]+)" \}/g)).map(([, id, vendor]) => `${id}:${vendor}`);
		expect(ids).toEqual(IDE_AI_EXTENSIONS.map((e) => `${e.id}:${e.vendor}`));
	});
});

describe("ideExtensionsPolicy", () => {
	it("allows everything, then blocks each extension whose vendor is blocked", () => {
		const policy = ideExtensionsPolicy({ github: "block", openai: "warn", anthropic: "allow" });
		expect(policy.allowed).toEqual({ "*": true, "github.copilot": false, "github.copilot-chat": false });
		expect(Object.keys(policy.allowed)[0]).toBe("*");
		expect(policy.decisions.find((d) => d.id === "openai.chatgpt")?.action).toBe("warn");
	});

	it("applies the default to vendors the policy does not name", () => {
		const policy = ideExtensionsPolicy({ default: "block", anthropic: "allow" });
		expect(policy.allowed["anthropic.claude-code"]).toBeUndefined();
		expect(policy.allowed["saoudrizwan.claude-dev"]).toBe(false);
		expect(Object.values(policy.allowed).filter((v) => v === false)).toHaveLength(IDE_AI_EXTENSIONS.length - 1);
		expect(ideActionFor("cline", {})).toBe("allow");
	});

	it("blocks nothing for an empty policy", () => {
		expect(ideExtensionsPolicy({}).allowed).toEqual({ "*": true });
	});
});

describe("the device-management forms", () => {
	const policy = ideExtensionsPolicy({ github: "block" });

	it("writes the setting for settings.json", () => {
		expect(JSON.parse(vscodeSettingsJson(policy))).toEqual({ "extensions.allowed": { "*": true, "github.copilot": false, "github.copilot-chat": false } });
	});

	it("writes AllowedExtensions as one escaped REG_SZ", () => {
		const reg = vscodeWindowsRegFile(policy);
		expect(reg).toContain("[HKEY_LOCAL_MACHINE\\Software\\Policies\\Microsoft\\VSCode]");
		expect(reg).toContain('"AllowedExtensions"="{\\"*\\":true,\\"github.copilot\\":false,\\"github.copilot-chat\\":false}"');
		expect(reg.split("\r\n")[0]).toBe("Windows Registry Editor Version 5.00");
	});

	it("writes the macOS payload with the JSON escaped for XML", () => {
		const plist = vscodeMacosPlist(policy);
		expect(plist).toContain("<key>AllowedExtensions</key>");
		expect(plist).toContain("<string>{&quot;*&quot;:true,&quot;github.copilot&quot;:false,&quot;github.copilot-chat&quot;:false}</string>");
	});
});

describe("ideManagedSettingsJson", () => {
	it("names the address and the install key, or a placeholder", () => {
		expect(JSON.parse(ideManagedSettingsJson("https://s360.example/", "s360i_abc"))).toEqual({
			"shield360.enforcement.url": "https://s360.example",
			"shield360.enforcement.installKey": "s360i_abc",
		});
		expect(JSON.parse(ideManagedSettingsJson("https://s360.example", null))["shield360.enforcement.installKey"]).toBe(IDE_INSTALL_KEY_PLACEHOLDER);
	});

	it("drops control characters", () => {
		expect(ideManagedSettingsJson("https://s360.example\n", "s360i_a\u0000b")).not.toMatch(/\\u0000|\\n"/);
	});
});
