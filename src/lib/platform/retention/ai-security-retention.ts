// SHIELD: data retention — how long AI app security findings
// (shield360_ai_security_events) are kept. Pure: no database, safe to import
// from client code.
//
// The organisation chooses the period; an environment may keep them for
// less, never more, as with every other retention setting:
//
//     effective = min(organisation ?? default, override ?? organisation)
//
// The period is applied per row: ingest stamps each row's expires_at from
// the period in effect for its environment, and the table's TTL deletes a
// row at its expires_at. A longer period therefore applies to new rows. A
// shorter one also queues a purge for the environment: one ALTER … DELETE
// for rows older than the new period and one ALTER … UPDATE that brings the
// rest's expires_at forward (lib/platform/retention/ai-security-retention-store.ts).

import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { TENANT_COLUMN, isValidTenantId } from "@/lib/platform/collector/tenant";

export const AI_SECURITY_RETENTION_OPTIONS = [30, 90, 180, 400, 2557] as const;
/** About thirteen months: a year of findings with a month to spare. */
export const DEFAULT_AI_SECURITY_RETENTION_DAYS = 400;
export const DAY_MS = 86_400_000;

export const isAiSecurityRetentionDays = (v: unknown): v is number => typeof v === "number" && (AI_SECURITY_RETENTION_OPTIONS as readonly number[]).includes(v);

/** A stored value, or null when it is not one of the options (follow the default or the organisation). */
export const aiSecurityDaysFromRow = (v: unknown): number | null => (isAiSecurityRetentionDays(v) ? v : null);

/** The days kept in an environment: the organisation's (or the default), never more than it. */
export function effectiveAiSecurityRetentionDays(organisationDays: number | null | undefined, overrideDays?: number | null): number {
	const org = aiSecurityDaysFromRow(organisationDays) ?? DEFAULT_AI_SECURITY_RETENTION_DAYS;
	const env = aiSecurityDaysFromRow(overrideDays);
	return env === null ? org : Math.min(org, env);
}

export type AiSecurityRetentionParse = { ok: true; days: number | null } | { ok: false };

/** `{ days }`: one of the options, or null for the default (organisation) or to follow the organisation (environment). */
export function parseAiSecurityRetention(body: unknown): AiSecurityRetentionParse {
	if (!body || typeof body !== "object" || Array.isArray(body) || !("days" in body)) return { ok: false };
	const days = (body as { days: unknown }).days;
	if (days === null) return { ok: true, days: null };
	return isAiSecurityRetentionDays(days) ? { ok: true, days } : { ok: false };
}

/** An environment may only keep findings for less than its organisation. */
export function overrideAllowed(organisationDays: number | null, overrideDays: number | null): boolean {
	return overrideDays === null || overrideDays <= effectiveAiSecurityRetentionDays(organisationDays);
}

/** When a row recorded at `occurredAt` expires under `days`. */
export function expiresAt(occurredAt: Date | string | number | undefined, days: number, now = Date.now()): string {
	const t = occurredAt === undefined ? now : new Date(occurredAt).getTime();
	const base = Number.isFinite(t) ? t : now;
	return new Date(base + days * DAY_MS).toISOString();
}

/**
 * The two mutations that apply a shorter period to rows already stored in
 * one environment: delete rows older than it, and bring the rest's expiry
 * forward. Both are held to the tenant column and run asynchronously.
 */
export function shortenQueries(tenantId: string, days: number): string[] {
	if (!isValidTenantId(tenantId) || !Number.isInteger(days) || days <= 0) throw new Error("Refusing a retention purge without a tenant and a period.");
	const table = COLLECTOR_TABLES.aiSecurityEvents;
	const tenant = `${TENANT_COLUMN} = '${tenantId}'`;
	return [
		`ALTER TABLE ${table} DELETE WHERE ${tenant} AND occurred_at < now() - INTERVAL ${days} DAY`,
		`ALTER TABLE ${table} UPDATE expires_at = occurred_at + INTERVAL ${days} DAY WHERE ${tenant} AND expires_at > occurred_at + INTERVAL ${days} DAY`,
	];
}
