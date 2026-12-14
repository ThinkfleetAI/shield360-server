import { NextRequest } from "next/server";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import { getCurrentUser } from "@/lib/session";
import { createProjectEnvironment, listProjectEnvironments } from "@/lib/project-environment";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonObject } from "@/lib/access/connector-route";
import { PROJECT_ENVIRONMENT_INVALID_JSON } from "@/constants/messages/en";

async function GETHandler() {
	if (!(await getCurrentUser())) return Response.json("Unauthorized", { status: 401 });
	const [err, environments] = await asaw(listProjectEnvironments());
	return err ? errorResponse(err, "Failed to list environments") : Response.json({ environments });
}

async function POSTHandler(request: NextRequest) {
	if (!(await getCurrentUser())) return Response.json("Unauthorized", { status: 401 });
	const body = await readJsonObject(request);
	if (!body) return Response.json({ err: PROJECT_ENVIRONMENT_INVALID_JSON }, { status: 400 });
	const [err, environment] = await asaw(createProjectEnvironment(body.name));
	return err ? errorResponse(err, "Failed to create environment") : Response.json({ environment });
}

// SHIELD: connector permissions — environments are where data sources live:
// listing them is the switcher every member uses, adding one manages data sources.
export const GET = withRouteAccess("db_config.read", GETHandler);
export const POST = withAudit(withRouteAccess("db_config.manage", POSTHandler));
