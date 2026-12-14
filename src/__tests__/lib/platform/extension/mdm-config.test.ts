import {
	EXTENSION_ID_PLACEHOLDER,
	INSTALL_KEY_PLACEHOLDER,
	escapeReg,
	escapeXml,
	extensionSettings,
	googleAdminPolicyJson,
	linuxPolicyJson,
	macosPlists,
	safeExtensionId,
	updateManifestUrl,
	updateManifestXml,
	WEB_STORE_UPDATE_URL,
	windowsRegFile,
} from "@/lib/platform/extension/mdm-config";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const BASE = "https://app.shield360.ai";
const KEY = "s360i_" + "k".repeat(20);
const input = { extensionId: ID, baseUrl: BASE, installKey: KEY };

// Values an attacker-controlled or simply unusual configuration could carry.
const NASTY_BASE = 'https://x.example/a"b\\c&d<e>';
const NASTY_KEY = 's360i_"q\\&<k>\'';

/** Reads back a REG_SZ value the way regedit would. */
function unescapeReg(value: string) {
	return value.replace(/\\(["\\])/g, "$1");
}

function regValue(reg: string, name: string): string {
	const line = reg.split("\r\n").find((l) => l.startsWith(`"${name}"=`));
	if (!line) throw new Error(`no ${name}`);
	return unescapeReg(line.slice(name.length + 4, -1));
}

describe("safeExtensionId", () => {
	it("keeps a real ID and replaces anything else with the placeholder", () => {
		expect(safeExtensionId(ID)).toBe(ID);
		for (const bad of [null, undefined, "", "abc", ID.toUpperCase(), `${ID}\\x`, "q".repeat(32), `..\\${ID.slice(3)}`]) {
			expect(safeExtensionId(bad as string)).toBe(EXTENSION_ID_PLACEHOLDER);
		}
	});

	it("never puts an invalid ID into a registry path or preference domain", () => {
		const bad = { ...input, extensionId: "evil]\r\n[HKEY_LOCAL_MACHINE\\x" };
		const reg = windowsRegFile("chrome", bad);
		expect(reg).toContain(`\\3rdparty\\extensions\\${EXTENSION_ID_PLACEHOLDER}\\policy]`);
		expect(reg).not.toContain("evil");
		expect(macosPlists("chrome", bad)[1].domain).toBe(`com.google.Chrome.extensions.${EXTENSION_ID_PLACEHOLDER}`);
	});
});

describe("ExtensionSettings", () => {
	it("force-installs from this deployment's update manifest", () => {
		expect(extensionSettings(input)).toEqual({
			[ID]: {
				installation_mode: "force_installed",
				update_url: `${BASE}/api/extension/updates.xml`,
				override_update_url: true,
			},
		});
		expect(updateManifestUrl(`${BASE}///`)).toBe(`${BASE}/api/extension/updates.xml`);
	});

	it("uses a placeholder when no install key was shown", () => {
		expect(JSON.parse(linuxPolicyJson({ ...input, installKey: null }))["3rdparty"].extensions[ID].installKey).toBe(
			INSTALL_KEY_PLACEHOLDER
		);
	});
});

describe("Windows .reg", () => {
	it("writes Chrome's policy keys", () => {
		const reg = windowsRegFile("chrome", input);
		expect(reg.startsWith("Windows Registry Editor Version 5.00\r\n")).toBe(true);
		expect(reg).toContain("[HKEY_LOCAL_MACHINE\\Software\\Policies\\Google\\Chrome]\r\n");
		expect(reg).toContain(`[HKEY_LOCAL_MACHINE\\Software\\Policies\\Google\\Chrome\\3rdparty\\extensions\\${ID}\\policy]`);
		expect(JSON.parse(regValue(reg, "ExtensionSettings"))).toEqual(extensionSettings(input));
		expect(regValue(reg, "url")).toBe(BASE);
		expect(regValue(reg, "installKey")).toBe(KEY);
		// The JSON's quotes are escaped inside the REG_SZ.
		expect(reg).toContain(`"ExtensionSettings"="{\\"${ID}\\":{\\"installation_mode\\"`);
	});

	it("writes Edge's policy keys", () => {
		const reg = windowsRegFile("edge", input);
		expect(reg).toContain("[HKEY_LOCAL_MACHINE\\Software\\Policies\\Microsoft\\Edge]\r\n");
		expect(reg).toContain(`[HKEY_LOCAL_MACHINE\\Software\\Policies\\Microsoft\\Edge\\3rdparty\\extensions\\${ID}\\policy]`);
		expect(reg).not.toContain("Google");
	});

	it("escapes quotes and backslashes so values read back exactly", () => {
		const reg = windowsRegFile("chrome", { ...input, baseUrl: NASTY_BASE, installKey: NASTY_KEY });
		expect(regValue(reg, "url")).toBe(NASTY_BASE);
		expect(regValue(reg, "installKey")).toBe(NASTY_KEY);
		expect(JSON.parse(regValue(reg, "ExtensionSettings"))[ID].update_url).toBe(`${NASTY_BASE}/api/extension/updates.xml`);
		// Every value line is exactly one quoted name and one quoted value.
		for (const line of reg.split("\r\n").filter((l) => l.startsWith('"'))) {
			expect(line).toMatch(/^"[A-Za-z]+"="(?:[^"\\]|\\.)*"$/);
		}
	});

	it("drops line breaks that would start a new registry key", () => {
		const reg = windowsRegFile("chrome", { ...input, installKey: "s360i_a\r\n[HKEY_LOCAL_MACHINE\\Evil]" });
		expect(reg.split("\r\n").filter((l) => l.startsWith("[")).length).toBe(2);
		expect(escapeReg('a\n"b')).toBe('a\\"b');
	});
});

describe("macOS plists", () => {
	it("writes both preference domains for each browser", () => {
		const chrome = macosPlists("chrome", input);
		expect(chrome.map((p) => p.domain)).toEqual(["com.google.Chrome", `com.google.Chrome.extensions.${ID}`]);
		expect(chrome[0].plist).toContain(`<key>${ID}</key>`);
		expect(chrome[0].plist).toContain("<string>force_installed</string>");
		expect(chrome[0].plist).toContain(`<string>${BASE}/api/extension/updates.xml</string>`);
		expect(chrome[0].plist).toContain("<key>override_update_url</key>\n\t\t\t<true/>");
		expect(chrome[1].plist).toContain(`<key>url</key>\n\t<string>${BASE}</string>`);
		expect(chrome[1].plist).toContain(`<key>installKey</key>\n\t<string>${KEY}</string>`);

		const edge = macosPlists("edge", input);
		expect(edge.map((p) => p.domain)).toEqual(["com.microsoft.Edge", `com.microsoft.Edge.extensions.${ID}`]);
	});

	it("XML-escapes values", () => {
		const [settings, config] = macosPlists("chrome", { ...input, baseUrl: NASTY_BASE, installKey: NASTY_KEY });
		expect(config.plist).toContain("<string>https://x.example/a&quot;b\\c&amp;d&lt;e&gt;</string>");
		expect(config.plist).toContain("<string>s360i_&quot;q\\&amp;&lt;k&gt;&apos;</string>");
		expect(settings.plist).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
		expect(config.plist).not.toContain("<e>");
	});
});

describe("Google Admin and Linux JSON", () => {
	it("produces the Policy for extensions JSON", () => {
		expect(JSON.parse(googleAdminPolicyJson(input))).toEqual({ url: { Value: BASE }, installKey: { Value: KEY } });
		expect(JSON.parse(googleAdminPolicyJson({ ...input, baseUrl: NASTY_BASE, installKey: NASTY_KEY }))).toEqual({
			url: { Value: NASTY_BASE },
			installKey: { Value: NASTY_KEY },
		});
	});

	it("produces the Linux policy file", () => {
		expect(JSON.parse(linuxPolicyJson(input))).toEqual({
			ExtensionSettings: extensionSettings(input),
			"3rdparty": { extensions: { [ID]: { url: BASE, installKey: KEY } } },
		});
	});
});

describe("update manifest", () => {
	it("names the version and the .crx", () => {
		expect(updateManifestXml({ id: ID, version: "0.1.123", codebase: `${BASE}/api/extension/download/shield360-extension.crx` })).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">' +
				`<app appid="${ID}"><updatecheck codebase="${BASE}/api/extension/download/shield360-extension.crx" version="0.1.123"/></app></gupdate>`
		);
	});

	it("answers noupdate, with or without a known ID", () => {
		expect(updateManifestXml({ id: ID, noupdate: true })).toContain(`<app appid="${ID}"><updatecheck status="noupdate"/></app>`);
		expect(updateManifestXml({ id: null, noupdate: true })).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"></gupdate>'
		);
		expect(updateManifestXml({ id: '"><x', noupdate: true })).not.toContain("<x");
	});

	it("escapes the codebase", () => {
		const xml = updateManifestXml({ id: ID, version: "1.0", codebase: 'https://a.example/?a=1&b="<x>"' });
		expect(xml).toContain('codebase="https://a.example/?a=1&amp;b=&quot;&lt;x&gt;&quot;"');
		expect(escapeXml("'")).toBe("&apos;");
	});
});

