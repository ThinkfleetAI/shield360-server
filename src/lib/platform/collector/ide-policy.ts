// SHIELD: the VS Code extension policy an administrator pushes with device
// management, generated from the organisation's AI tools policy.
//
// The Shield360 VS Code extension (ide/vscode) can warn about AI extensions
// the policy blocks, but no extension can uninstall or stop another. Hard
// blocking is VS Code's own enterprise policy, `extensions.allowed`
// (AllowedExtensions in Group Policy and configuration profiles, VS Code
// 1.96 and later): an extension it sets to false cannot be installed, and an
// installed one is disabled. This builds that value: every extension allowed
// ("*": true) except the catalog's AI extensions whose vendor the AI tools
// policy blocks, by its own entry or by `default`.
//
// Pure, and safe to import from client code. Every value is escaped for the
// format it lands in.

import { escapeReg, escapeXml } from "@/lib/platform/extension/mdm-config";
import { AI_TOOLS_DEFAULT, type AiToolAction, type AiTools } from "@/lib/platform/collector/ai-guard";

/** One AI extension for VS Code and its forks (Cursor, Windsurf, VSCodium). */
export type IdeAiExtension = { id: string; name: string; vendor: string };

/**
 * The AI extensions the collector recognises in VS Code-family editors, as
 * cli/internal/collector/aisoftware/catalog.go lists them (VSCodeExtensions);
 * ide/vscode/src/core/enforcement/aiExtensions.ts carries the same list. Tests
 * keep the three in step.
 */
export const IDE_AI_EXTENSIONS: readonly IdeAiExtension[] = [
	{ id: "github.copilot", name: "GitHub Copilot", vendor: "github" },
	{ id: "github.copilot-chat", name: "GitHub Copilot Chat", vendor: "github" },
	{ id: "anthropic.claude-code", name: "Claude Code", vendor: "anthropic" },
	{ id: "openai.chatgpt", name: "Codex", vendor: "openai" },
	{ id: "codeium.codeium", name: "Windsurf Plugin (Codeium)", vendor: "windsurf" },
	{ id: "continue.continue", name: "Continue", vendor: "continue" },
	{ id: "saoudrizwan.claude-dev", name: "Cline", vendor: "cline" },
	{ id: "rooveterinaryinc.roo-cline", name: "Roo Code", vendor: "roo" },
	{ id: "kilocode.kilo-code", name: "Kilo Code", vendor: "kilocode" },
	{ id: "tabnine.tabnine-vscode", name: "Tabnine", vendor: "tabnine" },
	{ id: "amazonwebservices.amazon-q-vscode", name: "Amazon Q", vendor: "aws" },
	{ id: "google.geminicodeassist", name: "Gemini Code Assist", vendor: "google" },
	{ id: "google.gemini-cli-vscode-ide-companion", name: "Gemini CLI Companion", vendor: "google" },
	{ id: "sourcegraph.cody-ai", name: "Cody", vendor: "sourcegraph" },
	{ id: "supermaven.supermaven", name: "Supermaven", vendor: "supermaven" },
	{ id: "augment.vscode-augment", name: "Augment", vendor: "augment" },
	{ id: "qodo.qodo-gen", name: "Qodo Gen", vendor: "qodo" },
	{ id: "codium.codium", name: "Qodo Gen", vendor: "qodo" },
	{ id: "blackboxapp.blackbox", name: "Blackbox AI", vendor: "blackbox" },
	{ id: "bito.bito", name: "Bito", vendor: "bito" },
	{ id: "danielsanmedium.dscodegpt", name: "CodeGPT", vendor: "codegpt" },
	{ id: "ms-windows-ai-studio.windows-ai-studio", name: "AI Toolkit", vendor: "microsoft" },
	{ id: "tabbyml.vscode-tabby", name: "Tabby", vendor: "tabbyml" },
	{ id: "huggingface.huggingface-vscode", name: "llm-vscode", vendor: "huggingface" },
];

/** The VS Code setting, and the policy name device management sets it by. */
export const VSCODE_SETTING = "extensions.allowed";
export const VSCODE_POLICY = "AllowedExtensions";
export const VSCODE_REG_KEY = "HKEY_LOCAL_MACHINE\\Software\\Policies\\Microsoft\\VSCode";
export const VSCODE_PREFERENCE_DOMAIN = "com.microsoft.VSCode";

export type IdeExtensionDecision = IdeAiExtension & { action: AiToolAction };

export type IdeExtensionsPolicy = {
	/** The `extensions.allowed` value: "*" first, then each blocked extension. */
	allowed: Record<string, boolean>;
	/** Every catalog extension with what the AI tools policy says about it. */
	decisions: IdeExtensionDecision[];
};

/** The action for a vendor: its entry, else `default`, else allow (as every client reads it). */
export function ideActionFor(vendor: string, aiTools: AiTools): AiToolAction {
	return aiTools[vendor] ?? aiTools[AI_TOOLS_DEFAULT] ?? "allow";
}

export function ideExtensionsPolicy(aiTools: AiTools): IdeExtensionsPolicy {
	const decisions = IDE_AI_EXTENSIONS.map((e) => ({ ...e, action: ideActionFor(e.vendor, aiTools) }));
	const allowed: Record<string, boolean> = { "*": true };
	for (const d of decisions) if (d.action === "block") allowed[d.id] = false;
	return { allowed, decisions };
}

/** The setting as it goes in settings.json (a user's, or a dev container's). */
export function vscodeSettingsJson(policy: IdeExtensionsPolicy): string {
	return `${JSON.stringify({ [VSCODE_SETTING]: policy.allowed }, null, 2)}\n`;
}

/** A .reg file for Group Policy or Intune: AllowedExtensions is one REG_SZ holding the JSON. */
export function vscodeWindowsRegFile(policy: IdeExtensionsPolicy): string {
	return [
		"Windows Registry Editor Version 5.00",
		"",
		`[${VSCODE_REG_KEY}]`,
		`"${VSCODE_POLICY}"="${escapeReg(JSON.stringify(policy.allowed))}"`,
		"",
	].join("\r\n");
}

/** The com.microsoft.VSCode payload for a macOS configuration profile (Jamf, Intune, Kandji). */
export function vscodeMacosPlist(policy: IdeExtensionsPolicy): string {
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		`\t<key>${VSCODE_POLICY}</key>`,
		`\t<string>${escapeXml(JSON.stringify(policy.allowed))}</string>`,
		"</dict>",
		"</plist>",
		"",
	].join("\n");
}

export const IDE_INSTALL_KEY_PLACEHOLDER = "<install-key>";
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * The settings that enrol the Shield360 VS Code extension without anyone
 * typing a code: this deployment's address and the environment's install key.
 * Both are machine-scoped in the extension, so a workspace cannot change them;
 * the editor keeps the device token it is exchanged for in its secret storage.
 */
export function ideManagedSettingsJson(baseUrl: string, installKey: string | null | undefined): string {
	const url = baseUrl.replace(CONTROL, "").replace(/\/+$/, "");
	const key = (installKey || "").replace(CONTROL, "") || IDE_INSTALL_KEY_PLACEHOLDER;
	return `${JSON.stringify({ "shield360.enforcement.url": url, "shield360.enforcement.installKey": key }, null, 2)}\n`;
}
