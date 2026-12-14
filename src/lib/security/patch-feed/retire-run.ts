import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { freezeInForce } from "@/lib/platform/change-control/types";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { saveRaspSettings } from "@/lib/security/rasp/settings";
import { saveRuleSet, StaleRuleSetError } from "@/lib/security/rules/store";
import { consoleLog } from "@/utils/log";
import { componentsUnavailable, readExposuresWithLayers } from "./exposure-read";
import { GENERIC_SDK_LAYER, LIMITS_LAYER, SDK_GUARD_LAYER } from "./exposure";
import { classRetirement, edgeRetirement, guardRetirement, limitsRetirement, recordsToRetire, sdkRetirement, type ActiveRecord } from "./retire";
// SHIELD: per-route request limits.
import { getEdgeSettings, saveEdgeSettings } from "@/lib/platform/edge/store";
import type { RaspSettings } from "@/lib/security/rasp/types";
// SHIELD: virtual patching, OS layer — containment records retire per asset.
import { CONTAINMENT_LAYER } from "@/lib/security/os-layer/containment";
import { containmentRecordsToRetire, retireContainment } from "@/lib/security/os-layer/containment-retire";

// SHIELD: virtual patching — auto-retire, the scheduled run (retire.ts
// decides). Per environment with protections this screen switched on: read
// the exposures; for each resolved one, retire its records and switch back
// what is still as this screen wrote it — Edge packs in one new rule set
// version, each app's SDK mode in its RASP settings — each audited
// (virtual_patch.retire, with whether it turned anything off).
//
// Nothing is switched off while the organization's change control holds
// changes (a freeze in force, or approval required): the records wait for a
// later run. Nothing is decided when what the apps reported cannot be read.

export type RetireResult = { databaseConfigId: string; retired: number; turnedOff: number; skipped?: "no_records" | "components_unavailable" | "settings_unavailable" | "change_control" | "stale" };

