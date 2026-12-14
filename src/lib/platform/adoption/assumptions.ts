import prisma from "@/lib/prisma";

// SHIELD: adoption & ROI — the assumptions time saved is estimated from.
//
// Time saved is never measured; it is counted work multiplied by minutes an
// administrator says each kind of work saves. So the minutes are stored, set
// by a person, shown beside every estimate and written into every export.
// A kind of work with no minutes set saves nothing: no figure is estimated
// from an assumption nobody made. The suggestions below are offered in the
// editor for an administrator to accept or change; they are never applied on
// their own.

/** What is counted: an AI tool's response (the collector), or an agent's action by type (activity provenance). */
export const ROI_ACTION_TYPES = [
	"ai_response",
	"file_edit",
	"file_write",
	"file_read",
	"shell",
	"git",
	"search",
	"web_fetch",
	"http",
	"db_query",
	"mcp_tool",
	"cloud_cli",
	"k8s",
	"iac",
	"package",
	"subagent",
	"tool",
] as const;
export type RoiActionType = (typeof ROI_ACTION_TYPES)[number];

/** Offered in the editor; applied only when an administrator saves them. */
export const SUGGESTED_MINUTES: Readonly<Record<RoiActionType, number>> = Object.freeze({
	ai_response: 2,
	file_edit: 3,
	file_write: 5,
	file_read: 0.5,
	shell: 1,
	git: 2,
	search: 1,
	web_fetch: 2,
	http: 1,
	db_query: 3,
	mcp_tool: 2,
	cloud_cli: 3,
	k8s: 3,
	iac: 10,
	package: 1,
	subagent: 5,
	tool: 1,
});

/** The most minutes one action may be said to save: a working day. */
export const MAX_MINUTES = 480;

export type MinutesPerAction = Partial<Record<RoiActionType, number>>;

export type RoiAssumptions = {
	minutesPerAction: MinutesPerAction;
	updatedAt: string | null;
	updatedByUserId: string | null;
};

const isActionType = (key: string): key is RoiActionType => (ROI_ACTION_TYPES as readonly string[]).includes(key);

/** Stored minutes, cleaned: unknown keys and values out of range are dropped. */
export function minutesFromJson(value: unknown): MinutesPerAction {
	const out: MinutesPerAction = {};
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		const n = Number(raw);
		if (isActionType(key) && typeof raw === "number" && Number.isFinite(n) && n > 0 && n <= MAX_MINUTES) out[key] = Math.round(n * 10) / 10;
	}
	return out;
}

export type ParseResult = { ok: true; value: MinutesPerAction } | { ok: false; key?: string };

/**
 * `{ minutesPerAction: { file_edit: 3, … } }` from a request. Every key must
 * be a known action type and every value a number from 0 to MAX_MINUTES; 0
 * (or null) clears that type's assumption.
 */
export function parseAssumptionsPatch(input: unknown): ParseResult {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false };
	const minutes = (input as { minutesPerAction?: unknown }).minutesPerAction;
	if (!minutes || typeof minutes !== "object" || Array.isArray(minutes)) return { ok: false };
	const out: MinutesPerAction = {};
	for (const [key, raw] of Object.entries(minutes as Record<string, unknown>)) {
		if (!isActionType(key)) return { ok: false, key };
		if (raw === null || raw === 0) continue;
		if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > MAX_MINUTES) return { ok: false, key };
		out[key] = Math.round(raw * 10) / 10;
	}
	return { ok: true, value: out };
}

export async function getRoiAssumptions(organisationId: string): Promise<RoiAssumptions> {
	const row = await prisma.adoptionRoiSettings.findUnique({ where: { organisationId } });
	return {
		minutesPerAction: minutesFromJson(row?.minutesPerAction),
		updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
		updatedByUserId: row?.updatedByUserId ?? null,
	};
}

export async function saveRoiAssumptions(
	organisationId: string,
	minutesPerAction: MinutesPerAction,
	userId: string
): Promise<{ before: RoiAssumptions; after: RoiAssumptions }> {
	const before = await getRoiAssumptions(organisationId);
	const row = await prisma.adoptionRoiSettings.upsert({
		where: { organisationId },
		create: { organisationId, minutesPerAction, updatedByUserId: userId },
		update: { minutesPerAction, updatedByUserId: userId },
	});
	return {
		before,
		after: { minutesPerAction: minutesFromJson(row.minutesPerAction), updatedAt: row.updatedAt.toISOString(), updatedByUserId: row.updatedByUserId ?? null },
	};
}

/** The types whose minutes changed, for the audit record. */
export function changedTypes(before: MinutesPerAction, after: MinutesPerAction): RoiActionType[] {
	return ROI_ACTION_TYPES.filter((type) => (before[type] ?? 0) !== (after[type] ?? 0));
}
