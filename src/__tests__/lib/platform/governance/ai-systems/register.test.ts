/**
 * @jest-environment node
 *
 * SHIELD: NAIC AI system register — the pure rules: the inherent risk tier
 * and its reasons, reading request bodies, a hand-registered entry in the
 * inventory (in use when in production), impact assessment scope, the
 * export's NAIC columns, and that approving a non-generative model leaves
 * the AI proxy's approved-model list alone.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { computeInherentRisk, effectiveRisk, financialMateriality, summarise } from "@/lib/platform/governance/ai-systems/tiering";
import { parseMethodology, parseOverride, parseProfileUpdate, parseRegistration, registeredKey, residualNeedsRationale } from "@/lib/platform/governance/ai-systems/input";
import { emptyProfile, readAnswers, toMethodology, toProfile } from "@/lib/platform/governance/ai-systems/store";
import { profileView, vendorOf } from "@/lib/platform/governance/ai-systems";
import { EMPTY_ANSWERS, OPERATION_AREAS, isGenerativeAi, type SystemProfile } from "@/lib/platform/governance/ai-systems/types";
import { EMPTY_INPUT, assembleInventory, filterAssets, summarise as summariseInventory, type RegisteredProfile } from "@/lib/platform/governance/inventory/assemble";
import { SYSTEM_CSV_HEADER, inventoryCsv, parseInventoryFilters } from "@/lib/platform/governance/inventory";
import { describeKey, isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { inScope } from "@/lib/platform/governance/impact/scope";
import { applyDecisionEffects, type EffectDeps } from "@/lib/platform/governance/intake/effects";
import type { HumanFields, InventoryReport } from "@/lib/platform/governance/inventory/types";
import type { IntakeView } from "@/lib/platform/governance/intake/types";
import getMessage from "@/constants/messages";

const NOW = new Date("2026-10-29T12:00:00.000Z");
const profile = (patch: Partial<SystemProfile> = {}): SystemProfile => ({ ...emptyProfile("model:pricing-glm-v3", "model"), ...patch, tiering: { ...EMPTY_ANSWERS, ...(patch.tiering ?? {}) } });

describe("inherent risk tier", () => {
	it("needs the core answers before it gives a tier", () => {
		const result = computeInherentRisk(profile(), null);
		expect(result.tier).toBeNull();
		expect(result.missing).toEqual(["directConsumerImpact", "decisionRole", "materialFinancialImpact"]);
		expect(result.unanswered).toEqual(["autonomy", "reversibility", "volume", "dataSensitivity", "vendorDependence"]);
	});

	it("is high for a direct consumer impact decided without a person, whatever the points", () => {
		const result = computeInherentRisk(profile({ directConsumerImpact: true, decisionRole: "automate", materialFinancialImpact: false }), null);
		expect(result.tier).toBe("high");
		expect(result.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(["trigger_consumer_automated", "consumer_direct", "role_automate"]));
	});

	it("is high for an agent acting on consumers without approval, and for consumer impact on sensitive data", () => {
		expect(computeInherentRisk(profile({ directConsumerImpact: true, decisionRole: "support", materialFinancialImpact: false, tiering: { ...EMPTY_ANSWERS, autonomy: "unbounded" } }), null).tier).toBe("high");
		expect(computeInherentRisk(profile({ directConsumerImpact: true, decisionRole: "augment", materialFinancialImpact: false, tiering: { ...EMPTY_ANSWERS, dataSensitivity: "sensitive" } }), null).tier).toBe("high");
		// Support alone does not trigger the sensitive-data rule.
		const support = computeInherentRisk(profile({ directConsumerImpact: true, decisionRole: "support", materialFinancialImpact: false, tiering: { ...EMPTY_ANSWERS, dataSensitivity: "sensitive" } }), null);
		expect(support.tier).toBe("moderate");
		expect(support.points).toBe(5);
	});

	it("is high for a material financial impact that is automated or irreversible", () => {
		expect(computeInherentRisk(profile({ directConsumerImpact: false, decisionRole: "automate", materialFinancialImpact: true }), null).tier).toBe("high");
		expect(computeInherentRisk(profile({ directConsumerImpact: false, decisionRole: "support", materialFinancialImpact: true, tiering: { ...EMPTY_ANSWERS, reversibility: "irreversible" } }), null).tier).toBe("high");
	});

	it("bands by points otherwise: 9+ high, 4–8 moderate, below 4 low", () => {
		const base = { directConsumerImpact: false, materialFinancialImpact: false } as const;
		expect(computeInherentRisk(profile({ ...base, decisionRole: "support" }), null)).toEqual(expect.objectContaining({ tier: "low", points: 0 }));
		expect(computeInherentRisk(profile({ ...base, decisionRole: "augment", tiering: { ...EMPTY_ANSWERS, volume: "high" } }), null)).toEqual(expect.objectContaining({ tier: "moderate", points: 4 }));
		const many = computeInherentRisk(
			profile({ ...base, decisionRole: "augment", tiering: { ...EMPTY_ANSWERS, autonomy: "bounded", reversibility: "hard", volume: "high", dataSensitivity: "sensitive", vendorDependence: "partial" } }),
			null
		);
		expect(many).toEqual(expect.objectContaining({ tier: "high", points: 9, unanswered: [] }));
	});

	it("decides financial materiality from the exposure against the threshold when both are known", () => {
		const p = profile({ materialFinancialImpact: false, tiering: { ...EMPTY_ANSWERS, financialExposure: 2_000_000 } });
		expect(financialMateriality(p, { materialityAmount: 1_000_000 })).toEqual({ value: true, basis: "threshold" });
		expect(financialMateriality(p, { materialityAmount: 5_000_000 })).toEqual({ value: false, basis: "threshold" });
		expect(financialMateriality(p, { materialityAmount: null })).toEqual({ value: false, basis: "recorded" });
		expect(financialMateriality(profile(), null)).toEqual({ value: null, basis: null });
	});

	it("reports the override in place of the inherent tier", () => {
		expect(effectiveRisk({ riskOverride: "low" }, "high")).toBe("low");
		expect(effectiveRisk({ riskOverride: null }, "moderate")).toBe("moderate");
		const view = profileView(profile({ directConsumerImpact: true, decisionRole: "automate", materialFinancialImpact: false, riskOverride: "moderate" }), null);
		expect([view.inherent.tier, view.effectiveRisk]).toEqual(["high", "moderate"]);
		expect(summarise(profile({ riskOverride: "low" }), null)).toEqual(expect.objectContaining({ inherentRisk: null, effectiveRisk: "low", overridden: true }));
	});
});

describe("reading request bodies", () => {
	it("keys a registration by kind and name", () => {
		expect(registeredKey("system", "Claims Triage (v2)")).toBe("application:claims-triage-v2");
		expect(registeredKey("model", " Pricing GLM v3.1 ")).toBe("model:pricing-glm-v3.1");
		expect(registeredKey("model", "!!!")).toBeNull();
		expect(isAssetKey("application:claims-triage-v2")).toBe(true);
		expect(describeKey("application:claims-triage-v2")).toEqual({ type: "application", name: "claims-triage-v2" });
	});

	it("takes every NAIC field and refuses what it does not know", () => {
		const [err, parsed] = parseRegistration({
			kind: "model",
			name: "Pricing GLM",
			operationAreas: ["ratemaking", "marketing"],
			linesOfBusiness: ["Personal Auto", "personal auto", " Homeowners "],
			modelTypes: ["glm"],
			decisionRole: "automate",
			directConsumerImpact: true,
			materialFinancialImpact: null,
			implementationDate: "2025-01-15",
			development: "third_party",
			vendorKey: "vendor:verisk",
			purchased: true,
			training: "external",
			tiering: { autonomy: "none", financialExposure: "1,250,000" },
		});
		expect(err).toBeNull();
		expect(parsed!.key).toBe("model:pricing-glm");
		expect(parsed!.patch).toEqual(
			expect.objectContaining({ operationAreas: ["marketing", "ratemaking"], linesOfBusiness: ["Personal Auto", "Homeowners"], implementationDate: "2025-01-15", tiering: { autonomy: "none", financialExposure: 1_250_000 } })
		);
		for (const bad of [
			{ kind: "model" },
			{ name: "x" },
			{ kind: "model", name: "x", implementationDate: "2025-02-30" },
			{ kind: "model", name: "x", linesOfBusiness: Array.from({ length: 21 }, (_, i) => `L${i}`) },
			{ kind: "model", name: "x", description: "x".repeat(2001) },
			{ kind: "model", name: "x", parentKey: "model:x" },
			{ kind: "model", name: "x", tiering: { mood: "high" } },
		]) {
			expect(parseRegistration(bad)[0]).not.toBeNull();
		}
		expect(parseRegistration(null)[0]).not.toBeNull();
	});

	it("reads a profile update, an override and the methodology", () => {
		expect(parseProfileUpdate({ key: "otel:app" })[0]).not.toBeNull();
		expect(parseProfileUpdate({ key: "otel:app", parentKey: "otel:app" })[0]).not.toBeNull();
		expect(parseProfileUpdate({ key: "otel:app", productionStatus: null })[1]).toEqual({ key: "otel:app", patch: { productionStatus: null } });
		expect(parseOverride({ key: "otel:app", risk: "high", reason: " because " })[1]).toEqual({ key: "otel:app", risk: "high", reason: "because" });
		expect(parseOverride({ key: "otel:app", risk: null, reason: "ignored" })[1]).toEqual({ key: "otel:app", risk: null, reason: "" });
		expect(parseOverride({ key: "otel:app", risk: "high" })[0]).toBe(getMessage().AI_SYSTEM_OVERRIDE_NEEDS_REASON);
		expect(parseMethodology({ materialityAmount: 1e16 })[0]).not.toBeNull();
		expect(parseMethodology({ materialityCurrency: "eur", materialitySetOn: null })[1]).toEqual({ materialityCurrency: "EUR", materialitySetOn: null });
		expect(residualNeedsRationale({ residualRisk: "low" }, null)).toBe(true);
		expect(residualNeedsRationale({ residualRationale: "" }, { residualRisk: "low", residualRationale: "x" })).toBe(true);
		expect(residualNeedsRationale({ residualRisk: null }, { residualRisk: "low", residualRationale: "" })).toBe(false);
	});

	it("reads stored rows defensively", () => {
		expect(readAnswers({ autonomy: "bogus", volume: "high", financialExposure: "12" })).toEqual({ ...EMPTY_ANSWERS, volume: "high" });
		expect(toProfile({ assetKey: "model:x", kind: "nonsense", operationAreas: ["claims", "bogus"], implementationDate: new Date("2025-01-15T00:00:00Z") })).toEqual(
			expect.objectContaining({ kind: "system", operationAreas: ["claims"], implementationDate: "2025-01-15" })
		);
		expect(toMethodology({ materialityAmount: { toString: () => "1500000.50" } as unknown as number, materialitySetOn: new Date("2026-09-30T00:00:00Z") })).toEqual(
			expect.objectContaining({ materialityAmount: 1_500_000.5, materialityCurrency: "USD", materialitySetOn: "2026-09-30" })
		);
		expect(vendorOf({ vendorKey: "vendor:verisk", vendorName: "" })).toBe("verisk");
	});

	it("has the 13 operation areas of Exhibit A in the Supplement's wording", () => {
		const m = getMessage();
		expect(OPERATION_AREAS).toHaveLength(13);
		expect(OPERATION_AREAS.map((a) => m.NAIC_OPERATION_AREA_LABELS[a])).toEqual([
			"Marketing",
			"Premium Quotes & Discounts",
			"Underwriting/ Eligibility",
			"Ratemaking/ Rate Classification/ Schedule Rating/ Premium Audits",
			"Claims/ Adjudication",
			"Customer Service",
			"Utilization Management/Utilization Review/Prior Authorization/Level of Care Determination",
			"Fraud/Waste & Abuse",
			"Investment/ Capital Management",
			"Reserves/ Valuations",
			"Catastrophe Triage",
			"Reinsurance",
			"Other Insurance Practices",
		]);
	});
});

const OFF = { enabled: false, providers: [], models: [] };
const record = (patch: Partial<HumanFields> = {}): HumanFields => ({
	owner: "",
	businessOwner: "",
	purpose: "",
	useCase: "",
	riskRating: null,
	riskRationale: "",
	notes: "",
	reviewedAt: null,
	statusOverride: null,
	decidedByUserId: null,
	decidedAt: null,
	conditions: "",
	decisionExpiresAt: null,
	detectedAt: null,
	updatedAt: null,
	updatedByUserId: null,
	...patch,
});
const registered = (p: SystemProfile): RegisteredProfile => ({ summary: summarise(p, null), name: p.name, vendor: vendorOf(p) });

describe("the inventory with the register", () => {
	const glm = profile({ registered: true, name: "Pricing GLM v3", productionStatus: "production", directConsumerImpact: true, decisionRole: "automate", materialFinancialImpact: true, vendorKey: "vendor:verisk", modelTypes: ["glm"] });
	const pilot = { ...profile({ registered: true, name: "Claims triage", productionStatus: "pilot" }), assetKey: "application:claims-triage", kind: "system" as const };

	it("lists a registered entry under its own name and vendor, in use only in production", () => {
		const records = new Map([
			["model:pricing-glm-v3", record()],
			["application:claims-triage", record()],
		]);
		const profiles = new Map([
			["model:pricing-glm-v3", registered(glm)],
			["application:claims-triage", registered(pilot)],
		]);
		const assets = assembleInventory(EMPTY_INPUT(), OFF, records, NOW, profiles);
		const byKey = new Map(assets.map((a) => [a.key, a]));
		expect(byKey.get("model:pricing-glm-v3")).toEqual(expect.objectContaining({ type: "model", name: "Pricing GLM v3", vendor: "verisk", active: true }));
		expect(byKey.get("model:pricing-glm-v3")!.aiSystem).toEqual(expect.objectContaining({ registered: true, effectiveRisk: "high", modelTypes: ["glm"] }));
		expect(byKey.get("application:claims-triage")).toEqual(expect.objectContaining({ type: "application", name: "Claims triage", active: false }));
		expect(summariseInventory(assets).highRiskSystems).toBe(1);
		expect(filterAssets(assets, { tier: "high" }).map((a) => a.key)).toEqual(["model:pricing-glm-v3"]);
		expect(filterAssets(assets, { tier: "untiered" }).map((a) => a.key)).toEqual(["application:claims-triage"]);
	});

	it("does not count a retired or rejected registration as in use", () => {
		const records = new Map([["model:pricing-glm-v3", record({ statusOverride: "retired" })]]);
		const [asset] = assembleInventory(EMPTY_INPUT(), OFF, records, NOW, new Map([["model:pricing-glm-v3", registered(glm)]]));
		expect(asset.active).toBe(false);
	});

	it("still lists a registration whose register entry is missing", () => {
		const assets = assembleInventory(EMPTY_INPUT(), OFF, new Map(), NOW, new Map([["model:pricing-glm-v3", registered(glm)]]));
		expect(assets.map((a) => a.key)).toEqual(["model:pricing-glm-v3"]);
	});

	it("puts a registered system in production, a high-tier model and a stand-alone model with impact in impact assessment scope", () => {
		const base = { active: true, status: "not_covered" as const, record: null };
		expect(inScope({ ...base, type: "application" })).toBe(true);
		expect(inScope({ ...base, type: "model", aiSystem: summarise(glm, null) })).toBe(true);
		const component = summarise({ ...glm, parentKey: "application:claims-triage", decisionRole: "support", directConsumerImpact: true, materialFinancialImpact: false }, null);
		expect(component.effectiveRisk).not.toBe("high");
		expect(inScope({ ...base, type: "model", aiSystem: component })).toBe(false);
		expect(inScope({ ...base, type: "model", aiSystem: { ...component, parentKey: null } })).toBe(true);
		expect(inScope({ ...base, type: "model" })).toBe(false);
		expect(inScope({ ...base, active: false, type: "model", aiSystem: summarise(glm, null) })).toBe(false);
	});

	it("filters by tier and refuses a tier it does not know", () => {
		expect(parseInventoryFilters(new URLSearchParams("tier=high"))[1]).toEqual({ tier: "high" });
		expect(parseInventoryFilters(new URLSearchParams("tier=untiered"))[1]).toEqual({ tier: "untiered" });
		expect(parseInventoryFilters(new URLSearchParams("tier=extreme"))[0]).not.toBeNull();
	});

	it("adds the NAIC columns to the CSV export when the register was read", () => {
		const records = new Map([["model:pricing-glm-v3", record()]]);
		const assets = assembleInventory(EMPTY_INPUT(), OFF, records, NOW, new Map([["model:pricing-glm-v3", registered({ ...glm, operationAreas: ["ratemaking"] })]]));
		const report = { assets } as unknown as InventoryReport;
		const plain = inventoryCsv(report);
		expect(plain.split("\n")[0]).not.toContain("operation_areas");
		const views = new Map([["model:pricing-glm-v3", profileView({ ...glm, operationAreas: ["ratemaking"] }, null)]]);
		const csv = inventoryCsv(report, undefined, views);
		const [header, row] = csv.split("\n");
		for (const column of SYSTEM_CSV_HEADER) expect(header).toContain(column);
		expect(row).toContain("Ratemaking/ Rate Classification/ Schedule Rating/ Premium Audits");
		expect(row).toContain("Generalized Linear Models (GLMs)");
		expect(row).toContain("trigger_consumer_automated");
	});
});

describe("approving a model through an AI request", () => {
	const view = (patch: Partial<IntakeView> = {}) =>
		({
			id: "cintake000000000000000001",
			assetType: "model",
			assetKey: "model:pricing-glm-v3",
			name: "pricing-glm-v3",
			vendor: "verisk",
			status: "approved",
			riskRating: "medium",
			owner: "Pricing",
			purpose: "",
			useCase: "",
			conditions: "",
			decisionExpiresAt: null,
			dataCategories: [],
			...patch,
		}) as unknown as IntakeView;
	const deps = (modelTypes: string[] | null): EffectDeps & { listed: unknown[] } => {
		const listed: unknown[] = [];
		return {
			listed,
			saveRecord: (async () => [null, { before: null, after: {}, changed: ["statusOverride"] }]) as unknown as EffectDeps["saveRecord"],
			getPolicy: async () => ({ enabled: true, providers: ["verisk"], models: ["other-*"] }),
			updatePolicy: (async (_t: string, next: unknown) => {
				listed.push(next);
				return next;
			}) as unknown as EffectDeps["updatePolicy"],
			createRisk: (async () => ({ id: "x" })) as unknown as EffectDeps["createRisk"],
			getProfile: async () => (modelTypes ? { modelTypes } : null),
		};
	};

	it("leaves the approved-model list alone for a model recorded as a GLM", async () => {
		const d = deps(["glm"]);
		const result = await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, d);
		expect(result.effects).toContainEqual({ kind: "approved_models", outcome: "skipped", code: "not_generative" });
		expect(d.listed).toEqual([]);
		expect(getMessage().INTAKE_EFFECT_LABELS["approved_models/not_generative"]).toBeTruthy();
	});

	it("lists a generative model, and one with no profile, as before", async () => {
		for (const types of [["generative", "glm"], null]) {
			const d = deps(types);
			const result = await applyDecisionEffects("cfg_a", view(), "rev", {}, NOW, d);
			expect(result.effects).toContainEqual({ kind: "approved_models", outcome: "applied", code: "model_added" });
			expect(d.listed).toHaveLength(1);
		}
		expect(isGenerativeAi([])).toBe(true);
		expect(isGenerativeAi(["other_ml"])).toBe(false);
	});
});
