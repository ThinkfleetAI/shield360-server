import getMessage from "@/constants/messages";

/** SHIELD: paging and missing-parent facts the hierarchy API returns. */
export type HierarchyMeta = {
	/** Spans in the trace, and which slice of them the tree holds. */
	total: number;
	offset: number;
	limit: number;
	shown: number;
	/** Parents that spans point at but that the trace does not hold. */
	missingParents?: Array<{ spanId: string; children: number }>;
	/** The trace is a coding-agent session (its root is written at the end). */
	codingAgent?: boolean;
};

/**
 * SHIELD: what to tell the reader about a tree that is not the whole trace,
 * or whose parent spans have not arrived.
 */
export function hierarchyNotes(meta?: HierarchyMeta | null): {
	page?: string;
	missingParent?: string;
	hasEarlier: boolean;
	hasLater: boolean;
} {
	const m = getMessage();
	if (!meta) return { hasEarlier: false, hasLater: false };
	const total = Number(meta.total) || 0;
	const offset = Number(meta.offset) || 0;
	const shown = Number(meta.shown) || 0;
	const paged = total > shown && shown > 0;
	const missing = (meta.missingParents || []).reduce(
		(sum, parent) => sum + (Number(parent.children) || 0),
		0
	);
	return {
		page: paged
			? m.OBSERVABILITY_HIERARCHY_PAGE(
					(offset + 1).toLocaleString(),
					(offset + shown).toLocaleString(),
					total.toLocaleString()
				)
			: undefined,
		missingParent:
			missing > 0
				? meta.codingAgent
					? m.OBSERVABILITY_HIERARCHY_SESSION_ROOT_PENDING
					: m.OBSERVABILITY_HIERARCHY_PARENT_MISSING(missing.toLocaleString())
				: undefined,
		hasEarlier: paged && offset > 0,
		hasLater: paged && offset + shown < total,
	};
}
