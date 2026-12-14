import getMessage from "@/constants/messages";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
} from "@/lib/platform/collector/enrollment";
import {
	OTLP_SIGNALS,
	forwardRetainedToCollector,
	readOtlpBody,
} from "@/lib/platform/collector/otlp-proxy";
import { narrowOtlpRequest } from "@/lib/platform/collector/collection-filter";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { ingestOtlp, otlpResponse } from "@/lib/platform/otlp/write";
import type { OtlpSignal } from "@/lib/platform/otlp/decode";
import { getLimiter } from "@/lib/ratelimit/limiter";
// SHIELD: NVIDIA OpenShell — a re-sent batch is written once.
import { openShellResend } from "@/lib/platform/openshell/resend";
import { stampOpenShellReceived } from "@/lib/platform/openshell/attributes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/collector/device/otlp/v1/{traces,metrics,logs}
//
// The authenticated OTLP entrance for enrolled machines. The collector sends
// its log records here and the coding-agent hooks send traces and metrics,
// both with the machine's collector token. Machines therefore need only the
// platform URL, and the OTLP port never has to be reachable from them.
//
// SDKs have the same arrangement with an API key at /api/ingest/otlp, and the
// routing is the same: a machine enrolled to the database the bundled
// collector serves is passed to the collector; any other machine's telemetry
// is written by the platform into the database its enrollment belongs to.

/**
 * Coding-agent hooks fire on every tool call, so this is far looser than the
 * collector's own reports — the point is to stop a runaway loop, not to meter
 * a busy developer.
 */
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_OTLP_PER_MINUTE) || 600;

async function POSTRoute(
	request: Request,
	context: { params: { signal: string } }
) {
	const m = getMessage();
	const signal = context.params.signal;
	if (!OTLP_SIGNALS.has(signal)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 404 });
	}

	const collector = await authenticateCollector(
		request.headers.get(COLLECTOR_TOKEN_HEADER)
	);
	if (!collector) {
		return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	}

	const limit = await getLimiter().consume(`ingest:otlp:${collector.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		// OTLP clients honour Retry-After and back off.
		return Response.json(
			{ err: "Too many requests from this machine." },
			{ status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } }
		);
	}

	// The tenant comes from the enrollment, never from the payload.
	const database = await getDBConfigByIdInternal({ id: collector.databaseConfigId });
	if (!database) {
		return Response.json({ err: m.COLLECTOR_OTLP_NOT_ROUTABLE }, { status: 403 });
	}

	// SHIELD: what applies to the people this telemetry is about. Coding-agent
	// content above their level, and collector events above it, are taken out
	// before anything is written, whatever the machine sent. Without the policy
	// to check against nothing is written; the exporter retries.
	let narrow: ((decoded: Record<string, unknown>) => void) | undefined;
	if (signal === "traces" || signal === "logs") {
		let lookup;
		try {
			lookup = await collectionLookupCached(database.id);
		} catch {
			return Response.json(
				{ err: m.COLLECTOR_INGEST_UNAVAILABLE },
				{ status: 503, headers: { "Retry-After": "5" } }
			);
		}
		// Nothing is decoded when nothing could be taken out: every level at
		// its highest and nobody narrowed. Traces carry only content; logs may
		// also carry collector events (older collectors sent them this way).
		// SHIELD: traces also when network collection is off — OpenShell
		// sandbox decisions (openshell.* spans) follow it.
		const orgNarrows =
			signal === "traces"
				? lookup.org.contentCapture !== "full" || lookup.org.network === "off"
				: lookup.org.contentCapture !== "full" || lookup.org.browsing !== "full" || lookup.org.network !== "fingerprints";
		if (lookup.narrowed || orgNarrows) {
			narrow = (decoded) => {
				narrowOtlpRequest(signal as OtlpSignal, decoded, lookup.forPeople);
			};
		}
	}

	// SHIELD: NVIDIA OpenShell — spans this machine already had written are
	// dropped, and the rest remembered once they are written or forwarded,
	// so a batch the collector sends again is written once.
	const resend = signal === "traces" ? openShellResend(database.id, collector.id) : null;
	const prepare = resend
		? async (decoded: Record<string, unknown>) => {
				narrow?.(decoded);
				await resend.prepare(decoded);
				// When it was received: the key the SIEM export walks.
				stampOpenShellReceived(decoded);
			}
		: narrow;

	// SHIELD: data retention — whatever the person's levels allow, content the
	// tenant does not store is taken out before it is forwarded or written
	// (ingestOtlp applies the same setting).
	if (isBundledCollectorDatabase(database)) {
		const forwarded = await forwardRetainedToCollector(
			request,
			signal,
			database.id,
			{ tooLarge: m.COLLECTOR_INGEST_TOO_LARGE, unavailable: m.COLLECTOR_INGEST_UNAVAILABLE, malformed: m.INGEST_MALFORMED },
			prepare
		);
		if (forwarded.status === 200) await resend?.written();
		return forwarded;
	}

	const read = await readOtlpBody(request, m.COLLECTOR_INGEST_TOO_LARGE);
	if (read.response) return read.response;

	const outcome = await ingestOtlp({
		signal: signal as OtlpSignal,
		bytes: new Uint8Array(read.body),
		contentType: request.headers.get("content-type"),
		contentEncoding: request.headers.get("content-encoding"),
		databaseConfigId: database.id,
		narrow: prepare,
	});
	if (outcome.ok) await resend?.written();
	return otlpResponse(signal as OtlpSignal, outcome, {
		malformed: m.INGEST_MALFORMED,
		unavailable: m.COLLECTOR_INGEST_UNAVAILABLE,
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const POST = withResolvedParams(POSTRoute);
