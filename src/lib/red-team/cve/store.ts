import prisma from "@/lib/prisma";
import { encryptValue } from "@/utils/crypto";
import { DEFAULT_SINKS } from "@/lib/security/rasp/sinks";
import { getEdgePackSamples, getEdgeRulePacks, getSdkPatchRules } from "@/lib/security/patch-feed/effective";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import type { PatchFeedSample, SdkPatchRule } from "@/lib/security/patch-feed/types";
import { cveProtectionOf, protectionRules, ruleHashOf, verificationKey, verificationState, type ProtectionRules, type VerificationReason, type VerificationState } from "@/lib/security/patch-feed/verification";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { scopeOf, type RedTeamContext } from "../context";
import type { Evidence } from "../evidence";
import type { StepReport } from "../results";
import { parseScope } from "../scope";
import { newRunKey } from "../signing";
import { assertRunnable, getRun, isId, MAX_ACTIVE_RUNS, RedTeamError, runnerCommand, type RunView } from "../store";
import { hostRunnable, type AddressLookup, type VerifyMethod } from "../verify";
import { NEUTRALIZER_VERSION } from "./neutralize";
import { buildCvePlan, CVE_LAYERS, CVE_VALIDATION, type CveLayer, type CveProtection, type CveProtectionPlan, type CveStep } from "./plan";
import type { GuardRule } from "./samples";
import { cveVerdicts, type CveVerdict } from "./verdict";

// SHIELD: virtual patching — verification runs and their verdicts. A run
// (red team kind "cve_validation") is made the way any red team run is: red
// teaming on, no kill switch, a verified host (an internal one only as
// enrolled), a valid scope, the active-run cap. It verifies protections that
// are on (monitor or block) for an app of the caller's environment, never a
// name from elsewhere: each one is looked up in the environment's own
// exposures. Its steps are the patches' neutralized samples (plan.ts); the
// customer's runner claims and sends them as any run; analyzing the run
// stores one verdict per protection (VirtualPatchVerification).
//
// A protection none of whose samples could be planned gets its verdict at
// once ("unverifiable"), with no run. An unverifiable verdict never replaces
// a current verified or failed one for the same rules: only a run that sent
// something can change what was proven.

export const MAX_CVE_PROTECTIONS = 50;
export const CVE_RUN_KIND = "cve_validation";
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const ASSET = /^[^\s\u0000-\u001f]{1,200}$/;
const ACTIVE = ["pending", "running"];

export type CveErrorCode = "protections_invalid" | "protection_not_found" | "too_many_protections";

export class CveRunError extends Error {
	constructor(readonly code: CveErrorCode, readonly status = 400) {
		super(code);
		this.name = "CveRunError";
	}
}

export type ProtectionRef = { advisory: string; asset: string; layer: CveLayer };

/** The protections asked for: validated, deduplicated, bounded. Null when malformed. */
export function readProtections(raw: unknown): ProtectionRef[] | null {
	if (!Array.isArray(raw) || !raw.length) return null;
	const out: ProtectionRef[] = [];
	for (const p of raw) {
		if (!p || typeof p !== "object") return null;
		const { advisory, asset, layer } = p as Record<string, unknown>;
		if (typeof advisory !== "string" || !ADVISORY_ID.test(advisory) || typeof asset !== "string" || !ASSET.test(asset) || !(CVE_LAYERS as readonly string[]).includes(layer as string)) return null;
		if (!out.some((x) => x.advisory === advisory && x.asset === asset && x.layer === layer)) out.push({ advisory, asset, layer: layer as CveLayer });
	}
	return out;
}

/** The catalog in force for an environment: bundled and feed patches, its approved own patches, function guards; and each pack's samples. */
export type EnvironmentCatalog = { packs: EdgeRulePack[]; sdkRules: SdkPatchRule[]; guards: GuardRule[]; samples: (packId: string) => PatchFeedSample[] };

