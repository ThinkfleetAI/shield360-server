import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant } from "@/lib/alerts/place";
import { recordAuditEvent } from "@/lib/audit/route";
import { moduleJobGate } from "@/lib/modules/jobs";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { freezeInForce } from "@/lib/platform/change-control/types";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getAutoPromote } from "@/lib/security/rasp/defaults";
import { consoleLog } from "@/utils/log";
import { statTargets } from "./effectiveness";
import { edgeRows } from "./effectiveness-run";
import { componentsUnavailable, readExposuresWithLayers } from "./exposure-read";
import {
	excludedRuleIdsOf,
	FALSE_POSITIVE_ACTIONS,
	planPromotions,
	PROMOTE_LAYERS,
	PROMOTE_MIN_MONITOR_DAYS,
	PROMOTE_SPIKE_HOURS,
	spikedProtections,
	spikeQuery,
	statSignals,
	VIRTUAL_PATCH_ATTACK,
	type DemoteReason,
	type PromoteRecord,
} from "./promote";
import { applyProtect, type ProtectContext } from "./protect-store";

// SHIELD: virtual patching — automatic promotion monitor -> block, the
// scheduled step (promote.ts decides). It runs in the auto-retire job after
// effectiveness, so the day counts it reads are fresh, one environment after
// another.
//
// Per environment: first the step back (always, also where promotion is
// switched off since: a promoted protection keeps being watched), then,
// only where autoPromote is "kev", the organization holds the Security
// module, change control holds no changes (no approval rule, no freeze in
// force) and what the apps reported can be read, at most 20 promotions
// through the Protect action itself with confirmBlock (protect-store.ts), so
// each is recorded and audited (virtual_patch.protect) as one switched by
// hand, and audited again as virtual_patch.promote.
//
// SHIELD: virtual patching — only Edge packs are promoted (promote.ts). The
// SDK's virtual patch mode is one per app, so an app whose SDK patches the old
// rule raised to block would block every SDK patch added later with no
// monitor period: each run first steps those back to monitor
// (sdk_auto_promotion_retired), unless a person holds a block on the app's
// SDK patches (an active sdk record in block that promotion did not set).
//
// The step back is never held by change control: it lowers block to monitor,
// the direction that cannot break a request. Audited (virtual_patch.demote)
// and raised as a virtual_patch.demoted alert; the record is not promoted
// again for 30 days.

export type PromoteResult = {
	databaseConfigId: string;
	promoted: number;
	demoted: number;
	deferred: number;
	skipped?: "off" | "not_licensed" | "change_control" | "components_unavailable" | "no_candidates";
};

const DAY_MS = 86_400_000;
const contextOf = (databaseConfigId: string, projectId: string): ProtectContext => ({ databaseConfigId, projectId, userId: null, rulesCaller: null, automatic: "promote" });

type Demotable = { id: string; advisory: string; asset: string; layer: string };

/** Steps promoted protections back to monitor, audits and raises an alert for each one. Returns how many stepped back. */
export async function demoteProtections(databaseConfigId: string, projectId: string, records: Demotable[], reason: DemoteReason, now = new Date()): Promise<number> {
	if (!records.length) return 0;
	const m = getMessage();
	const ctx = contextOf(databaseConfigId, projectId);
	const place = await alertPlaceOfTenant(databaseConfigId);
	let demoted = 0;
	for (const r of records) {
		const outcome = await applyProtect(ctx, { advisory: r.advisory, asset: r.asset, layer: r.layer as "edge" | "sdk", mode: "monitor", confirmBlock: false }, now);
		if (outcome.kind !== "done") {
			consoleLog(`Known CVEs step back not applied for ${r.id}: ${outcome.kind}`);
			continue;
		}
		// An sdk protection promoted with its app's others: the first step back lowered the app's mode, so the record is set to monitor here.
		const lowered = outcome.mode !== "block" && !outcome.changed;
		await prisma.virtualPatchProtection.update({ where: { id: r.id }, data: { promotedAt: null, demotedAt: now, demotedReason: reason, ...(lowered ? { mode: "monitor", modeSince: now } : {}) } });
		demoted += 1;
		await recordAuditEvent({
			action: "virtual_patch.demote",
			category: "change",
			targetType: "app",
			targetId: r.asset,
			metadata: { tenantId: databaseConfigId, projectId, advisory: r.advisory, layer: r.layer, from: "block", to: "monitor", reason, mode: outcome.mode },
		}).catch(() => undefined);
		if (place) {
			await emitAlertEvent({
				...place,
				kind: "virtual_patch.demoted",
				severity: "warning",
				title: m.KCVE_DEMOTE_ALERT_TITLE(r.advisory, r.asset),
				body: m.KCVE_DEMOTE_ALERT_BODY(reason),
				link: "/security/known-cves",
				dedupeKey: `virtual_patch.demoted:${r.id}:${now.toISOString().slice(0, 10)}`,
				occurredAt: now,
				attributes: { advisory: r.advisory, app: r.asset, layer: r.layer, reason },
			});
		}
	}
	return demoted;
}

