// SHIELD: the "Push with MDM" section of the AI proxy panel. Plain text
// builders for the files an administrator pushes through Intune, Jamf or a
// configuration tool so Claude Code, Codex and apps using the OpenAI and
// Anthropic SDKs reach the AI proxy without anyone touching each machine.
// Every value that lands in a file goes through that file's own escaping,
// and the proxy key or access token is filled in only when the page has one
// (otherwise a placeholder).
//
// Sources:
// - Claude Code managed settings: https://code.claude.com/docs/en/managed-settings
//   (file paths, the com.anthropic.claudecode preferences domain) and
//   https://code.claude.com/docs/en/env-vars (ANTHROPIC_BASE_URL,
//   ANTHROPIC_CUSTOM_HEADERS, "Name: Value", Claude Code v2.1.227+).
// - Codex: https://developers.openai.com/codex/config-reference
//   (openai_base_url, model_providers.<id>.base_url / env_key / wire_api /
//   http_headers; "openai" is a reserved provider id).

import {
	PROXY_HOST_PLACEHOLDER,
	PROXY_LOCAL_BASE,
	PROXY_TOKEN_HEADER,
	PROXY_TOKEN_PLACEHOLDER,
	hostedBase,
} from "@/lib/platform/collector/proxy-setup";

export type MdmMode = "hosted" | "local" | "container";
export type MdmOs = "macos" | "linux" | "windows";

export const MDM_OS_LIST: MdmOs[] = ["macos", "linux", "windows"];

/** Where Claude Code reads a managed settings file, per its documentation. */
export const CLAUDE_MANAGED_SETTINGS_PATHS: Record<MdmOs, string> = {
	macos: "/Library/Application Support/ClaudeCode/managed-settings.json",
	linux: "/etc/claude-code/managed-settings.json",
	windows: "C:\\Program Files\\ClaudeCode\\managed-settings.json",
};

/** The macOS managed preferences domain Claude Code reads. */
export const CLAUDE_PREFERENCES_DOMAIN = "com.anthropic.claudecode";

/** Codex's per-user configuration file ($CODEX_HOME defaults to ~/.codex). */
export const CODEX_CONFIG_PATH = "~/.codex/config.toml";
export const CODEX_PROVIDER_ID = "shield360";

export const LAUNCH_AGENT_LABEL = "ai.shield360.proxy-env";
export const LAUNCH_AGENT_PATH = `/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist`;
export const LINUX_ENVIRONMENT_PATH = "/etc/environment";
export const WINDOWS_ENVIRONMENT_KEY = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

export type MdmTarget = {
	mode: MdmMode;
	/** The hosted proxy's URL, when this deployment runs one. */
	hostedUrl: string | null;
	/** A hosted proxy key shown once after it was created, else null. */
	proxyKey: string | null;
	/** What the admin typed as the container or remote proxy's URL. */
	containerUrl: string;
};

/**
 * A container or remote proxy URL as typed, normalised: http(s) only, no
 * credentials, query or fragment, no trailing slash. Null when it is not one.
 */
