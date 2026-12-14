// SHIELD: AI intake — what a decision does.
//
// Approved: the inventory asset gets the decision through the inventory's own
// record code (inventory/records.ts saveRecord): the owner, purpose and use
// case, the reviewer's risk rating, an "approved by exception" status with
// the conditions and the expiry, and today as its review date. For a model,
// the approved-model list (#262, what the AI proxy enforces) gains the model,
// through its own parser and store, but only where that cannot widen or
// narrow anything else (planApprovedList). A high rating can raise a risk in
// the register (risk/records.ts createRisk).
//
// Rejected: the inventory asset is recorded as rejected, which the existing
// checks then treat as "rejected and still in use" when it is seen again.
//
// Each effect is attempted on its own; one that fails is recorded as failed
// and the others still run. The caller audits every one.

import getMessage from "@/constants/messages";
import {
	getApprovedModelsPolicy,
	isApproved,
	parseApprovedModelsPolicy,
	updateApprovedModelsPolicy,
	type ApprovedModelsPolicy,
} from "@/lib/platform/governance/approved-models-policy";
import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import { describeKey, isAssetKey, modelKey, toolKey, vendorKey } from "@/lib/platform/governance/inventory/keys";
import { loadRecord, saveRecord } from "@/lib/platform/governance/inventory/records";
import { createRisk } from "@/lib/platform/governance/risk/records";
// SHIELD: NAIC AI system register — a model recorded as not generative stays off the proxy's list.
import { loadProfile } from "@/lib/platform/governance/ai-systems/store";
import { isGenerativeAi } from "@/lib/platform/governance/ai-systems/types";
import { consoleLog } from "@/utils/log";
import type { IntakeEffect, IntakeView } from "./types";

export type EffectDeps = {
	saveRecord: typeof saveRecord;
	getPolicy: typeof getApprovedModelsPolicy;
	updatePolicy: typeof updateApprovedModelsPolicy;
	createRisk: typeof createRisk;
	/** SHIELD: reads the vendor's own register entry; without it the vendor is left alone. */
	getRecord?: typeof loadRecord;
	/** SHIELD: NAIC AI system register — reads the model's profile; without it every model counts as generative. */
	getProfile?: (tenantId: string, key: string) => Promise<{ modelTypes: string[] } | null>;
};

export const liveEffectDeps: EffectDeps = { saveRecord, getPolicy: getApprovedModelsPolicy, updatePolicy: updateApprovedModelsPolicy, createRisk, getRecord: loadRecord, getProfile: loadProfile };

/**
 * The inventory key a request is about: the one it names, or the key the
 * inventory gives a tool, model or vendor of that name. An MCP server, agent
 * or application has a key only once the inventory has seen it.
 */
export function assetKeyFor(request: Pick<IntakeView, "assetKey" | "assetType" | "name" | "vendor">): string | null {
	if (request.assetKey) return request.assetKey;
	let key: string | null = null;
	if (request.assetType === "tool") key = toolKey(request.name);
	else if (request.assetType === "model") key = modelKey(request.name);
	else if (request.assetType === "vendor") key = vendorKey(request.vendor || request.name);
	return key && isAssetKey(key) && key.split(":")[1] ? key : null;
}

/** The model name the list would carry: the key's, lower-cased. */
export function modelNameFor(request: Pick<IntakeView, "assetKey" | "assetType" | "name" | "vendor">): string {
	const key = assetKeyFor(request);
	return (key && describeKey(key).type === "model" ? describeKey(key).name : request.name).trim().toLowerCase();
}

export type ListPlan = { outcome: "applied" | "unchanged" | "skipped"; code: string; next?: ApprovedModelsPolicy };

/**
 * How approving one model changes the approved list, if at all. Only a list
 * that names models can take one more without side effects: added to a list
 * of providers alone, a model would restrict every other provider to it, and
 * the provider added alone would approve all of its models. Those cases are
 * left for a person to edit the list.
 */
export function planApprovedList(policy: ApprovedModelsPolicy, vendor: string, model: string): ListPlan {
	if (!policy.enabled) return { outcome: "skipped", code: "list_off" };
	const provider = normalizeVendor(vendor);
	if (!provider || !model) return { outcome: "skipped", code: "no_model" };
	if (isApproved(policy, provider, model)) return { outcome: "unchanged", code: "already_listed" };
	if (!policy.models.length) return { outcome: "skipped", code: "needs_list_edit" };
	const providers = policy.providers.includes(provider) ? policy.providers : [...policy.providers, provider];
	const [err, next] = parseApprovedModelsPolicy({ enabled: true, providers, models: [...policy.models, model] });
	if (err || !next) return { outcome: "skipped", code: "invalid_model_name" };
	return { outcome: "applied", code: policy.providers.includes(provider) ? "model_added" : "provider_and_model_added", next };
}

