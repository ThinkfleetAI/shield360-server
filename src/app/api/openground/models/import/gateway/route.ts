import { NextRequest, NextResponse } from "next/server";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getDBConfigByUser } from "@/lib/db-config";
import getMessage from "@/constants/messages";
import asaw from "@/utils/asaw";
import { refreshGatewayRows } from "@/lib/platform/providers/refresh";

export const dynamic = "force-dynamic";

// POST /api/openground/models/import/gateway
//
// The LiteLLM provider's rows, from the gateway Rex runs on: each alias with
// the model it routes to and that model's price. Adds aliases that are
// missing and updates the ones imported before; a price a person set is left
// alone. A data source with no gateway configured has nothing to import.

async function POSTHandler(_request: NextRequest) {
	const m = getMessage();
	const [, dbConfig] = await asaw(getDBConfigByUser(true));
	if (!dbConfig?.id) {
		return NextResponse.json({ error: m.DATABASE_CONFIG_NOT_FOUND }, { status: 400 });
	}

	const result = await refreshGatewayRows(dbConfig.id);
	if (result === null) {
		return NextResponse.json({ error: m.MANAGE_MODELS_GATEWAY_NOT_CONFIGURED }, { status: 409 });
	}
	if ("error" in result) {
		return NextResponse.json({ error: result.error }, { status: 502 });
	}
	return NextResponse.json({ success: true, ...result });
}

export const POST = withAudit(withCurrentOrganisationPermission("pricing:configure", POSTHandler));
