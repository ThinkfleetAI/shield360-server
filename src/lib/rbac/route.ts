import { getVerifiedApiKeyDatabaseConfigId } from "@/helpers/server/api-key-binding";
import { getCurrentUser } from "@/lib/session";
import getMessage from "@/constants/messages";
import { getDBConfigByIdForUser } from "@/lib/db-config";
import {
	getCurrentOrganisation,
	getCurrentProjectForOrganisation,
} from "@/lib/organisation";

type RouteContext = {
	params?: Record<string, string> | Promise<Record<string, string>>;
};

type RouteHandler = (
	request: any,
	context: any
) => Promise<Response> | Response;

function firstString(...values: unknown[]) {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value;
	}
	return undefined;
}

function extractDatabaseConfigId(body: any) {
	const selectedConfig = body?.selectedConfig;
	return firstString(
		body?.databaseConfigId,
		body?.dbConfigId,
		typeof selectedConfig === "string" ? selectedConfig : undefined,
		selectedConfig?.databaseConfigId,
		selectedConfig?.dbConfigId
	);
}

export function withPermission<THandler extends RouteHandler>(
	permission: string,
	handler: THandler
): THandler {
	const wrapped = async (request: Request, context: RouteContext = {}) => {
		const { requireCurrentOrganisationPermission } = await import("@/lib/rbac/current");
		const denied = await requireCurrentOrganisationPermission(permission, request);
		if (denied) return denied;
		// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes
		// (never reads); inert elsewhere. See lib/licensing/enforcement.ts.
		const { refuseChangeForAccess } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseChangeForAccess(request, permission);
		if (unlicensed) return unlicensed;
		return handler(request, context);
	};
	return wrapped as unknown as THandler;
}

export function withEntitledPermission<THandler extends RouteHandler>(
	featureId: string,
	permission: string,
	handler: THandler
): THandler {
	const wrapped = async (request: Request, context: RouteContext = {}) => {
		const { requireCurrentOrganisationEntitledPermission } = await import("@/lib/rbac/current");
		const denied = await requireCurrentOrganisationEntitledPermission(featureId, permission, request);
		if (denied) return denied;
		// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes
		// (never reads); inert elsewhere. See lib/licensing/enforcement.ts.
		const { refuseChangeForAccess } = await import("@/lib/licensing/enforcement");
		const unlicensed = await refuseChangeForAccess(request, permission);
		if (unlicensed) return unlicensed;
		return handler(request, context);
	};
	return wrapped as unknown as THandler;
}

export function withDbConfigAccess<THandler extends RouteHandler>(
	handler: THandler
): THandler {
	return (async (request: Request, context: RouteContext = {}) => {
		const messages = getMessage();

		// API key first. SHIELD: the middleware header counts only when the same
		// request carries a live key bound to that config (api-key-binding.ts).
		const apiKeyDatabaseConfigId = await getVerifiedApiKeyDatabaseConfigId(request);
		if (apiKeyDatabaseConfigId) {
			return handler(request, context);
		}

		const user = await getCurrentUser();
		if (!user) return Response.json({ error: messages.UNAUTHORIZED_USER }, { status: 401 });

		const body =
			typeof request.clone === "function"
				? await request.clone().json().catch(() => ({}))
				: {};
		const databaseConfigId = extractDatabaseConfigId(body);
		if (!databaseConfigId) {
			const currentOrganisation = await getCurrentOrganisation();
			const currentProject = currentOrganisation?.id
				? await getCurrentProjectForOrganisation(currentOrganisation.id)
				: null;

			if (currentOrganisation?.id && !currentProject?.id) {
				return Response.json(
					{ error: messages.PROJECT_ACCESS_REQUIRED },
					{ status: 403 }
				);
			}

			return handler(request, context);
		}

		const dbConfig = await getDBConfigByIdForUser({
			id: databaseConfigId,
			userId: user.id,
		});
		if (!dbConfig) {
			return Response.json(
				{ error: messages.PROJECT_ACCESS_REQUIRED },
				{ status: 403 }
			);
		}

		return handler(request, context);
	}) as THandler;
}