export function normaliseProxyUrl(input: string): string | null {
	const text = input.trim();
	if (!text) return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (url.username || url.password || url.search || url.hash) return null;
	return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The base every provider path hangs off, for the chosen mode. */
export function mdmBase(t: MdmTarget): string {
	if (t.mode === "hosted" && t.hostedUrl) return hostedBase(t.hostedUrl, t.proxyKey);
	if (t.mode === "container") return normaliseProxyUrl(t.containerUrl) || PROXY_HOST_PLACEHOLDER;
	return PROXY_LOCAL_BASE;
}

/** A container or remote proxy needs the access token on every request. */
export function mdmNeedsToken(mode: MdmMode): boolean {
	return mode === "container";
}

export const openaiBaseUrl = (base: string) => `${base}/openai/v1`;
export const anthropicBaseUrl = (base: string) => `${base}/anthropic`;
/** Claude Code's ANTHROPIC_CUSTOM_HEADERS value carrying the access token. */
export const tokenHeaderValue = (token?: string | null) => `${PROXY_TOKEN_HEADER}: ${token || PROXY_TOKEN_PLACEHOLDER}`;

export type EnvVar = { name: string; value: string };

/**
 * The machine-wide variables. With a token, Claude Code also gets
 * ANTHROPIC_CUSTOM_HEADERS; SDKs read only the base URLs.
 */
export function mdmEnvVars(base: string, withToken: boolean, token?: string | null): EnvVar[] {
	const vars: EnvVar[] = [
		{ name: "OPENAI_BASE_URL", value: openaiBaseUrl(base) },
		{ name: "ANTHROPIC_BASE_URL", value: anthropicBaseUrl(base) },
	];
	if (withToken) vars.push({ name: "ANTHROPIC_CUSTOM_HEADERS", value: tokenHeaderValue(token) });
	return vars;
}

// ── Claude Code ─────────────────────────────────────────────────────────

/** managed-settings.json: Claude Code's env block. JSON.stringify escapes. */
export function claudeManagedSettings(base: string, withToken: boolean, token?: string | null): string {
	const env: Record<string, string> = { ANTHROPIC_BASE_URL: anthropicBaseUrl(base) };
	if (withToken) env.ANTHROPIC_CUSTOM_HEADERS = tokenHeaderValue(token);
	return JSON.stringify({ env }, null, 2);
}

/** Escapes text for an XML (plist) element's content. */
export function xmlEscape(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const PLIST_HEADER = [
	'<?xml version="1.0" encoding="UTF-8"?>',
	'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
	'<plist version="1.0">',
];

/** A random v4 UUID; randomUUID is missing outside secure contexts (plain http). */
function randomUuid(): string {
	const c = globalThis.crypto;
	if (typeof c.randomUUID === "function") return c.randomUUID().toUpperCase();
	const b = c.getRandomValues(new Uint8Array(16));
	b[6] = (b[6] & 0x0f) | 0x40;
	b[8] = (b[8] & 0x3f) | 0x80;
	const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toUpperCase();
}

/**
 * A macOS configuration profile setting Claude Code's managed preferences
 * (com.anthropic.claudecode) to the same env block as managed-settings.json.
 */
export function claudeMobileconfig(base: string, withToken: boolean, token?: string | null, uuid: () => string = randomUuid): string {
	const env: [string, string][] = [["ANTHROPIC_BASE_URL", anthropicBaseUrl(base)]];
	if (withToken) env.push(["ANTHROPIC_CUSTOM_HEADERS", tokenHeaderValue(token)]);
	const envLines = env.flatMap(([k, v]) => [`\t\t\t\t<key>${xmlEscape(k)}</key>`, `\t\t\t\t<string>${xmlEscape(v)}</string>`]);
	return [
		...PLIST_HEADER,
		"<dict>",
		"\t<key>PayloadContent</key>",
		"\t<array>",
		"\t\t<dict>",
		"\t\t\t<key>PayloadType</key>",
		`\t\t\t<string>${CLAUDE_PREFERENCES_DOMAIN}</string>`,
		"\t\t\t<key>PayloadIdentifier</key>",
		`\t\t\t<string>${CLAUDE_PREFERENCES_DOMAIN}.shield360-proxy</string>`,
		"\t\t\t<key>PayloadUUID</key>",
		`\t\t\t<string>${xmlEscape(uuid())}</string>`,
		"\t\t\t<key>PayloadVersion</key>",
		"\t\t\t<integer>1</integer>",
		"\t\t\t<key>env</key>",
		"\t\t\t<dict>",
		...envLines,
		"\t\t\t</dict>",
		"\t\t</dict>",
		"\t</array>",
		"\t<key>PayloadDisplayName</key>",
		"\t<string>Shield360 AI proxy for Claude Code</string>",
		"\t<key>PayloadIdentifier</key>",
		"\t<string>ai.shield360.proxy.claudecode</string>",
		"\t<key>PayloadScope</key>",
		"\t<string>System</string>",
		"\t<key>PayloadType</key>",
		"\t<string>Configuration</string>",
		"\t<key>PayloadUUID</key>",
		`\t<string>${xmlEscape(uuid())}</string>`,
		"\t<key>PayloadVersion</key>",
		"\t<integer>1</integer>",
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

// ── Codex ───────────────────────────────────────────────────────────────

/** A TOML basic string: quotes, backslashes and control characters escaped. */
export function tomlString(text: string): string {
	let out = "";
	for (const ch of text) {
		const code = ch.codePointAt(0) as number;
		if (ch === '"') out += '\\"';
		else if (ch === "\\") out += "\\\\";
		else if (ch === "\n") out += "\\n";
		else if (ch === "\r") out += "\\r";
		else if (ch === "\t") out += "\\t";
		else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
		else out += ch;
	}
	return `"${out}"`;
}

/** config.toml pointing Codex's built-in OpenAI provider at the proxy. */
export function codexBuiltinToml(base: string): string {
	return [`# ${CODEX_CONFIG_PATH}`, `openai_base_url = ${tomlString(openaiBaseUrl(base))}`, ""].join("\n");
}

/**
 * config.toml defining a Shield360 provider; the form to use when the proxy
 * needs the access token header, which the built-in provider cannot send.
 */
export function codexProviderToml(base: string, withToken: boolean, token?: string | null): string {
	const lines = [
		`# ${CODEX_CONFIG_PATH}`,
		`model_provider = ${tomlString(CODEX_PROVIDER_ID)}`,
		"",
		`[model_providers.${CODEX_PROVIDER_ID}]`,
		`name = ${tomlString("Shield360 AI proxy")}`,
		`base_url = ${tomlString(openaiBaseUrl(base))}`,
		`env_key = ${tomlString("OPENAI_API_KEY")}`,
		`wire_api = ${tomlString("responses")}`,
	];
	if (withToken) lines.push(`http_headers = { ${tomlString(PROXY_TOKEN_HEADER)} = ${tomlString(token || PROXY_TOKEN_PLACEHOLDER)} }`);
	lines.push("");
	return lines.join("\n");
}

// ── Machine-wide environment ────────────────────────────────────────────

/** A .reg string value: backslashes and quotes escaped. */
export function regString(text: string): string {
	return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** A .reg file setting the variables for every user (HKLM). */
export function windowsReg(vars: EnvVar[]): string {
	return [
		"Windows Registry Editor Version 5.00",
		"",
		`[${WINDOWS_ENVIRONMENT_KEY}]`,
		...vars.map((v) => `${regString(v.name)}=${regString(v.value)}`),
		"",
	].join("\r\n");
}

/** A PowerShell single-quoted string: a quote is doubled. */
export function psString(text: string): string {
	return `'${text.replace(/'/g, "''")}'`;
}

/** One line an Intune platform script runs as SYSTEM. */
export function intunePowerShell(vars: EnvVar[]): string {
	return vars.map((v) => `[Environment]::SetEnvironmentVariable(${psString(v.name)}, ${psString(v.value)}, 'Machine')`).join("; ");
}

/** A POSIX shell single-quoted string. */
export function shString(text: string): string {
	return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** A LaunchAgent that runs `launchctl setenv` for each variable at login. */
export function macLaunchAgent(vars: EnvVar[]): string {
	const script = vars.map((v) => `launchctl setenv ${v.name} ${shString(v.value)}`).join("; ");
	return [
		...PLIST_HEADER,
		"<dict>",
		"\t<key>Label</key>",
		`\t<string>${LAUNCH_AGENT_LABEL}</string>`,
		"\t<key>ProgramArguments</key>",
		"\t<array>",
		"\t\t<string>/bin/sh</string>",
		"\t\t<string>-c</string>",
		`\t\t<string>${xmlEscape(script)}</string>`,
		"\t</array>",
		"\t<key>RunAtLoad</key>",
		"\t<true/>",
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

/**
 * /etc/environment lines. pam_env has no escape syntax, so a value is
 * double-quoted and any quote or line break in it is dropped.
 */
export function linuxEnvironment(vars: EnvVar[]): string {
	return [...vars.map((v) => `${v.name}="${v.value.replace(/["\r\n]/g, "")}"`), ""].join("\n");
}
