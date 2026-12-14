import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import { saveRaspSettings } from "@/lib/security/rasp/settings";
import type { RaspSettings } from "@/lib/security/rasp/types";
import { commitRuleSet, type RulesCaller } from "@/lib/security/rules/http";
import { saveRuleSet, StaleRuleSetError } from "@/lib/security/rules/store";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { wafModeOn } from "@/lib/security/rules/compile";
import type { RaspAttackType } from "@/lib/security/rasp/types";
import { GENERIC_SDK_LAYER, LIMITS_LAYER, routesMode, sdkClassesMode, sdkCovers, SDK_GUARD_LAYER, type Exposure, type ExposureAsset, type LayerMode } from "./exposure";
// SHIELD: per-route request limits.
import { getEdgeSettings, saveEdgeSettings } from "@/lib/platform/edge/store";
import { readRouteBodyP99, suggestedLimit } from "./edge-limits";
import { describeLimits, limitsWriteChanges, planEdgeLimits, planEdgeLimitsOff, type LimitsState } from "./protect-limits";
// SHIELD: CVE function guards.
import { guardsForPackage } from "./guards";
import { activeFlows, attackModeOf, readExposuresWithLayers, sdkModeOf, type FlowRow, type Layers } from "./exposure-read";
import { edgePreviousOf, edgeWriteChanges, guardPreviousOf, planEdge, planEdgeOff, planSdk, planSdkClass, planSdkGuard, type ClassState, type EdgeState, type GuardState, type Plan, type ProtectInput, type Refusal, type SdkState } from "./protect";

// SHIELD: virtual patching — "Protect" on the Known CVEs screen, written
// through the mechanisms that already own each setting (protect.ts says what
// each layer means):
//
//   edge  a new version of the environment's rule set with the pack override
//         (commitRuleSet: the Rules page's own save, so guardrails, change
//         control — freeze 423, comment 400, approval 202 — and its audit
//         record all apply as they do there)
//   sdk   the app's RASP settings (saveRaspSettings, as the RASP settings
//         route writes them), after the same freeze and comment check
//   sdk_class  SHIELD: generic protection — the same RASP settings write, for
//         the advisory's attack classes (protect.ts planSdkClass)
//   sdk_guard  SHIELD: CVE function guards — the record itself, holding the
//         guards the app's signed config carries while it is in force
//         (guard-delivery.ts), and the virtual_patch mode raised to monitor
//         when it is off (protect.ts planSdkGuard)
//
// A protection switched on here is recorded (virtual_patch_protections), so
// only it is ever switched off from here or by retire. An Edge change that
// goes for approval records nothing: once approved it is a protection like any
// other, set elsewhere. Every change is audited (virtual_patch.protect).

export type ProtectOutcome =
	| { kind: "response"; response: Response }
	| { kind: "refused"; reason: Refusal }
	| { kind: "not_affected" }
	| { kind: "unavailable" }
	| { kind: "done"; changed: boolean; mode: LayerMode; viaFlow: boolean };

export type ProtectContext = {
	databaseConfigId: string;
	projectId: string;
	userId: string | null;
	/** Needed for the Edge layer (the rule set save). */
	rulesCaller: RulesCaller | null;
	/** SHIELD: virtual patching — the scheduled promotion (promote-run.ts): may raise an Edge pack to block without a rules caller. */
	automatic?: "promote";
};

type RecordRow = { id: string; mode: string; previous: unknown; retiredAt: Date | null };
const asRecord = (r: RecordRow | null) => (r && !r.retiredAt && (r.mode === "monitor" || r.mode === "block") ? { mode: r.mode as "monitor" | "block", previous: r.previous } : null);

function scopeWhere(ctx: ProtectContext, input: ProtectInput) {
	return { databaseConfigId_advisory_asset_layer: { databaseConfigId: ctx.databaseConfigId, advisory: input.advisory, asset: input.asset, layer: input.layer } };
}

