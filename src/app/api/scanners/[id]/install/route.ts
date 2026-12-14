import { isConnectorId } from "@/lib/access/connector-route";
import { CONNECTOR_INVALID_ID } from "@/constants/messages/en";
import { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { errorResponse } from "@/utils/api-response";
import asaw from "@/utils/asaw";
import { withScannerAccess, withScannerAudit } from "@/lib/access/scanner-route";
import { installScannerRuntime } from "@/lib/platform/connectors/scanner/crud";
import { SCANNER_INSTALL_FAILED, SCANNER_INVALID_JSON } from "@/constants/messages/en";
import { withResolvedParams } from "@/lib/next/route-params";

export const maxDuration = 180;

async function POSTHandler(
	request: NextRequest,
	{ params }: { params: { id: string } }
) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	if (!isConnectorId(params.id)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });
	let body: Record<string, unknown> = {};
	try {
		const text = await request.text();
		if (text.trim()) body = JSON.parse(text) as Record<string, unknown>;
	} catch {
		return Response.json({ err: SCANNER_INVALID_JSON }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: SCANNER_INVALID_JSON }, { status: 400 });
	}
	const [err, result] = await asaw(
		installScannerRuntime(params.id, { upgrade: body.upgrade === true })
	);
	if (err) return errorResponse(err, SCANNER_INSTALL_FAILED);
	return Response.json(result);
}

export const POST = withResolvedParams(withScannerAudit(withScannerAccess("install", POSTHandler)));
