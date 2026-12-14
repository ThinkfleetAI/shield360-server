// SHIELD: NAIC AI system register — checking what a request asks to record.
// Pure: every route parses through here before it touches storage. A field
// left out keeps its value; an unknown value is refused, not ignored.
// Anything else in the body (a database config id included) is ignored: the
// tenant is always the caller's own.

import getMessage from "@/constants/messages";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import {
	AUTONOMY_LEVELS,
	DATA_SENSITIVITY_LEVELS,
	DECISION_ROLES,
	DEVELOPMENT_SOURCES,
	MODEL_TYPES,
	OPERATION_AREAS,
	PRODUCTION_STATUSES,
	REVERSIBILITY_LEVELS,
	RISK_TIERS,
	SYSTEM_KINDS,
	TRAINING_SOURCES,
	VENDOR_DEPENDENCE_LEVELS,
	VOLUME_LEVELS,
	type RiskMethodology,
	type RiskTier,
	type SystemKind,
	type SystemProfile,
	type TieringAnswers,
} from "./types";

export const LIMITS = {
	name: 200,
	description: 2000,
	text: 4000,
	version: 100,
	lineOfBusiness: 100,
	linesOfBusiness: 20,
	reason: 2000,
	currency: 3,
	/** A threshold or exposure above this is a typing mistake. */
	amount: 1e15,
} as const;

/** The profile fields a person sets. */
export type ProfilePatch = Partial<
	Pick<
		SystemProfile,
		| "kind"
		| "name"
		| "description"
		| "parentKey"
		| "operationAreas"
		| "linesOfBusiness"
		| "modelTypes"
		| "agenticObjectives"
		| "agenticActions"
		| "decisionRole"
		| "directConsumerImpact"
		| "consumerImpactDetail"
		| "materialFinancialImpact"
		| "financialImpactBasis"
		| "financialStatementEffect"
		| "version"
		| "implementationDate"
		| "productionStatus"
		| "development"
		| "vendorKey"
		| "vendorName"
		| "purchased"
		| "builtForCompany"
		| "modifiable"
		| "training"
		| "limitations"
		| "modelRisks"
		| "humanInLoop"
		| "errorHandling"
		| "residualRisk"
		| "residualRationale"
	>
> & { tiering?: Partial<TieringAnswers> };

type Body = Record<string, unknown>;
type Result<T> = [string | null, T | null];

const TEXT_FIELDS = {
	description: LIMITS.description,
	agenticObjectives: LIMITS.text,
	agenticActions: LIMITS.text,
	consumerImpactDetail: LIMITS.text,
	financialImpactBasis: LIMITS.text,
	financialStatementEffect: LIMITS.text,
	vendorName: LIMITS.name,
	limitations: LIMITS.text,
	modelRisks: LIMITS.text,
	errorHandling: LIMITS.text,
	residualRationale: LIMITS.text,
	version: LIMITS.version,
} as const;

const BOOL_FIELDS = ["directConsumerImpact", "materialFinancialImpact", "purchased", "builtForCompany", "modifiable", "humanInLoop"] as const;

const CHOICE_FIELDS: Record<string, readonly string[]> = {
	kind: SYSTEM_KINDS,
	decisionRole: DECISION_ROLES,
	productionStatus: PRODUCTION_STATUSES,
	development: DEVELOPMENT_SOURCES,
	training: TRAINING_SOURCES,
	residualRisk: RISK_TIERS,
};

const TIERING_CHOICES: Record<string, readonly string[]> = {
	autonomy: AUTONOMY_LEVELS,
	reversibility: REVERSIBILITY_LEVELS,
	volume: VOLUME_LEVELS,
	dataSensitivity: DATA_SENSITIVITY_LEVELS,
	vendorDependence: VENDOR_DEPENDENCE_LEVELS,
};

const isObject = (value: unknown): value is Body => !!value && typeof value === "object" && !Array.isArray(value);
const hasControl = (value: string) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

