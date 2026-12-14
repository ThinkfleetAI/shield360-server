// SHIELD: transports — reading and writing the artifacts a transport carries,
// in one environment, through the code each artifact already has:
//
//   prompt              Prompt Hub (ClickHouse) and the environment's pin
//                       (environment-pin.ts). Releasing makes sure the version
//                       exists in the target's database (a project whose
//                       environments use separate databases needs it copied)
//                       and pins the target to it.
//   approved_models     approved-models-policy.ts, the environment's list.
//   enforcement_policy  enforcement-store.ts, the environment's overrides of
//                       the organisation's policy, recorded as a policy
//                       version like any other change.
//
// Snapshots keep a prompt's stored text as stored, so a copy into another
// database is the same bytes; screens unescape it for reading.

import { dataCollector } from "@/lib/platform/common";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import {
	SHIELD360_PROMPTS_TABLE_NAME,
	SHIELD360_PROMPT_VERSIONS_TABLE_NAME,
} from "@/lib/platform/prompt/table-details";
import { pinOf, pinsOf, removePin, setPin } from "@/lib/platform/prompt/environment-pin";
import {
	getApprovedModelsPolicy,
	parseApprovedModelsPolicy,
	updateApprovedModelsPolicy,
} from "@/lib/platform/governance/approved-models-policy";
import { getEnvironmentOverrides, saveEnvironmentOverrides } from "@/lib/platform/collector/enforcement-store";
import { parseEnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import {
	APPROVED_MODELS_KEY,
	ENFORCEMENT_POLICY_KEY,
	TRANSPORT_LIMITS,
	type ApprovedModelsSnapshot,
	type ArtifactSnapshot,
	type ArtifactType,
	type EnforcementSnapshot,
	type PromptSnapshot,
} from "./types";

export type WriteContext = {
	organisationId: string;
	transportId: string;
	reference: string;
	userId: string;
	approverUserId: string | null;
};

/** What a transport needs from the artifacts: read one, write one. Tests replace it. */
export type ArtifactIO = {
	read(type: ArtifactType, key: string, databaseConfigId: string): Promise<ArtifactSnapshot | null>;
	/** Puts the snapshot in place; returns a code for the release log. */
	write(type: ArtifactType, key: string, databaseConfigId: string, snapshot: ArtifactSnapshot, ctx: WriteContext): Promise<string>;
};

export class ArtifactWriteError extends Error {
	constructor(public code: string) {
		super(code);
	}
}

const rowsOf = (data: unknown) => (Array.isArray(data) ? (data as Record<string, unknown>[]) : []);

// ---------------------------------------------------------------- prompts

/** Every published version of one prompt in one environment's database, newest first. */
async function promptVersions(name: string, databaseConfigId: string) {
	const query = `SELECT toString(p.id) AS promptId, v.version AS version, v.prompt AS prompt
		FROM ${SHIELD360_PROMPTS_TABLE_NAME} p
		INNER JOIN ${SHIELD360_PROMPT_VERSIONS_TABLE_NAME} v ON p.id = v.prompt_id AND v.status != 'DRAFT'
		WHERE p.name = '${escapeClickHouseString(name)}'
		ORDER BY v.version DESC
		LIMIT 200`;
	const { data, err } = await dataCollector({ query }, "query", databaseConfigId);
	if (err) throw new ArtifactWriteError("prompt_read_failed");
	return rowsOf(data).map((r) => ({ promptId: String(r.promptId ?? ""), version: String(r.version ?? ""), text: String(r.prompt ?? "") }));
}

/** A prompt as the environment serves it: its pinned version, else the latest published. Null when it has none. */
export async function readPrompt(name: string, databaseConfigId: string): Promise<PromptSnapshot | null> {
	const [versions, pin] = await Promise.all([promptVersions(name, databaseConfigId), pinOf(databaseConfigId, name)]);
	if (pin) {
		const pinned = versions.find((v) => v.version === pin.version);
		return { version: pin.version, text: (pinned?.text ?? "").slice(0, TRANSPORT_LIMITS.promptText), pinned: true };
	}
	const latest = versions[0];
	return latest ? { version: latest.version, text: latest.text.slice(0, TRANSPORT_LIMITS.promptText), pinned: false } : null;
}

/** One version's stored text in an environment, or null. */
export async function readPromptVersion(name: string, version: string, databaseConfigId: string): Promise<PromptSnapshot | null> {
	const found = (await promptVersions(name, databaseConfigId)).find((v) => v.version === version);
	return found ? { version: found.version, text: found.text.slice(0, TRANSPORT_LIMITS.promptText) } : null;
}

/** The prompts of an environment as it serves them, by name: what the create picker compares. */
export async function servedPrompts(databaseConfigId: string): Promise<Map<string, { version: string; pinned: boolean }>> {
	const query = `SELECT p.name AS name, max(v.version) AS latest
		FROM ${SHIELD360_PROMPTS_TABLE_NAME} p
		INNER JOIN ${SHIELD360_PROMPT_VERSIONS_TABLE_NAME} v ON p.id = v.prompt_id AND v.status != 'DRAFT'
		GROUP BY p.name
		ORDER BY p.name
		LIMIT 500`;
	const [{ data, err }, pins] = await Promise.all([dataCollector({ query }, "query", databaseConfigId), pinsOf(databaseConfigId)]);
	if (err) throw new ArtifactWriteError("prompt_read_failed");
	const out = new Map<string, { version: string; pinned: boolean }>();
	for (const r of rowsOf(data)) {
		const name = String(r.name ?? "");
		if (name) out.set(name, { version: String(r.latest ?? ""), pinned: false });
	}
	pins.forEach((pin, name) => out.set(name, { version: pin.version, pinned: true }));
	return out;
}

/** Makes sure the version exists in the environment's database, copying it there when it does not. Returns the prompt's id there. */
async function ensurePromptVersion(name: string, snapshot: PromptSnapshot, databaseConfigId: string, userEmail: string): Promise<string> {
	const versions = await promptVersions(name, databaseConfigId);
	const existing = versions.find((v) => v.version === snapshot.version);
	if (existing) return existing.promptId;
	let promptId = versions[0]?.promptId || "";
	if (!promptId) {
		const lookup = `SELECT toString(id) AS id FROM ${SHIELD360_PROMPTS_TABLE_NAME} WHERE name = '${escapeClickHouseString(name)}' LIMIT 1`;
		const found = await dataCollector({ query: lookup }, "query", databaseConfigId);
		promptId = String(rowsOf(found.data)[0]?.id ?? "");
		if (!promptId) {
			const created = await dataCollector({ table: SHIELD360_PROMPTS_TABLE_NAME, values: [{ name, created_by: userEmail }] }, "insert", databaseConfigId);
			if (created.err) throw new ArtifactWriteError("prompt_create_failed");
			const again = await dataCollector({ query: lookup }, "query", databaseConfigId);
			promptId = String(rowsOf(again.data)[0]?.id ?? "");
		}
		if (!promptId) throw new ArtifactWriteError("prompt_create_failed");
	}
	const inserted = await dataCollector(
		{
			table: SHIELD360_PROMPT_VERSIONS_TABLE_NAME,
			values: [{ prompt_id: promptId, updated_by: userEmail, version: snapshot.version, status: "PUBLISHED", prompt: snapshot.text, tags: "[]", meta_properties: "{}" }],
		},
		"insert",
		databaseConfigId
	);
	if (inserted.err) throw new ArtifactWriteError("prompt_version_copy_failed");
	return promptId;
}

// ---------------------------------------------------------------- the default IO

async function userEmailOf(userId: string): Promise<string> {
	const { default: prisma } = await import("@/lib/prisma");
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } }).catch(() => null);
	return user?.email || userId;
}

