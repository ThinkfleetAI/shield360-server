import { getCurrentUser } from "@/lib/session";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import {
	availableSourceTypes,
	availableSourceTypeDescriptors,
	createTelemetrySource,
	listTelemetrySources,
	resolveProjectSignalCapabilities,
} from "@/lib/telemetry-source-crud";
import { TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import { NextRequest } from "next/server";
import {
	canReadConnectorDetails,
	connectorSummary,
	readJsonObject,
	withConnectorAccess,
	withConnectorAudit,
} from "@/lib/access/connector-route";
import { isVisibleConnectorType } from "@/lib/platform/connectors/visible-types";

async function GETHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const environment = request.nextUrl.searchParams.get("environment") || undefined;

	const [err, sources] = await asaw(listTelemetrySources());
	if (err) return errorResponse(err, "Failed to list telemetry sources");
	const [, signalCapabilities] = await asaw(
		resolveProjectSignalCapabilities(environment)
	);
	// SHIELD: connector permissions — every member's views read which source
	// serves which signal; a source's settings need connector.read.
	const detailed = await canReadConnectorDetails(request);
	return Response.json({
		sources: detailed
			? sources
			: ((sources || []) as Array<Record<string, unknown>>).map(connectorSummary),
		availableTypes: availableSourceTypes().filter(isVisibleConnectorType),
		availableTypeDescriptors: availableSourceTypeDescriptors().filter((descriptor) => isVisibleConnectorType(descriptor.type)),
		signalCapabilities: signalCapabilities ?? null,
	});
}

async function POSTHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });

	const body = await readJsonObject(request);
	if (!body) return Response.json({ err: TELEMETRY_SOURCE_INVALID_JSON }, { status: 400 });

	const [err, source] = await asaw(createTelemetrySource(body));
	if (err) return errorResponse(err, "Failed to create telemetry source");
	return Response.json(source);
}

export const GET = withConnectorAccess("summary", GETHandler);
export const POST = withConnectorAudit(withConnectorAccess("create", POSTHandler));
