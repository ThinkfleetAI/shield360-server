import getMessage from "@/constants/messages";
import {
	getRequestEnvironment,
	SHIELD360_CONTEXT_HEADERS,
} from "@/constants/shield360-context";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import type { APIKeyInfo } from "@/lib/platform/api-keys";
import { resolveSignalSource } from "@/lib/telemetry-source";
// SHIELD: one key lookup per request, shared with the route wrappers.
import { getAPIKeyInfoForRequest } from "@/helpers/server/api-key-binding";

export type SdkIntelligenceResolveVia =
	| "signalRouting"
	| "databaseConfigHeader"
	| "apiKey";

export type SdkIntelligenceResolve = {
	databaseConfigId: string;
	via: SdkIntelligenceResolveVia;
	apiKeyInfo: APIKeyInfo;
};

/**
 * SHIELD: the HTTP status for a refusal. 401: no live key. 403: the request
 * names a project or database config outside the key's project. 400: the
 * key's project has no intelligence ClickHouse for the environment.
 */
export type SdkIntelligenceErrorStatus = 400 | 401 | 403;

export type SdkIntelligenceResult =
	| [null, SdkIntelligenceResolve]
	| [string, null, SdkIntelligenceErrorStatus];

function firstHeader(request: Request, ...names: string[]) {
	for (const name of names) {
		const value = request.headers?.get?.(name)?.trim();
		if (value) return value;
	}
	return undefined;
}

/**
 * SHIELD: whether an API key bound to `keyDatabaseConfigId` may use
 * `requestedDatabaseConfigId`: the key's own config, or another config (an
 * environment) of the same project. A config without a project, or one that
 * does not exist, is refused.
 */
export async function isDatabaseConfigInKeyProject(
	keyDatabaseConfigId: string,
	requestedDatabaseConfigId: string
): Promise<boolean> {
	if (requestedDatabaseConfigId === keyDatabaseConfigId) return true;
	const [keyDatabase, requestedDatabase] = await Promise.all([
		getDBConfigByIdInternal({ id: keyDatabaseConfigId }),
		getDBConfigByIdInternal({ id: requestedDatabaseConfigId }),
	]);
	return Boolean(
		keyDatabase?.projectId &&
			requestedDatabase?.projectId &&
			keyDatabase.projectId === requestedDatabase.projectId
	);
}

/**
 * Resolve the ClickHouse that owns Prompt Hub / Vault / Rule Engine state for
 * SDK-facing Bearer requests.
 *
 * Preference order (latest first):
 * 1. Signal routing — `x-shield360-project-id` + `x-shield360-environment` (project
 *    may be inferred from the API key's bound database config)
 * 2. Explicit `x-shield360-database-config-id` (validated against the API key's project;
 *    middleware forwards it only on a verified Bearer request)
 * 3. Legacy API key database-config binding (existing SDKs keep working)
 *
 * The middleware-injected `x-database-config-id` is never read here: the key
 * record is the binding.
 */
export async function resolveSdkIntelligenceDatabaseConfig(
	request: Request,
	apiKey: string
): Promise<SdkIntelligenceResult> {
	const messages = getMessage();
	const trimmedKey = apiKey.trim();
	if (!trimmedKey) {
		return [messages.NO_API_KEY, null, 401];
	}

	const [keyErr, apiInfo] = await getAPIKeyInfoForRequest(trimmedKey);
	if (keyErr || !apiInfo?.databaseConfigId) {
		return [messages.NO_API_KEY, null, 401];
	}

	const keyBoundDatabaseConfigId = apiInfo.databaseConfigId;
	const projectIdHeader = firstHeader(
		request,
		SHIELD360_CONTEXT_HEADERS.projectId
	);
	const environment = getRequestEnvironment(request);
	const clientDatabaseConfigId = firstHeader(
		request,
		SHIELD360_CONTEXT_HEADERS.databaseConfigId
	);

	if (environment) {
		// SHIELD: the project is always the key's own. A project header naming
		// any other project is refused rather than routed: it would otherwise
		// reach that project's intelligence database (prompts, vault).
		const keyDatabase = await getDBConfigByIdInternal({
			id: keyBoundDatabaseConfigId,
		});
		const keyProjectId = keyDatabase?.projectId || undefined;
		if (projectIdHeader && projectIdHeader !== keyProjectId) {
			return [messages.API_KEY_PROJECT_NOT_AVAILABLE, null, 403];
		}
		const projectId = keyProjectId;

		if (projectId) {
			const resolution = await resolveSignalSource("intelligence", {
				projectId,
				environment,
				dbConfigId: keyBoundDatabaseConfigId,
			});
			const { descriptor } = resolution;
			if (
				resolution.hasSource &&
				descriptor.type === "clickhouse" &&
				descriptor.dbConfigId
			) {
				return [
					null,
					{
						databaseConfigId: descriptor.dbConfigId,
						via: "signalRouting",
						apiKeyInfo: apiInfo,
					},
				];
			}

			return [messages.SDK_INTELLIGENCE_NOT_CONFIGURED, null, 400];
		}
	}

	if (clientDatabaseConfigId) {
		if (await isDatabaseConfigInKeyProject(keyBoundDatabaseConfigId, clientDatabaseConfigId)) {
			return [
				null,
				{
					databaseConfigId: clientDatabaseConfigId,
					via: "databaseConfigHeader",
					apiKeyInfo: apiInfo,
				},
			];
		}

		return [messages.API_KEY_DATABASE_CONFIG_NOT_AVAILABLE, null, 403];
	}

	// SHIELD: the key record, never a header. The middleware header carries
	// the same id when middleware ran; when it did not, the header is the
	// caller's and could name any tenant.
	return [
		null,
		{
			databaseConfigId: keyBoundDatabaseConfigId,
			via: "apiKey",
			apiKeyInfo: apiInfo,
		},
	];
}