// SHIELD: the Chrome Web Store copy has its own ID and updates from the store,
// so its policy names the store's update URL and does not pin this server.
describe("installing the Chrome Web Store copy", () => {
	const STORE_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
	const store = { ...input, extensionId: STORE_ID, source: "store" as const };

	it("force-installs the store ID from the store's update URL, without overriding it", () => {
		expect(extensionSettings(store)).toEqual({
			[STORE_ID]: { installation_mode: "force_installed", update_url: WEB_STORE_UPDATE_URL },
		});
	});

	it("carries the same URL and install key in managed storage, under the store ID", () => {
		const linux = JSON.parse(linuxPolicyJson(store));
		expect(linux["3rdparty"].extensions[STORE_ID]).toEqual({ url: BASE, installKey: KEY });
		const reg = windowsRegFile("chrome", store);
		expect(reg).toContain(`\\3rdparty\\extensions\\${STORE_ID}\\policy]`);
		expect(JSON.parse(regValue(reg, "ExtensionSettings"))[STORE_ID].update_url).toBe(WEB_STORE_UPDATE_URL);
	});

	it("leaves override_update_url out of the macOS payload", () => {
		const [settings, config] = macosPlists("chrome", store);
		expect(settings.plist).toContain(WEB_STORE_UPDATE_URL);
		expect(settings.plist).not.toContain("override_update_url");
		expect(config.domain).toBe(`com.google.Chrome.extensions.${STORE_ID}`);
	});

	it("still pins this server for the self-hosted build, the default", () => {
		expect(extensionSettings(input)[ID]).toEqual({
			installation_mode: "force_installed",
			update_url: updateManifestUrl(BASE),
			override_update_url: true,
		});
		expect(macosPlists("chrome", { ...input, source: "self" })[0].plist).toContain("override_update_url");
	});
});