/**
 * Called by the decision queue (queue-store.ts) after a decision is stored:
 * an allow or dismiss on an app's SDK virtual patches steps back every
 * promoted SDK protection of that app. Never throws.
 */
export async function demoteOnDecision(databaseConfigId: string, decision: { app: string; attack: string; action: string }, now = new Date()): Promise<number> {
	try {
		if (!(FALSE_POSITIVE_ACTIONS as readonly string[]).includes(decision.action) || decision.attack !== VIRTUAL_PATCH_ATTACK) return 0;
		const records = await prisma.virtualPatchProtection.findMany({
			where: { databaseConfigId, asset: decision.app, layer: "sdk", mode: "block", retiredAt: null, promotedAt: { not: null } },
			select: { id: true, advisory: true, asset: true, layer: true },
			take: 50,
		});
		if (!records.length) return 0;
		const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } });
		if (!config?.projectId) return 0;
		return await demoteProtections(databaseConfigId, config.projectId, records, "decision", now);
	} catch (err) {
		consoleLog(`Known CVEs step back on a decision failed: ${err instanceof Error ? err.name : "error"}`);
		return 0;
	}
}

/**
 * SDK protections the old app-wide rule promoted, stepped back to monitor
 * (sdk_auto_promotion_retired). An app where a person set a block on an SDK
 * patch (an active sdk record in block, promotedAt unset) is left as it is:
 * its mode is the person's, never lowered here.
 */
export async function retireSdkPromotions(databaseConfigId: string, projectId: string, now: Date): Promise<number> {
	const blocking = await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, layer: "sdk", mode: "block", retiredAt: null },
		select: { id: true, advisory: true, asset: true, layer: true, promotedAt: true },
		take: 2000,
	});
	const heldByPerson = new Set(blocking.filter((r) => !r.promotedAt).map((r) => r.asset));
	const promoted = blocking.filter((r) => r.promotedAt && !heldByPerson.has(r.asset)).map(({ id, advisory, asset, layer }) => ({ id, advisory, asset, layer }));
	for (const app of Array.from(heldByPerson)) if (blocking.some((r) => r.asset === app && r.promotedAt)) consoleLog(`Known CVEs: promoted SDK patches kept in block on ${app}: a person set a block there`);
	return demoteProtections(databaseConfigId, projectId, promoted, "sdk_auto_promotion_retired", now);
}

/** Promoted Edge protections whose blocks came from too many clients within an hour, stepped back. */
async function demoteSpikes(databaseConfigId: string, projectId: string, now: Date): Promise<number> {
	const promoted = await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, layer: "edge", mode: "block", retiredAt: null, promotedAt: { not: null } },
		select: { id: true, advisory: true, asset: true, layer: true },
		take: 500,
	});
	if (!promoted.length) return 0;
	const { list } = await readExposuresWithLayers(databaseConfigId, now);
	const targets = statTargets(promoted, list.exposures);
	const start = new Date(now.getTime() - PROMOTE_SPIKE_HOURS * 3_600_000);
	// The Edge targets, whatever the table (the read names it).
	const probe = spikeQuery("", targets, start, now);
	if (!probe) return 0;
	let spiked: string[];
	try {
		const rows = await edgeRows(databaseConfigId, (table) => {
			const built = spikeQuery(table, targets, start, now);
			return built ? { sql: built.sql, params: built.params } : null;
		});
		spiked = spikedProtections(probe.targets, rows);
	} catch (err) {
		// Unreadable: nothing is stepped back on a guess; the next run reads again.
		consoleLog(`Known CVEs spike read failed for ${databaseConfigId}: ${err instanceof Error ? err.name : "error"}`);
		return 0;
	}
	return demoteProtections(databaseConfigId, projectId, promoted.filter((p) => spiked.includes(p.id)), "spike", now);
}

