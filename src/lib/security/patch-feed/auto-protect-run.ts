import prisma from "@/lib/prisma";
import { moduleJobGate } from "@/lib/modules/jobs";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { freezeInForce } from "@/lib/platform/change-control/types";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getAutoPatch } from "@/lib/security/rasp/defaults";
import { consoleLog } from "@/utils/log";
import { planAutoProtect } from "./auto-protect";
import { componentsUnavailable, readExposuresWithLayers } from "./exposure-read";
import { applyProtect, recordSdkBlockFound } from "./protect-store";

// SHIELD: virtual patching — automatic protection, the scheduled run
// (auto-protect.ts decides). It runs right after auto-retire in the same job,
// so a class retired with one resolved CVE is switched back on at once for
// the app's other CVEs that still need it.
//
// Per environment: only where automatic protection is on (the default,
// monitor), the organization holds the Security module, change control holds
// no changes, and what the apps reported can be read. Each protection goes
// through the Protect action itself (protect-store.ts), so it is recorded,
// audited (virtual_patch.protect, no user) and later retired exactly like one
// switched on by hand. Always monitor: nothing here ever blocks. SHIELD:
// virtual patching — except that an SDK patch on an app whose SDK patch mode a
// person already set to block blocks at once (the mode is one per app): it is
// recorded as block, its real state, and audited so; the block is not lowered.

export type AutoProtectResult = {
	databaseConfigId: string;
	protected: number;
	deferred: number;
	missing: { notBehindEdge: number; noSdk: number };
	/** SHIELD: virtual patching — SDK patches recorded as block: the app's SDK patch mode was already block, set by a person. */
	recordedBlock: number;
	skipped?: "off" | "not_licensed" | "components_unavailable" | "change_control";
};

export async function autoProtectForEnvironment(databaseConfigId: string, organisationId: string | null, projectId: string, now = new Date()): Promise<AutoProtectResult> {
	const base: AutoProtectResult = { databaseConfigId, protected: 0, deferred: 0, missing: { notBehindEdge: 0, noSdk: 0 }, recordedBlock: 0 };
	if ((await getAutoPatch(databaseConfigId)).mode === "off") return { ...base, skipped: "off" };
	if (!(await moduleJobGate("security").allowsConfig(databaseConfigId))) return { ...base, skipped: "not_licensed" };
	if (organisationId) {
		const control = await getChangeControl(organisationId);
		if (control.requireApproval || (control.freeze.enabled && freezeInForce(control.freeze, now))) return { ...base, skipped: "change_control" };
	}
	const { list, layers } = await readExposuresWithLayers(databaseConfigId, now);
	if (componentsUnavailable(list.unavailable)) return { ...base, skipped: "components_unavailable" };
	const plan = planAutoProtect(list.exposures, layers.appRoutes);
	const result = { ...base, deferred: plan.deferred, missing: { notBehindEdge: plan.missing.notBehindEdge.length, noSdk: plan.missing.noSdk.length } };
	if ((!plan.items.length && !plan.sdkBlocking.length) || !layers.rasp) return result;
	const ctx = { databaseConfigId, projectId, userId: null, rulesCaller: null };
	for (const item of plan.items) {
		const outcome = await applyProtect(ctx, { ...item, mode: "monitor", confirmBlock: false }, now);
		if (outcome.kind === "done" && outcome.changed) result.protected += 1;
	}
	if (plan.sdkBlocking.length) {
		// SHIELD: virtual patching — an app whose SDK block the old automatic promotion set is not a person's block: the
		// promotion run steps it back to monitor (promote-run.ts retireSdkPromotions), so nothing is recorded as block there.
		const promoted = await prisma.virtualPatchProtection.findMany({
			where: { databaseConfigId, layer: "sdk", mode: "block", retiredAt: null, promotedAt: { not: null }, asset: { in: Array.from(new Set(plan.sdkBlocking.map((b) => b.asset))) } },
			select: { asset: true },
			take: 2000,
		});
		const autoPromoted = new Set(promoted.map((p) => p.asset));
		const rasp = layers.rasp;
		for (const b of plan.sdkBlocking) {
			if (autoPromoted.has(b.asset)) continue;
			await recordSdkBlockFound(ctx, b, rasp.own(b.asset).attacks.virtual_patch ?? null, now);
			result.recordedBlock += 1;
		}
	}
	return result;
}

/** Every environment with a project; one environment failing does not stop the rest. */
export async function autoProtectForAll(now = new Date()) {
	const configs = await prisma.databaseConfig.findMany({ select: { id: true, projectId: true, project: { select: { organisationId: true } } }, take: 2000 });
	const results: (AutoProtectResult | { databaseConfigId: string; error: string })[] = [];
	for (const c of configs) {
		if (!c.projectId || !isValidTenantId(c.id)) continue;
		try {
			results.push(await autoProtectForEnvironment(c.id, c.project?.organisationId ?? null, c.projectId, now));
		} catch (err) {
			consoleLog(`Known CVEs auto-protect failed for ${c.id}: ${err instanceof Error ? err.name : "error"}`);
			results.push({ databaseConfigId: c.id, error: "failed" });
		}
	}
	const ok = results.filter((r): r is AutoProtectResult => !("error" in r));
	return { environments: results.length, protected: ok.reduce((n, r) => n + r.protected, 0), deferred: ok.reduce((n, r) => n + r.deferred, 0), failed: results.length - ok.length };
}
