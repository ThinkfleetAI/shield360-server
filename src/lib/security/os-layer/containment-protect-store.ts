import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { readExposures } from "@/lib/security/patch-feed/exposure-read";
import { CONTAINMENT_LAYER, DEFAULT_LEARNING_HOURS, type AllowEdit, type ContainmentMode } from "./containment";
import { planContainment, type ContainmentPlan, type ContainmentProtectInput, type ContainmentRefusal } from "./containment-protect";
import { readPolicy } from "./containment-store";
import { isOsAsset } from "./os-layer";

// SHIELD: virtual patching, OS layer — "Protect" with runtime containment,
// written (containment-protect.ts plans). The target's ContainmentPolicy
// row holds the mode the environment's controllers get on their next poll;
// a VirtualPatchProtection record (layer "containment") per advisory and
// asset says this screen holds it on, so only that is ever switched off from
// here or by retire. Every change is audited (virtual_patch.protect, and
// virtual_patch.containment_allow for allow-list edits).

export type ContainmentOutcome =
	| { kind: "refused"; reason: ContainmentRefusal }
	| { kind: "not_affected" }
	| { kind: "done"; changed: boolean; mode: ContainmentMode; viaFlow: boolean; learnUntil: string | null };

export type ContainmentContext = { databaseConfigId: string; projectId: string; userId: string | null };

type RecordRow = { id: string; mode: string; previous: unknown; retiredAt: Date | null };

const scope = (ctx: ContainmentContext, input: Pick<ContainmentProtectInput, "advisory" | "asset">) => ({
	databaseConfigId_advisory_asset_layer: { databaseConfigId: ctx.databaseConfigId, advisory: input.advisory, asset: input.asset, layer: CONTAINMENT_LAYER },
});

async function audit(ctx: ContainmentContext, action: string, target: string, metadata: Record<string, unknown>) {
	await recordAuditEvent({ action, category: "change", targetType: "workload", targetId: target, metadata: { tenantId: ctx.databaseConfigId, projectId: ctx.projectId, ...metadata } }).catch(() => undefined);
}