export async function promoteForEnvironment(databaseConfigId: string, organisationId: string | null, projectId: string, now = new Date()): Promise<PromoteResult> {
	const base: PromoteResult = { databaseConfigId, promoted: 0, demoted: 0, deferred: 0 };
	base.demoted = (await retireSdkPromotions(databaseConfigId, projectId, now)) + (await demoteSpikes(databaseConfigId, projectId, now));
	if ((await getAutoPromote(databaseConfigId)).mode === "off") return { ...base, skipped: "off" };
	if (!(await moduleJobGate("security").allowsConfig(databaseConfigId))) return { ...base, skipped: "not_licensed" };
	if (organisationId) {
		const control = await getChangeControl(organisationId);
		if (control.requireApproval || (control.freeze.enabled && freezeInForce(control.freeze, now))) return { ...base, skipped: "change_control" };
	}
	const records = (await prisma.virtualPatchProtection.findMany({
		// Only Edge packs are promoted (promote.ts planPromotions): sdk protections wait for per-rule SDK modes.
		where: { databaseConfigId, retiredAt: null, layer: "edge", mode: "monitor" },
		select: { id: true, advisory: true, asset: true, layer: true, mode: true, createdAt: true, modeSince: true, demotedAt: true },
		orderBy: { modeSince: "asc" },
		take: 2000,
	})) as PromoteRecord[];
	const oldEnough = now.getTime() - PROMOTE_MIN_MONITOR_DAYS * DAY_MS;
	if (!records.some((r) => r.mode === "monitor" && r.modeSince.getTime() <= oldEnough)) return { ...base, skipped: "no_candidates" };
	const { list, layers } = await readExposuresWithLayers(databaseConfigId, now);
	if (componentsUnavailable(list.unavailable)) return { ...base, skipped: "components_unavailable" };
	const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (PROMOTE_MIN_MONITOR_DAYS - 1) * DAY_MS);
	const [stats, decisions] = await Promise.all([
		prisma.virtualPatchProtectionStat.findMany({ where: { databaseConfigId, protectionId: { in: records.map((r) => r.id) }, day: { gte: since } }, select: { protectionId: true, day: true, monitored: true }, take: 40_000 }),
		prisma.raspQueueDecision.findMany({
			where: { databaseConfigId, attack: VIRTUAL_PATCH_ATTACK, action: { in: [...FALSE_POSITIVE_ACTIONS] }, undoneAt: null },
			select: { app: true, attack: true, rule: true, action: true, createdAt: true },
			take: 5000,
		}),
	]);
	// SHIELD: virtual patching — only a protection proven to see its own exploit may block (red-team/cve/store.ts).
	const { currentVerifiedKeys } = await import("@/lib/red-team/cve/store");
	const verified = await currentVerifiedKeys(databaseConfigId, list.exposures, now);
	const plan = planPromotions(
		records,
		list.exposures,
		{ appRoutes: layers.appRoutes, stats: statSignals(stats, now), decisions, excludedRuleIds: excludedRuleIdsOf(layers.waf?.exclusions, layers.stored?.set.rules), verified },
		now
	);
	const result = { ...base, deferred: plan.deferred };
	const ctx = contextOf(databaseConfigId, projectId);
	for (const item of plan.items) {
		const outcome = await applyProtect(ctx, { advisory: item.advisory, asset: item.asset, layer: item.layer, mode: "block", confirmBlock: true }, now);
		if (outcome.kind !== "done" || !outcome.changed) continue;
		await prisma.virtualPatchProtection.update({ where: { id: item.id }, data: { promotedAt: now } });
		result.promoted += 1;
		await recordAuditEvent({
			action: "virtual_patch.promote",
			category: "change",
			targetType: "app",
			targetId: item.asset,
			metadata: { tenantId: databaseConfigId, projectId, advisory: item.advisory, layer: item.layer, from: "monitor", to: "block", mode: outcome.mode, policy: "kev" },
		}).catch(() => undefined);
	}
	return result;
}

/** Every environment with protections in force, one after another; one failing does not stop the rest. */
export async function promoteForAll(now = new Date()) {
	const rows = await prisma.virtualPatchProtection.findMany({ where: { retiredAt: null, layer: { in: [...PROMOTE_LAYERS] } }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: 5000 });
	const ids = rows.map((r) => r.databaseConfigId).filter(isValidTenantId);
	if (!ids.length) return { environments: 0, promoted: 0, demoted: 0, deferred: 0, failed: 0 };
	const configs = await prisma.databaseConfig.findMany({ where: { id: { in: ids } }, select: { id: true, projectId: true, project: { select: { organisationId: true } } } });
	const out = { environments: 0, promoted: 0, demoted: 0, deferred: 0, failed: 0 };
	for (const c of configs) {
		if (!c.projectId) continue;
		out.environments += 1;
		try {
			const r = await promoteForEnvironment(c.id, c.project?.organisationId ?? null, c.projectId, now);
			out.promoted += r.promoted;
			out.demoted += r.demoted;
			out.deferred += r.deferred;
		} catch (err) {
			consoleLog(`Known CVEs promotion failed for ${c.id}: ${err instanceof Error ? err.name : "error"}`);
			out.failed += 1;
		}
	}
	return out;
}