export const defaultArtifactIO: ArtifactIO = {
	async read(type, key, databaseConfigId) {
		switch (type) {
			case "prompt":
				return readPrompt(key, databaseConfigId);
			case "approved_models": {
				const policy = await getApprovedModelsPolicy(databaseConfigId);
				return { enabled: policy.enabled, providers: [...policy.providers], models: [...policy.models] } as ApprovedModelsSnapshot;
			}
			case "enforcement_policy":
				return { overrides: (await getEnvironmentOverrides(databaseConfigId)).overrides } as EnforcementSnapshot;
		}
		return null;
	},

	async write(type, key, databaseConfigId, snapshot, ctx) {
		switch (type) {
			case "prompt": {
				const prompt = snapshot as PromptSnapshot;
				// Back to an environment that served no version of the prompt: it serves the latest again.
				if (!prompt.version) {
					await removePin(databaseConfigId, key);
					return "unpinned";
				}
				const promptId = await ensurePromptVersion(key, prompt, databaseConfigId, await userEmailOf(ctx.userId));
				await setPin({ databaseConfigId, promptName: key, promptId, version: prompt.version, transportId: ctx.transportId, userId: ctx.userId });
				return "pinned";
			}
			case "approved_models": {
				if (key !== APPROVED_MODELS_KEY) throw new ArtifactWriteError("invalid_key");
				const [err, policy] = parseApprovedModelsPolicy(snapshot);
				if (err || !policy) throw new ArtifactWriteError("approved_models_invalid");
				await updateApprovedModelsPolicy(databaseConfigId, policy, ctx.userId);
				return "approved_models_saved";
			}
			case "enforcement_policy": {
				if (key !== ENFORCEMENT_POLICY_KEY) throw new ArtifactWriteError("invalid_key");
				const parsed = parseEnforcementSettings((snapshot as EnforcementSnapshot).overrides ?? {}, { complete: false });
				if (!parsed.ok) throw new ArtifactWriteError("enforcement_invalid");
				await saveEnvironmentOverrides(ctx.organisationId, databaseConfigId, parsed.settings, ctx.userId, {
					comment: `Transport ${ctx.reference}`,
					source: "approval",
					approvedByUserId: ctx.approverUserId,
				});
				return "overrides_saved";
			}
		}
		throw new ArtifactWriteError("invalid_type");
	},
};