export async function environmentCatalog(databaseConfigId: string): Promise<EnvironmentCatalog> {
	const { environmentPatches } = await import("@/lib/security/patch-feed/org-patches");
	const patches = await environmentPatches(databaseConfigId).catch(() => []);
	const drafts = await prisma.virtualPatchDraft
		.findMany({ where: { databaseConfigId, status: "approved" }, select: { edgePack: true }, take: 200 })
		.catch(() => [] as { edgePack: unknown }[]);
	const own = new Map<string, PatchFeedSample[]>();
	for (const d of drafts) {
		const pack = d.edgePack as { id?: unknown; hits?: unknown } | null;
		if (pack && typeof pack.id === "string" && Array.isArray(pack.hits)) own.set(pack.id, pack.hits as PatchFeedSample[]);
	}
	return {
		packs: [...getEdgeRulePacks(), ...patches.flatMap((p) => (p.pack ? [p.pack] : []))],
		sdkRules: [...getSdkPatchRules(), ...patches.flatMap((p) => (p.rule ? [p.rule] : []))],
		guards: DEFAULT_SINKS.sinks as unknown as GuardRule[],
		samples: (id) => own.get(id) ?? getEdgePackSamples(id),
	};
}

const rulesIn = (catalog: EnvironmentCatalog, e: Pick<Exposure, "advisory" | "aliases" | "protections">, layer: CveLayer): ProtectionRules => protectionRules(e, layer, catalog);

/** The protections of the environment's exposures that are on for an app, ready to plan. */
export function resolveProtections(refs: ProtectionRef[], exposures: Exposure[], catalog: EnvironmentCatalog): { found: CveProtection[]; missing: ProtectionRef[] } {
	const found: CveProtection[] = [];
	const missing: ProtectionRef[] = [];
	for (const ref of refs) {
		const e = exposures.find((x) => x.advisory === ref.advisory);
		// SHIELD: virtual patching, OS layer — an OS package's workload, for its Edge pack only.
		const asset = e?.assets.find((a) => a.name === ref.asset && (a.kind === "app" || (a.kind === "workload" && ref.layer === "edge")));
		const state = asset?.[ref.layer];
		const protection = e && asset && state?.available && state.mode !== "off" ? cveProtectionOf(e, ref.asset, ref.layer, rulesIn(catalog, e, ref.layer), catalog.samples) : null;
		if (protection) found.push(protection);
		else missing.push(ref);
	}
	return { found, missing };
}

/** Writes verdicts, never letting an unverifiable one hide a current verified or failed one, nor an older run overwrite a newer one. */
export async function saveVerdicts(c: Pick<RedTeamContext, "organisationId" | "projectId" | "databaseConfigId">, runId: string, runCreatedAt: Date, verdicts: CveVerdict[], now: Date): Promise<number> {
	let saved = 0;
	for (const v of verdicts) {
		const where = { databaseConfigId_advisory_asset_layer: { databaseConfigId: c.databaseConfigId, advisory: v.advisory, asset: v.asset, layer: v.layer } };
		const existing = await prisma.virtualPatchVerification.findUnique({ where });
		if (existing && existing.runId !== runId) {
			const stored = (existing.detail as { runCreatedAt?: unknown } | null)?.runCreatedAt;
			const existingRunAt = (typeof stored === "string" && Date.parse(stored)) || existing.checkedAt.getTime();
			// A verdict of a newer run stands.
			if (existingRunAt > runCreatedAt.getTime()) continue;
			const current = verificationState(existing, v.ruleHash, now).state;
			if (v.status === "unverifiable" && (current === "verified" || current === "failed")) continue;
		}
		const detail = { samples: v.samples, sent: v.sent, recorded: v.recorded, missed: v.missed, skipped: v.skipped, steps: v.steps, neutralizer: NEUTRALIZER_VERSION, runCreatedAt: runCreatedAt.toISOString() };
		const data = { status: v.status, reason: v.reason, ruleHash: v.ruleHash, runId, checkedAt: now, detail: detail as unknown as object };
		await prisma.virtualPatchVerification.upsert({ where, create: { ...scopeOf(c as RedTeamContext), advisory: v.advisory, asset: v.asset, layer: v.layer, ...data }, update: data });
		saved += 1;
	}
	return saved;
}