/** A yyyy-mm-dd day between 1900 and 2100; null for empty; undefined when malformed. */
export function parseDate(value: unknown): string | null | undefined {
	if (value === null || value === "") return null;
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
	const date = new Date(`${value}T00:00:00Z`);
	if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return undefined;
	const year = date.getUTCFullYear();
	return year < 1900 || year > 2100 ? undefined : value;
}

function parseAmount(value: unknown): number | null | undefined {
	if (value === null || value === "") return null;
	const n = typeof value === "string" ? Number(value.replace(/[,_\s]/g, "")) : value;
	if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > LIMITS.amount) return undefined;
	return Math.round(n * 100) / 100;
}

function parseList(value: unknown, allowed: readonly string[]): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	if (value.some((v) => typeof v !== "string" || !allowed.includes(v))) return undefined;
	return allowed.filter((a) => value.includes(a));
}

function parseLinesOfBusiness(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || value.length > LIMITS.linesOfBusiness) return undefined;
	const out: string[] = [];
	for (const v of value) {
		if (typeof v !== "string") return undefined;
		const line = v.trim();
		if (!line) continue;
		if (line.length > LIMITS.lineOfBusiness || hasControl(line)) return undefined;
		if (!out.some((o) => o.toLowerCase() === line.toLowerCase())) out.push(line);
	}
	return out;
}

/** The profile fields in a body. `key` is the asset the patch is for, so a model cannot be its own parent. */
export function parseProfileFields(body: Body, key: string | null): Result<ProfilePatch> {
	const m = getMessage();
	const patch: ProfilePatch = {};

	for (const [field, max] of Object.entries(TEXT_FIELDS)) {
		const value = body[field];
		if (value === undefined) continue;
		if (typeof value !== "string" || hasControl(value.replace(/[\n\r\t]/g, ""))) return [m.AI_SYSTEM_INVALID_FIELD(field), null];
		if (value.trim().length > max) return [m.AI_SYSTEM_TOO_LONG(field, max), null];
		(patch as Record<string, unknown>)[field] = value.trim();
	}
	if (body.name !== undefined) {
		if (typeof body.name !== "string" || !body.name.trim() || hasControl(body.name)) return [m.AI_SYSTEM_INVALID_NAME, null];
		if (body.name.trim().length > LIMITS.name) return [m.AI_SYSTEM_TOO_LONG("name", LIMITS.name), null];
		patch.name = body.name.trim();
	}
	for (const field of BOOL_FIELDS) {
		const value = body[field];
		if (value === undefined) continue;
		if (value !== null && typeof value !== "boolean") return [m.AI_SYSTEM_INVALID_FIELD(field), null];
		patch[field] = value as boolean | null;
	}
	for (const [field, allowed] of Object.entries(CHOICE_FIELDS)) {
		const value = body[field];
		if (value === undefined) continue;
		if (value === null || value === "") {
			if (field === "kind") return [m.AI_SYSTEM_INVALID_FIELD(field), null];
			(patch as Record<string, unknown>)[field] = null;
		} else if (typeof value === "string" && allowed.includes(value)) (patch as Record<string, unknown>)[field] = value;
		else return [m.AI_SYSTEM_INVALID_FIELD(field), null];
	}
	if (body.operationAreas !== undefined) {
		const areas = parseList(body.operationAreas, OPERATION_AREAS);
		if (!areas) return [m.AI_SYSTEM_INVALID_FIELD("operationAreas"), null];
		patch.operationAreas = areas as ProfilePatch["operationAreas"];
	}
	if (body.modelTypes !== undefined) {
		const types = parseList(body.modelTypes, MODEL_TYPES);
		if (!types) return [m.AI_SYSTEM_INVALID_FIELD("modelTypes"), null];
		patch.modelTypes = types as ProfilePatch["modelTypes"];
	}
	if (body.linesOfBusiness !== undefined) {
		const lines = parseLinesOfBusiness(body.linesOfBusiness);
		if (!lines) return [m.AI_SYSTEM_INVALID_LINES(LIMITS.linesOfBusiness, LIMITS.lineOfBusiness), null];
		patch.linesOfBusiness = lines;
	}
	if (body.implementationDate !== undefined) {
		const day = parseDate(body.implementationDate);
		if (day === undefined) return [m.AI_SYSTEM_INVALID_FIELD("implementationDate"), null];
		patch.implementationDate = day;
	}
	if (body.parentKey !== undefined) {
		if (body.parentKey === null || body.parentKey === "") patch.parentKey = null;
		else if (!isAssetKey(body.parentKey) || body.parentKey === key) return [m.AI_SYSTEM_INVALID_FIELD("parentKey"), null];
		else patch.parentKey = body.parentKey;
	}
	if (body.vendorKey !== undefined) {
		if (body.vendorKey === null || body.vendorKey === "") patch.vendorKey = null;
		else if (!isAssetKey(body.vendorKey) || !body.vendorKey.startsWith("vendor:")) return [m.AI_SYSTEM_INVALID_FIELD("vendorKey"), null];
		else patch.vendorKey = body.vendorKey;
	}
	if (body.tiering !== undefined) {
		if (!isObject(body.tiering)) return [m.AI_SYSTEM_INVALID_FIELD("tiering"), null];
		const tiering: Partial<TieringAnswers> = {};
		for (const [field, value] of Object.entries(body.tiering)) {
			if (field === "financialExposure") {
				const amount = parseAmount(value);
				if (amount === undefined) return [m.AI_SYSTEM_INVALID_FIELD("financialExposure"), null];
				tiering.financialExposure = amount;
				continue;
			}
			const allowed = TIERING_CHOICES[field];
			if (!allowed) return [m.AI_SYSTEM_INVALID_FIELD(`tiering.${field}`), null];
			if (value === null || value === "") (tiering as Record<string, unknown>)[field] = null;
			else if (typeof value === "string" && allowed.includes(value)) (tiering as Record<string, unknown>)[field] = value;
			else return [m.AI_SYSTEM_INVALID_FIELD(`tiering.${field}`), null];
		}
		patch.tiering = tiering;
	}
	return [null, patch];
}

