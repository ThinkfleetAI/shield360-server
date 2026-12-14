import { NextRequest } from "next/server";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getDBConfigByUser } from "@/lib/db-config";
import { dataCollector } from "@/lib/platform/common";
import { SHIELD360_PROVIDER_MODELS_TABLE_NAME } from "@/lib/platform/providers/table-details";
import { defaultPriceFor } from "@/lib/platform/providers/refresh";
import getMessage from "@/constants/messages";
import Sanitizer from "@/utils/sanitizer";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// POST /api/openground/models/reset
//
// Takes a model back to its default price. A price somebody typed over an
// imported row is a negotiated rate and the refresh leaves it alone for as
// long as it stands; this is how it stops standing. The default comes from
// the gateway for a gateway alias, else from the price list, and is written
// with the override cleared so the next refresh keeps it current again.
//
// Body: { provider, model_id }.

const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,199}$/i;

async function POSTHandler(request: NextRequest) {
	const m = getMessage();
	const [, dbConfig] = await asaw(getDBConfigByUser(true));
	if (!dbConfig?.id) {
		return Response.json({ error: m.DATABASE_CONFIG_NOT_FOUND }, { status: 400 });
	}

	let body: { provider?: unknown; model_id?: unknown };
	try {
		body = (await request.json()) as { provider?: unknown; model_id?: unknown };
	} catch {
		return Response.json({ error: m.MANAGE_MODELS_INVALID_JSON }, { status: 400 });
	}
	const provider = typeof body?.provider === "string" ? body.provider.trim() : "";
	const modelId = typeof body?.model_id === "string" ? body.model_id.trim() : "";
	if (!provider || !modelId || !MODEL_ID.test(provider) || !MODEL_ID.test(modelId)) {
		return Response.json({ error: m.MANAGE_MODELS_PROVIDER_AND_MODEL_REQUIRED }, { status: 400 });
	}

	const { data: rows, err: readErr } = await dataCollector(
		{
			query: `SELECT model_id FROM ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
				WHERE provider = '${Sanitizer.sanitizeValue(provider)}' AND model_id = '${Sanitizer.sanitizeValue(modelId)}'
				LIMIT 1`,
		},
		"query",
		dbConfig.id
	);
	if (readErr) return Response.json({ error: m.OPERATION_FAILED }, { status: 500 });
	if (!((rows as unknown[]) || []).length) {
		return Response.json({ error: m.MANAGE_MODELS_MODEL_NOT_FOUND }, { status: 404 });
	}

	const fallback = await defaultPriceFor(dbConfig.id, provider, modelId);
	if (!fallback) {
		return Response.json({ error: m.MANAGE_MODELS_RESET_NO_DEFAULT }, { status: 409 });
	}

	const n = (value: number) => String(Number(value) || 0);
	const { err } = await dataCollector(
		{
			query: `
			ALTER TABLE ${SHIELD360_PROVIDER_MODELS_TABLE_NAME}
			UPDATE
				input_price_per_m_token = ${n(fallback.input_price_per_m_token)},
				output_price_per_m_token = ${n(fallback.output_price_per_m_token)},
				cache_read_price_per_m_token = ${n(fallback.cache_read_price_per_m_token)},
				cache_creation_price_per_m_token = ${n(fallback.cache_creation_price_per_m_token)},
				cache_creation_1h_price_per_m_token = ${n(fallback.cache_creation_1h_price_per_m_token ?? 0)},
				long_context_threshold_tokens = ${n(fallback.long_context_threshold_tokens ?? 0)},
				long_context_input_price_per_m_token = ${n(fallback.long_context_input_price_per_m_token ?? 0)},
				long_context_output_price_per_m_token = ${n(fallback.long_context_output_price_per_m_token ?? 0)},
				long_context_cache_read_price_per_m_token = ${n(fallback.long_context_cache_read_price_per_m_token ?? 0)},
				long_context_cache_creation_price_per_m_token = ${n(fallback.long_context_cache_creation_price_per_m_token ?? 0)},
				price_source = '${Sanitizer.sanitizeValue(fallback.price_source)}',
				overridden_at = NULL,
				updated_at = now()
			WHERE provider = '${Sanitizer.sanitizeValue(provider)}' AND model_id = '${Sanitizer.sanitizeValue(modelId)}'`,
		},
		"exec",
		dbConfig.id
	);
	if (err) return Response.json({ error: m.OPERATION_FAILED }, { status: 500 });

	return Response.json({
		success: true,
		model: {
			provider,
			model_id: modelId,
			priceSource: fallback.price_source,
			inputPricePerMToken: fallback.input_price_per_m_token,
			outputPricePerMToken: fallback.output_price_per_m_token,
			cacheReadPricePerMToken: fallback.cache_read_price_per_m_token,
			cacheCreationPricePerMToken: fallback.cache_creation_price_per_m_token,
			cacheCreation1hPricePerMToken: fallback.cache_creation_1h_price_per_m_token ?? 0,
		},
	});
}

export const POST = withAudit(withCurrentOrganisationPermission("pricing:configure", POSTHandler));
