import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";

// SHIELD: transports — the Prompt Hub version an environment serves.
//
// An application that asks for a prompt without naming a version gets the
// latest published one, as it always has, unless a transport has pinned the
// environment to a version: then it gets that version, until another
// transport (or a rollback) moves the pin. Only transports write pins, so an
// environment nobody has transported into behaves exactly as before.

export type PromptPin = { promptName: string; promptId: string; version: string; transportId: string | null; updatedAt: Date };

/** Every pin of one environment, by prompt name. */
export async function pinsOf(databaseConfigId: string): Promise<Map<string, PromptPin>> {
	const rows = await prisma.promptEnvironmentPin.findMany({ where: { databaseConfigId } });
	return new Map(rows.map((r) => [r.promptName, { promptName: r.promptName, promptId: r.promptId, version: r.version, transportId: r.transportId, updatedAt: r.updatedAt }]));
}

export async function pinOf(databaseConfigId: string, promptName: string): Promise<PromptPin | null> {
	const row = await prisma.promptEnvironmentPin.findUnique({ where: { databaseConfigId_promptName: { databaseConfigId, promptName } } });
	return row ? { promptName: row.promptName, promptId: row.promptId, version: row.version, transportId: row.transportId, updatedAt: row.updatedAt } : null;
}

export async function setPin(input: { databaseConfigId: string; promptName: string; promptId: string; version: string; transportId: string; userId: string }) {
	const data = { promptId: input.promptId, version: input.version, transportId: input.transportId, updatedByUserId: input.userId };
	await prisma.promptEnvironmentPin.upsert({
		where: { databaseConfigId_promptName: { databaseConfigId: input.databaseConfigId, promptName: input.promptName } },
		create: { databaseConfigId: input.databaseConfigId, promptName: input.promptName, ...data },
		update: data,
	});
}

export async function removePin(databaseConfigId: string, promptName: string) {
	await prisma.promptEnvironmentPin.deleteMany({ where: { databaseConfigId, promptName } });
}

/**
 * The version to serve when a caller named none: the environment's pin for
 * the prompt (by name or id), or null for the latest. A pin that cannot be
 * read is logged and the latest is served, as before pins existed, so a
 * database hiccup never takes an application's prompts away.
 */
export async function pinnedVersionFor(databaseConfigId: string | undefined, prompt: { id?: string; name?: string }): Promise<string | null> {
	if (!databaseConfigId || (!prompt.id && !prompt.name)) return null;
	try {
		const or = [prompt.name ? { promptName: String(prompt.name) } : null, prompt.id ? { promptId: String(prompt.id) } : null].filter(
			(c): c is { promptName: string } | { promptId: string } => !!c
		);
		const row = await prisma.promptEnvironmentPin.findFirst({ where: { databaseConfigId, OR: or }, select: { version: true } });
		return row?.version || null;
	} catch (err) {
		consoleLog(`Prompt pin could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		return null;
	}
}