/** A residual risk must say why: refused when the profile after the patch has one without a rationale. */
export function residualNeedsRationale(patch: ProfilePatch, before: Pick<SystemProfile, "residualRisk" | "residualRationale"> | null): boolean {
	const risk = patch.residualRisk !== undefined ? patch.residualRisk : (before?.residualRisk ?? null);
	const rationale = patch.residualRationale !== undefined ? patch.residualRationale : (before?.residualRationale ?? "");
	return !!risk && !rationale;
}

/** PUT /api/governance/ai-systems/profile: `{ key, …fields }`. */
export function parseProfileUpdate(input: unknown): Result<{ key: string; patch: ProfilePatch }> {
	const m = getMessage();
	if (!isObject(input)) return [m.AI_SYSTEM_INVALID_BODY, null];
	if (!isAssetKey(input.key)) return [m.INVENTORY_INVALID_KEY, null];
	const [err, patch] = parseProfileFields(input, input.key);
	if (err || !patch) return [err, null];
	if (!Object.keys(patch).length) return [m.INVENTORY_NOTHING_TO_CHANGE, null];
	return [null, { key: input.key, patch }];
}

/** The key a hand-registered entry gets: `application:<slug>` for an AI System, `model:<slug>` for an AI Model. */
export function registeredKey(kind: SystemKind, name: string): string | null {
	const slug = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "")
		.slice(0, 120);
	if (!slug) return null;
	const key = `${kind === "model" ? "model" : "application"}:${slug}`;
	return isAssetKey(key) ? key : null;
}

