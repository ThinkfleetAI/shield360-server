/**
 * SHIELD: "Test connection" for one ClickHouse connector row.
 *
 * The row's button used to ping the caller's active configuration, so every
 * row reported on the same database whatever its own settings were. This
 * tests the row itself: its config is loaded as the signed-in member, scoped
 * to the current project (a config the caller cannot see is "not found"),
 * and pinged with its own host, port and credentials, on the server.
 */

import { getDBConfigById } from "@/lib/db-config";
import { dataCollector } from "@/lib/platform/common";
import { CLICKHOUSE_CONNECTOR_TEST_NOT_FOUND } from "@/constants/messages/en";
import { sanitizeErrorMessage } from "@/utils/validation";

export const DATABASE_CONNECTOR_PREFIX = "database:";

const CONFIG_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class DatabaseConnectorNotFound extends Error {
	constructor() {
		super(CLICKHOUSE_CONNECTOR_TEST_NOT_FOUND);
		this.name = "DatabaseConnectorNotFound";
	}
}

export const isDatabaseConnectorId = (id: unknown) => String(id || "").startsWith(DATABASE_CONNECTOR_PREFIX);

export async function testDatabaseConfigConnection(
	id: string
): Promise<{ ok: boolean; message?: string; latencyMs: number }> {
	const configId = isDatabaseConnectorId(id) ? id.slice(DATABASE_CONNECTOR_PREFIX.length) : id;
	if (!CONFIG_ID.test(configId)) throw new DatabaseConnectorNotFound();
	const config = await getDBConfigById({ id: configId });
	if (!config?.id) throw new DatabaseConnectorNotFound();
	const started = Date.now();
	const { err, data } = await dataCollector({}, "ping", config.id);
	return {
		ok: !err && !!data,
		...(err ? { message: sanitizeErrorMessage(err, "Could not reach ClickHouse") } : {}),
		latencyMs: Date.now() - started,
	};
}