async function keepRecord(ctx: ProtectContext, input: ProtectInput, record: { mode: "monitor" | "block"; previous: unknown }, current: { mode: string } | null, now = new Date()) {
	// SHIELD: virtual patching — promotion: a new mode (or a record back in force) starts its clock again and is no longer a promotion (promote.ts).
	const sameMode = !!current && current.mode === record.mode;
	const data = { mode: record.mode, previous: record.previous as object, enabledByUserId: ctx.userId, retiredAt: null, retiredReason: null, ...(sameMode ? {} : { modeSince: now, promotedAt: null }) };
	await prisma.virtualPatchProtection.upsert({
		where: scopeWhere(ctx, input),
		create: { databaseConfigId: ctx.databaseConfigId, advisory: input.advisory, asset: input.asset, layer: input.layer, ...data },
		update: data,
	});
}

async function retireRecord(ctx: ProtectContext, input: ProtectInput, reason: "off" | "changed_elsewhere" | "still_needed", now: Date) {
	await prisma.virtualPatchProtection.update({ where: scopeWhere(ctx, input), data: { retiredAt: now, retiredReason: reason } });
}

async function audit(ctx: ProtectContext, input: ProtectInput, detail: Record<string, unknown>) {
	await recordAuditEvent({
		action: "virtual_patch.protect",
		category: "change",
		targetType: "app",
		targetId: input.asset,
		metadata: { tenantId: ctx.databaseConfigId, projectId: ctx.projectId, advisory: input.advisory, layer: input.layer, requested: input.mode, ...detail },
	}).catch(() => undefined);
}

/** The Edge state of one app for one advisory, from the layers read. */
export function edgeStateFor(exposure: Exposure, asset: ExposureAsset, layers: Layers, record: EdgeState["record"], others: EdgeState["others"]): EdgeState | null {
	if (!layers.stored || !layers.waf) return null;
	const waf = layers.waf;
	const routes = layers.appRoutes[asset.name] ?? [];
	return {
		packIds: exposure.protections.edge.map((p) => p.id),
		rulePacks: waf.rulePacks,
		overrides: layers.stored.set.groups.packs,
		// SHIELD: virtual patching — pack modes.
		modes: layers.stored.set.groups.packModes ?? {},
		routesMode: routes.length ? routesMode(routes, (route) => wafModeOn(waf, route)) : null,
		record,
		others,
	};
}

export function sdkStateFor(exposure: Exposure, asset: ExposureAsset, layers: Layers, record: SdkState["record"]): SdkState | null {
	if (!layers.rasp) return null;
	const own = layers.rasp.own(asset.name);
	const effective = layers.rasp.effective(asset.name);
	return { hasPatch: exposure.protections.sdk.length > 0, own: own.attacks.virtual_patch ?? null, effective: sdkModeOf(effective), off: !effective.enabled || effective.killSwitch, record };
}

function refusedOrNone<W>(plan: Plan<W>): ProtectOutcome | null {
	if (plan.kind === "refuse") return { kind: "refused", reason: plan.reason };
	return null;
}

/** SHIELD: generic protection — the SDK class state of one app for one advisory, from the layers read. */
export function classStateFor(exposure: Exposure, asset: ExposureAsset, layers: Layers, record: ClassState["record"], others: FlowRow[]): ClassState | null {
	if (!layers.rasp) return null;
	const own = layers.rasp.own(asset.name);
	const effective = layers.rasp.effective(asset.name);
	return {
		classes: exposure.generic?.sdk ?? [],
		reports: sdkCovers(asset),
		own: { ...own.attacks },
		effective: (t) => attackModeOf(effective, t),
		off: !effective.enabled || effective.killSwitch,
		record,
		// Only this app's records in this environment (activeFlows is scoped to it), never this advisory's own.
		others: others
			.filter((f) => f.layer === GENERIC_SDK_LAYER && f.asset === asset.name && f.advisory !== exposure.advisory && (f.mode === "monitor" || f.mode === "block"))
			.map((f) => ({ mode: f.mode as "monitor" | "block", previous: f.previous })),
	};
}

