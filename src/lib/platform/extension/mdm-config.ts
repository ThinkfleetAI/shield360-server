// Device-management configuration for the Shield360 browser extension.
//
// Pure: an extension ID, this deployment's address and an install key in; the
// text an administrator pastes into Intune, Group Policy, Jamf, Google Admin
// or a Linux policy file out. Two things are configured in every format:
//
//   ExtensionSettings  force-installs the extension from this server's update
//                      manifest (/api/extension/updates.xml)
//   managed storage    the "3rd party" policy for the extension: the Shield360
//                      URL and install key (extension/managed-schema.json)
//
// Every value is escaped for the format it lands in. The ID also appears in
// registry key paths and preference-domain names, where it cannot be escaped,
// so anything that is not a real extension ID is replaced by a placeholder.

import { EXTENSION_ID_PATTERN } from "@/lib/platform/extension/ids";

export const EXTENSION_ID_PLACEHOLDER = "<EXTENSION_ID>";
export const INSTALL_KEY_PLACEHOLDER = "<install-key>";

export type MdmInput = {
	/** The extension ID; anything invalid becomes EXTENSION_ID_PLACEHOLDER. */
	extensionId: string | null | undefined;
	/** This deployment's public address, e.g. https://app.shield360.ai */
	baseUrl: string;
	/** The install key; empty becomes INSTALL_KEY_PLACEHOLDER. */
	installKey: string | null | undefined;
	/**
	 * SHIELD: where browsers install the extension from. "self" (the default)
	 * is this server's update manifest; "store" is the Chrome Web Store, whose
	 * copy has its own ID (pass it as extensionId) and its own update URL.
	 */
	source?: ExtensionSource;
};

export type ExtensionSource = "self" | "store";

/** The Chrome Web Store's update URL, which Chrome and Edge both accept in ExtensionSettings. */
export const WEB_STORE_UPDATE_URL = "https://clients2.google.com/service/update2/crx";

type Resolved = { id: string; baseUrl: string; updateUrl: string; installKey: string; store: boolean };

export function safeExtensionId(id: string | null | undefined): string {
	return typeof id === "string" && EXTENSION_ID_PATTERN.test(id) ? id : EXTENSION_ID_PLACEHOLDER;
}

// Line breaks and other control characters have no place in any of these
// values, and would break out of a .reg line or a JSON string in some tools.
const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (value: string) => value.replace(CONTROL, "");

export function updateManifestUrl(baseUrl: string): string {
	return `${clean(baseUrl).replace(/\/+$/, "")}/api/extension/updates.xml`;
}

function resolve(input: MdmInput): Resolved {
	const baseUrl = clean(input.baseUrl).replace(/\/+$/, "");
	const store = input.source === "store";
	return {
		id: safeExtensionId(input.extensionId),
		baseUrl,
		updateUrl: store ? WEB_STORE_UPDATE_URL : updateManifestUrl(baseUrl),
		installKey: clean(input.installKey || "") || INSTALL_KEY_PLACEHOLDER,
		store,
	};
}

// ---- escaping -------------------------------------------------------------

/** Escapes text for an XML element or attribute value. */
export function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

