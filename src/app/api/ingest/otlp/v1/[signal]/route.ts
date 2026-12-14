import getMessage from "@/constants/messages";
import { getDBConfigByIdInternal } from "@/lib/db-config";
// SHIELD: one key lookup per request, shared with the route wrappers.
import { getAPIKeyInfoForRequest } from "@/helpers/server/api-key-binding";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import { OTLP_SIGNALS, forwardRetainedToCollector, readOtlpBody } from "@/lib/platform/collector/otlp-proxy";
import { ingestOtlp, otlpResponse } from "@/lib/platform/otlp/write";
import type { OtlpSignal } from "@/lib/platform/otlp/decode";
import { getLimiter } from "@/lib/ratelimit/limiter";
// SHIELD: hosted fair use — the organisation's monthly telemetry ceiling.
import { checkTelemetryIngest, fairUseResponse } from "@/lib/billing/fair-use";
// SHIELD: collector-only resource markers never come from an API key.
import { stripCollectorMarkers } from "@/lib/platform/otlp/sdk-resource";
// SHIELD: app limits (SaaS) — production apps over the plan's count are refused.
import { AppLimitRefusal, appLimitResponse, appTraceGate, type AppGateResult } from "@/lib/billing/app-limits";
import { encodeOtlpResponse } from "@/lib/platform/otlp/decode";
import { explainKeyRefusal, keyRefusalResponse } from "@/lib/platform/api-keys/refusal";
// SHIELD: free app protection — the free tool's monthly cap on stored WAF events.
import { protectionEventGate } from "@/lib/billing/app-protection";
import { capWafEvents } from "@/lib/billing/app-protection-events";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/ingest/otlp/v1/{traces,metrics,logs}
//
// The authenticated OTLP entrance for SDKs. An application configured with
// nothing but SHIELD360_URL and SHIELD360_API_KEY sends its telemetry here
// with the key as a bearer token, and the OTLP port never has to be reachable
// from the application.
//
// Where it lands is decided by the key and nothing else. A key belonging to
// the database the bundled collector serves is passed to the collector, the
// same arrangement enrolled machines have. Any other key's telemetry is
// written by the platform into that key's own database — the tenant boundary
// is the database, so nothing in the payload can move a span across it.

/**
 * An agent loop makes a call per step and the exporter batches them, so this
 * is per key rather than per span, and generous.
 */
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_OTLP_PER_MINUTE) || 600;

function bearerToken(request: Request): string | null {
	const header = request.headers.get("Authorization") || "";
	if (!header.startsWith("Bearer ")) return null;
	const token = header.slice("Bearer ".length).trim();
	return token || null;
}

