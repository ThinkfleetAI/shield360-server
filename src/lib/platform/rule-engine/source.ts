import {
	getRequestEnvironment,
	SHIELD360_CONTEXT_HEADERS,
} from "@/constants/shield360-context";
import { getDBConfigByUser } from "@/lib/db-config";
import { resolveSignalSource } from "@/lib/telemetry-source";
import getMessage from "@/constants/messages";
// SHIELD: API-key requests may name another environment of the key's project.
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { isDatabaseConfigInKeyProject } from "@/helpers/server/sdk-intelligence";

/** Resolve the ClickHouse that owns rule-engine state for this request. */
export async function resolveRuleEngineDatabaseConfigId(
	request: Request
): Promise<string> {
	const environment = getRequestEnvironment(request);

	// Prefer signal routing (latest) when an environment is selected.
	if (environment) {
		const resolution = await resolveSignalSource("intelligence", {
			environment,
		});
		const { descriptor } = resolution;
		if (
			resolution.hasSource &&
			descriptor.type === "clickhouse" &&
			descriptor.dbConfigId
		) {
			return descriptor.dbConfigId;
		}
		throw new Error(
			"Rule Engine requires a ClickHouse datasource for the selected environment."
		);
	}

	const requestedId = request.headers.get(
		SHIELD360_CONTEXT_HEADERS.databaseConfigId
	);
	if (requestedId) {
		// SHIELD: on an API-key request (middleware forwards this header only
		// after verifying the key), the config must be in the key's project.
		const apiKey = await getVerifiedApiKey(request);
		if (apiKey) {
			if (await isDatabaseConfigInKeyProject(apiKey.databaseConfigId, requestedId)) {
				return requestedId;
			}
			throw new Error(getMessage().API_KEY_DATABASE_CONFIG_NOT_AVAILABLE);
		}
		// Never trust the header by itself. getDBConfigByUser is already scoped to
		// the authenticated user's current project, which prevents cross-project
		// connector IDs from becoming a Rule Engine IDOR.
		const available = await getDBConfigByUser();
		const selected = Array.isArray(available)
			? available.find((database) => database.id === requestedId)
			: undefined;
		if (!selected?.id) {
			throw new Error(
				"The selected ClickHouse datasource is not available in the current project."
			);
		}
		return selected.id;
	}

	const resolution = await resolveSignalSource("intelligence", {});
	const { descriptor } = resolution;

	if (
		!resolution.hasSource ||
		descriptor.type !== "clickhouse" ||
		!descriptor.dbConfigId
	) {
		throw new Error(
			"Rule Engine requires a ClickHouse datasource for the selected environment."
		);
	}

	return descriptor.dbConfigId;
}