/** Escapes text for a quoted REG_SZ value in a .reg file. */
export function escapeReg(value: string): string {
	return clean(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// ---- the policy objects ---------------------------------------------------

export function extensionSettings(input: MdmInput) {
	const r = resolve(input);
	return {
		[r.id]: {
			installation_mode: "force_installed",
			update_url: r.updateUrl,
			// Pins updates to this server; a store copy updates from the store.
			...(r.store ? {} : { override_update_url: true }),
		},
	};
}

export function managedConfiguration(input: MdmInput) {
	const r = resolve(input);
	return { url: r.baseUrl, installKey: r.installKey };
}

// ---- Windows (.reg) ---------------------------------------------------------

export type Browser = "chrome" | "edge";

const REG_ROOT: Record<Browser, string> = {
	chrome: "HKEY_LOCAL_MACHINE\\Software\\Policies\\Google\\Chrome",
	edge: "HKEY_LOCAL_MACHINE\\Software\\Policies\\Microsoft\\Edge",
};

/**
 * A .reg file that force-installs the extension and gives it its managed
 * configuration. ExtensionSettings is one REG_SZ holding a JSON string.
 */
export function windowsRegFile(browser: Browser, input: MdmInput): string {
	const r = resolve(input);
	const root = REG_ROOT[browser];
	const settings = JSON.stringify(extensionSettings(input));
	const config = managedConfiguration(input);
	return [
		"Windows Registry Editor Version 5.00",
		"",
		`[${root}]`,
		`"ExtensionSettings"="${escapeReg(settings)}"`,
		"",
		`[${root}\\3rdparty\\extensions\\${r.id}\\policy]`,
		`"url"="${escapeReg(config.url)}"`,
		`"installKey"="${escapeReg(config.installKey)}"`,
		"",
	].join("\r\n");
}

// ---- macOS (plist) ----------------------------------------------------------

const PLIST_HEADER = [
	'<?xml version="1.0" encoding="UTF-8"?>',
	'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
	'<plist version="1.0">',
];

const PREFERENCE_DOMAIN: Record<Browser, string> = {
	chrome: "com.google.Chrome",
	edge: "com.microsoft.Edge",
};

export type PlistPayload = { domain: string; plist: string };

/**
 * The two preference-domain payloads for one browser on macOS: the browser's
 * own domain (ExtensionSettings) and the extension's managed-storage domain.
 */
export function macosPlists(browser: Browser, input: MdmInput): PlistPayload[] {
	const r = resolve(input);
	const config = managedConfiguration(input);
	const base = PREFERENCE_DOMAIN[browser];
	const settingsPlist = [
		...PLIST_HEADER,
		"<dict>",
		"\t<key>ExtensionSettings</key>",
		"\t<dict>",
		`\t\t<key>${escapeXml(r.id)}</key>`,
		"\t\t<dict>",
		"\t\t\t<key>installation_mode</key>",
		"\t\t\t<string>force_installed</string>",
		"\t\t\t<key>update_url</key>",
		`\t\t\t<string>${escapeXml(r.updateUrl)}</string>`,
		...(r.store ? [] : ["\t\t\t<key>override_update_url</key>", "\t\t\t<true/>"]),
		"\t\t</dict>",
		"\t</dict>",
		"</dict>",
		"</plist>",
		"",
	].join("\n");
	const configPlist = [
		...PLIST_HEADER,
		"<dict>",
		"\t<key>url</key>",
		`\t<string>${escapeXml(config.url)}</string>`,
		"\t<key>installKey</key>",
		`\t<string>${escapeXml(config.installKey)}</string>`,
		"</dict>",
		"</plist>",
		"",
	].join("\n");
	return [
		{ domain: base, plist: settingsPlist },
		{ domain: `${base}.extensions.${r.id}`, plist: configPlist },
	];
}

// ---- Google Admin console -------------------------------------------------

/** What goes in "Policy for extensions" in the Google Admin console. */
export function googleAdminPolicyJson(input: MdmInput): string {
	const config = managedConfiguration(input);
	return JSON.stringify({ url: { Value: config.url }, installKey: { Value: config.installKey } }, null, 2);
}

// ---- Linux (JSON policy file) -------------------------------------------------

export const LINUX_POLICY_PATH = "/etc/opt/chrome/policies/managed/shield360.json";

export function linuxPolicyJson(input: MdmInput): string {
	const r = resolve(input);
	return JSON.stringify(
		{
			ExtensionSettings: extensionSettings(input),
			"3rdparty": { extensions: { [r.id]: managedConfiguration(input) } },
		},
		null,
		2
	);
}

// ---- the update manifest ----------------------------------------------------

/**
 * The Google Update protocol response Chrome and Edge fetch from the
 * update_url. Without a signed build there is nothing to install, which is
 * answered with `noupdate` rather than an error so browsers keep polling.
 */
export function updateManifestXml(
	release: { id: string; version: string; codebase: string } | { id: string | null; noupdate: true }
): string {
	const head = '<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">';
	const tail = "</gupdate>";
	if ("noupdate" in release) {
		const id = release.id && EXTENSION_ID_PATTERN.test(release.id) ? release.id : null;
		return id
			? `${head}<app appid="${escapeXml(id)}"><updatecheck status="noupdate"/></app>${tail}`
			: `${head}${tail}`;
	}
	return (
		`${head}<app appid="${escapeXml(release.id)}">` +
		`<updatecheck codebase="${escapeXml(release.codebase)}" version="${escapeXml(release.version)}"/>` +
		`</app>${tail}`
	);
}