async function applyClassProtect(ctx: ProtectContext, input: ProtectInput, exposure: Exposure, asset: ExposureAsset, layers: Layers, record: ClassState["record"], now: Date): Promise<ProtectOutcome> {
	const state = classStateFor(exposure, asset, layers, record, await activeFlows(ctx.databaseConfigId));
	if (!state || !layers.rasp) return { kind: "unavailable" };
	const plan = planSdkClass(state, input.mode, input.confirmBlock);
	const refused = refusedOrNone(plan);
	if (refused) return refused;
	const classes = state.classes.join(",");
	if (plan.kind === "none") {
		if (input.mode === "off" && record) {
			await retireRecord(ctx, input, state.others.length ? "still_needed" : "changed_elsewhere", now);
			await audit(ctx, input, { changed: false, retired: true, classes });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: false };
		}
		return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record };
	}
	if (plan.kind !== "write") return { kind: "unavailable" };
	const own = layers.rasp.own(input.asset);
	const changes = Object.entries(plan.write.attacks) as [RaspAttackType, LayerMode | null][];
	let mode = plan.mode;
	let before: Partial<Record<RaspAttackType, LayerMode>> = own.attacks;
	let afterAttacks: Partial<Record<RaspAttackType, LayerMode>> = own.attacks;
	if (changes.length) {
		const attacks = { ...own.attacks };
		for (const [t, m] of changes) {
			if (m === null) delete attacks[t];
			else attacks[t] = m;
		}
		const saved = await saveRaspSettings(ctx.databaseConfigId, { ...own, attacks }, ctx.userId);
		before = saved.before?.attacks ?? {};
		afterAttacks = saved.after.attacks;
		const effective = layers.rasp.apply(saved.after);
		mode = state.classes.length ? sdkClassesModeOf(state.classes, effective) : mode;
	}
	if (plan.record === "retire") await retireRecord(ctx, input, "off", now);
	else await keepRecord(ctx, input, plan.record, record, now);
	await audit(ctx, input, {
		changed: changes.length > 0,
		classes,
		attacksBefore: changes.map(([t]) => `${t}:${before[t] ?? "default"}`).join(","),
		attacksAfter: changes.map(([t]) => `${t}:${afterAttacks[t] ?? "default"}`).join(","),
		mode,
		retired: plan.record === "retire",
	});
	return { kind: "done", changed: changes.length > 0, mode, viaFlow: plan.record !== "retire" };
}

/** SHIELD: CVE function guards — the guard state of one app for one advisory, from the layers read and the records in force. */
export function guardStateFor(exposure: Exposure, asset: ExposureAsset, layers: Layers, record: GuardState["record"], flows: FlowRow[]): GuardState | null {
	if (!layers.rasp) return null;
	const own = layers.rasp.own(asset.name);
	const effective = layers.rasp.effective(asset.name);
	const others = flows.filter((f) => f.asset === asset.name && (f.mode === "monitor" || f.mode === "block") && (f.layer === "sdk" || (f.layer === SDK_GUARD_LAYER && f.advisory !== exposure.advisory)));
	const raiser = others.find((f) => f.layer === SDK_GUARD_LAYER && guardPreviousOf(f.previous).raised);
	return {
		guards: guardsForPackage(exposure.guards, asset.ecosystem, asset.package),
		reports: sdkCovers(asset),
		own: own.attacks.virtual_patch ?? null,
		effective: sdkModeOf(effective),
		off: !effective.enabled || effective.killSwitch,
		record,
		// Only this app's records in this environment (activeFlows is scoped to it), never this record.
		othersNeedMode: others.length > 0,
		inherited: raiser ? { attack: guardPreviousOf(raiser.previous).attack } : null,
	};
}

