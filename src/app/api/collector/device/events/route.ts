import getMessage from "@/constants/messages";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
} from "@/lib/platform/collector/enrollment";
import {
	ingestCollectorEvents,
	MAX_EVENTS_PER_REQUEST,
	ReportedEvent,
} from "@/lib/platform/collector/ingest";
import { filterCollectorEvents } from "@/lib/platform/collector/collection-filter";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { consoleLog } from "@/utils/log";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { notifyIngestedViolations } from "@/lib/platform/sequence-policies/violations";
import { stampGuardSources } from "@/lib/platform/collector/guard-source";
import { extensionPreflight, withExtensionCors } from "@/lib/platform/collector/extension-cors";
// SHIELD: AI account identity — readings are classified and minimised, never written as reported.
import { splitAccountIdentity } from "@/lib/platform/ai-accounts/events";
// SHIELD: enforcement coverage.
import { recordHookReport } from "@/lib/platform/collector/coverage-store";
// SHIELD: collector protection — decoy and collector-rule alerts.
import { notifyProtectionDecisions } from "@/lib/platform/collector/protection-alerts";
// SHIELD: content capture — request and response contents, from Edge instances only.
import { ingestEdgeCaptures, splitCaptureEvents } from "@/lib/platform/capture/ingest";

export const dynamic = "force-dynamic";

// POST /api/collector/device/events
//
// Where enrolled machines report what they measured. The collector token
// identifies the device, and the device decides the tenant: the platform reads
// the tenant from the enrolment rather than from the request, so a machine can
// only ever write into the account it was enrolled into.
//
// The body carries measurements. Which tenant and which collector they belong
// to are not part of it and are ignored if sent.

const MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * Per enrolled machine, across every pod. Generous for a collector that
 * reports every few minutes; tight enough that one misbehaving machine cannot
 * flood ingest for everyone else sharing it.
 */
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_EVENTS_PER_MINUTE) || 120;


async function POSTHandler(request: Request) {
	const m = getMessage();

	const collector = await authenticateCollector(
		request.headers.get(COLLECTOR_TOKEN_HEADER)
	);
	if (!collector) {
		return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	}

	// After authenticating, so the limit belongs to a machine rather than to
	// whoever shares its IP address.
	const limit = await getLimiter().consume(`ingest:events:${collector.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: "Too many reports from this machine; it will retry." },
			{ status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } }
		);
	}

	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MAX_BODY_BYTES) {
		return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
	}

	let payload: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) {
			return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
		}
		payload = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	const { events, resource } = (payload || {}) as {
		events?: unknown;
		resource?: unknown;
	};
	if (!Array.isArray(events)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (events.length > MAX_EVENTS_PER_REQUEST) {
		return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
	}

	const reported =
		resource && typeof resource === "object" && !Array.isArray(resource)
			? (resource as Record<string, unknown>)
			: {};
	try {
		// SHIELD: nothing above the level that applies to the person a record
		// is about is kept, whatever the machine sent. Without the policy to
		// check against nothing is written; the collector retries.
		// SHIELD: content capture — captured contents go through their own
		// ingest, which applies the environment's setting and keeps credentials
		// out of telemetry. Only an Edge instance may send them; from any other
		// device they are dropped.
		const split0 = splitCaptureEvents(events as ReportedEvent[]);
		const captured =
			split0.captures.length && collector.kind === "edge"
				? await ingestEdgeCaptures({ events: split0.captures, tenantId: collector.databaseConfigId, collectorId: collector.id })
				: { accepted: 0, withheld: split0.captures.length, credentials: 0 };
		const lookup = await collectionLookupCached(collector.databaseConfigId);
		const allowed = filterCollectorEvents(split0.rest, reported, lookup.forPeople);
		// SHIELD: a device reports guard decisions only as the source its kind
		// is (a coding agent, the browser extension or the AI proxy), never as
		// an SDK app.
		const split = splitAccountIdentity(allowed.events);
		const stamped = stampGuardSources(split.rest, reported, collector.kind);
		// SHIELD: which AI account each tool is signed in to goes to its own
		// store, where the organisation's email setting is applied before
		// anything is kept. It never reaches ClickHouse as reported.
		const accountReadings = split.identity.length
			? await (await import("@/lib/platform/ai-accounts/ingest")).recordAccountIdentities({
					tenantId: collector.databaseConfigId,
					collectorId: collector.id,
					resource: reported,
					events: split.identity,
				})
			: 0;
		const outcome = await ingestCollectorEvents({
			events: stamped,
			resource: reported,
			tenantId: collector.databaseConfigId,
			collectorId: collector.id,
		});
		// SHIELD: sequence-policy violations a hook reported raise their alerts.
		await notifyIngestedViolations(collector.databaseConfigId, stamped).catch(() => undefined);
		// SHIELD: collector protection — a decoy touched, a collector rule that blocked or alerts.
		await notifyProtectionDecisions(collector.databaseConfigId, collector.id, stamped);
		// SHIELD: enforcement coverage — the coding-agent hook state a computer's
		// heartbeat carries, and the "hooks removed" alert. Never throws.
		await recordHookReport(collector, split0.rest);
		return Response.json({ ...outcome, accepted: outcome.accepted + accountReadings + captured.accepted, withheld: allowed.summary.dropped + captured.withheld });
	} catch (err) {
		// The collector keeps what it reported until the platform accepts it, so
		// a failure here costs a retry rather than the data.
		consoleLog(
			`Collector ingest failed: ${err instanceof Error ? err.message : String(err)}`
		);
		return Response.json({ err: m.COLLECTOR_INGEST_UNAVAILABLE }, { status: 503 });
	}
}

// SHIELD: the browser extension posts from its own origin (see extension-cors.ts).
export const POST = withExtensionCors(POSTHandler);

export function OPTIONS(request: Request) {
	return extensionPreflight(request);
}
