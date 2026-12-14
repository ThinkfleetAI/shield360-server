import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import { CONTAINMENT_LAYER, type ContainmentMode } from "./containment";
import { containmentPreviousOf } from "./containment-protect";

// SHIELD: virtual patching, OS layer — auto-retire of runtime containment
// switched on from Known CVEs. Per asset, not per exposure: a record retires
// once its host or workload no longer runs the vulnerable OS package (the
// fixed version is reported, or the vulnerable one has not been for 7 days;
// exposure.ts), or the advisory no longer matches at all. The target's
// containment goes back to what it was before this screen switched it on
// only when no other open exposure's record still holds it, and only while
// its mode is still one this screen set. Called by retire-run.ts after its
// change-control check.

export type ContainmentRecord = { id: string; advisory: string; asset: string; mode: string; previous: unknown; createdAt: Date };

/** The containment records whose asset is no longer affected by their advisory. */
export function containmentRecordsToRetire(exposures: Exposure[], records: ContainmentRecord[]): ContainmentRecord[] {
	const byAdvisory = new Map(exposures.map((e) => [e.advisory, e]));
	return records.filter((r) => {
		const asset = byAdvisory.get(r.advisory)?.assets.find((a) => a.name === r.asset);
		return !asset || asset.status !== "affected";
	});
}

/**
 * The target's mode after its last records retire: what was there before the
 * first of them, while the mode is still one of theirs; null to leave it.
 */
export function containmentModeAfter(current: ContainmentMode, retiring: ContainmentRecord[], staying: ContainmentRecord[]): ContainmentMode | null {
	if (staying.length || !retiring.length) return null;
	if (!retiring.some((r) => r.mode === current)) return null;
	const first = [...retiring].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
	const before = containmentPreviousOf(first.previous).mode;
	return before === current ? null : before;
}

export type ContainmentRetireResult = { retired: number; turnedOff: number };

/** Retires what is resolved and switches each target back; audited (virtual_patch.retire). */
export async function retireContainment(databaseConfigId: string, exposures: Exposure[], now = new Date()): Promise<ContainmentRetireResult> {
	const records = (await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, layer: CONTAINMENT_LAYER, retiredAt: null },
		select: { id: true, advisory: true, asset: true, mode: true, previous: true, createdAt: true },
		take: 2000,
	})) as ContainmentRecord[];
	const retiring = containmentRecordsToRetire(exposures, records);
	if (!retiring.length) return { retired: 0, turnedOff: 0 };
	let turnedOff = 0;
	for (const asset of Array.from(new Set(retiring.map((r) => r.asset)))) {
		const mine = retiring.filter((r) => r.asset === asset);
		const staying = records.filter((r) => r.asset === asset && !retiring.includes(r));
		// Read here, not through containment-store.ts: the scheduled retire needs no ClickHouse client.
		const row = await prisma.containmentPolicy.findUnique({ where: { databaseConfigId_target: { databaseConfigId, target: asset } }, select: { id: true, mode: true } });
		const policy = row ? { id: row.id, mode: (row.mode === "monitor" || row.mode === "block" ? row.mode : "off") as ContainmentMode } : null;
		const next = policy ? containmentModeAfter(policy.mode, mine, staying) : null;
		if (policy && next !== null) {
			await prisma.containmentPolicy.update({ where: { id: policy.id }, data: { mode: next } });
			turnedOff += 1;
		}
		for (const r of mine) {
			await prisma.virtualPatchProtection.update({ where: { id: r.id }, data: { retiredAt: now, retiredReason: next !== null ? "resolved" : staying.length ? "still_needed" : "changed_elsewhere" } });
			await recordAuditEvent({
				action: "virtual_patch.retire",
				category: "change",
				targetType: "workload",
				targetId: r.asset,
				metadata: { tenantId: databaseConfigId, advisory: r.advisory, layer: CONTAINMENT_LAYER, mode: r.mode, turnedOff: next !== null, modeAfter: next ?? policy?.mode ?? "off", reason: "resolved" },
			}).catch(() => undefined);
		}
	}
	return { retired: retiring.length, turnedOff };
}