async function applyGuardProtect(ctx: ProtectContext, input: ProtectInput, exposure: Exposure, asset: ExposureAsset, layers: Layers, record: GuardState["record"], now: Date): Promise<ProtectOutcome> {
	const state = guardStateFor(exposure, asset, layers, record, await activeFlows(ctx.databaseConfigId));
	if (!state || !layers.rasp) return { kind: "unavailable" };
	const plan = planSdkGuard(state, input.mode);
	const refused = refusedOrNone(plan);
	if (refused) return refused;
	if (plan.kind === "none") return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record };
	if (plan.kind !== "write") return { kind: "unavailable" };
	const guards = state.guards.map((g) => g.id).join(",");
	let attackBefore: string | null = null;
	let attackAfter: string | null = null;
	if (plan.write.attack !== undefined) {
		const own = layers.rasp.own(input.asset);
		const attacks = { ...own.attacks };
		if (plan.write.attack === null) delete attacks.virtual_patch;
		else attacks.virtual_patch = plan.write.attack;
		const saved = await saveRaspSettings(ctx.databaseConfigId, { ...own, attacks }, ctx.userId);
		attackBefore = saved.before?.attacks.virtual_patch ?? "default";
		attackAfter = saved.after.attacks.virtual_patch ?? "default";
	}
	if (plan.record === "retire") await retireRecord(ctx, input, "off", now);
	else await keepRecord(ctx, input, plan.record, record, now);
	await audit(ctx, input, { changed: true, guards, mode: plan.mode, ...(attackBefore !== null ? { attackBefore, attackAfter } : {}), retired: plan.record === "retire" });
	return { kind: "done", changed: true, mode: plan.mode, viaFlow: plan.record !== "retire" };
}

const sdkClassesModeOf = (classes: RaspAttackType[], settings: Parameters<typeof attackModeOf>[0]) => sdkClassesMode(classes, (t) => attackModeOf(settings, t));

/**
 * SHIELD: per-route request limits — the edge_limits layer: the app's Edge
 * routes get the advisory's request limits (protect-limits.ts), written to the
 * Edge settings' limits. Planned on settings read just before the write. A
 * person or automatic protection may switch them on in monitor; block needs a
 * person and confirmBlock; nothing automatic ever blocks here.
 */
async function applyLimitsProtect(ctx: ProtectContext, input: ProtectInput, exposure: Exposure, asset: ExposureAsset, layers: Layers, record: LimitsState["record"], now: Date): Promise<ProtectOutcome> {
	if (!layers.waf) return { kind: "unavailable" };
	if (input.mode === "block" && !ctx.userId) return { kind: "unavailable" };
	if (input.mode !== "off" && !layers.limitsSupported) return { kind: "refused", reason: "edge_outdated" };
	const routes = layers.appRoutes[asset.name] ?? [];
	const others = (await activeFlows(ctx.databaseConfigId)).filter((f) => f.layer === LIMITS_LAYER && !(f.advisory === input.advisory && f.asset === input.asset)).map((f) => ({ previous: f.previous }));
	const keys = exposure.generic?.limits ?? [];
	const p99 = input.mode === "off" || !keys.includes("bodyBytes") ? {} : await readRouteBodyP99(ctx.databaseConfigId, routes, now);
	const fresh = await getEdgeSettings(ctx.databaseConfigId);
	const limits = fresh.waf.limits ?? {};
	const state: LimitsState = { keys, routes, limits, suggested: (route, key) => suggestedLimit(key, p99[route]), record, others };
	const plan = input.mode === "off" ? planEdgeLimitsOff(state, new Set()) : planEdgeLimits(state, input.mode, input.confirmBlock);
	const refused = refusedOrNone(plan);
	if (refused) return refused;
	if (plan.kind === "none") {
		if (input.mode === "off" && record) {
			await retireRecord(ctx, input, others.length ? "still_needed" : "changed_elsewhere", now);
			await audit(ctx, input, { changed: false, retired: true });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: false };
		}
		return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record };
	}
	if (plan.kind !== "write") return { kind: "unavailable" };
	const changed = limitsWriteChanges(limits, plan.write);
	if (changed) {
		const nextLimits = Object.keys(plan.write.limits).length ? plan.write.limits : undefined;
		const waf = { ...fresh.waf };
		delete waf.limits;
		await saveEdgeSettings(ctx.databaseConfigId, ctx.userId, { waf: nextLimits ? { ...waf, limits: nextLimits } : waf });
	}
	if (plan.record === "retire") await retireRecord(ctx, input, "off", now);
	else await keepRecord(ctx, input, plan.record, record, now);
	await audit(ctx, input, {
		changed,
		limits: plan.record === "retire" ? describeLimits(record?.previous) : describeLimits(plan.record.previous),
		mode: plan.mode,
		retired: plan.record === "retire",
	});
	return { kind: "done", changed, mode: plan.mode, viaFlow: plan.record !== "retire" };
}