/** Applies a containment protect request for the current environment. */
export async function applyContainmentProtect(ctx: ContainmentContext, input: ContainmentProtectInput, now = new Date()): Promise<ContainmentOutcome> {
	const list = await readExposures(ctx.databaseConfigId, now);
	const exposure = list.exposures.find((e) => e.advisory === input.advisory);
	const asset = exposure?.assets.find((a) => a.name === input.asset && isOsAsset(a));
	if (!exposure || !asset) return { kind: "not_affected" };

	const policy = await readPolicy(ctx.databaseConfigId, input.asset);
	const current: ContainmentMode = policy?.mode ?? "off";
	const row = (await prisma.virtualPatchProtection.findUnique({ where: scope(ctx, input) })) as RecordRow | null;
	const record = row && !row.retiredAt && (row.mode === "monitor" || row.mode === "block") ? { mode: row.mode as "monitor" | "block", previous: row.previous } : null;
	const others = (await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId: ctx.databaseConfigId, asset: input.asset, layer: CONTAINMENT_LAYER, retiredAt: null, NOT: { advisory: input.advisory } },
		select: { previous: true },
		orderBy: { createdAt: "asc" },
		take: 200,
	})) as { previous: unknown }[];

	const plan: ContainmentPlan = planContainment({ current, record, others }, input.mode, input.confirmBlock);
	const learnUntilOf = (p: { learnUntil: Date | null } | null) => (p?.learnUntil ? p.learnUntil.toISOString() : null);
	switch (plan.kind) {
		case "refuse":
			return { kind: "refused", reason: plan.reason };
		case "none":
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record, learnUntil: learnUntilOf(policy) };
		case "retire":
			await prisma.virtualPatchProtection.update({ where: scope(ctx, input), data: { retiredAt: now, retiredReason: plan.reason } });
			await audit(ctx, "virtual_patch.protect", input.asset, { advisory: input.advisory, layer: CONTAINMENT_LAYER, requested: input.mode, changed: false, retired: true, reason: plan.reason });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: false, learnUntil: learnUntilOf(policy) };
		case "record":
			await keepRecord(ctx, input, plan.record);
			await audit(ctx, "virtual_patch.protect", input.asset, { advisory: input.advisory, layer: CONTAINMENT_LAYER, requested: input.mode, changed: false, held: true });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: true, learnUntil: learnUntilOf(policy) };
		case "write": {
			const hours = policy?.learningHours ?? DEFAULT_LEARNING_HOURS;
			const learnUntil = plan.startLearning ? new Date(now.getTime() + hours * 3_600_000) : (policy?.learnUntil ?? null);
			await prisma.containmentPolicy.upsert({
				where: { databaseConfigId_target: { databaseConfigId: ctx.databaseConfigId, target: input.asset } },
				create: { databaseConfigId: ctx.databaseConfigId, target: input.asset, mode: plan.mode, learnUntil, enabledByUserId: ctx.userId },
				update: { mode: plan.mode, learnUntil, ...(plan.mode !== "off" ? { enabledByUserId: ctx.userId } : {}) },
			});
			if (plan.record === "retire") await prisma.virtualPatchProtection.update({ where: scope(ctx, input), data: { retiredAt: now, retiredReason: "off" } });
			else await keepRecord(ctx, input, plan.record);
			await audit(ctx, "virtual_patch.protect", input.asset, {
				advisory: input.advisory,
				layer: CONTAINMENT_LAYER,
				requested: input.mode,
				changed: true,
				modeBefore: current,
				modeAfter: plan.mode,
				learnUntil: learnUntil ? learnUntil.toISOString() : null,
				retired: plan.record === "retire",
			});
			return { kind: "done", changed: true, mode: plan.mode, viaFlow: plan.record !== "retire", learnUntil: learnUntil ? learnUntil.toISOString() : null };
		}
	}
}

async function keepRecord(ctx: ContainmentContext, input: Pick<ContainmentProtectInput, "advisory" | "asset">, record: { mode: "monitor" | "block"; previous: unknown }) {
	const data = { mode: record.mode, previous: record.previous as object, enabledByUserId: ctx.userId, retiredAt: null, retiredReason: null };
	await prisma.virtualPatchProtection.upsert({
		where: scope(ctx, input),
		create: { databaseConfigId: ctx.databaseConfigId, advisory: input.advisory, asset: input.asset, layer: CONTAINMENT_LAYER, ...data },
		update: data,
	});
}

/** Replaces a target's allow lists (and learning period length). A target with no policy gets one, off. */
export async function setContainmentAllow(ctx: ContainmentContext, edit: AllowEdit): Promise<void> {
	const before = await readPolicy(ctx.databaseConfigId, edit.target);
	await prisma.containmentPolicy.upsert({
		where: { databaseConfigId_target: { databaseConfigId: ctx.databaseConfigId, target: edit.target } },
		create: { databaseConfigId: ctx.databaseConfigId, target: edit.target, allow: edit.allow, ...(edit.learningHours !== undefined ? { learningHours: edit.learningHours } : {}) },
		update: { allow: edit.allow, ...(edit.learningHours !== undefined ? { learningHours: edit.learningHours } : {}) },
	});
	await audit(ctx, "virtual_patch.containment_allow", edit.target, {
		// Counts, not the entries: paths and addresses are configuration, but the audit record stays small.
		execBefore: before?.allow.exec.length ?? 0,
		execAfter: edit.allow.exec.length,
		writeAfter: edit.allow.write.length,
		hostsAfter: edit.allow.hosts.length,
		protectedAfter: edit.allow.protectedPaths.length,
		learningHours: edit.learningHours ?? before?.learningHours ?? DEFAULT_LEARNING_HOURS,
	});
}
