import {
	BEHAVIOR_BLOCKABLE,
	BEHAVIOR_ENTRY_SOURCES,
	BEHAVIOR_ENTRY_STATUSES,
	isBehaviorCategory,
	isBehaviorMode,
	type BehaviorEntrySnapshot,
	type BehaviorKey,
	type BehaviorSettingsDigest,
} from "./behavior";
import type { BehaviorQueueChange } from "./queue";

// SHIELD: behavior profiles — a stored behavior decision's change, re-checked
// (queue.ts storedQueueChange). Anything unexpected reads as null, which the
// queue treats as "changed nothing", so undo never acts on a malformed row.

const OPS: readonly BehaviorQueueChange["op"][] = ["start", "settings", "reset", "approve", "deny", "remove", "manual", "learn", "relearn"];
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const isoOrNull = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
const whole = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);

function snapshot(raw: unknown): BehaviorEntrySnapshot | null {
	const s = obj(raw);
	if (!s) return null;
	if (!(BEHAVIOR_ENTRY_STATUSES as readonly unknown[]).includes(s.status) || !(BEHAVIOR_ENTRY_SOURCES as readonly unknown[]).includes(s.source)) return null;
	return { status: s.status as BehaviorEntrySnapshot["status"], source: s.source as BehaviorEntrySnapshot["source"], sourceVersion: typeof s.sourceVersion === "string" ? s.sourceVersion : "", removed: s.removed === true };
}

function digest(raw: unknown): BehaviorSettingsDigest | null {
	const d = obj(raw);
	if (!d || !isBehaviorMode(d.mode) || whole(d.learningDays) === undefined || whole(d.relearnDays) === undefined || !Array.isArray(d.blockCategories)) return null;
	return {
		mode: d.mode,
		learningDays: d.learningDays as number,
		relearnDays: d.relearnDays as number,
		blockCategories: BEHAVIOR_BLOCKABLE.filter((c) => (d.blockCategories as unknown[]).includes(c)),
		learningStartedAt: isoOrNull(d.learningStartedAt),
		learningUntil: isoOrNull(d.learningUntil),
		profileBuiltAt: isoOrNull(d.profileBuiltAt),
	};
}

function key(raw: unknown): BehaviorKey | null {
	const k = obj(raw);
	if (!k || !isBehaviorCategory(k.category) || typeof k.route !== "string" || typeof k.shape !== "string") return null;
	return { route: k.route, category: k.category, shape: k.shape };
}

export function storedBehaviorChange(c: Record<string, unknown>): BehaviorQueueChange | null {
	if (c.kind !== "behavior" || !(OPS as readonly unknown[]).includes(c.op)) return null;
	const out: BehaviorQueueChange = { kind: "behavior", op: c.op as BehaviorQueueChange["op"] };
	if (typeof c.entryId === "string") out.entryId = c.entryId;
	const k = key(c.key);
	if (k) out.key = k;
	if ("before" in c) out.before = snapshot(c.before);
	const after = snapshot(c.after);
	if (after) out.after = after;
	const sb = digest(c.settingsBefore);
	if (sb) out.settingsBefore = sb;
	const sa = digest(c.settingsAfter);
	if (sa) out.settingsAfter = sa;
	for (const field of ["count", "review", "truncated"] as const) {
		const n = whole(c[field]);
		if (n !== undefined) out[field] = n;
	}
	if (typeof c.version === "string") out.version = c.version;
	return out;
}
