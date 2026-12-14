// SHIELD: demo — built-in dashboards the demo company has no telemetry for.
//
// The GPU and Vector DB boards are seeded into every environment, and the
// demo sends neither kind of telemetry, so they would open as rows of zeros
// and empty charts. In the demo they are left out of the dashboard list, and
// opening one directly says it is not part of the demo. They are matched by
// the seeded title or tag (a board imported again keeps them, not its id).
// Client-safe: no server imports.

const HIDDEN_TITLES = new Set(["GPU dashboard", "Vector DB"]);
const HIDDEN_TAGS = new Set(["gpu", "vector-db"]);

function tagsOf(tags: unknown): string[] {
	if (Array.isArray(tags)) return tags.map(String);
	if (typeof tags !== "string" || !tags.trim()) return [];
	try {
		const parsed = JSON.parse(tags);
		return Array.isArray(parsed) ? parsed.map(String) : [];
	} catch {
		return [];
	}
}

/** Whether a dashboard is one the demo leaves out. */
export function isDemoHiddenDashboard(board: { title?: unknown; tags?: unknown } | null | undefined): boolean {
	if (!board) return false;
	if (typeof board.title === "string" && HIDDEN_TITLES.has(board.title.trim())) return true;
	return tagsOf(board.tags).some((tag) => HIDDEN_TAGS.has(tag.trim().toLowerCase()));
}