export type CreateCveRunInput = { targetId: unknown; scope: unknown; protections: unknown };
export type CreateCveRunResult = { run: RunView | null; verdicts: CveVerdict[]; missing: ProtectionRef[] };
export type CveDeps = { exposures: (databaseConfigId: string, now: Date) => Promise<Exposure[]>; catalog: (databaseConfigId: string) => Promise<EnvironmentCatalog> };

export const defaultCveDeps: CveDeps = {
	exposures: async (databaseConfigId, now) => {
		const { readExposuresWithLayers } = await import("@/lib/security/patch-feed/exposure-read");
		return (await readExposuresWithLayers(databaseConfigId, now)).list.exposures;
	},
	catalog: environmentCatalog,
};

export async function createCveRun(c: RedTeamContext, input: CreateCveRunInput, lookup: AddressLookup, deps: CveDeps = defaultCveDeps, now = new Date()): Promise<CreateCveRunResult> {
	await assertRunnable(c.organisationId);
	const refs = readProtections(input.protections);
	if (!refs) throw new CveRunError("protections_invalid");
	if (refs.length > MAX_CVE_PROTECTIONS) throw new CveRunError("too_many_protections");
	if (!isId(input.targetId)) throw new RedTeamError("not_found", 404);
	const target = await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), id: input.targetId } });
	if (!target) throw new RedTeamError("not_found", 404);
	if (!target.verifiedAt || !target.verifiedMethod) throw new RedTeamError("not_verified", 403);
	if (!(await hostRunnable(target.host, target.verifiedMethod as VerifyMethod, lookup))) throw new RedTeamError("internal_not_enrolled", 403);
	const parsed = parseScope(input.scope, target.host, now);
	if (!parsed.ok) throw new RedTeamError("scope_invalid", 400, parsed.problem);
	const scope = parsed.scope;

	const [exposures, catalog] = await Promise.all([deps.exposures(c.databaseConfigId, now), deps.catalog(c.databaseConfigId)]);
	const { found, missing } = resolveProtections(refs, exposures, catalog);
	if (!found.length) throw new CveRunError("protection_not_found", 404);
	const plan = buildCvePlan(scope, found);
	const withSteps = new Set(plan.steps.map((s) => s.id));
	const sendable = (p: CveProtectionPlan) => p.samples.some((s) => s.stepId && withSteps.has(s.stepId));
	// Nothing to send for these: their verdict is known now.
	const immediate = cveVerdicts({ protections: plan.protections.filter((p) => !sendable(p)), steps: [], reports: [], evidence: [], unavailable: [] });
	await saveVerdicts(c, "none", now, immediate, now);
	if (!plan.steps.length) return { run: null, verdicts: immediate, missing };

	if ((await prisma.redTeamRun.count({ where: { organisationId: c.organisationId, status: { in: ACTIVE }, expiresAt: { gte: now } } })) >= MAX_ACTIVE_RUNS) throw new RedTeamError("too_many_active", 429);
	const row = await prisma.redTeamRun.create({
		data: {
			...scopeOf(c),
			targetId: target.id,
			mode: "standard",
			kind: CVE_RUN_KIND,
			scope: scope as unknown as object,
			scenarioIds: [CVE_VALIDATION],
			steps: plan.steps as unknown as object[],
			validation: { neutralizer: NEUTRALIZER_VERSION, protections: plan.protections.filter(sendable) } as unknown as object,
			runKey: encryptValue(newRunKey()),
			createdByUserId: c.userId,
			expiresAt: new Date(scope.window.end),
		},
	});
	return { run: await getRun(c, row.id, now), verdicts: immediate, missing };
}

