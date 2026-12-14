import prisma from "@/lib/prisma";

// SHIELD: Shield Protect — the enforcement mode of one environment's gateway.
//
//   observe   every Protect check runs and its finding is written to the
//             action ledger, but the call runs as before. For rolling out:
//             see what enforced mode would have refused.
//   warn      the call runs; the finding is written and the agent is told,
//             in the result, what would have been refused.
//   enforced  the finding refuses the call. Mandatory evidence: the action
//             is written before the call runs, and a call whose evidence
//             cannot be written does not run.
//
// Existing environments start in observe: nothing they rely on changes until
// an administrator turns enforcement on. The checks that enforced before
// Protect (grants and the kill switch, approval rules, prompt-injection and
// sequence policies in block mode) keep enforcing in every mode; the mode
// governs what Protect added: argument schemas, action policies, cumulative
// limits, stale approvals and mandatory evidence.
//
// Read at most every 15 seconds per pod. When the setting cannot be read
// the last mode this pod saw is kept; a pod that never read it treats the
// environment as enforced, because an unknown mode must not be the open one.

export const PROTECT_MODES = ["observe", "warn", "enforced"] as const;
export type ProtectMode = (typeof PROTECT_MODES)[number];
export const isProtectMode = (v: unknown): v is ProtectMode => typeof v === "string" && (PROTECT_MODES as readonly string[]).includes(v);

// SHIELD: gateway data protection — the organisation's sensitive-data policy
// applied to tool arguments and results (protect/sensitive.ts). Off until an
// administrator turns it on; when the setting cannot be read it is on, as an
// unknown mode is enforced.
export const SENSITIVE_DATA_SETTINGS = ["off", "on"] as const;
export type SensitiveDataSetting = (typeof SENSITIVE_DATA_SETTINGS)[number];
export const isSensitiveDataSetting = (v: unknown): v is SensitiveDataSetting =>
	typeof v === "string" && (SENSITIVE_DATA_SETTINGS as readonly string[]).includes(v);

/** A stored value: a known one as it is; an unknown one as on, never the open one; none (an older row) as off. */
export function sensitiveDataOf(value: unknown): SensitiveDataSetting {
	if (isSensitiveDataSetting(value)) return value;
	return typeof value === "string" && value.trim() ? "on" : "off";
}

export type ProtectSettings = {
	mode: ProtectMode;
	sensitiveData: SensitiveDataSetting;
	updatedAt: string | null;
	updatedByUserId: string | null;
	unavailable?: boolean;
};

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; settings: ProtectSettings }>();

export const DEFAULT_SETTINGS: ProtectSettings = { mode: "observe", sensitiveData: "off", updatedAt: null, updatedByUserId: null };

export async function readProtectSettings(tenantId: string): Promise<ProtectSettings> {
	const row = await prisma.gatewayProtectSettings.findUnique({ where: { databaseConfigId: tenantId } });
	if (!row) return { ...DEFAULT_SETTINGS };
	return {
		mode: isProtectMode(row.mode) ? row.mode : "enforced",
		sensitiveData: sensitiveDataOf(row.sensitiveData),
		updatedAt: row.updatedAt.toISOString(),
		updatedByUserId: row.updatedByUserId,
	};
}

/** The mode the gateway decides under right now. */
export async function protectSettings(tenantId: string, now = Date.now()): Promise<ProtectSettings> {
	const cached = cache.get(tenantId);
	if (cached && now - cached.at < TTL_MS) return cached.settings;
	try {
		const settings = await readProtectSettings(tenantId);
		cache.set(tenantId, { at: now, settings });
		return settings;
	} catch {
		if (cached) return cached.settings;
		return { mode: "enforced", sensitiveData: "on", updatedAt: null, updatedByUserId: null, unavailable: true };
	}
}

export async function saveProtectMode(tenantId: string, mode: ProtectMode, userId: string): Promise<ProtectSettings> {
	return saveProtectSettings(tenantId, { mode }, userId);
}

/** SHIELD: gateway data protection — saves the fields given and keeps the rest. */
export async function saveProtectSettings(
	tenantId: string,
	change: { mode?: ProtectMode; sensitiveData?: SensitiveDataSetting },
	userId: string
): Promise<ProtectSettings> {
	const row = await prisma.gatewayProtectSettings.upsert({
		where: { databaseConfigId: tenantId },
		create: { databaseConfigId: tenantId, mode: change.mode ?? DEFAULT_SETTINGS.mode, sensitiveData: change.sensitiveData ?? DEFAULT_SETTINGS.sensitiveData, updatedByUserId: userId },
		update: { ...change, updatedByUserId: userId },
	});
	cache.delete(tenantId);
	return {
		mode: isProtectMode(row.mode) ? row.mode : "enforced",
		sensitiveData: sensitiveDataOf(row.sensitiveData),
		updatedAt: row.updatedAt.toISOString(),
		updatedByUserId: row.updatedByUserId,
	};
}

/** For tests and after a change on this pod. */
export function resetProtectSettings(tenantId?: string) {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}