export async function retireForEnvironment(databaseConfigId: string, organisationId: string | null, now = new Date()): Promise<RetireResult> {
	const records = (await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, retiredAt: null },
		select: { id: true, advisory: true, asset: true, layer: true, mode: true, previous: true },
		take: 2000,
	})) as ActiveRecord[];
	const base = { databaseConfigId, retired: 0, turnedOff: 0 };
	if (!records.length) return { ...base, skipped: "no_records" };
	const { list, layers } = await readExposuresWithLayers(databaseConfigId, now);
	if (componentsUnavailable(list.unavailable)) return { ...base, skipped: "components_unavailable" };
	const retiring = recordsToRetire(list.exposures, records.filter((r) => r.layer !== CONTAINMENT_LAYER));
	const containmentDue = containmentRecordsToRetire(
		list.exposures,
		records.filter((r) => r.layer === CONTAINMENT_LAYER).map((r) => ({ ...r, createdAt: new Date(0) }))
	).length;
	if (!retiring.length && !containmentDue) return base;
	if (organisationId) {
		const control = await getChangeControl(organisationId);
		if (control.requireApproval || (control.freeze.enabled && freezeInForce(control.freeze, now))) return { ...base, skipped: "change_control" };
	}
	const retiringEdge = retiring.filter((r) => r.layer === "edge");
	const retiringSdk = retiring.filter((r) => r.layer === "sdk");
	const retiringClass = retiring.filter((r) => r.layer === GENERIC_SDK_LAYER);
	// SHIELD: per-route request limits.
	const retiringLimits = retiring.filter((r) => r.layer === LIMITS_LAYER);
	// SHIELD: CVE function guards.
	const retiringGuard = retiring.filter((r) => r.layer === SDK_GUARD_LAYER);
	if ((retiringEdge.length && (!layers.stored || !layers.waf)) || ((retiringSdk.length || retiringClass.length || retiringGuard.length) && !layers.rasp) || (retiringLimits.length && !layers.waf))
		return { ...base, skipped: "settings_unavailable" };
	const contained = containmentDue ? await retireContainment(databaseConfigId, list.exposures, now) : { retired: 0, turnedOff: 0 };
	const m = getMessage();
	const turnedOff: Record<string, boolean> = {};

	if (retiringEdge.length && layers.stored && layers.waf) {
		const staying = records.filter((r) => !retiring.includes(r));
		const plan = edgeRetirement(layers.stored.set.groups.packs, layers.waf.rulePacks, retiringEdge, staying, layers.stored.set.groups.packModes ?? {});
		if (plan.changed) {
			const stored = layers.stored;
			// SHIELD: virtual patching — pack modes go back with the packs.
			const groups = { ...stored.set.groups };
			delete groups.packModes;
			try {
				await saveRuleSet(databaseConfigId, { ...stored.set, groups: { ...groups, packs: plan.overrides, ...(Object.keys(plan.modes).length ? { packModes: plan.modes } : {}) } }, stored.appRoutes, {
					userId: null,
					change: "updated",
					source: "direct",
					comment: m.KCVE_RETIRE_COMMENT(retiringEdge.map((r) => r.advisory).filter((a, i, all) => all.indexOf(a) === i).join(", ")),
					baseHash: stored.hash,
				});
			} catch (err) {
				// Someone saved meanwhile: the next run decides again on what is there then.
				if (err instanceof StaleRuleSetError) return { ...base, skipped: "stale" };
				throw err;
			}
		}
		Object.assign(turnedOff, plan.turnedOff);
	}

	if (retiringSdk.length && layers.rasp) {
		const rasp = layers.rasp;
		for (const r of retiringSdk) {
			const own = rasp.own(r.asset);
			const plan = sdkRetirement(r, own.attacks.virtual_patch ?? null);
			turnedOff[r.id] = plan.write;
			if (!plan.write) continue;
			const attacks = { ...own.attacks };
			if (plan.attack === null) delete attacks.virtual_patch;
			else attacks.virtual_patch = plan.attack;
			await saveRaspSettings(databaseConfigId, { ...own, attacks }, null);
		}
	}

	// SHIELD: generic protection — each app's attack classes, in record order; a later record of the same app sees what an earlier one wrote.
	if (retiringClass.length && layers.rasp) {
		const rasp = layers.rasp;
		const staying = records.filter((r) => !retiring.includes(r));
		const current = new Map<string, RaspSettings>();
		for (const r of retiringClass) {
			const own = current.get(r.asset) ?? rasp.own(r.asset);
			const plan = classRetirement(r, own.attacks, staying);
			turnedOff[r.id] = plan.write;
			if (!plan.write) continue;
			const attacks = { ...own.attacks };
			for (const [t, m] of Object.entries(plan.attacks) as [keyof typeof attacks, (typeof attacks)[keyof typeof attacks] | null][]) {
				if (m === null || m === undefined) delete attacks[t];
				else attacks[t] = m;
			}
			const next = { ...own, attacks };
			const saved = await saveRaspSettings(databaseConfigId, next, null);
			current.set(r.asset, saved?.after ?? next);
		}
	}

	// SHIELD: per-route request limits — each route's limits back as they were, on the settings as they are now.
	if (retiringLimits.length) {
		const fresh = await getEdgeSettings(databaseConfigId);
		const staying = records.filter((r) => !retiring.includes(r));
		const plan = limitsRetirement(fresh.waf.limits ?? {}, retiringLimits, staying);
		if (plan.changed) {
			const waf = { ...fresh.waf };
			delete waf.limits;
			await saveEdgeSettings(databaseConfigId, null, { waf: Object.keys(plan.limits).length ? { ...waf, limits: plan.limits } : waf });
		}
		Object.assign(turnedOff, plan.turnedOff);
	}

	// SHIELD: CVE function guards — the guards stop with the record; the virtual_patch mode goes back only where this record raised it and nothing staying needs it.
	if (retiringGuard.length && layers.rasp) {
		const rasp = layers.rasp;
		const staying = records.filter((r) => !retiring.includes(r));
		const current = new Map<string, RaspSettings>();
		for (const r of retiringGuard) {
			const own = current.get(r.asset) ?? rasp.own(r.asset);
			// Records of the same app retired before this one no longer hold the mode; those after it still do until their turn.
			const plan = guardRetirement(r, own.attacks.virtual_patch ?? null, [...staying, ...retiringGuard.slice(retiringGuard.indexOf(r) + 1)]);
			turnedOff[r.id] = true;
			if (!plan.write) continue;
			const attacks = { ...own.attacks };
			if (plan.attack === null) delete attacks.virtual_patch;
			else attacks.virtual_patch = plan.attack;
			const next = { ...own, attacks };
			const saved = await saveRaspSettings(databaseConfigId, next, null);
			current.set(r.asset, saved?.after ?? next);
		}
	}

	for (const r of retiring) {
		await prisma.virtualPatchProtection.update({ where: { id: r.id }, data: { retiredAt: now, retiredReason: turnedOff[r.id] ? "resolved" : "changed_elsewhere" } });
		await recordAuditEvent({
			action: "virtual_patch.retire",
			category: "change",
			targetType: "app",
			targetId: r.asset,
			metadata: { tenantId: databaseConfigId, advisory: r.advisory, layer: r.layer, mode: r.mode, turnedOff: !!turnedOff[r.id], reason: "resolved" },
		}).catch(() => undefined);
	}
	return { ...base, retired: retiring.length + contained.retired, turnedOff: Object.values(turnedOff).filter(Boolean).length + contained.turnedOff };
}

/** Every environment with protections in force; one environment failing does not stop the rest. */
export async function retireForAll(now = new Date()) {
	const rows = await prisma.virtualPatchProtection.findMany({ where: { retiredAt: null }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: 5000 });
	const results: (RetireResult | { databaseConfigId: string; error: string })[] = [];
	for (const { databaseConfigId } of rows) {
		if (!isValidTenantId(databaseConfigId)) continue;
		try {
			const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
			if (!config) continue;
			results.push(await retireForEnvironment(databaseConfigId, config.project?.organisationId ?? null, now));
		} catch (err) {
			consoleLog(`Known CVEs retire failed for ${databaseConfigId}: ${err instanceof Error ? err.name : "error"}`);
			results.push({ databaseConfigId, error: "failed" });
		}
	}
	const ok = results.filter((r): r is RetireResult => !("error" in r));
	return {
		environments: results.length,
		retired: ok.reduce((n, r) => n + r.retired, 0),
		turnedOff: ok.reduce((n, r) => n + r.turnedOff, 0),
		failed: results.length - ok.length,
	};
}