/** The analysis step of a verification run (store.ts analyzeRun): verdicts per protection, stored on the run and as verifications. */
export async function recordCveVerdicts(
	c: RedTeamContext,
	row: { id: string; createdAt: Date; steps: unknown; validation: unknown },
	reports: StepReport[],
	read: { evidence: Evidence[]; unavailable: string[]; reached?: Record<string, string[]> | null },
	now: Date
): Promise<CveVerdict[]> {
	const validation = (row.validation && typeof row.validation === "object" ? row.validation : {}) as { neutralizer?: string; protections?: CveProtectionPlan[] };
	const protections = Array.isArray(validation.protections) ? validation.protections : [];
	const steps = Array.isArray(row.steps) ? (row.steps as CveStep[]) : [];
	const verdicts = cveVerdicts({ protections, steps, reports, evidence: read.evidence, unavailable: read.unavailable, reached: read.reached });
	await prisma.redTeamRun.update({ where: { id: row.id }, data: { validation: { ...validation, verdicts } as unknown as object } });
	await saveVerdicts(c, row.id, row.createdAt, verdicts, now);
	await alertFailures(c, row.id, verdicts, now);
	return verdicts;
}

/** A broken patch is raised loudly: a critical alert per protection that let a sample through, and an audit record. Never throws. */
async function alertFailures(c: RedTeamContext, runId: string, verdicts: CveVerdict[], now: Date): Promise<void> {
	const failed = verdicts.filter((v) => v.status === "failed");
	if (!failed.length) return;
	try {
		const [{ default: getMessage }, { emitAlertEvent }, { alertPlaceOfTenant }, { recordAuditEvent }] = await Promise.all([
			import("@/constants/messages"),
			import("@/lib/alerts/emit"),
			import("@/lib/alerts/place"),
			import("@/lib/audit/route"),
		]);
		const m = getMessage();
		const place = await alertPlaceOfTenant(c.databaseConfigId);
		for (const v of failed) {
			const missed = v.steps.find((s) => s.outcome === "missed");
			await recordAuditEvent({
				action: "virtual_patch.verification_failed",
				category: "change",
				targetType: "app",
				targetId: v.asset,
				metadata: { tenantId: c.databaseConfigId, advisory: v.advisory, layer: v.layer, runId, missed: v.missed, sent: v.sent, sample: missed?.sample, path: missed?.path, status: missed?.status },
			}).catch(() => undefined);
			if (!place) continue;
			await emitAlertEvent({
				...place,
				kind: "virtual_patch.verification_failed",
				severity: "critical",
				title: m.VPV_FAILED_ALERT_TITLE(v.advisory, v.asset),
				body: m.VPV_FAILED_ALERT_BODY(m.KCVE_LAYER_LABEL[v.layer] ?? v.layer, v.missed, v.sent, missed ? `${missed.method} ${missed.path}` : ""),
				link: "/security/known-cves",
				dedupeKey: `virtual_patch.verification_failed:${v.advisory}:${v.asset}:${v.layer}:${runId}`,
				occurredAt: now,
				attributes: { advisory: v.advisory, app: v.asset, layer: v.layer, run: runId, missed: v.missed },
			});
		}
	} catch {
		// The verdicts are stored; the alert is best effort and the screen shows the failure.
	}
}

// ------------------------------------------------------------------ reads

export type VerificationView = {
	advisory: string;
	asset: string;
	layer: CveLayer;
	state: VerificationState;
	reason: VerificationReason;
	/** The stored verdict (verified | failed | unverifiable), whatever its age. */
	status: string;
	checkedAt: string;
	runId: string;
	detail: { samples: number; sent: number; recorded: number; missed: number; skipped: number; steps: CveVerdict["steps"] };
};

export type PendingVerification = { advisory: string; asset: string; layer: CveLayer; runId: string; command: string; status: string };

