// SHIELD: the "Push with MDM" files — base URL per mode, key and token
// placeholders, and each format's escaping.
import {
	CLAUDE_MANAGED_SETTINGS_PATHS,
	claudeManagedSettings,
	claudeMobileconfig,
	codexBuiltinToml,
	codexProviderToml,
	intunePowerShell,
	linuxEnvironment,
	macLaunchAgent,
	mdmBase,
	mdmEnvVars,
	normaliseProxyUrl,
	psString,
	regString,
	shString,
	tomlString,
	windowsReg,
	xmlEscape,
} from "@/lib/platform/collector/proxy-mdm";
import { HOSTED_PROXY_KEY_PLACEHOLDER, PROXY_HOST_PLACEHOLDER, PROXY_LOCAL_BASE, PROXY_TOKEN_PLACEHOLDER } from "@/lib/platform/collector/proxy-setup";

const HOSTED = "https://proxy.shield360.ai/";
const KEY = "s360p_abc-DEF_123";
const NASTY = `http://h/a"b\\c<d>&e'f`;

describe("mdmBase", () => {
	it("puts the key in the hosted URL, or the placeholder", () => {
		expect(mdmBase({ mode: "hosted", hostedUrl: HOSTED, proxyKey: KEY, containerUrl: "" })).toBe(`https://proxy.shield360.ai/t/${KEY}`);
		expect(mdmBase({ mode: "hosted", hostedUrl: HOSTED, proxyKey: null, containerUrl: "" })).toBe(`https://proxy.shield360.ai/t/${HOSTED_PROXY_KEY_PLACEHOLDER}`);
	});

	it("uses loopback for local, and falls back to local when there is no hosted proxy", () => {
		expect(mdmBase({ mode: "local", hostedUrl: HOSTED, proxyKey: KEY, containerUrl: "" })).toBe(PROXY_LOCAL_BASE);
		expect(mdmBase({ mode: "hosted", hostedUrl: null, proxyKey: KEY, containerUrl: "" })).toBe(PROXY_LOCAL_BASE);
	});

	it("uses the typed container URL, or the placeholder when it is not a URL", () => {
		expect(mdmBase({ mode: "container", hostedUrl: null, proxyKey: null, containerUrl: " http://proxy.internal:8787/ " })).toBe("http://proxy.internal:8787");
		expect(mdmBase({ mode: "container", hostedUrl: null, proxyKey: null, containerUrl: "nope" })).toBe(PROXY_HOST_PLACEHOLDER);
	});
});

describe("normaliseProxyUrl", () => {
	it("accepts http(s) only, without credentials, query or fragment", () => {
		expect(normaliseProxyUrl("https://gw.example.com/ai/")).toBe("https://gw.example.com/ai");
		expect(normaliseProxyUrl("")).toBeNull();
		expect(normaliseProxyUrl("ftp://x")).toBeNull();
		expect(normaliseProxyUrl("javascript:alert(1)")).toBeNull();
		expect(normaliseProxyUrl("http://u:p@x")).toBeNull();
		expect(normaliseProxyUrl("http://x/?a=1")).toBeNull();
		expect(normaliseProxyUrl("http://x/#f")).toBeNull();
	});
});

describe("Claude Code", () => {
	it("writes managed settings as JSON with the base URL", () => {
		const parsed = JSON.parse(claudeManagedSettings(`https://proxy.shield360.ai/t/${KEY}`, false));
		expect(parsed).toEqual({ env: { ANTHROPIC_BASE_URL: `https://proxy.shield360.ai/t/${KEY}/anthropic` } });
	});

	it("adds the token header only when asked, with a placeholder by default", () => {
		const parsed = JSON.parse(claudeManagedSettings("http://p:8787", true));
		expect(parsed.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`X-Shield360-Proxy-Token: ${PROXY_TOKEN_PLACEHOLDER}`);
		expect(JSON.parse(claudeManagedSettings("http://p:8787", true, "tok")).env.ANTHROPIC_CUSTOM_HEADERS).toBe("X-Shield360-Proxy-Token: tok");
	});

	it("escapes JSON", () => {
		expect(JSON.parse(claudeManagedSettings(NASTY, false)).env.ANTHROPIC_BASE_URL).toBe(`${NASTY}/anthropic`);
	});

	it("documents the managed settings paths", () => {
		expect(CLAUDE_MANAGED_SETTINGS_PATHS).toEqual({
			macos: "/Library/Application Support/ClaudeCode/managed-settings.json",
			linux: "/etc/claude-code/managed-settings.json",
			windows: "C:\\Program Files\\ClaudeCode\\managed-settings.json",
		});
	});

	it("wraps the setting in a configuration profile with XML escaped", () => {
		let n = 0;
		const profile = claudeMobileconfig(NASTY, true, null, () => `UUID-${++n}`);
		expect(profile).toContain("<string>com.anthropic.claudecode</string>");
		expect(profile).toContain("<string>http://h/a&quot;b\\c&lt;d&gt;&amp;e&apos;f/anthropic</string>");
		expect(profile).toContain(`<string>X-Shield360-Proxy-Token: &lt;access-token&gt;</string>`);
		expect(profile).toContain("<string>UUID-1</string>");
		expect(profile).toContain("<string>UUID-2</string>");
		expect(profile).not.toContain(NASTY);
	});
});

