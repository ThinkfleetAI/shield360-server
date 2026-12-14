import { withAudit } from "@/lib/audit/route";
import {
	requireCurrentOrganisationPermission,
	withCurrentOrganisationPermission,
} from "@/lib/rbac/current";
import {
	getDBConfigByIdInternal,
	getDBConfigByUser,
	upsertDBConfig,
} from "@/lib/db-config";
import asaw from "@/utils/asaw";
import { DatabaseConfig } from "@prisma/client";
import { errorResponse } from "@/utils/api-response";
import { createProjectEnvironment } from "@/lib/project-environment";
import { getVerifiedApiKeyDatabaseConfigId } from "@/helpers/server/api-key-binding";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { refuseManagedDataStoreChange } from "@/lib/access/platform-admin";
import { DATABASE_CONFIG_PASSWORD_MASK } from "@/lib/tenancy/db-config-password";
// SHIELD: Shield360 Cloud keeps telemetry only in Shield360-managed ClickHouse.
import { refuseByoClickHouse } from "@/lib/tenancy/byo-clickhouse-server";

function stripSensitiveDbFields(config: any) {
	if (!config) return config;

	// SHIELD: never the password, encrypted or not; only whether one is set.
	const { password, ...rest } = config;
	return { ...rest, password: password ? DATABASE_CONFIG_PASSWORD_MASK : "" };
}

async function GETHandler(request: Request) {
	// SHIELD: only a live API key bound to that config, never the header alone.
	const apiKeyDatabaseConfigId = await getVerifiedApiKeyDatabaseConfigId(request);

	if (apiKeyDatabaseConfigId) {
		const [err, config]: any = await asaw(
			getDBConfigByIdInternal({ id: apiKeyDatabaseConfigId })
		);
		if (err) {
			return errorResponse(err, "Failed to fetch database configurations");
		}
		return Response.json(config ? [stripSensitiveDbFields(config)] : []);
	}

	const [err, res]: any = await asaw(getDBConfigByUser());
	if (err)
		return errorResponse(err, "Failed to fetch database configurations");

	const sanitized = Array.isArray(res)
		? res.map(stripSensitiveDbFields)
		: stripSensitiveDbFields(res);

	return Response.json(sanitized);
}

async function POSTHandler(request: Request) {
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().MALFORMED_INPUTS
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data;
	const id = formData.id;

	// SHIELD: in the cloud the data store is the platform's; only a platform
	// administrator changes it, whoever the caller is otherwise.
	const managed = await refuseManagedDataStoreChange();
	if (managed) return managed;

	// SHIELD: always the signed-in member's permission. A request carrying the
	// middleware binding header used to skip this check, and that header is
	// not proof of anything on its own; an API key has no session to change a
	// database config as, so it never reaches the change below.
	const denied = await requireCurrentOrganisationPermission("db_config:manage");
	if (denied) return denied;

	// SHIELD: in Shield360 Cloud a config may not point at a customer's own ClickHouse.
	const byo = await refuseByoClickHouse({ host: formData.host, port: formData.port, secure: formData.secure, id });
	if (byo) return byo;

	const dbConfig: Partial<DatabaseConfig> = {
		name: formData.name,
		environment: formData.environment,
		username: formData.username,
		password: formData.password,
		host: formData.host,
		port: formData.port,
		database: formData.database,
		query: formData.query,
	};

	const [err, res]: any = await asaw(upsertDBConfig(dbConfig, id));

	if (err) {
		console.error("[api/db-config] save failed", {
			id: id || null,
			name: formData.name,
			environment: formData.environment,
			host: formData.host,
			port: formData.port,
			error: err,
		});
		return errorResponse(err, "Failed to save database configuration");
	}

	if (formData.environment) await createProjectEnvironment(formData.environment);
	return Response.json(res);
}

export const GET = withCurrentOrganisationPermission(
	"db_config:read",
	GETHandler
);
export const POST = withAudit(POSTHandler);
