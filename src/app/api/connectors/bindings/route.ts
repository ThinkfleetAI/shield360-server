import { getCurrentUser } from "@/lib/session";
import { errorResponse } from "@/utils/api-response";
import asaw from "@/utils/asaw";
import {
	deleteTelemetrySourceBinding,
	listTelemetrySourceBindings,
	setTelemetrySourceBinding,
} from "@/lib/telemetry-source-crud";
import { NextRequest } from "next/server";
import {
	isConnectorId,
	readJsonObject,
	withConnectorAccess,
	withConnectorAudit,
} from "@/lib/access/connector-route";
import {
	CONNECTOR_BINDING_SIGNAL_REQUIRED,
	CONNECTOR_INVALID_ID,
	CONNECTOR_INVALID_JSON,
} from "@/constants/messages/en";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";

async function GETHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const environment = request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) ||
		new URL(request.url).searchParams.get("environment") || undefined;
	const [err, bindings] = await asaw(listTelemetrySourceBindings(environment));
	if (err) return errorResponse(err, "Failed to list connector bindings");
	return Response.json({ bindings });
}

async function PUTHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const body = await readJsonObject(request);
	if (!body) return Response.json({ err: CONNECTOR_INVALID_JSON }, { status: 400 });
	const connectorId = body.connectorId ?? body.sourceId;
	if (!isConnectorId(connectorId)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });
	const [err, binding] = await asaw(setTelemetrySourceBinding(body.signal, connectorId, body.environment));
	if (err) return errorResponse(err, "Failed to bind connector");
	return Response.json({ ...binding, connectorId: binding?.sourceId });
}

async function DELETEHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const signal = new URL(request.url).searchParams.get("signal");
	if (!signal) return Response.json({ err: CONNECTOR_BINDING_SIGNAL_REQUIRED }, { status: 400 });
	const environment = request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) ||
		new URL(request.url).searchParams.get("environment") || undefined;
	const [err, result] = await asaw(deleteTelemetrySourceBinding(signal, environment));
	if (err) return errorResponse(err, "Failed to remove connector binding");
	return Response.json(result);
}

export const GET = withConnectorAccess("read", GETHandler);
export const PUT = withConnectorAudit(withConnectorAccess("bind", PUTHandler));
export const DELETE = withConnectorAudit(withConnectorAccess("bind", DELETEHandler));
