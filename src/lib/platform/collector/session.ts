import getMessage from "@/constants/messages";
import { getDBConfigByUser } from "@/lib/db-config";
import { getCurrentUser } from "@/lib/session";
import { DatabaseSelectionError } from "@/lib/tenancy/request-database";

export type CollectorSession = { userId: string; databaseConfigId: string };

/**
 * Collector administration (policy, install keys, enrolled machines) is done by
 * a signed-in user against their current database config. Returns a response
 * to send back when that cannot be resolved.
 */
export async function requireCollectorSession(): Promise<
	[Response, null] | [null, CollectorSession]
> {
	const user = await getCurrentUser();
	if (!user) {
		return [Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401 }), null];
	}
	// The selected environment has no database, or not one this user may use:
	// say which, rather than issue a key against another environment's.
	let selectionError: string | undefined;
	const dbConfig = (await getDBConfigByUser(true).catch((error: unknown) => {
		if (error instanceof DatabaseSelectionError) selectionError = error.message;
		return undefined;
	})) as { id?: string } | undefined;
	if (!dbConfig?.id) {
		return [
			Response.json({ err: selectionError || getMessage().DATABASE_CONFIG_NOT_FOUND }, { status: 404 }),
			null,
		];
	}
	return [null, { userId: user.id, databaseConfigId: dbConfig.id }];
}
