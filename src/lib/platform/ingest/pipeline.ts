import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { compilePattern, type RedactionPattern } from "@/lib/platform/otlp/enrich/redact";

// What the ingest pipeline does to telemetry, per database config.
//
// Three steps, each switchable: vendor attribute names mapped to the
// OpenTelemetry GenAI names the platform reads, secrets scrubbed from string
// values, and a cost put on spans that carry a model and token counts. The
// same policy drives both write paths — the collector's shield360enrich
// processor, reached through the OpAMP server, and the platform's own OTLP
// write for tenants on their own ClickHouse — so a setting changes what is
// stored wherever it is stored.

export type IngestPipelinePolicy = {
	mapVendorAttributes: boolean;
	redactSecrets: boolean;
	priceAtIngest: boolean;
	/** Replace a cost the SDK set with the platform's own. Off: the SDK may know a contract rate. */
	overwriteSdkCost: boolean;
	/** The organisation's own patterns, applied after the built-in list. */
	extraRedactionPatterns: RedactionPattern[];
};

export const DEFAULT_INGEST_PIPELINE_POLICY: IngestPipelinePolicy = {
	mapVendorAttributes: true,
	redactSecrets: true,
	priceAtIngest: true,
	overwriteSdkCost: false,
	extraRedactionPatterns: [],
};

export const MAX_EXTRA_PATTERNS = 50;
export const MAX_PATTERN_LENGTH = 500;

const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

const FLAGS = ["mapVendorAttributes", "redactSecrets", "priceAtIngest", "overwriteSdkCost"] as const;

/**
 * Validates a policy update. Returns the normalised policy, or an error
 * message for the caller to send back.
 */
export function parseIngestPipelinePolicy(input: unknown): [string | null, IngestPipelinePolicy | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		return [m.INGEST_PIPELINE_NOT_OBJECT, null];
	}
	const body = input as Record<string, unknown>;
	for (const key of FLAGS) {
		if (typeof body[key] !== "boolean") {
			return [m.INGEST_PIPELINE_INVALID_FLAG.replace("{key}", key), null];
		}
	}
	const rawPatterns = body.extraRedactionPatterns ?? [];
	if (!Array.isArray(rawPatterns)) return [m.INGEST_PIPELINE_INVALID_PATTERNS, null];
	if (rawPatterns.length > MAX_EXTRA_PATTERNS) return [m.INGEST_PIPELINE_TOO_MANY_PATTERNS, null];

	const patterns: RedactionPattern[] = [];
	const names = new Set<string>();
	for (const raw of rawPatterns) {
		if (!raw || typeof raw !== "object") return [m.INGEST_PIPELINE_INVALID_PATTERNS, null];
		const { name, regex } = raw as Record<string, unknown>;
		const trimmedName = typeof name === "string" ? name.trim() : "";
		if (!NAME.test(trimmedName)) {
			return [m.INGEST_PIPELINE_INVALID_PATTERN_NAME, null];
		}
		const invalidRegex = m.INGEST_PIPELINE_INVALID_PATTERN_REGEX.replace("{name}", trimmedName);
		if (typeof regex !== "string" || !regex.trim() || regex.length > MAX_PATTERN_LENGTH) {
			return [invalidRegex, null];
		}
		if (names.has(trimmedName)) {
			return [m.INGEST_PIPELINE_DUPLICATE_PATTERN.replace("{name}", trimmedName), null];
		}
		names.add(trimmedName);
		try {
			compilePattern({ name: trimmedName, regex: regex.trim() });
		} catch (err) {
			const detail = err instanceof Error ? err.message : "";
			return [`${invalidRegex} ${detail}`.trim(), null];
		}
		patterns.push({ name: trimmedName, regex: regex.trim() });
	}

	return [
		null,
		{
			mapVendorAttributes: body.mapVendorAttributes as boolean,
			redactSecrets: body.redactSecrets as boolean,
			priceAtIngest: body.priceAtIngest as boolean,
			overwriteSdkCost: body.overwriteSdkCost as boolean,
			extraRedactionPatterns: patterns,
		},
	];
}

type PolicyRow = {
	mapVendorAttributes: boolean;
	redactSecrets: boolean;
	priceAtIngest: boolean;
	overwriteSdkCost: boolean;
	extraRedactionPatterns: string;
};

function patternsFromJson(raw: string): RedactionPattern[] {
	try {
		const parsed = JSON.parse(raw || "[]");
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((p) => p && typeof p.name === "string" && typeof p.regex === "string")
			.map((p) => ({ name: p.name, regex: p.regex }));
	} catch {
		return [];
	}
}

function fromRow(row: PolicyRow | null): IngestPipelinePolicy {
	if (!row) return { ...DEFAULT_INGEST_PIPELINE_POLICY, extraRedactionPatterns: [] };
	return {
		mapVendorAttributes: row.mapVendorAttributes,
		redactSecrets: row.redactSecrets,
		priceAtIngest: row.priceAtIngest,
		overwriteSdkCost: row.overwriteSdkCost,
		extraRedactionPatterns: patternsFromJson(row.extraRedactionPatterns),
	};
}

/** The policy for a database config; the defaults when none has been saved. */
export async function getIngestPipelinePolicy(databaseConfigId: string): Promise<IngestPipelinePolicy> {
	const row = await prisma.ingestPipelinePolicy.findUnique({ where: { databaseConfigId } });
	return fromRow(row);
}

export async function updateIngestPipelinePolicy(
	databaseConfigId: string,
	policy: IngestPipelinePolicy,
	userId?: string
): Promise<IngestPipelinePolicy> {
	const data = {
		mapVendorAttributes: policy.mapVendorAttributes,
		redactSecrets: policy.redactSecrets,
		priceAtIngest: policy.priceAtIngest,
		overwriteSdkCost: policy.overwriteSdkCost,
		extraRedactionPatterns: JSON.stringify(policy.extraRedactionPatterns),
		updatedByUserId: userId ?? null,
	};
	const row = await prisma.ingestPipelinePolicy.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, ...data },
		update: data,
	});
	policyCache.delete(databaseConfigId);
	return fromRow(row);
}

/** How long the ingest path reuses a policy before reading it again. */
export const POLICY_CACHE_TTL_MS = 30_000;

const policyCache = new Map<string, { at: number; policy: IngestPipelinePolicy }>();

/**
 * The policy as the ingest path reads it: cached briefly, because it is asked
 * for on every export request and changes rarely.
 */
export async function getIngestPipelinePolicyCached(
	databaseConfigId: string,
	now: number = Date.now()
): Promise<IngestPipelinePolicy> {
	const cached = policyCache.get(databaseConfigId);
	if (cached && now - cached.at < POLICY_CACHE_TTL_MS) return cached.policy;
	const policy = await getIngestPipelinePolicy(databaseConfigId);
	policyCache.set(databaseConfigId, { at: now, policy });
	return policy;
}

/** For tests. */
export function resetIngestPipelinePolicyCache(): void {
	policyCache.clear();
}
