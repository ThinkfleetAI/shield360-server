export {
	getTraceMappingKeyFullPath,
	getTraceMappingKeyFullPaths,
	getTraceMappingValue,
} from "../client/trace";

const ZERO_PARENTS = new Set(["0".repeat(16), "0".repeat(32)]);

function isEmptyParent(parentId: unknown): boolean {
	if (parentId == null || parentId === "") return true;
	return ZERO_PARENTS.has(String(parentId));
}

function compareTimestamp(a: any, b: any): number {
	const tsA = a?.Timestamp ? new Date(a.Timestamp).getTime() : 0;
	const tsB = b?.Timestamp ? new Date(b.Timestamp).getTime() : 0;
	return tsA - tsB;
}

function sortChildren(node: any) {
	if (node?.children?.length) {
		node.children.sort(compareTimestamp);
		node.children.forEach(sortChildren);
	}
}

/**
 * SHIELD: one row per SpanId. Older coding-agent CLIs wrote the session root
 * twice (start and end) with the same SpanId; keep the longer (final) row so
 * the node is not attached twice.
 */
function uniqueBySpanId(data: any[]): any[] {
	const byId = new Map<string, any>();
	for (const item of data) {
		if (!item?.SpanId) continue;
		const seen = byId.get(item.SpanId);
		if (!seen || Number(item.Duration || 0) >= Number(seen.Duration || 0)) {
			byId.set(item.SpanId, item);
		}
	}
	return Array.from(byId.values());
}

/**
 * SHIELD: parent ids that spans point at but that are not among the rows,
 * with how many spans hang from each. A coding-agent session root is written
 * when the session ends, so while the session is open every span points at a
 * parent that has not arrived yet.
 */
export function missingParentSpans(
	data: any[]
): Array<{ spanId: string; children: number }> {
	if (!Array.isArray(data)) return [];
	const ids = new Set(data.map((item) => item?.SpanId).filter(Boolean));
	const counts = new Map<string, number>();
	for (const item of data) {
		if (!item?.SpanId || isEmptyParent(item.ParentSpanId)) continue;
		const parent = String(item.ParentSpanId);
		if (ids.has(parent)) continue;
		counts.set(parent, (counts.get(parent) || 0) + 1);
	}
	return Array.from(counts.entries())
		.map(([spanId, children]) => ({ spanId, children }))
		.sort((a, b) => b.children - a.children);
}

/**
 * Build a ParentSpanId tree for the trace detail UI.
 *
 * Incomplete Jaeger/OTEL exports often omit the true root while every
 * remaining span still points at it. When no empty-parent root exists, promote
 * those orphan tops into a forest and return the earliest as the primary root
 * (siblings hang under it) so hierarchy/detail APIs do not fail closed.
 * SHIELD: orphans are kept when a real root exists too (they hang under it),
 * so a span whose parent is missing is never dropped from the tree.
 */
export const buildHierarchy = (input: any[]) => {
	if (!Array.isArray(input) || input.length === 0) return null;
	const data = uniqueBySpanId(input);

	const nodeMap = new Map<string, any>();
	data.forEach((item) => {
		nodeMap.set(item.SpanId, { ...item, children: [] });
	});
	if (nodeMap.size === 0) return null;

	const explicitRoots: any[] = [];
	const orphans: any[] = [];

	data.forEach((item) => {
		const node = nodeMap.get(item.SpanId);
		if (!node) return;
		if (isEmptyParent(item.ParentSpanId)) {
			explicitRoots.push(node);
			return;
		}
		if (nodeMap.has(item.ParentSpanId)) {
			nodeMap.get(item.ParentSpanId).children.push(node);
			return;
		}
		orphans.push(node);
	});

	// Prefer real roots; promote orphans when the backend omitted them.
	const roots = explicitRoots.length > 0 ? explicitRoots : orphans;
	if (roots.length === 0) return null;

	roots.sort(compareTimestamp);
	const primary = roots[0];
	for (const sibling of roots.slice(1)) {
		primary.children.push(sibling);
	}
	if (explicitRoots.length > 0) {
		for (const orphan of orphans) primary.children.push(orphan);
	}
	sortChildren(primary);
	return primary;
};
