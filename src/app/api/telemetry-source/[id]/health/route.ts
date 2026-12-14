import { getCurrentUser } from "@/lib/session";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import {
	healthCheckTelemetrySource,
	validateTelemetrySourceAISignal,
} from "@/lib/telemetry-source-crud";
import { NextRequest } from "next/server";
import { isConnectorId, withConnectorAccess, withConnectorAudit } from "@/lib/access/connector-route";
import { CONNECTOR_INVALID_ID } from "@/constants/messages/en";
import { withResolvedParams } from "@/lib/next/route-params";
import { withDemoReadOnly } from "@/lib/demo/read-only";

const DEFAULT_PROBE_MS = 60 * 60 * 1000;

async function POSTHandler(
	request: NextRequest,
	{ params }: { params: { id: string } }
) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	if (!isConnectorId(params.id)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });

	const [healthErr, health] = await asaw(
		healthCheckTelemetrySource(params.id)
	);
	if (healthErr)
		return errorResponse(healthErr, "Failed to health-check telemetry source");

	const end = new Date();
	const start = new Date(end.getTime() - DEFAULT_PROBE_MS);
	const [validateErr, validation] = await asaw(
		validateTelemetrySourceAISignal(params.id, { start, end })
	);
	if (validateErr)
		return errorResponse(validateErr, "Failed to validate telemetry source");

	return Response.json({ health, validation });
}

// SHIELD: connector permissions — a health check reaches the source with its credentials: a POST, audited.
export const POST = withResolvedParams(withConnectorAudit(withConnectorAccess("test", withDemoReadOnly(POSTHandler, { allMethods: true }))));
