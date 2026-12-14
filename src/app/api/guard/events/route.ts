import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { ingestCollectorEvents, ReportedEvent } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { firstAppName } from "@/lib/security/app-identity";
import { heartbeatAttrs, heartbeatResource } from "@/lib/security/guard/heartbeat";
// SHIELD: runtime protection — RASP events and components arrive on the same route.
import { checkRaspComponent, checkRaspEvent, RASP_CONTENT_ATTRS, RASP_EVENT_ATTRS } from "@/lib/security/rasp/events";
// SHIELD: passive IAST — vulnerability reports arrive here too.
import { checkRaspVulnerability } from "@/lib/security/rasp/vulnerabilities";
// SHIELD: uploads — deep scan engines' status.
import { checkScannerRecord, saveScannerReports } from "@/lib/security/uploads/store";
import { consoleLog } from "@/utils/log";
import { explainKeyRefusal, keyRefusalResponse } from "@/lib/platform/api-keys/refusal";
// SHIELD: free app protection — the free tool's monthly cap on stored events.
import { protectionEventGate } from "@/lib/billing/app-protection";
import { capRecords } from "@/lib/billing/app-protection-events";
// SHIELD: CVE function guards — the SDK's reachability report rides with its components.
import { GUARD_REPORT_EVENT, parseGuardReport, type GuardReport } from "@/lib/security/patch-feed/guard-reach";
import { writeGuardReach } from "@/lib/security/patch-feed/guard-reach-store";

const UPLOAD_SCANNER_EVENT = "shield360.rasp.scanner";

export const dynamic = "force-dynamic";

// POST /api/guard/events
//
// Where apps using the Shield360 SDK report what their guards stopped or
// removed. Authenticated with a Shield360 API key, whose binding decides the
// tenant: nothing in the body can name one.
//
// SHIELD: guard heartbeats — the SDK also says here, every few minutes,
// which guards it runs and in which mode (no content). Those records go to a
// table of their own (shield360_guard_heartbeats) with only the app, the
// environment, the modes and the SDK's name and version, so no guard decision
// count, report or detection can include them.
//
// Only guard decisions, heartbeats and (SHIELD: runtime protection) the SDK's
// RASP events and component reports are accepted here. RASP records are checked
// field by field (lib/security/rasp/events.ts); one that fails is dropped and
// counted as `rejected`. The key belongs to an app, not an enrolled machine, so it
// cannot write any other collector table, and every record is marked as coming
// from the SDK whatever the body says.
//
// SHIELD: CVE function guards — a `shield360.rasp.guards` record carries the
// SDK's report of its CVE function guards in its own `guards` array
// (sdk/rasp/README.md; wrapped, calls, calls with request input, first
// call), for the app its attrs name (else the resource's service.name). It is
// checked entry by entry (patch-feed/guard-reach.ts): ids by the guard id
// pattern, counts bounded, at most 256; an entry out of contract is dropped
// and counted in `guardsRejected`, a record whose `guards` is not such an
// array is dropped whole (also counted). Written to its own table apart from
// the other records, so a failure never loses them.

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_EVENTS = 500;
const PER_MINUTE = Number(process.env.SHIELD360_INGEST_GUARD_PER_MINUTE) || 600;

/** Identifies SDK reports where a machine's rows carry its collector id. */
const SDK_COLLECTOR_ID = "sdk";