describe("Codex", () => {
	it("points the built-in provider at the proxy", () => {
		expect(codexBuiltinToml(`https://proxy.shield360.ai/t/${KEY}`)).toContain(`openai_base_url = "https://proxy.shield360.ai/t/${KEY}/openai/v1"`);
	});

	it("defines a provider, with the token header only when needed", () => {
		const plain = codexProviderToml("http://127.0.0.1:8787", false);
		expect(plain).toContain('model_provider = "shield360"');
		expect(plain).toContain("[model_providers.shield360]");
		expect(plain).toContain('base_url = "http://127.0.0.1:8787/openai/v1"');
		expect(plain).toContain('wire_api = "responses"');
		expect(plain).not.toContain("http_headers");
		expect(codexProviderToml("http://p", true)).toContain(`http_headers = { "X-Shield360-Proxy-Token" = "${PROXY_TOKEN_PLACEHOLDER}" }`);
	});

	it("quotes TOML strings", () => {
		expect(tomlString('a"b\\c\nd\te\u0001')).toBe('"a\\"b\\\\c\\nd\\te\\u0001"');
		expect(codexBuiltinToml(NASTY)).toContain(`openai_base_url = "http://h/a\\"b\\\\c<d>&e'f/openai/v1"`);
	});
});

describe("machine-wide environment", () => {
	const vars = mdmEnvVars(`https://proxy.shield360.ai/t/${KEY}`, false);

	it("sets both base URLs, and the Claude Code header only with a token", () => {
		expect(vars).toEqual([
			{ name: "OPENAI_BASE_URL", value: `https://proxy.shield360.ai/t/${KEY}/openai/v1` },
			{ name: "ANTHROPIC_BASE_URL", value: `https://proxy.shield360.ai/t/${KEY}/anthropic` },
		]);
		expect(mdmEnvVars("http://p", true).map((v) => v.name)).toContain("ANTHROPIC_CUSTOM_HEADERS");
	});

	it("writes a .reg file under HKLM with backslashes and quotes escaped", () => {
		const reg = windowsReg(vars);
		expect(reg.startsWith("Windows Registry Editor Version 5.00\r\n")).toBe(true);
		expect(reg).toContain("[HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment]");
		expect(reg).toContain(`"OPENAI_BASE_URL"="https://proxy.shield360.ai/t/${KEY}/openai/v1"`);
		expect(regString('C:\\a"b')).toBe('"C:\\\\a\\"b"');
		expect(windowsReg(mdmEnvVars(NASTY, false))).toContain(`"ANTHROPIC_BASE_URL"="http://h/a\\"b\\\\c<d>&e'f/anthropic"`);
	});

	it("writes an Intune one-liner that sets machine variables with single quotes doubled", () => {
		const ps = intunePowerShell(vars);
		expect(ps).toBe(
			`[Environment]::SetEnvironmentVariable('OPENAI_BASE_URL', 'https://proxy.shield360.ai/t/${KEY}/openai/v1', 'Machine'); ` +
				`[Environment]::SetEnvironmentVariable('ANTHROPIC_BASE_URL', 'https://proxy.shield360.ai/t/${KEY}/anthropic', 'Machine')`
		);
		expect(psString("it's")).toBe("'it''s'");
	});

	it("writes a LaunchAgent with shell quoting inside XML escaping", () => {
		const plist = macLaunchAgent(mdmEnvVars(NASTY, false));
		expect(plist).toContain("<string>ai.shield360.proxy-env</string>");
		expect(plist).toContain("<key>RunAtLoad</key>");
		expect(shString("a'b")).toBe(`'a'\\''b'`);
		expect(plist).toContain(`launchctl setenv OPENAI_BASE_URL &apos;http://h/a&quot;b\\c&lt;d&gt;&amp;e&apos;\\&apos;&apos;f/openai/v1&apos;`);
		expect(plist).not.toContain("<d>");
		expect(xmlEscape(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
	});

	it("writes /etc/environment lines, dropping quotes and line breaks", () => {
		expect(linuxEnvironment(vars)).toBe(`OPENAI_BASE_URL="https://proxy.shield360.ai/t/${KEY}/openai/v1"\nANTHROPIC_BASE_URL="https://proxy.shield360.ai/t/${KEY}/anthropic"\n`);
		expect(linuxEnvironment([{ name: "X", value: 'a"b\nc' }])).toBe('X="abc"\n');
	});
});
