import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { FlagError, routeParam, withFlagScope } from "@/lib/platform/flags/scope";
import { findRow } from "@/lib/platform/flags/store";
import { VARIANT_RANGES, type VariantRange, type VariantReport } from "@/lib/platform/flags/types";
import { variantMetrics, windowOf } from "@/lib/platform/flags/variants";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — GET /api/flags/[id]/variants?range=24h|7d|30d: per
// variation cost per call, latency p50/p95, error rate and evaluation results,
// from the spans that carry shield360.flag.<key>.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	const raw = new URL(request.url).searchParams.get("range") || "7d";
	return withFlagScope(request, async (scope): Promise<VariantReport> => {
		if (!(VARIANT_RANGES as readonly string[]).includes(raw)) throw new FlagError(getMessage().MALFORMED_INPUTS, 400);
		const range = raw as VariantRange;
		const flag = await findRow(scope.databaseConfigId, id);
		const window = windowOf(range);
		try {
			const { variants, evaluationsAvailable } = await variantMetrics(scope.databaseConfigId, flag.key, window);
			return { flagKey: flag.key, range, from: window.from.toISOString(), to: window.to.toISOString(), variants, evaluationsAvailable };
		} catch {
			throw new FlagError(getMessage().FLAG_VARIANTS_FAILED, 502);
		}
	});
}

export const GET = withResolvedParams(withRouteAccess("flags.read", GETHandler));
