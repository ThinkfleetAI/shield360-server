import { contentPolicyFor } from "@/lib/platform/retention/store";

// Whether content (prompts, responses, the text traces carry) may be kept in
// stores Shield360 derives from telemetry: Rex chat history, saved trace
// analyses and similar.
//
// Two things must both say yes:
//
// - the deployment flag below, which an operator sets deliberately. It is a
//   kill switch: unset, nothing is stored whatever any organisation chose.
// - the organisation's Data retention setting ("Store prompts and
//   responses"), as it applies to the environment the data is written to
//   (the organisation's setting, made stricter by the environment's
//   override). It is read through the cached policy ingest uses
//   (store.ts, contentPolicyFor), so this adds no query per call.
//
// Anything that cannot be resolved stores nothing: no environment, an
// environment in no organisation, or a setting that could not be read.
//
// `tenantId` is the database config the data is written to. Callers that do
// not know it pass undefined, which means the caller's current database
// config, resolved the way the write itself resolves it.

export const CONTENT_STORAGE_ENV = "SHIELD360_ALLOW_CONTENT_STORAGE";

/** The deployment kill switch: true only when the operator set the flag to "true". */
export function contentStorageAllowedByDeployment(env: Record<string, string | undefined> = process.env): boolean {
	return (env[CONTENT_STORAGE_ENV] || "").trim().toLowerCase() === "true";
}

async function currentTenantId(): Promise<string | undefined> {
	try {
		const { getDBConfigByUser } = await import("@/lib/db-config");
		const config = (await getDBConfigByUser(true)) as { id?: unknown } | undefined;
		return typeof config?.id === "string" && config.id ? config.id : undefined;
	} catch {
		return undefined;
	}
}

export async function mayStoreContent(tenantId?: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
	if (!contentStorageAllowedByDeployment(env)) return false;
	const id = tenantId || (await currentTenantId());
	if (!id) return false;
	const policy = await contentPolicyFor(id);
	if (policy.fallback || !policy.organisationId) return false;
	return policy.settings.storeContent === true;
}
