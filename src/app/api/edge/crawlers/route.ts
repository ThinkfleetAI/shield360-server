import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { crawlerRangeStatus } from "@/lib/platform/edge/crawler-ranges";
import { CRAWLER_LIMITS, DEFAULT_APP_PATHS, parseCrawlerSettings } from "@/lib/platform/edge/crawlers";
import { getCrawlerSettings, saveCrawlerSettings } from "@/lib/platform/edge/crawlers-store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: crawler handling — GET/PUT /api/edge/crawlers: the environment's
// crawler categories (what each gets on public and app/API routes, and its
// per-identity limit), route content, app/API paths and the robots.txt
// switch, plus the state of each published range source. Reads need
// collector.read; changes need collector.manage and are audited. The body is
// parsed strictly, as Edge parses the section.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [{ settings, saved }, ranges] = await Promise.all([getCrawlerSettings(session.databaseConfigId), crawlerRangeStatus().catch(() => null)]);
	return Response.json({ settings, saved, ranges, defaultAppPaths: DEFAULT_APP_PATHS });
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > CRAWLER_LIMITS.body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const parsed = parseCrawlerSettings(body);
	if (!parsed.ok) return Response.json({ err: m.CRAWL_INVALID, problem: parsed.problem, field: parsed.field ?? null }, { status: 400 });
	return Response.json({ settings: await saveCrawlerSettings(session.databaseConfigId, session.userId, parsed.settings) });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(withCurrentOrganisationPermission("collector.manage", PUTHandler));
