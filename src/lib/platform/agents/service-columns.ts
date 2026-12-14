import type { UnifiedAgent } from "@/types/agents";

// Columns of the Applications & agents table that only a controller-managed
// service fills: its system (Kubernetes, Docker, Linux), the two observability
// switches and the lifecycle actions. An SDK-only service shows a dash in each.
// When every row on screen would show that dash, the column says nothing and
// is hidden instead.

export type ControllerColumn = "system" | "aiObservability" | "agentObservability" | "lifecycle";

type Row = Pick<UnifiedAgent, "source" | "controller_service_id">;

const EMPTY: Record<ControllerColumn, (row: Row) => boolean> = {
	system: (row) => row.source === "sdk",
	aiObservability: (row) => !row.controller_service_id,
	agentObservability: (row) => !row.controller_service_id,
	lifecycle: (row) => row.source === "sdk" || !row.controller_service_id,
};

/** The controller-only columns every row leaves empty; none while there are no rows. */
export function emptyControllerColumns(rows: Row[]): Set<ControllerColumn> {
	const empty = new Set<ControllerColumn>();
	if (!rows.length) return empty;
	for (const column of Object.keys(EMPTY) as ControllerColumn[]) {
		if (rows.every(EMPTY[column])) empty.add(column);
	}
	return empty;
}