/** The current hash of every protection on for an app of these exposures, by verificationKey. */
export function currentHashes(exposures: Exposure[], catalog: EnvironmentCatalog): Map<string, string | null> {
	const out = new Map<string, string | null>();
	for (const e of exposures) {
		const byLayer = Object.fromEntries(CVE_LAYERS.map((l) => [l, ruleHashOf(rulesIn(catalog, e, l))])) as Record<CveLayer, string | null>;
		for (const a of e.assets) {
			if (a.kind === "app") for (const l of CVE_LAYERS) out.set(verificationKey(e.advisory, a.name, l), byLayer[l]);
			// SHIELD: virtual patching, OS layer — an OS package's workload: its Edge pack.
			else if (a.kind === "workload") out.set(verificationKey(e.advisory, a.name, "edge"), byLayer.edge);
		}
	}
	return out;
}

const emptyDetail = { samples: 0, sent: 0, recorded: 0, missed: 0, skipped: 0, steps: [] };

/** The environment's verifications with what they say now, and the protections a verification run is pending for. */
export async function readVerifications(databaseConfigId: string, exposures: Exposure[], now = new Date(), catalog?: EnvironmentCatalog): Promise<{ verifications: VerificationView[]; pending: PendingVerification[] }> {
	const hashes = currentHashes(exposures, catalog ?? (await environmentCatalog(databaseConfigId)));
	const [rows, runs] = await Promise.all([
		prisma.virtualPatchVerification.findMany({ where: { databaseConfigId }, orderBy: { checkedAt: "desc" }, take: 1000 }),
		prisma.redTeamRun.findMany({ where: { databaseConfigId, kind: CVE_RUN_KIND, status: { in: [...ACTIVE, "analyzing"] }, expiresAt: { gte: now } }, select: { id: true, status: true, validation: true }, orderBy: { createdAt: "desc" }, take: 20 }),
	]);
	const verifications = rows.map((r) => {
		const { state, reason } = verificationState(r, hashes.get(verificationKey(r.advisory, r.asset, r.layer)) ?? null, now);
		const d = r.detail && typeof r.detail === "object" ? (r.detail as Partial<VerificationView["detail"]>) : {};
		return {
			advisory: r.advisory,
			asset: r.asset,
			layer: r.layer as CveLayer,
			state,
			reason,
			status: r.status,
			checkedAt: r.checkedAt.toISOString(),
			runId: r.runId,
			detail: { ...emptyDetail, ...d, steps: Array.isArray(d.steps) ? d.steps : [] },
		};
	});
	const pending: PendingVerification[] = [];
	for (const run of runs) {
		const plans = ((run.validation as { protections?: CveProtectionPlan[] } | null)?.protections ?? []).slice(0, MAX_CVE_PROTECTIONS);
		for (const p of plans) pending.push({ advisory: p.advisory, asset: p.asset, layer: p.layer, runId: run.id, command: runnerCommand(run.id), status: run.status });
	}
	return { verifications, pending };
}

/** The protections (by verificationKey) of this environment with a current "verified": the promotion gate (promote.ts). */
export async function currentVerifiedKeys(databaseConfigId: string, exposures: Exposure[], now = new Date(), catalog?: EnvironmentCatalog): Promise<Set<string>> {
	const { verifications } = await readVerifications(databaseConfigId, exposures, now, catalog);
	return new Set(verifications.filter((v) => v.state === "verified").map((v) => verificationKey(v.advisory, v.asset, v.layer)));
}

/** The environment's verified hosts, for the Verify action. */
export async function verifyTargets(c: Pick<RedTeamContext, "organisationId" | "projectId" | "databaseConfigId">): Promise<{ id: string; host: string }[]> {
	const rows = await prisma.redTeamTarget.findMany({ where: { ...scopeOf(c as RedTeamContext), verifiedAt: { not: null } }, select: { id: true, host: true }, orderBy: { createdAt: "asc" }, take: 50 });
	return rows.map((r) => ({ id: r.id, host: r.host }));
}
