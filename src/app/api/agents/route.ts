import { listAgents } from "@/lib/platform/agents";
import type { AgentListCursor, AgentListFilters, AgentSource } from "@/types/agents";
import { withCacheHeaders } from "./_cache";
import { withRouteAccess } from "@/lib/access/route-access";
// SHIELD: app limits (SaaS) — the applications-only view for an organisation without Security.
import { narrowedModuleFor } from "@/lib/modules/enforcement";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { appLimitsView } from "@/lib/billing/app-limits";
import { applicationsOnly } from "@/lib/platform/agents/applications-only";
// SHIELD: inventory — every registered app and agent with whether it is connected now.
import { readHeartbeats, withConnection } from "@/lib/platform/agents/connection";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import type { UnifiedAgent } from "@/types/agents";

// "coding" is intentionally allowed here so the Coding Agents tab can
// pass `?source=coding` and read its rows out of the same endpoint.
// Default behaviour (no `source` param) excludes coding rows below so
// they can't leak into the Applications tab even for one render frame.
const ALLOWED_SOURCES = new Set<AgentSource>(["controller", "sdk", "both", "coding"]);
const ALLOWED_STATUSES = new Set<NonNullable<AgentListFilters["statuses"]>[number]>([
	"discovered",
	"instrumented",
	"sdk",
]);
const APPLICATION_SOURCES: AgentSource[] = ["controller", "sdk", "both"];

function parseCsv(value: string | null): string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((v) => v.trim())
		.filter((v) => v.length > 0);
}

async function GETHandler(request: Request) {
	const url = new URL(request.url);
	const sp = url.searchParams;

	const cursorRaw = sp.get("cursor");
	let cursor: AgentListCursor | null = null;
	if (cursorRaw) {
		try {
			const parsed = JSON.parse(
				Buffer.from(cursorRaw, "base64").toString("utf-8")
			);
			if (
				parsed &&
				typeof parsed.last_seen === "string" &&
				typeof parsed.agent_key === "string"
			) {
				cursor = { last_seen: parsed.last_seen, agent_key: parsed.agent_key };
			}
		} catch {
			return Response.json({ error: "Invalid cursor" }, { status: 400 });
		}
	}

	// SHIELD: inventory — `view=inventory` lists every retained agent, whatever the time window.
	const inventory = sp.get("view") === "inventory";
	const timeStart = inventory ? undefined : sp.get("start") || undefined;
	const timeEnd = inventory ? undefined : sp.get("end") || undefined;
	const connected = async (rows: UnifiedAgent[]) => {
		const now = new Date();
		const [, tenantId] = await resolveCollectorTenant(request).catch(() => [null, null] as const);
		return withConnection(rows, await readHeartbeats(tenantId, now), now);
	};

	const limitRaw = sp.get("limit");
	const limit = limitRaw ? Number(limitRaw) : undefined;
	if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
		return Response.json({ error: "Invalid limit" }, { status: 400 });
	}

	// When the caller doesn't pin a `source`, we exclude coding rows
	// from the result so the Applications tab is never racy against
	// the materializer (a brief moment where a freshly inserted coding
	// row showed up in Apps before the client-side split filtered it
	// out was the bug that motivated this change). The Coding Agents
	// tab opts in via ?source=coding.
	const sourceFilter = parseCsv(sp.get("source")).filter((v): v is AgentSource =>
		ALLOWED_SOURCES.has(v as AgentSource)
	);
	const filters: AgentListFilters = {
		source: sourceFilter.length > 0 ? sourceFilter : APPLICATION_SOURCES,
		environments: parseCsv(sp.get("environments")),
		providers: parseCsv(sp.get("providers")),
		statuses: parseCsv(sp.get("statuses")).filter((v): v is NonNullable<AgentListFilters["statuses"]>[number] =>
			ALLOWED_STATUSES.has(v as never)
		),
	};

	// SHIELD: app limits (SaaS) — reached through Observability without
	// Security (lib/modules/routes.ts SHARED_API_ROUTES): the applications
	// only, one row per app, nothing agent-specific, counted apps first and at
	// most the plan's production apps (lib/platform/agents/applications-only.ts).
	const organisationId = (await currentPrincipal(request).catch(() => null))?.organisationId ?? null;
	if (await narrowedModuleFor(request, organisationId)) {
		const [rows, plan] = await Promise.all([
			listAgents({
				inventory,
				timeStart,
				timeEnd,
				cursor: null,
				limit: 500,
				filters: { ...filters, source: ["sdk", "both"], statuses: [] },
			}),
			organisationId ? appLimitsView(organisationId).catch(() => null) : Promise.resolve(null),
		]);
		const view = applicationsOnly(await connected(rows.data), { limit: plan?.limit ?? null, counted: plan?.apps.map((app) => app.name) ?? [] });
		return withCacheHeaders({ data: view.data, nextCursor: null, applicationsOnly: { limit: view.limit, hidden: view.hidden } }, "list");
	}

	const result = await listAgents({
		inventory,
		timeStart,
		timeEnd,
		cursor,
		limit,
		filters,
	});

	const encodedNext = result.nextCursor
		? Buffer.from(JSON.stringify(result.nextCursor)).toString("base64")
		: null;

	return withCacheHeaders(
		{ data: await connected(result.data), nextCursor: encodedNext },
		"list"
	);
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
