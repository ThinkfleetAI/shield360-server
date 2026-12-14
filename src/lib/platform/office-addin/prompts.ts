import { getPrompts, getSpecificPrompt } from "@/lib/platform/prompt";
import { pinnedVersionFor } from "@/lib/platform/prompt/environment-pin";
import { updateDownloadDetails } from "@/lib/platform/prompt/version";
import { unescapeString } from "@/utils/string";

// SHIELD: Shield360 for Microsoft 365 — approved prompts from the Prompt Hub.
// Published versions only (drafts are never listed). Fetching one records a
// download with source "office_addin", so the Prompt Hub counts its use the
// way it counts the SDK's.

export type PromptSummary = { id: string; name: string; version: string; updatedAt: string };
export type AddinPrompt = { id: string; name: string; version: string; prompt: string; variables: string[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPromptId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** The `{{name}}` variables a prompt asks for, in order of first use. */
export function promptVariables(prompt: string): string[] {
	const out: string[] = [];
	for (const match of Array.from(prompt.matchAll(/\{\{\s*([A-Za-z0-9_.-]{1,64})\s*\}\}/g))) {
		if (!out.includes(match[1])) out.push(match[1]);
	}
	return out.slice(0, 30);
}

export async function listPrompts(tenantId: string): Promise<PromptSummary[] | null> {
	const { err, data } = (await getPrompts({ databaseConfigId: tenantId })) as { err?: unknown; data?: unknown };
	if (err || !Array.isArray(data)) return null;
	return (data as Record<string, unknown>[])
		.filter((p) => p.latestVersion && isPromptId(p.promptId))
		.map((p) => ({ id: String(p.promptId), name: String(p.name || ""), version: String(p.latestVersion), updatedAt: String(p.latestVersionDate || "") }))
		.slice(0, 500);
}

export async function promptForAddin(tenantId: string, id: string): Promise<AddinPrompt | null> {
	const version = (await pinnedVersionFor(tenantId, { id })) || undefined;
	const { err, data } = (await getSpecificPrompt({ id, ...(version ? { version } : {}) }, tenantId)) as { err?: unknown; data?: unknown };
	const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
	if (err || !row?.promptId || !row.version) return null;
	await updateDownloadDetails(
		{ promptId: String(row.promptId), versionId: String(row.versionId), metaProperties: { surface: "office_addin" }, downloadSource: "office_addin" },
		tenantId
	).catch(() => undefined);
	const prompt = unescapeString(String(row.prompt || ""));
	return { id: String(row.promptId), name: String(row.name || ""), version: String(row.version), prompt, variables: promptVariables(prompt) };
}