const failed = (kind: IntakeEffect["kind"], err: unknown): IntakeEffect => {
	consoleLog(`AI intake effect ${kind} failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return { kind, outcome: "failed", code: "error" };
};

export type DecisionEffects = { effects: IntakeEffect[]; riskId: string | null; assetKey: string | null };

/** Applies an approved or rejected request's decision. `request` is the request as decided. */
export async function applyDecisionEffects(
	tenantId: string,
	request: IntakeView,
	userId: string,
	options: { raiseRisk?: boolean } = {},
	now = new Date(),
	deps: EffectDeps = liveEffectDeps
): Promise<DecisionEffects> {
	const m = getMessage();
	const effects: IntakeEffect[] = [];
	const key = assetKeyFor(request);
	let riskId: string | null = null;
	if (request.status !== "approved" && request.status !== "rejected") return { effects, riskId, assetKey: key };
	const approved = request.status === "approved";

	// The inventory decision.
	if (!key) {
		effects.push({ kind: "inventory", outcome: "skipped", code: "no_asset" });
	} else {
		try {
			const patch = approved
				? {
						owner: request.owner,
						purpose: request.purpose,
						useCase: request.useCase,
						riskRating: request.riskRating,
						riskRationale: m.INTAKE_RISK_RATIONALE(request.id),
						statusOverride: "exception" as const,
						conditions: request.conditions,
						decisionExpiresAt: request.decisionExpiresAt ? new Date(request.decisionExpiresAt) : null,
						reviewedAt: now,
					}
				: { statusOverride: "rejected" as const, conditions: "", decisionExpiresAt: null, reviewedAt: now };
			const [err, saved] = await deps.saveRecord(tenantId, key, patch, userId, now);
			if (err || !saved) effects.push({ kind: "inventory", outcome: "skipped", code: "refused" });
			else effects.push({ kind: "inventory", outcome: saved.changed.length ? "applied" : "unchanged", code: approved ? "approved_by_exception" : "rejected" });
		} catch (err) {
			effects.push(failed("inventory", err));
		}
	}

	// SHIELD: a tool or model approved for use brings its vendor with it, so the
	// inventory does not show the tool approved and its vendor "not approved".
	// The vendor keeps a decision of its own (approved, rejected, under review),
	// and a vendor the approved list already names needs none.
	if (approved && (request.assetType === "tool" || request.assetType === "model") && request.vendor && deps.getRecord) {
		const vendor = normalizeVendor(request.vendor);
		const vKey = vendor ? vendorKey(vendor) : null;
		if (vKey && vKey !== key && isAssetKey(vKey)) {
			try {
				const policy = await deps.getPolicy(tenantId);
				const existing = await deps.getRecord(tenantId, vKey);
				// Nothing to do (and nothing listed as an effect) when the vendor has its own decision or is on the list.
				if (!existing?.statusOverride && !(policy.enabled && policy.providers.includes(vendor))) {
					const [err, saved] = await deps.saveRecord(
						tenantId,
						vKey,
						{
							statusOverride: "exception",
							conditions: m.INTAKE_VENDOR_CONDITIONS(request.id),
							decisionExpiresAt: request.decisionExpiresAt ? new Date(request.decisionExpiresAt) : null,
							reviewedAt: now,
						},
						userId,
						now
					);
					effects.push(err || !saved ? { kind: "inventory", outcome: "skipped", code: "refused" } : { kind: "inventory", outcome: saved.changed.length ? "applied" : "unchanged", code: "vendor_approved_by_exception" });
				}
			} catch (err) {
				effects.push(failed("inventory", err));
			}
		}
	}

	// The approved-model list, for an approved model.
	if (approved && request.assetType === "model") {
		try {
			// SHIELD: NAIC AI system register — the list governs what the AI proxy
			// passes: generative and agentic models. A GLM or other predictive
			// model recorded as such is approved in the inventory only.
			// A register that cannot be read leaves the list as it always was: the model is added.
			const profile =
				key && deps.getProfile
					? await deps.getProfile(tenantId, key).catch((err: unknown) => {
							consoleLog(`AI system profile could not be read for an AI request: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
							return null;
						})
					: null;
			if (profile && !isGenerativeAi(profile.modelTypes)) {
				effects.push({ kind: "approved_models", outcome: "skipped", code: "not_generative" });
			} else {
				const plan = planApprovedList(await deps.getPolicy(tenantId), request.vendor, modelNameFor(request));
				if (plan.next) await deps.updatePolicy(tenantId, plan.next, userId);
				effects.push({ kind: "approved_models", outcome: plan.outcome, code: plan.code });
			}
		} catch (err) {
			effects.push(failed("approved_models", err));
		}
	}

	// A risk for a high-risk approval, when the reviewer asked for one.
	if (approved && request.riskRating === "high" && options.raiseRisk) {
		try {
			const typeLabel = m.INVENTORY_TYPE_LABELS[request.assetType] || request.assetType;
			const risk = await deps.createRisk(
				tenantId,
				{
					title: m.INTAKE_RISK_TITLE(typeLabel),
					description: m.INTAKE_RISK_DESCRIPTION(request.id),
					category: request.dataCategories.length ? "data_leakage" : request.assetType === "vendor" ? "vendor" : "other",
					likelihood: 3,
					impact: 4,
					status: "open",
					owner: request.owner,
					assetKeys: key ? [key] : [],
				},
				userId,
				now
			);
			riskId = risk.id;
			effects.push({ kind: "risk", outcome: "applied", code: "risk_raised" });
		} catch (err) {
			effects.push(failed("risk", err));
		}
	}
	return { effects, riskId, assetKey: key };
}
