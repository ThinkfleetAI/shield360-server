import { getCurrentUser } from "@/lib/session";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import {
	deleteTelemetrySource,
	updateTelemetrySource,
} from "@/lib/telemetry-source-crud";
import { CONNECTOR_INVALID_ID, TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import { NextRequest } from "next/server";
import { isConnectorId, readJsonObject, withConnectorAccess, withConnectorAudit } from "@/lib/access/connector-route";
import { withResolvedParams } from "@/lib/next/route-params";

async function PATCHHandler(
	request: NextRequest,
	{ params }: { params: { id: string } }
) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });

	if (!isConnectorId(params.id)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });
	const body = await readJsonObject(request);
	if (!body) return Response.json({ err: TELEMETRY_SOURCE_INVALID_JSON }, { status: 400 });

	const [err, source] = await asaw(updateTelemetrySource(params.id, body));
	if (err) return errorResponse(err, "Failed to update telemetry source");
	return Response.json(source);
}

async function DELETEHandler(
	_request: NextRequest,
	{ params }: { params: { id: string } }
) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	if (!isConnectorId(params.id)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });

	const [err, res] = await asaw(deleteTelemetrySource(params.id));
	if (err) return errorResponse(err, "Failed to delete telemetry source");
	return Response.json(res);
}

export const PATCH = withResolvedParams(withConnectorAudit(withConnectorAccess("update", PATCHHandler)));
export const DELETE = withResolvedParams(withConnectorAudit(withConnectorAccess("delete", DELETEHandler)));
