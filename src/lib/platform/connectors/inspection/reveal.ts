import { createHash } from "crypto";
import { connectorDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { INSPECTION_FINDINGS_TABLE } from "./findings";
import { INSPECTABLE_FIELDS } from "./run";
import type { SensitiveEntity } from "./types";
import { keptKinds, type DataRetentionSettings, type PersonalKind } from "@/lib/platform/retention/model";

// SHIELD: sensitive-value reveal — the value behind one finding.
//
// A finding holds where a value was and a hash of it, never the value. The
// value is read back from the span it was found in, which holds it only when
// the organization keeps that kind of data unmasked (Data retention). There
// is no second copy: when content ages out, or the kind is masked again, the
// value is gone and the reveal says so. The value read is checked against the
// finding's hash, so a span that changed or was masked reveals nothing.

/** The finding entities a reveal can show, and the kept kind each needs. */
export const REVEAL_KIND_OF: Partial<Record<SensitiveEntity, PersonalKind>> = {
	email: "email",
	phone: "phone",
	national_id: "ssn",
	bank_account: "iban",
	payment_card: "payment_card",
};

const HEX16 = /^[0-9a-f]{16}$/;
const HEX32 = /^[0-9a-f]{32}$/;
/** Longest value a reveal returns; no kind it covers is longer. */
const MAX_VALUE_LENGTH = 128;
const MAX_OFFSET = 4 * 1024 * 1024;

export type RevealTarget = { subjectId: string; field: string; start: number; matchHash: string };

export type RevealOutcome =
	| { ok: true; kind: PersonalKind; value: string }
	| { ok: false; reason: "not_found" | "not_revealable" | "not_kept" | "gone" };

/** The finding a request names, or null when it is malformed. */
export function parseRevealTarget(body: unknown): RevealTarget | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const b = body as Record<string, unknown>;
	const subjectId = typeof b.subjectId === "string" ? b.subjectId : "";
	const field = typeof b.field === "string" ? b.field : "";
	const matchHash = typeof b.matchHash === "string" ? b.matchHash : "";
	const start = typeof b.start === "number" && Number.isInteger(b.start) ? b.start : -1;
	if (!HEX16.test(subjectId) || !HEX32.test(matchHash)) return null;
	if (!(INSPECTABLE_FIELDS as readonly string[]).includes(field)) return null;
	if (start < 0 || start > MAX_OFFSET) return null;
	return { subjectId, field, start, matchHash };
}

/** The finding's kind as stored, or null when the tenant has no such finding. */
export async function findRevealable(tenantId: string, target: RevealTarget): Promise<{ entity: string; length: number } | null> {
	const { data, err } = await connectorDataCollector(
		{
			query: `
			SELECT entity, length
			FROM ${INSPECTION_FINDINGS_TABLE} FINAL
			WHERE ${tenantPredicate(tenantId)}
				AND subject_id = '${target.subjectId}'
				AND field = '${target.field}'
				AND start = ${target.start}
				AND match_hash = '${target.matchHash}'
			LIMIT 1`,
		},
		"query",
		tenantId
	);
	if (err) throw new Error(typeof err === "string" ? err : "Could not read the finding.");
	const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
	if (!row) return null;
	return { entity: String(row.entity ?? ""), length: Number(row.length) || 0 };
}

export async function readSpanField(tenantId: string, subjectId: string, field: string): Promise<string | null> {
	const { data, err } = await connectorDataCollector(
		{ query: `SELECT SpanAttributes['${field}'] AS text FROM otel_traces WHERE SpanId = '${subjectId}' LIMIT 1` },
		"query",
		tenantId
	);
	if (err) throw new Error(typeof err === "string" ? err : "Could not read the span.");
	const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
	return row && typeof row.text === "string" ? row.text : null;
}

export const hashOf = (entity: string, value: string) => createHash("sha256").update(`shield360:${entity}:`).update(value).digest("hex").slice(0, 32);

/** The kept kind a finding entity needs, or null when its kind is never revealed. */
export const revealKindOf = (entity: string): PersonalKind | null => REVEAL_KIND_OF[entity as SensitiveEntity] ?? null;

/**
 * The value behind a finding, when `settings` (the environment's effective
 * Data retention) keeps its kind and the span still holds it.
 */
export async function revealFinding(
	tenantId: string,
	target: RevealTarget,
	settings: DataRetentionSettings,
	/** The finding, when the caller has already read it. */
	known?: { entity: string; length: number } | null
): Promise<RevealOutcome> {
	const finding = known ?? (await findRevealable(tenantId, target));
	if (!finding) return { ok: false, reason: "not_found" };
	const kind = revealKindOf(finding.entity);
	if (!kind) return { ok: false, reason: "not_revealable" };
	if (!keptKinds(settings).includes(kind)) return { ok: false, reason: "not_kept" };
	if (finding.length <= 0 || finding.length > MAX_VALUE_LENGTH) return { ok: false, reason: "gone" };
	const text = await readSpanField(tenantId, target.subjectId, target.field);
	const value = text ? text.slice(target.start, target.start + finding.length) : "";
	if (!value || hashOf(finding.entity, value) !== target.matchHash) return { ok: false, reason: "gone" };
	return { ok: true, kind, value };
}
