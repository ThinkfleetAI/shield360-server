import { resolveDbConfigId } from "@/helpers/server/auth";
import { getDBConfigByUser } from "@/lib/db-config";

/**
 * The tenant a store-management request acts on: the API key's database
 * config, else the signed-in user's current one. Never taken from the body.
 */
export async function storeRequestTenant(request: Request): Promise<[string | null, string | undefined]> {
	const [authErr, fromKey] = await resolveDbConfigId(request);
	if (authErr) return [authErr, undefined];
	if (fromKey) return [null, fromKey];
	try {
		const config = (await getDBConfigByUser(true)) as { id?: string } | undefined;
		return config?.id ? [null, config.id] : ["No database is selected.", undefined];
	} catch {
		return ["Unauthorized", undefined];
	}
}
