import type { ChangeKind, CorrelatedChange } from "@/lib/behavior/shared";

// SHIELD: behavior engine — change correlation. An anomaly that started
// minutes after a flag was turned on, a new release appeared or a setting
// changed is linked to that change ("started 3 minutes after flag checkout-v2
// turned on"). The link is a lead, not a verdict: the nearest earlier change
// within the window, preferring one that names the same app.

export type ChangeEvent = {
	kind: ChangeKind;
	label: string;
	at: number;
	/** The app the change was for, when it names one (a flag's app, a release's service). */
	entity?: string | null;
};

/** How far back a change may be and still be blamed. */
export const CORRELATION_WINDOW_MS = 60 * 60_000;
/** A change for another app (or for every app) counts as this much further away. */
export const OTHER_ENTITY_PENALTY_MS = 15 * 60_000;
/** Clock skew between ingest and the change log: a change up to this long after the start still counts. */
export const SKEW_MS = 2 * 60_000;

/** The change most likely behind an anomaly that started at `startedAt` in `entity`, or null. */
export function correlateChange(startedAt: number, entity: string, changes: ChangeEvent[]): CorrelatedChange | null {
	let best: { change: ChangeEvent; distance: number; same: boolean } | null = null;
	for (const change of changes) {
		if (!Number.isFinite(change.at)) continue;
		const before = startedAt - change.at;
		if (before < -SKEW_MS || before > CORRELATION_WINDOW_MS) continue;
		// A change naming another app is not this app's change at all.
		if (change.entity && change.entity !== entity) continue;
		const same = !!change.entity && change.entity === entity;
		const distance = Math.max(0, before) + (same ? 0 : OTHER_ENTITY_PENALTY_MS);
		if (!best || distance < best.distance || (distance === best.distance && change.at > best.change.at)) best = { change, distance, same };
	}
	if (!best) return null;
	return {
		kind: best.change.kind,
		label: best.change.label.slice(0, 120),
		at: new Date(best.change.at).toISOString(),
		minutesBefore: Math.max(0, Math.round((startedAt - best.change.at) / 60_000)),
		sameEntity: best.same,
	};
}

/**
 * Deploys from the release series: a release first seen for an app inside
 * the window, when the app had already reported another release before it.
 * `seen` is each (app, release) with the first bucket it appeared in.
 */
export function deploysFrom(seen: { entity: string; release: string; firstAt: number }[], since: number): ChangeEvent[] {
	const byEntity = new Map<string, { release: string; firstAt: number }[]>();
	for (const row of seen) {
		if (!row.release) continue;
		const list = byEntity.get(row.entity);
		if (list) list.push(row);
		else byEntity.set(row.entity, [row]);
	}
	const out: ChangeEvent[] = [];
	for (const [entity, list] of byEntity) {
		const ordered = list.sort((a, b) => a.firstAt - b.firstAt);
		for (let i = 1; i < ordered.length; i++) {
			if (ordered[i].firstAt >= since) out.push({ kind: "deploy", label: ordered[i].release, at: ordered[i].firstAt, entity });
		}
	}
	return out;
}