async function POSTRoute(request: Request, context: { params: { signal: string } }) {
	const m = getMessage();
	const signal = context.params.signal;
	if (!OTLP_SIGNALS.has(signal)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 404 });
	}

	// SHIELD: Connect an app — a refused key says why (install key, revoked, unknown...).
	const apiKey = bearerToken(request);
	if (!apiKey) {
		return keyRefusalResponse("missing");
	}
	const [keyErr, key] = await getAPIKeyInfoForRequest(apiKey);
	if (keyErr || !key) {
		return keyRefusalResponse(await explainKeyRefusal(apiKey));
	}

	// The tenant comes from the key, never from the payload.
	const database = await getDBConfigByIdInternal({ id: key.databaseConfigId });
	if (!database) {
		return Response.json({ err: m.INGEST_KEY_NOT_ROUTABLE }, { status: 403 });
	}

	const limit = await getLimiter().consume(`ingest:otlp:key:${key.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		// OTLP clients honour Retry-After and back off.
		return Response.json(
			{ err: "Too many requests for this API key." },
			{ status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } }
		);
	}

	// SHIELD: hosted fair use — on the hosted service only, an organisation
	// above the hard ceiling of its monthly telemetry allowance (150% unless
	// configured; never below 100%) is answered 429 with Retry-After, which
	// OTLP exporters honour by holding the batch and retrying. Administrators
	// were alerted at 90% and 100% first. Self-hosted: never refused here.
	const overAllowance = await checkTelemetryIngest(database);
	if (overAllowance) return fairUseResponse(overAllowance, m.FAIR_USE_TELEMETRY_REFUSED);

	// SHIELD: app limits (SaaS) — on the hosted service only, once the plan's
	// production apps this month are all counted, the AI spans of a
	// production app not already counted are taken out of a trace export
	// before anything is written (lib/base316/app-limits.ts). Both ways on
	// below pass through here: the bundled collector serves only the
	// platform's own database and is reachable from nowhere else. Spans of
	// other apps, other environments and non-AI spans go through; the
	// exporter is told in OTLP's partial success, or with 402
	// app_limit_reached when nothing in the export is left.
	const appGate = signal === "traces" ? await appTraceGate(database) : null;
	let gated: AppGateResult | null = null;
	const gateApps = appGate
		? async (decoded: Record<string, unknown>) => {
				gated = await appGate(decoded);
				if (gated.dropped && !gated.kept) throw new AppLimitRefusal(gated);
			}
		: undefined;
	const refusedPartial = () => {
		const result = gated as AppGateResult | null;
		return result?.dropped
			? { rejected: result.dropped, errorMessage: m.APP_LIMIT_REFUSED_PARTIAL(result.dropped, result.refusedApps, result.limit ?? 0) }
			: null;
	};

	// SHIELD: data retention — content this tenant does not store is taken
	// out here, whichever way the telemetry goes on: to the collector, or
	// written by the platform (ingestOtlp applies the same setting).
	// SHIELD: only an enrolled machine (the device route) may mark telemetry
	// as a collector's; an SDK's claim to be one is taken off either way.
	const stripMarkers = (decoded: Record<string, unknown>) => {
		stripCollectorMarkers(signal as OtlpSignal, decoded);
	};
	// SHIELD: free app protection — past the free tool's monthly cap, Shield360
	// Edge's WAF events are taken out of the spans before anything is written;
	// the spans stay and the exporter is answered as usual. Edge has already
	// allowed or refused each request: only the record is not kept.
	const wafGate = signal === "traces" ? await protectionEventGate(database.id) : null;
	const narrow = async (decoded: Record<string, unknown>) => {
		stripMarkers(decoded);
		await gateApps?.(decoded);
		if (wafGate) await capWafEvents(decoded, wafGate);
	};
	if (isBundledCollectorDatabase(database)) {
		let forwarded: Response;
		try {
			forwarded = await forwardRetainedToCollector(
				request,
				signal,
				database.id,
				{
					tooLarge: m.INGEST_TOO_LARGE,
					unavailable: m.INGEST_UNAVAILABLE,
					malformed: m.INGEST_MALFORMED,
				},
				narrow
			);
		} catch (err) {
			if (err instanceof AppLimitRefusal) return appLimitResponse(err.result, m.APP_LIMIT_REFUSED_INGEST(err.result.refusedApps, err.result.limit ?? 0));
			throw err;
		}
		const partial = refusedPartial();
		if (!partial || forwarded.status !== 200) return forwarded;
		// SHIELD: app limits — the collector saw only what was left; the sender is told what was refused.
		const format = (forwarded.headers.get("content-type") || "").includes("json") ? "json" : "protobuf";
		const { body, contentType } = encodeOtlpResponse(signal as OtlpSignal, format, partial);
		return new Response(typeof body === "string" ? body : new Uint8Array(body), { status: 200, headers: { "Content-Type": contentType } });
	}

	const read = await readOtlpBody(request, m.INGEST_TOO_LARGE);
	if (read.response) return read.response;

	let outcome;
	try {
		outcome = await ingestOtlp({
			signal: signal as OtlpSignal,
			bytes: new Uint8Array(read.body),
			contentType: request.headers.get("content-type"),
			contentEncoding: request.headers.get("content-encoding"),
			databaseConfigId: database.id,
			narrow,
		});
	} catch (err) {
		if (err instanceof AppLimitRefusal) return appLimitResponse(err.result, m.APP_LIMIT_REFUSED_INGEST(err.result.refusedApps, err.result.limit ?? 0));
		throw err;
	}
	return otlpResponse(
		signal as OtlpSignal,
		outcome,
		{
			malformed: m.INGEST_MALFORMED,
			unavailable: m.INGEST_UNAVAILABLE,
		},
		refusedPartial()
	);
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
