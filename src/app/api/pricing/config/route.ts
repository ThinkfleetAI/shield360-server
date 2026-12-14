import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import {
	getPricingConfig,
	setPricingConfig,
	PricingConfigInput,
} from "@/lib/platform/pricing/config";
import { SERVER_EVENTS } from "@/constants/events";
import getMessage from "@/constants/messages";
import PostHogServer from "@/lib/posthog";
import { catalogRefreshDisabled, defaultCatalogRefresh } from "@/lib/platform/providers/refresh";
import { NextRequest } from "next/server";
import asaw from "@/utils/asaw";

async function GETHandler(_: NextRequest) {
	const config = await getPricingConfig();
	// SHIELD: what the refresh switch means when the tenant has not chosen.
	// SHIELD: catalogRefreshDisabled — the deployment turned the refresh off.
	return Response.json({ data: config, catalogRefreshDefault: defaultCatalogRefresh(), catalogRefreshDisabled: catalogRefreshDisabled() });
}

async function POSTHandler(request: NextRequest) {
	const startTimestamp = Date.now();
	let formData: any;
	try {
		formData = await request.json();
	} catch {
		return Response.json({ error: getMessage().MANAGE_MODELS_INVALID_JSON }, { status: 400 });
	}
	const pricingConfig: PricingConfigInput = {
		id: formData.id,
		auto: !!formData.auto,
		recurringTime: formData.recurringTime || "",
		meta: formData.meta || "{}",
		// SHIELD: a boolean chooses, null returns to the edition's default,
		// anything else leaves the setting as it is.
		catalogRefresh:
			formData.catalogRefresh === null
				? null
				: typeof formData.catalogRefresh === "boolean"
					? formData.catalogRefresh
					: undefined,
	};

	const [err, data] = await asaw(
		setPricingConfig(pricingConfig, request.nextUrl.origin)
	);

	if (err) {
		return Response.json(err, { status: 400 });
	}

	// Anonymous feature-adoption signal: whether auto-pricing is enabled.
	// Boolean only — never the pricing table, API keys, or provider secrets.
	PostHogServer.fireEvent({
		event: SERVER_EVENTS.PRICING_CONFIG_UPDATED,
		properties: { auto: pricingConfig.auto },
		startTimestamp,
	});

	return Response.json({ data });
}

export const GET = withCurrentOrganisationPermission("pricing:read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("pricing:configure", POSTHandler));
