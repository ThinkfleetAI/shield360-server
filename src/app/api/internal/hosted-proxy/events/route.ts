import getMessage from "@/constants/messages";
import { filterCollectorEvents } from "@/lib/platform/collector/collection-filter";
import {
	authenticateHostedProxy,
	HOSTED_PROXY_HOST,
	readBoundedJson,
	sanitizeHostedEvents,
} from "@/lib/platform/collector/hosted-proxy";
import { ingestCollectorEvents, MAX_EVENTS_PER_REQUEST } from "@/lib/platform/collector/ingest";
import { collectionLookupCached } from "@/lib/platform/collector/overrides";
import { findReportingProxyKeys, MAX_RESOLVE_KEYS } from "@/lib/platform/collector/proxy-keys";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/internal/hosted-proxy/events — the hosted AI proxy
// delivers the guard decisions it made.
//
//   request   { batches: [{ key, events: [{ name, time, attrs }] }] }
//   response  { results: [{ valid, accepted, throttled?, withheld? }] }
//
// The tenant of each batch is found again from its key, here, on every call:
// nothing in the body names one, and anything that tries (a database config,
// a collector, a host, another source) is dropped or overwritten. Events are
// rebuilt from the guard-decision allowlist (sanitizeHostedEvents) with
// source "proxy", then go through the same collection narrowing and ingest as
// /api/collector/device/events, with the same limits. A key that is no longer
// valid gets valid:false, and the proxy drops its events and forgets it; a key
// revoked or expired within the last few minutes (EVENT_GRACE_MS) still has
// its batch written first, since the proxy decided it while the key was in
// force. A closing organisation takes no new data (its batches are withheld).
//
// Authenticated by the service secret; 404 where none is configured.

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Per key, across every pod: the same budget a device gets. */
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_EVENTS_PER_MINUTE) || 120;

type Batch = { key?: unknown; events?: unknown };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied] = authenticateHostedProxy(request);
	if (denied) return denied;

	const body = await readBoundedJson(request, MAX_BODY_BYTES);
	if (!body.ok) {
		return body.reason === "too-large"
			? Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 })
			: Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const batches = (body.value as { batches?: unknown } | null)?.batches;
	if (!Array.isArray(batches) || batches.some((b) => !b || typeof b !== "object" || Array.isArray(b))) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (batches.length > MAX_RESOLVE_KEYS) {
		return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
	}
	const total = (batches as Batch[]).reduce((n, b) => n + (Array.isArray(b.events) ? b.events.length : 0), 0);
	if (total > MAX_EVENTS_PER_REQUEST) {
		return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
	}

	try {
		const keys = (batches as Batch[]).map((b) => (typeof b.key === "string" ? b.key : ""));
		const known = await findReportingProxyKeys(keys);
		const { isDatabaseConfigReadOnly } = await import("@/lib/offboarding/lifecycle");
		const results: { valid: boolean; accepted: number; throttled?: boolean; withheld?: number }[] = [];
		for (let i = 0; i < batches.length; i++) {
			const batch = batches[i] as Batch;
			const key = known.get(keys[i]);
			if (!key) {
				results.push({ valid: false, accepted: 0 });
				continue;
			}
			const valid = key.active;
			const raw = Array.isArray(batch.events) ? batch.events : [];
			if (raw.length === 0) {
				results.push({ valid, accepted: 0 });
				continue;
			}
			const limit = await getLimiter().consume(`ingest:hosted-proxy:${key.id}`, PER_MINUTE, 60_000);
			if (!limit.allowed) {
				results.push({ valid, accepted: 0, throttled: valid });
				continue;
			}
			// The tenant, from the key and nothing else.
			const tenantId = key.databaseConfigId;
			if (await isDatabaseConfigReadOnly(tenantId)) {
				results.push({ valid, accepted: 0, withheld: raw.length });
				continue;
			}
			const resource = { "host.name": HOSTED_PROXY_HOST };
			const events = sanitizeHostedEvents(raw);
			const lookup = await collectionLookupCached(tenantId);
			const allowed = filterCollectorEvents(events, resource, lookup.forPeople);
			const outcome = await ingestCollectorEvents({
				events: allowed.events,
				resource,
				tenantId,
				collectorId: `proxykey_${key.id}`,
			});
			results.push({ valid, accepted: outcome.accepted, withheld: raw.length - events.length + allowed.summary.dropped });
		}
		return Response.json({ results });
	} catch (err) {
		// The proxy keeps what it sent and retries; a batch written before the
		// failure is written again with the same event ids, which the guard
		// table collapses.
		consoleLog(`Hosted proxy ingest failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.HOSTED_PROXY_INGEST_UNAVAILABLE }, { status: 503 });
	}
}

export const POST = POSTHandler;
