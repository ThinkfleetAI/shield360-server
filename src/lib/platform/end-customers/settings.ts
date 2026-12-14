import prisma from "@/lib/prisma";

// SHIELD: cost per end customer — the organisation's settings. No row reads
// as the defaults: tenant ids kept as given (user ids are always hashed), and
// a customer flagged when its AI cost passes 30% of its revenue.

export type EndCustomerSettings = {
	hashTenantIds: boolean;
	/** Share of revenue (0.3 = 30%) past which a customer's AI cost is flagged. */
	costShareThreshold: number;
};

export const DEFAULT_END_CUSTOMER_SETTINGS: Readonly<EndCustomerSettings> = Object.freeze({ hashTenantIds: false, costShareThreshold: 0.3 });

/** The threshold's bounds: 1% to 1000% of revenue. */
export const MIN_COST_SHARE = 0.01;
export const MAX_COST_SHARE = 10;

export type SettingsParse = { ok: true; settings: EndCustomerSettings } | { ok: false; field: keyof EndCustomerSettings | "settings" };

/** Validate a settings body against the current settings. Unknown fields are ignored. */
export function parseEndCustomerSettings(body: unknown, current: EndCustomerSettings = DEFAULT_END_CUSTOMER_SETTINGS): SettingsParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "settings" };
	const input = body as Record<string, unknown>;
	const out: EndCustomerSettings = { ...current };
	if (input.hashTenantIds !== undefined) {
		if (typeof input.hashTenantIds !== "boolean") return { ok: false, field: "hashTenantIds" };
		out.hashTenantIds = input.hashTenantIds;
	}
	if (input.costShareThreshold !== undefined) {
		const n = typeof input.costShareThreshold === "string" && input.costShareThreshold.trim() ? Number(input.costShareThreshold) : input.costShareThreshold;
		if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_COST_SHARE || n > MAX_COST_SHARE) return { ok: false, field: "costShareThreshold" };
		out.costShareThreshold = Math.round(n * 10_000) / 10_000;
	}
	return { ok: true, settings: out };
}

export function settingsFromRow(row: { hashTenantIds: boolean; costShareThreshold: number } | null | undefined): EndCustomerSettings {
	if (!row) return { ...DEFAULT_END_CUSTOMER_SETTINGS };
	const share = Number(row.costShareThreshold);
	return {
		hashTenantIds: row.hashTenantIds === true,
		costShareThreshold: Number.isFinite(share) && share >= MIN_COST_SHARE && share <= MAX_COST_SHARE ? share : DEFAULT_END_CUSTOMER_SETTINGS.costShareThreshold,
	};
}

export async function getEndCustomerSettings(organisationId: string) {
	const row = await prisma.endCustomerSettings.findUnique({ where: { organisationId } });
	return { settings: settingsFromRow(row), updatedAt: row?.updatedAt ?? null, updatedByUserId: row?.updatedByUserId ?? null };
}

export async function saveEndCustomerSettings(organisationId: string, settings: EndCustomerSettings, userId: string | null) {
	const data = { hashTenantIds: settings.hashTenantIds, costShareThreshold: settings.costShareThreshold, updatedByUserId: userId };
	await prisma.endCustomerSettings.upsert({ where: { organisationId }, create: { organisationId, ...data }, update: data });
	// Ingest reads the setting through the content policy cache.
	const { resetContentPolicyCache } = await import("@/lib/platform/retention/store");
	resetContentPolicyCache();
	// The bundled collector applies the same rules to telemetry sent straight
	// to it; push the new setting to it. Best effort, as for data retention.
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } }).catch(() => []);
	const { syncRetentionToCollector } = await import("@/lib/platform/ingest/sync");
	await syncRetentionToCollector(configs.map((c) => c.id)).catch(() => undefined);
}

/** The names of the settings that changed, for the audit record. */
export function changedSettings(before: EndCustomerSettings, after: EndCustomerSettings): string[] {
	return (Object.keys(after) as (keyof EndCustomerSettings)[]).filter((key) => before[key] !== after[key]);
}

/** The organisation a database config (environment) belongs to. */
export async function organisationOfTenant(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId || null;
}
