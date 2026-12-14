// SHIELD: transports — what a release or a rollback would do to each item,
// decided from the target's live state before anything is written. Pure.
//
// Release: an item whose target already holds the "after" state is left
// alone (so a release that stopped half way can simply be run again); one
// that still holds the "before" state is applied; anything else means the
// target was changed by other means since the transport was made, and the
// whole release stops before writing anything, rather than overwrite that
// change. Rollback is the same with the two sides swapped.

import type {
	ApprovedModelsSnapshot,
	ArtifactSnapshot,
	ArtifactType,
	EnforcementSnapshot,
	PromptSnapshot,
	TransportItem,
} from "./types";

/** JSON with object keys sorted at every depth, so equal values compare equal. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

const sortedList = (list: unknown) => (Array.isArray(list) ? list.map((v) => String(v)).sort() : []);

/** What decides whether two states of an artifact are the same. */
export function stateKey(type: ArtifactType, snapshot: ArtifactSnapshot | null | undefined): string {
	if (!snapshot) return "∅";
	switch (type) {
		case "prompt":
			// A version's text never changes once published; the version decides.
			return `prompt:${(snapshot as PromptSnapshot).version || ""}`;
		case "approved_models": {
			const s = snapshot as ApprovedModelsSnapshot;
			return canonicalJson({ enabled: !!s.enabled, providers: sortedList(s.providers), models: sortedList(s.models) });
		}
		case "enforcement_policy":
			return canonicalJson((snapshot as EnforcementSnapshot).overrides ?? {});
	}
	return canonicalJson(snapshot);
}

export const sameState = (type: ArtifactType, a: ArtifactSnapshot | null | undefined, b: ArtifactSnapshot | null | undefined) =>
	stateKey(type, a) === stateKey(type, b);

export type Direction = "release" | "rollback";
export type ItemPlan = { item: TransportItem; outcome: "apply" | "already" | "conflict"; write: ArtifactSnapshot };

/** For each item, what the direction would do given the target's live state. */
export function planItems(items: TransportItem[], live: Map<string, ArtifactSnapshot | null>, direction: Direction): ItemPlan[] {
	return items.map((item) => {
		const from = direction === "release" ? item.before : item.after;
		const to = direction === "release" ? item.after : item.before;
		const current = live.get(item.id) ?? null;
		if (sameState(item.artifactType, current, to)) return { item, outcome: "already", write: to };
		if (sameState(item.artifactType, current, from)) return { item, outcome: "apply", write: to };
		return { item, outcome: "conflict", write: to };
	});
}

export const hasConflict = (plans: ItemPlan[]) => plans.some((p) => p.outcome === "conflict");