export async function POST(request: Request) {
	const m = getMessage();

	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		// SHIELD: Connect an app — a refused key says why. A signed-in session with no key is "missing".
		const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
		return keyRefusalResponse(auth?.via === "apiKey" ? "unknown" : await explainKeyRefusal(bearer));
	}

	const limit = await getLimiter().consume(`ingest:guard:${tenantId}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: "Too many guard reports; they will be retried." },
			{ status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } }
		);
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

	const { events, resource } = (payload || {}) as { events?: unknown; resource?: unknown };
	if (!Array.isArray(events)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const resourceAttrs = resource && typeof resource === "object" ? (resource as Record<string, unknown>) : {};
	if (events.length > MAX_EVENTS) {
		return Response.json({ err: m.COLLECTOR_INGEST_TOO_LARGE }, { status: 413 });
	}

	const guardEvents: ReportedEvent[] = events
		.filter(
			(event): event is ReportedEvent =>
				!!event &&
				typeof event === "object" &&
				(event as ReportedEvent).name === COLLECTOR_EVENTS.guardDecision
		)
		.map((event) => {
			const attrs = event.attrs && typeof event.attrs === "object" ? (event.attrs as Record<string, unknown>) : {};
			return {
				...event,
				attrs: {
					...attrs,
					"shield360.guard.source": "sdk",
					// SHIELD: security per app — the app is its service.name: as the
					// SDK names it on the record or its resource, else (older SDKs)
					// the client label, which they set to the application name.
					"shield360.guard.app": firstAppName(attrs["shield360.guard.app"], resourceAttrs["service.name"], attrs["shield360.guard.client"]),
				},
			};
		});

	const heartbeats: ReportedEvent[] = [];
	for (const event of events) {
		if (!event || typeof event !== "object" || (event as ReportedEvent).name !== COLLECTOR_EVENTS.guardHeartbeat) continue;
		const raw = (event as ReportedEvent).attrs;
		const attrs = heartbeatAttrs(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}, resourceAttrs);
		if (attrs) heartbeats.push({ name: COLLECTOR_EVENTS.guardHeartbeat, time: (event as ReportedEvent).time, attrs });
	}

	// SHIELD: runtime protection — RASP records, checked. A snippet is kept only
	// when the app's settings allow it (and, at ingest, the organisation stores content).
	let rejected = 0;
	let raspEvents: ReportedEvent[] = [];
	const snippetApps = new Set<string>();
	const targetApps = new Set<string>();
	for (const event of events) {
		if (!event || typeof event !== "object") continue;
		const { name, time, attrs: rawAttrs } = event as ReportedEvent;
		if (name !== COLLECTOR_EVENTS.raspEvent && name !== COLLECTOR_EVENTS.raspComponent && name !== COLLECTOR_EVENTS.raspVulnerability) continue;
		const attrs = rawAttrs && typeof rawAttrs === "object" && !Array.isArray(rawAttrs) ? (rawAttrs as Record<string, unknown>) : {};
		const checked =
			name === COLLECTOR_EVENTS.raspEvent
				? checkRaspEvent(attrs, resourceAttrs)
				: name === COLLECTOR_EVENTS.raspVulnerability
					? checkRaspVulnerability(attrs, resourceAttrs)
					: checkRaspComponent(attrs, resourceAttrs);
		if (!checked.ok) {
			rejected += 1;
			continue;
		}
		// SHIELD: attack evidence — the input and operation are content, gated as the snippet is.
		if (RASP_CONTENT_ATTRS.some((key) => checked.attrs[key])) snippetApps.add(String(checked.attrs[RASP_EVENT_ATTRS.app]));
		if (checked.attrs[RASP_EVENT_ATTRS.target]) targetApps.add(String(checked.attrs[RASP_EVENT_ATTRS.app]));
		raspEvents.push({ name, time, attrs: checked.attrs });
	}
	if (snippetApps.size) {
		const allowed = await raspSnippetApps(tenantId as string, Array.from(snippetApps));
		for (const event of raspEvents) {
			const attrs = event.attrs as Record<string, unknown>;
			if (!allowed.has(String(attrs[RASP_EVENT_ATTRS.app]))) for (const key of RASP_CONTENT_ATTRS) delete attrs[key];
		}
	}
	// SHIELD: RASP allow-list targets — kept only for apps whose settings report them.
	if (targetApps.size) {
		const allowed = await raspSettingApps(tenantId as string, Array.from(targetApps), "reportTargets");
		for (const event of raspEvents) {
			const attrs = event.attrs as Record<string, unknown>;
			if (attrs[RASP_EVENT_ATTRS.target] && !allowed.has(String(attrs[RASP_EVENT_ATTRS.app]))) delete attrs[RASP_EVENT_ATTRS.target];
		}
	}

	// SHIELD: free app protection — past the free tool's monthly cap, RASP events
	// are not stored. The SDK has already acted on them; it is answered as if
	// they were, so nothing retries. Components and vulnerability reports pass.
	let capped = 0;
	const isRaspEvent = (event: ReportedEvent) => event.name === COLLECTOR_EVENTS.raspEvent;
	const eventGate = raspEvents.some(isRaspEvent) ? await protectionEventGate(tenantId as string) : null;
	if (eventGate) ({ kept: raspEvents, capped } = await capRecords(raspEvents, isRaspEvent, eventGate));

	// SHIELD: CVE function guards — the SDK's guard reports, checked; per app, a repeated guard keeps its first entry.
	let guardRecords = 0;
	let guardsRejected = 0;
	const guardReports = new Map<string, GuardReport[]>();
	for (const event of events) {
		if (!event || typeof event !== "object" || (event as { name?: unknown }).name !== GUARD_REPORT_EVENT) continue;
		guardRecords++;
		const raw = event as { attrs?: unknown; guards?: unknown };
		const attrs = raw.attrs && typeof raw.attrs === "object" && !Array.isArray(raw.attrs) ? (raw.attrs as Record<string, unknown>) : {};
		const app = firstAppName(attrs[RASP_EVENT_ATTRS.app], resourceAttrs["service.name"]);
		const report = parseGuardReport(raw.guards);
		if (!app || !report.ok) {
			guardsRejected += Array.isArray(raw.guards) ? Math.max(1, raw.guards.length) : 1;
			continue;
		}
		guardsRejected += report.rejected;
		const list = guardReports.get(app) ?? [];
		for (const g of report.guards) if (list.length < 256 && !list.some((x) => x.id === g.id)) list.push(g);
		guardReports.set(app, list);
	}

	// SHIELD: uploads — deep scan engines' status (shield360.rasp.scanner), kept in Postgres as the last status per app and engine.
	let scanners = 0;
	{
		const reports: NonNullable<ReturnType<typeof checkScannerRecord>>[] = [];
		for (const event of events) {
			if (!event || typeof event !== "object" || (event as { name?: unknown }).name !== UPLOAD_SCANNER_EVENT) continue;
			const attrs = ((event as { attrs?: unknown }).attrs ?? {}) as Record<string, unknown>;
			const report = checkScannerRecord(attrs, firstAppName(attrs["shield360.rasp.app"], resourceAttrs["service.name"]));
			if (report) reports.push(report);
			scanners++;
		}
		if (reports.length) await saveScannerReports(tenantId as string, reports);
	}

	try {
		const outcome = await ingestCollectorEvents({
			events: [...guardEvents, ...raspEvents],
			// SHIELD: runtime protection — ingest merges the resource into every record, so a RASP
			// attribute on it would skip the checks and settings above; only records may carry them.
			resource: withoutRaspAttrs(resourceAttrs),
			tenantId: tenantId as string,
			collectorId: SDK_COLLECTOR_ID,
		});
		if (heartbeats.length) {
			const beat = await ingestCollectorEvents({
				events: heartbeats,
				resource: heartbeatResource(resourceAttrs),
				tenantId: tenantId as string,
				collectorId: SDK_COLLECTOR_ID,
			});
			outcome.accepted += beat.accepted;
		}
		// SHIELD: CVE function guards — reachability, after the records; a failure is logged and the report answered as stored.
		let guardsStored = 0;
		for (const [app, list] of Array.from(guardReports.entries())) {
			try {
				guardsStored += await writeGuardReach(tenantId as string, app, list);
			} catch (err) {
				consoleLog(`Guard reach ingest failed: ${err instanceof Error ? err.name : "error"}`);
			}
		}
		// SHIELD: AI Defense — RASP findings feed attack chains at once ("detect once, block everywhere"). Never awaited.
		if (raspEvents.length) {
			const reported = raspEvents;
			void import("@/lib/platform/rogue/chains/ingest")
				.then(async ({ raspFindingsOf }) => (await import("@/lib/platform/rogue/trigger")).noteRaspFindings(tenantId as string, raspFindingsOf(reported as { name: string; time?: unknown; attrs: Record<string, unknown> }[], COLLECTOR_EVENTS.raspEvent)))
				.catch(() => undefined);
		}
		return Response.json({
			...outcome,
			unknown: outcome.unknown + events.length - guardEvents.length - heartbeats.length - raspEvents.length - rejected - capped - scanners - guardRecords,
			rejected,
			...(capped ? { notStored: capped } : {}),
			...(guardRecords ? { guards: guardsStored, guardsRejected } : {}),
		});
	} catch (err) {
		consoleLog(`Guard event ingest failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.COLLECTOR_INGEST_UNAVAILABLE }, { status: 503 });
	}
}

/** SHIELD: runtime protection — the resource without `shield360.rasp.*` attributes. */
function withoutRaspAttrs(resource: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(resource).filter(([key]) => !key.startsWith("shield360.rasp.")));
}

/** SHIELD: runtime protection — the apps (of these) whose settings allow snippets; none when they cannot be read. */
const raspSnippetApps = (tenantId: string, apps: string[]) => raspSettingApps(tenantId, apps, "snippets");

/** SHIELD: runtime protection — the apps (of these) whose settings have the flag on; none when they cannot be read. */
async function raspSettingApps(tenantId: string, apps: string[], flag: "snippets" | "reportTargets"): Promise<Set<string>> {
	try {
		const { default: prisma } = await import("@/lib/prisma");
		const rows = await prisma.raspSetting.findMany({ where: { databaseConfigId: tenantId, app: { in: apps }, [flag]: true }, select: { app: true } });
		return new Set(rows.map((row) => row.app));
	} catch {
		return new Set();
	}
}