/** Applies a protect request for the current environment. */
export async function applyProtect(ctx: ProtectContext, input: ProtectInput, now = new Date()): Promise<ProtectOutcome> {
	const { list, layers } = await readExposuresWithLayers(ctx.databaseConfigId, now);
	const exposure = list.exposures.find((e) => e.advisory === input.advisory);
	const asset = exposure?.assets.find((a) => a.name === input.asset);
	if (!exposure || !asset) return { kind: "not_affected" };
	const row = (await prisma.virtualPatchProtection.findUnique({ where: scopeWhere(ctx, input) })) as RecordRow | null;
	const record = asRecord(row);
	const comment = input.comment;

	if (input.layer === GENERIC_SDK_LAYER) return applyClassProtect(ctx, input, exposure, asset, layers, record, now);
	// SHIELD: per-route request limits.
	if (input.layer === LIMITS_LAYER) return applyLimitsProtect(ctx, input, exposure, asset, layers, record, now);
	// SHIELD: CVE function guards.
	if (input.layer === SDK_GUARD_LAYER) return applyGuardProtect(ctx, input, exposure, asset, layers, record, now);

	if (input.layer === "edge") {
		const packIds = new Set(exposure.protections.edge.map((p) => p.id));
		const others = (await activeFlows(ctx.databaseConfigId))
			.filter((f) => f.layer === "edge" && !(f.advisory === input.advisory && f.asset === input.asset))
			.filter((f) => {
				const prev = edgePreviousOf(f.previous);
				return [...Object.keys(prev.packs), ...Object.keys(prev.modes ?? {})].some((id) => packIds.has(id));
			})
			.map((f) => ({ previous: f.previous }));
		const state = edgeStateFor(exposure, asset, layers, record, others);
		// SHIELD: virtual patching — automatic protection (no person, no rules caller) may switch packs on in monitor only.
		// SHIELD: virtual patching — and the scheduled promotion may raise one to block (promote-run.ts).
		if (!state || !layers.stored || (!ctx.rulesCaller && input.mode !== "monitor" && !(ctx.automatic === "promote" && input.mode === "block"))) return { kind: "unavailable" };
		const plan = input.mode === "off" ? planEdgeOff(state, new Set()) : planEdge(state, input.mode, input.confirmBlock);
		const refused = refusedOrNone(plan);
		if (refused) return refused;
		if (plan.kind === "none") {
			if (input.mode === "off" && record) {
				await retireRecord(ctx, input, others.length ? "still_needed" : "changed_elsewhere", now);
				await audit(ctx, input, { changed: false, retired: true });
				return { kind: "done", changed: false, mode: plan.mode, viaFlow: false };
			}
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record };
		}
		if (plan.kind !== "write") return { kind: "unavailable" };
		const stored = layers.stored;
		// SHIELD: virtual patching — a record joining packs another protection in force switched on: only the record.
		if (plan.record !== "retire" && !edgeWriteChanges(state, plan.write)) {
			await keepRecord(ctx, input, plan.record, record, now);
			await audit(ctx, input, { changed: false, packs: Array.from(packIds).join(","), mode: plan.mode });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: true };
		}
		const groups = { ...stored.set.groups };
		delete groups.packModes;
		const next = { ...stored.set, groups: { ...groups, packs: plan.write.overrides, ...(Object.keys(plan.write.modes).length ? { packModes: plan.write.modes } : {}) } };
		let saved: { version?: number };
		if (ctx.rulesCaller) {
			const response = await commitRuleSet({ caller: ctx.rulesCaller, next, body: { [CHANGE_COMMENT_FIELD]: comment }, baseHash: stored.hash, change: "updated" }, now);
			if (response.status !== 200) return { kind: "response", response };
			// Answered with this route's own response, so the save's body is read here.
			saved = (await response.json().catch(() => ({}))) as { version?: number };
		} else {
			// SHIELD: virtual patching — automatic protection: monitor packs never block, so no confirmation is asked; the run
			// already skips environments under change control (auto-protect-run.ts). Someone saving meanwhile: the next run decides again.
			// SHIELD: virtual patching — promotion to block is the one automatic block, after its own checks (promote.ts).
			if (plan.mode === "block" && ctx.automatic !== "promote") return { kind: "unavailable" };
			const autoComment = ctx.automatic === "promote" ? getMessage().KCVE_AUTO_PROMOTE_COMMENT(input.advisory, input.mode) : getMessage().KCVE_AUTO_PROTECT_COMMENT(input.advisory);
			try {
				saved = await saveRuleSet(ctx.databaseConfigId, next, stored.appRoutes, { userId: null, change: "updated", source: "direct", comment: autoComment, baseHash: stored.hash });
			} catch (err) {
				if (err instanceof StaleRuleSetError) return { kind: "unavailable" };
				throw err;
			}
		}
		if (plan.record === "retire") await retireRecord(ctx, input, "off", now);
		else await keepRecord(ctx, input, plan.record, record, now);
		await audit(ctx, input, { changed: true, packs: Array.from(packIds).join(","), mode: plan.mode, ruleSetVersion: saved.version ?? null, retired: plan.record === "retire" });
		return { kind: "done", changed: true, mode: plan.mode, viaFlow: plan.record !== "retire" };
	}

	const state = sdkStateFor(exposure, asset, layers, record);
	if (!state || !layers.rasp) return { kind: "unavailable" };
	const plan = planSdk(state, input.mode, input.confirmBlock);
	const refused = refusedOrNone(plan);
	if (refused) return refused;
	if (plan.kind === "none") {
		if (input.mode === "off" && record) {
			await retireRecord(ctx, input, "changed_elsewhere", now);
			await audit(ctx, input, { changed: false, retired: true });
			return { kind: "done", changed: false, mode: plan.mode, viaFlow: false };
		}
		return { kind: "done", changed: false, mode: plan.mode, viaFlow: !!record };
	}
	if (plan.kind !== "write") return { kind: "unavailable" };
	const own = layers.rasp.own(input.asset);
	const attacks = { ...own.attacks };
	if (plan.write.attack === null) delete attacks.virtual_patch;
	else attacks.virtual_patch = plan.write.attack;
	const next: RaspSettings = { ...own, attacks };
	const { before, after } = await saveRaspSettings(ctx.databaseConfigId, next, ctx.userId);
	if (plan.record === "retire") await retireRecord(ctx, input, "off", now);
	else await keepRecord(ctx, input, plan.record, record, now);
	const mode = sdkModeOf(layers.rasp.apply(after));
	await audit(ctx, input, {
		changed: true,
		attackBefore: before?.attacks.virtual_patch ?? "default",
		attackAfter: after.attacks.virtual_patch ?? "default",
		mode,
		retired: plan.record === "retire",
	});
	return { kind: "done", changed: true, mode, viaFlow: plan.record !== "retire" };
}

/**
 * SHIELD: virtual patching — automatic protection on an app whose SDK virtual
 * patch mode is already block (set by a person): the new SDK patch blocks at
 * once, so it is recorded as block, its real state, never lowered, and the
 * audit record says why (auto-protect-run.ts). `own` is the app's own
 * virtual_patch mode now, kept as the record's previous so switching it off
 * leaves the person's block as it is.
 */
export async function recordSdkBlockFound(ctx: ProtectContext, input: { advisory: string; asset: string }, own: LayerMode | null, now = new Date()): Promise<void> {
	const full: ProtectInput = { advisory: input.advisory, asset: input.asset, layer: "sdk", mode: "monitor", confirmBlock: false };
	const row = (await prisma.virtualPatchProtection.findUnique({ where: scopeWhere(ctx, full) })) as RecordRow | null;
	await keepRecord(ctx, full, { mode: "block", previous: { attack: own } }, asRecord(row), now);
	await audit(ctx, full, { changed: false, mode: "block", recordedAs: "block", note: "sdk_block_already_set" });
}
