import prisma from "@/lib/prisma";
import type { Environment } from "@/lib/platform/response-rules/store";
import { consoleLog } from "@/utils/log";
import { buildJourney, type JourneyFacts, type JourneyStored } from "./engine";
import { appFacts, kevFacts, verifiedMonitoring } from "./facts";
import { JOURNEY_SUBJECTS_MAX, summarizeJourney, type SecurityJourney, type SecurityJourneySummary } from "./shared";

// SHIELD: security journey — the facts of one environment, read from the
// stores the pages behind each recommendation use, so a recommendation's
// check is what its page shows: the protection overview (apps, SDK, Edge
// routes and their WAF mode), Known CVEs (KEV exposures, virtual patches and
// their verification), host agents, connectors, alert channels, rules,
// playbooks, threat intel, the red team, SSO, retention and SIEM exports.
//
// The environment comes from the route (responseCaller), never the request;
// every read names it, or its organisation for organisation-wide settings.
// Each fact is read on its own: one that fails is null (its recommendations
// say "could not be checked") and the rest still answer.

const VERIFICATION_TTL_DAYS = 30;
const DAY_MS = 86_400_000;
const READ_LIMIT = 1000;

async function fact<T>(name: string, read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`Security journey: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		return null;
	}
}

export async function readJourneyFacts(env: Environment, now = new Date()): Promise<JourneyFacts> {
	const db = env.databaseConfigId;
	const [apps, edgeInstances, hosts, connectors, alertChannels, kev, patches, thresholdRules, threatIntelFeeds, playbooks, redTeam, sso, retention, siem] = await Promise.all([
		fact("apps", async () => {
			const { readApplicationSecurity } = await import("@/lib/application-security/read");
			const list = await readApplicationSecurity({ databaseConfigId: db, can: new Set(["runtime", "waf"]), canSeeAgents: false, canContain: false }, null, now);
			return appFacts(list.apps, { runtime: list.unavailable.includes("runtime"), waf: list.unavailable.includes("waf") });
		}),
		fact("edge_instances", () => prisma.edgeInstance.count({ where: { databaseConfigId: db } })),
		fact("hosts", async () =>
			(await prisma.hostAgent.findMany({ where: { databaseConfigId: db }, select: { hostname: true, lastHeartbeatAt: true }, take: READ_LIMIT })).map((h) => ({
				name: h.hostname,
				lastHeartbeatAt: h.lastHeartbeatAt ? h.lastHeartbeatAt.toISOString() : null,
			}))
		),
		fact("connectors", async () => {
			const [email, destinations, feeds] = await Promise.all([
				prisma.emailConnector.findMany({ where: { organisationId: env.organisationId, databaseConfigId: db }, select: { provider: true, status: true } }),
				prisma.siemDestination.findMany({ where: { organisationId: env.organisationId, OR: [{ projectId: null }, { projectId: env.projectId }], paused: false }, select: { name: true, consecutiveFailures: true }, take: READ_LIMIT }),
				prisma.threatIntelFeed.findMany({ where: { databaseConfigId: db, enabled: true }, select: { name: true, lastStatus: true }, take: READ_LIMIT }),
			]);
			return [
				...email.map((e) => ({ kind: "email" as const, name: e.provider, healthy: e.status === "connected" })),
				...destinations.map((d) => ({ kind: "siem" as const, name: d.name, healthy: d.consecutiveFailures === 0 })),
				...feeds.map((f) => ({ kind: "threat_intel" as const, name: f.name, healthy: f.lastStatus !== "failed" })),
			];
		}),
		fact("alert_channels", () => prisma.alertChannel.findMany({ where: { organisationId: env.organisationId }, select: { enabled: true, lastTestOk: true }, take: READ_LIMIT })),
		fact("kev", async () => {
			const { readExposures } = await import("@/lib/security/patch-feed/exposure-read");
			return kevFacts((await readExposures(db, now)).exposures);
		}),
		fact("patches", async () => {
			const since = new Date(now.getTime() - VERIFICATION_TTL_DAYS * DAY_MS);
			const [active, verified] = await Promise.all([
				prisma.virtualPatchProtection.findMany({ where: { databaseConfigId: db, retiredAt: null }, select: { advisory: true, asset: true, layer: true, mode: true }, take: READ_LIMIT }),
				prisma.virtualPatchVerification.findMany({ where: { databaseConfigId: db, status: "verified", checkedAt: { gte: since } }, select: { advisory: true, asset: true, layer: true, status: true }, take: READ_LIMIT }),
			]);
			return { active: active.length, verifiedMonitoring: verifiedMonitoring(active, verified) };
		}),
		fact("threshold_rules", async () => {
			const { countThresholdRules } = await import("@/lib/security/rules/threshold");
			return countThresholdRules(db);
		}),
		fact("threat_intel", async () =>
			(await prisma.threatIntelFeed.findMany({ where: { databaseConfigId: db }, select: { enabled: true, lastStatus: true }, take: READ_LIMIT })).map((f) => ({ enabled: f.enabled, ok: f.lastStatus === "ok" }))
		),
		fact("playbooks", () => prisma.securityPlaybook.findMany({ where: { databaseConfigId: db }, select: { enabled: true, dryRun: true }, take: READ_LIMIT })),
		fact("red_team", async () => {
			const last = await prisma.redTeamRun.findFirst({ where: { databaseConfigId: db, kind: "attack", status: "completed" }, orderBy: { createdAt: "desc" }, select: { finishedAt: true, createdAt: true } });
			return { lastCompletedAt: last ? (last.finishedAt ?? last.createdAt).toISOString() : null };
		}),
		fact("sso", async () => {
			const row = await prisma.organisationSsoConfig.findUnique({ where: { organisationId: env.organisationId }, select: { samlEnabled: true, enforceSso: true } });
			return { samlEnabled: !!row?.samlEnabled, enforced: !!row?.enforceSso };
		}),
		fact("retention", async () => {
			const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId: env.organisationId }, select: { updatedByUserId: true } });
			// Somebody saved the policy: the defaults were looked at and chosen.
			return { chosen: !!row?.updatedByUserId };
		}),
		fact("siem", async () =>
			(await prisma.siemDestination.findMany({ where: { organisationId: env.organisationId, OR: [{ projectId: null }, { projectId: env.projectId }] }, select: { name: true, paused: true, consecutiveFailures: true }, take: READ_LIMIT })).map((d) => ({
				name: d.name,
				paused: d.paused,
				failing: d.consecutiveFailures > 0,
			}))
		),
	]);
	return { apps, edgeInstances, hosts, connectors, alertChannels, kev, patches, thresholdRules, threatIntelFeeds, playbooks, redTeam, sso, retention, siem };
}

export async function readJourneyState(env: Environment): Promise<{ stored: JourneyStored[]; comments: Map<string, number>; names: Map<string, string | null> }> {
	const [stored, grouped] = await Promise.all([
		prisma.securityJourneyItem.findMany({
			where: { organisationId: env.organisationId, databaseConfigId: env.databaseConfigId },
			select: { recommendationId: true, dismissedAt: true, dismissedReason: true, dismissedByUserId: true, assigneeUserId: true, assignedAt: true },
		}),
		prisma.securityJourneyComment.groupBy({ by: ["recommendationId"], where: { organisationId: env.organisationId, databaseConfigId: env.databaseConfigId }, _count: { _all: true } }),
	]);
	const ids = Array.from(new Set(stored.map((s) => s.assigneeUserId).filter((v): v is string => !!v)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
	return {
		stored,
		comments: new Map((grouped as unknown as { recommendationId: string; _count: { _all: number } }[]).map((g) => [g.recommendationId, g._count._all])),
		names: new Map(users.map((u) => [u.id, u.name ?? u.email ?? null])),
	};
}

/** The environment's journey: its facts, checked now, with people's decisions on them. */
export async function readSecurityJourney(env: Environment, now = new Date()): Promise<SecurityJourney> {
	const [facts, state] = await Promise.all([readJourneyFacts(env, now), readJourneyState(env)]);
	return buildJourney(facts, state.stored, now, { names: state.names, comments: state.comments });
}

/**
 * For reports (the managed service's monthly report among them): the tier,
 * the scores and the open recommendations that matter most, of one
 * environment. The caller has already decided the environment is theirs.
 */
export async function securityJourneySummary(env: Environment, now = new Date()): Promise<SecurityJourneySummary> {
	return summarizeJourney(await readSecurityJourney(env, now));
}

/** Members a recommendation may be assigned to: the organisation's, not its providers' or auditors'. */
export async function assignableMembers(organisationId: string): Promise<{ userId: string; name: string }[]> {
	const { isFixedAccessRole } = await import("@/lib/rbac/catalog");
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId },
		select: { userId: true, role: true, user: { select: { name: true, email: true } } },
		take: READ_LIMIT,
	});
	return rows
		.filter((r) => !isFixedAccessRole(r.role))
		.map((r) => ({ userId: r.userId, name: r.user?.name || r.user?.email || r.userId }))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, JOURNEY_SUBJECTS_MAX * 20);
}