/** POST /api/governance/ai-systems: `{ kind, name, …fields }`. */
export function parseRegistration(input: unknown): Result<{ key: string; patch: ProfilePatch & { kind: SystemKind; name: string } }> {
	const m = getMessage();
	if (!isObject(input)) return [m.AI_SYSTEM_INVALID_BODY, null];
	if (input.kind === undefined) return [m.AI_SYSTEM_INVALID_FIELD("kind"), null];
	if (input.name === undefined) return [m.AI_SYSTEM_INVALID_NAME, null];
	const [err, patch] = parseProfileFields(input, null);
	if (err || !patch || !patch.kind || !patch.name) return [err || m.AI_SYSTEM_INVALID_BODY, null];
	const key = registeredKey(patch.kind, patch.name);
	if (!key) return [m.AI_SYSTEM_INVALID_NAME, null];
	if (patch.parentKey === key) return [m.AI_SYSTEM_INVALID_FIELD("parentKey"), null];
	return [null, { key, patch: { ...patch, kind: patch.kind, name: patch.name } }];
}

/** PUT /api/governance/ai-systems/override: `{ key, risk, reason }`; `risk: null` clears it. */
export function parseOverride(input: unknown): Result<{ key: string; risk: RiskTier | null; reason: string }> {
	const m = getMessage();
	if (!isObject(input)) return [m.AI_SYSTEM_INVALID_BODY, null];
	if (!isAssetKey(input.key)) return [m.INVENTORY_INVALID_KEY, null];
	const risk = input.risk;
	if (risk !== null && !(typeof risk === "string" && (RISK_TIERS as readonly string[]).includes(risk))) return [m.AI_SYSTEM_INVALID_FIELD("risk"), null];
	const reason = typeof input.reason === "string" ? input.reason.trim() : input.reason === undefined || input.reason === null ? "" : null;
	if (reason === null) return [m.AI_SYSTEM_INVALID_FIELD("reason"), null];
	if (reason.length > LIMITS.reason) return [m.AI_SYSTEM_TOO_LONG("reason", LIMITS.reason), null];
	if (risk && !reason) return [m.AI_SYSTEM_OVERRIDE_NEEDS_REASON, null];
	return [null, { key: input.key, risk: risk as RiskTier | null, reason: risk ? reason : "" }];
}

export type MethodologyPatch = Partial<Pick<RiskMethodology, "materialityAmount" | "materialityCurrency" | "materialityBasis" | "materialitySetBy" | "materialitySetOn" | "riskCriteria">>;

/** PUT /api/governance/ai-systems/methodology. */
export function parseMethodology(input: unknown): Result<MethodologyPatch> {
	const m = getMessage();
	if (!isObject(input)) return [m.AI_SYSTEM_INVALID_BODY, null];
	const patch: MethodologyPatch = {};
	if (input.materialityAmount !== undefined) {
		const amount = parseAmount(input.materialityAmount);
		if (amount === undefined) return [m.AI_SYSTEM_INVALID_FIELD("materialityAmount"), null];
		patch.materialityAmount = amount;
	}
	if (input.materialityCurrency !== undefined) {
		if (typeof input.materialityCurrency !== "string" || !/^[A-Za-z]{3}$/.test(input.materialityCurrency.trim())) return [m.AI_SYSTEM_INVALID_FIELD("materialityCurrency"), null];
		patch.materialityCurrency = input.materialityCurrency.trim().toUpperCase();
	}
	for (const [field, max] of [
		["materialityBasis", LIMITS.text],
		["materialitySetBy", LIMITS.name],
		["riskCriteria", LIMITS.text],
	] as const) {
		const value = input[field];
		if (value === undefined) continue;
		if (typeof value !== "string" || hasControl(value.replace(/[\n\r\t]/g, ""))) return [m.AI_SYSTEM_INVALID_FIELD(field), null];
		if (value.trim().length > max) return [m.AI_SYSTEM_TOO_LONG(field, max), null];
		patch[field] = value.trim();
	}
	if (input.materialitySetOn !== undefined) {
		const day = parseDate(input.materialitySetOn);
		if (day === undefined) return [m.AI_SYSTEM_INVALID_FIELD("materialitySetOn"), null];
		patch.materialitySetOn = day;
	}
	if (!Object.keys(patch).length) return [m.INVENTORY_NOTHING_TO_CHANGE, null];
	return [null, patch];
}
