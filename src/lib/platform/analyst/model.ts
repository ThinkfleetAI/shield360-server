import prisma from "@/lib/prisma";
import { getChatConfig, getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { platformChatConfig } from "@/lib/platform/chat/litellm";
import type { AnalystModelView } from "./types";

// Which model the analyst runs on: the one Rex runs on for the environment —
// the provider, model and vault key saved in Chat Settings, or, in the cloud
// edition, the platform's gateway. Without either the analyst is off for that
// environment, and the settings page says how to turn it on. A self-hosted
// deployment works the same way through the customer's own model.

export type AnalystModel = { provider: string; model: string; apiKey: string; managed: boolean };

/** The model and key, or null when Rex has none for this environment. Never throws. */
export async function resolveAnalystModel(databaseConfigId: string): Promise<AnalystModel | null> {
	try {
		const { data } = await getChatConfigWithApiKey(databaseConfigId);
		if (!data?.provider || !data.model || !data.apiKey) return null;
		return { provider: data.provider, model: data.model, apiKey: data.apiKey, managed: "managed" in data && data.managed === true };
	} catch {
		return null;
	}
}

/** What the settings page shows: the model in use, without touching its key. */
export async function describeAnalystModel(databaseConfigId: string | null): Promise<AnalystModelView> {
	const none: AnalystModelView = { configured: false, provider: null, model: null, managed: false };
	if (!databaseConfigId) return none;
	try {
		const { data } = await getChatConfig(databaseConfigId);
		if (data?.provider && data.model) return { configured: true, provider: data.provider, model: data.model, managed: false };
	} catch {
		// Fall through to the platform's model, if there is one.
	}
	const platform = platformChatConfig();
	return platform ? { configured: true, provider: platform.provider, model: platform.model, managed: true } : none;
}

/**
 * The environment an alert is investigated in: its own database config, or —
 * for an alert raised for a project or the whole organisation — the
 * project's production environment (its oldest, when none is called that).
 * Only configs of the alert's own organisation are considered.
 */
export async function environmentForAlert(alert: {
	organisationId: string;
	projectId: string | null;
	databaseConfigId: string | null;
}): Promise<string | null> {
	if (alert.databaseConfigId) {
		const own = await prisma.databaseConfig.findFirst({
			where: { id: alert.databaseConfigId, project: { organisationId: alert.organisationId } },
			select: { id: true },
		});
		return own?.id ?? null;
	}
	const configs = await prisma.databaseConfig.findMany({
		where: alert.projectId
			? { projectId: alert.projectId, project: { organisationId: alert.organisationId } }
			: { project: { organisationId: alert.organisationId, isDefault: true } },
		select: { id: true, environment: true },
		orderBy: { createdAt: "asc" },
	});
	return (configs.find((c) => c.environment === "production") ?? configs[0])?.id ?? null;
}
