import { withRouteAccess } from "@/lib/access/route-access";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { getCurrentProjectForOrganisation } from "@/lib/organisation";
import {
	getOrganisationTraffic,
	isLiveWindow,
	organisationTrafficSources,
} from "@/lib/platform/traffic/organisation";
import { agentsLogger } from "@/lib/platform/agents/logger";
import getMessage from "@/constants/messages";
import { parseOutboundScope } from "@/lib/security/live/directions";

/**
 * GET /api/traffic/live?window=1m|5m|15m|1h[&replay=1]
 *
 * What every agent and computer in the caller's organisation is talking to
 * right now, across every project database the caller may already read (see
 * `organisationTrafficSources`). Signed-in people only: an API key is bound
 * to one database, and this route reads many.
 *
 * Computers — Windows, macOS and Linux machines running the collector — name
 * people and machines, so they are included only for a role that may view
 * computers and people. `replay=1` returns the window's calls one by one for
 * playing back, rather than just the latest few for the feed.
 *
 * SHIELD: one Live view — `scope=environment` narrows the read to the
 * environment selected in the header (one of the caller's own sources, never
 * one named in the request); `scope=organization`, the default, is every
 * source as before. Narrowing only ever removes sources.
 */
async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const raw = params.get("window") ?? "5m";
	const rawReplay = params.get("replay");
	if (rawReplay !== null && rawReplay !== "0" && rawReplay !== "1") {
		return Response.json({ err: m.TRAFFIC_ERROR_INVALID_REPLAY }, { status: 400 });
	}
	if (!isLiveWindow(raw)) {
		return Response.json({ err: m.TRAFFIC_ERROR_INVALID_LIVE_WINDOW }, { status: 400 });
	}
	const scope = parseOutboundScope(params.get("scope"));
	if (!scope) return Response.json({ err: m.LIVE_VIEW_INVALID_SCOPE }, { status: 400 });

	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) {
		return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	}
	if (principal.kind !== "user") {
		return Response.json({ err: m.TRAFFIC_ERROR_SESSION_REQUIRED }, { status: 403 });
	}

	try {
		const currentProject = await getCurrentProjectForOrganisation(principal.organisationId).catch(() => null);
		const all = await organisationTrafficSources({
			userId: principal.userId,
			organisationId: principal.organisationId,
			currentProjectId: currentProject?.id ?? null,
		});
		// SHIELD: one Live view — this environment only: the header's selection, kept only if it is already one of the caller's sources.
		let sources = all;
		if (scope === "environment") {
			const { getDBConfigByUser } = await import("@/lib/db-config");
			const current = (await getDBConfigByUser(true).catch(() => null)) as { id?: string } | null;
			if (!current?.id) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404 });
			sources = all.filter((s) => s.id === current.id);
		}
		const can = (key: string) => allows(principal.permissions, key);
		const traffic = await getOrganisationTraffic(sources, raw, {
			replay: rawReplay === "1",
			includeComputers: can("collector.read"),
			// Each kind of violation behind the permission of its own page.
			violations: {
				sensitiveData: can("inspection.view"),
				guard: can("compliance.dataprotection.view"),
				injection: can("compliance.injection.view"),
				policy: can("compliance.read"),
			},
		});
		return Response.json({ data: traffic }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		agentsLogger.error("organisation_traffic_failed", { err });
		return Response.json({ err: m.TRAFFIC_ERROR_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("observability.read", GETHandler);
