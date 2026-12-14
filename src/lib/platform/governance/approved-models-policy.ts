import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";

// SHIELD: the approved list itself — its shape, its rule, what enforcement
// points are handed, and its storage — with no ClickHouse or session imports,
// so the device policy and the hosted proxy can read it cheaply. The report of
// use outside the list is in approved-models.ts, which re-exports this.
//
// Which AI providers and models the organisation has approved, per database
// config, and the use the machines report outside that list.
//
// Shadow AI asks "is anyone paying for this centrally?"; this asks "is it
// allowed at all?". A company can hold seats for a tool and still not want
// its code sent to every model the tool offers, and it can approve a model
// it holds no seat for. The two answers are kept apart for that reason.
//
// A provider is approved as a whole unless models are listed: then only the
// listed models are, from whichever approved provider serves them. A model is
// matched on its name, with `*` standing for any run of characters, so
// "claude-*" covers every Claude model and a new release needs no edit.

export type ApprovedModelsPolicy = {
	/** Off: nothing is checked, and nothing is reported. */
	enabled: boolean;
	/** Vendor ids as the rest of the platform names them ("openai", "anthropic"). */
	providers: string[];
	/** Model name patterns; empty means every model of an approved provider. */
	models: string[];
};

export const DEFAULT_APPROVED_MODELS_POLICY: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };

export const MAX_ENTRIES = 200;
const PROVIDER = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;
const MODEL = /^[A-Za-z0-9*][A-Za-z0-9._:/@*-]{0,127}$/;

/** Validates an update. Returns the normalised policy, or an error for the caller to send back. */
export function parseApprovedModelsPolicy(input: unknown): [string | null, ApprovedModelsPolicy | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.APPROVED_MODELS_NOT_OBJECT, null];
	const body = input as Record<string, unknown>;
	if (typeof body.enabled !== "boolean") return [m.APPROVED_MODELS_INVALID_ENABLED, null];

	const list = (value: unknown, pattern: RegExp, invalid: (entry: string) => string, normalise: (entry: string) => string) => {
		if (value === undefined) return [null, [] as string[]] as const;
		if (!Array.isArray(value)) return [m.APPROVED_MODELS_NOT_LIST, null] as const;
		if (value.length > MAX_ENTRIES) return [m.APPROVED_MODELS_TOO_MANY(MAX_ENTRIES), null] as const;
		const out = new Set<string>();
		for (const raw of value) {
			const entry = typeof raw === "string" ? raw.trim() : "";
			if (!pattern.test(entry)) return [invalid(typeof raw === "string" ? raw.slice(0, 64) : String(raw).slice(0, 64)), null] as const;
			const normalised = normalise(entry);
			if (normalised) out.add(normalised);
		}
		return [null, Array.from(out)] as const;
	};

	const [providerErr, providers] = list(body.providers, PROVIDER, m.APPROVED_MODELS_INVALID_PROVIDER, normalizeVendor);
	if (providerErr || !providers) return [providerErr, null];
	const [modelErr, models] = list(body.models, MODEL, m.APPROVED_MODELS_INVALID_MODEL, (entry) => entry.toLowerCase());
	if (modelErr || !models) return [modelErr, null];
	if (body.enabled && !providers.length) return [m.APPROVED_MODELS_NEEDS_PROVIDER, null];

	return [null, { enabled: body.enabled, providers, models }];
}

function patternToRegExp(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
	return new RegExp(`^${escaped}$`, "i");
}

/**
 * Whether a use is inside the policy. `model` is empty when the evidence names
 * only a provider (a process's network traffic): then the provider decides.
 */
export function isApproved(policy: ApprovedModelsPolicy, vendor: string, model = ""): boolean {
	if (!policy.enabled) return true;
	if (!policy.providers.includes(normalizeVendor(vendor))) return false;
	if (!model || !policy.models.length) return true;
	// A model may arrive with its provider's prefix ("anthropic/claude-…",
	// "us.anthropic.claude-…"); the listed name is matched against the last part too.
	const candidates = [model, model.split("/").pop() || model];
	return policy.models.some((pattern) => {
		const re = patternToRegExp(pattern);
		return candidates.some((candidate) => re.test(candidate));
	});
}

// ---------------------------------------------------------------- enforcement

/**
 * What an enforcement point is handed to check requests against: the mode
 * from the central policy and the environment's list. Nothing when the mode
 * is off or the list is off, so a client that receives nothing checks
 * nothing — the same answer as before either existed.
 */
export type ApprovedModelsEnforcement = { mode: "warn" | "block"; providers: string[]; models: string[] };

export function approvedModelsEnforcement(policy: ApprovedModelsPolicy, mode: string | undefined): ApprovedModelsEnforcement | undefined {
	if ((mode !== "warn" && mode !== "block") || !policy.enabled || !policy.providers.length) return undefined;
	return { mode, providers: [...policy.providers].sort(), models: [...policy.models].sort() };
}

// ---------------------------------------------------------------- storage

type PolicyRow = { enabled: boolean; providers: string; models: string };

function listFromJson(raw: string): string[] {
	try {
		const parsed = JSON.parse(raw || "[]");
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
	} catch {
		return [];
	}
}

function fromRow(row: PolicyRow | null): ApprovedModelsPolicy {
	if (!row) return { ...DEFAULT_APPROVED_MODELS_POLICY, providers: [], models: [] };
	return { enabled: row.enabled, providers: listFromJson(row.providers), models: listFromJson(row.models) };
}

/** The policy for a database config; off when none has been saved. */
export async function getApprovedModelsPolicy(databaseConfigId: string): Promise<ApprovedModelsPolicy> {
	return fromRow(await prisma.approvedModelsPolicy.findUnique({ where: { databaseConfigId } }));
}

export async function updateApprovedModelsPolicy(
	databaseConfigId: string,
	policy: ApprovedModelsPolicy,
	userId?: string
): Promise<ApprovedModelsPolicy> {
	const data = {
		enabled: policy.enabled,
		providers: JSON.stringify(policy.providers),
		models: JSON.stringify(policy.models),
		updatedByUserId: userId ?? null,
	};
	const row = await prisma.approvedModelsPolicy.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, ...data },
		update: data,
	});
	return fromRow(row);
}
