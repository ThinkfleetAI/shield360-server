/**
 * @jest-environment node
 *
 * SHIELD: investigation detail pages — the Evidence grid's search and CSV
 * (a cell a spreadsheet would run as a formula stays text; quotes, commas
 * and new lines are escaped) and the Timeline's order and filters.
 */
import { columnsFromValues, defaultColumns, evidenceCsv, searchEvidence, type EvidenceRow } from "@/lib/investigation/evidence";
import { countByCategory, filterTimeline, mergeTimelines, sortTimeline, type TimelineEntry } from "@/lib/investigation/timeline";

const rows: EvidenceRow[] = [
	{ id: "a", values: { at: "2026-12-01T00:00:00Z", name: "=HYPERLINK(\"http://x\")", route: "/login" }, href: "/logs?x=1" },
	{ id: "b", values: { at: "2026-12-01T00:01:00Z", name: 'said "hi", then\nleft', route: null }, href: null },
];

describe("evidence", () => {
	it("searches every value, case-insensitively", () => {
		expect(searchEvidence(rows, "LOGIN").map((r) => r.id)).toEqual(["a"]);
		expect(searchEvidence(rows, "  ").map((r) => r.id)).toEqual(["a", "b"]);
		expect(searchEvidence(rows, "login", ["name"])).toEqual([]);
	});

	it("writes CSV that a spreadsheet cannot run", () => {
		const csv = evidenceCsv([{ key: "name", label: "What" }, { key: "route", label: "Route" }], rows, "Link", "https://app.example");
		const lines = csv.split("\r\n");
		expect(lines[0]).toBe("What,Route,Link");
		expect(lines[1]).toBe(`"'=HYPERLINK(""http://x"")",/login,https://app.example/logs?x=1`);
		expect(csv).toContain('"said ""hi"", then\nleft",,');
	});

	it("adds a column per value key and hides the later ones", () => {
		const cols = columnsFromValues([{ key: "at", label: "Time" }], rows, (k) => k.toUpperCase(), 2);
		expect(cols.map((c) => c.key)).toEqual(["at", "name", "route"]);
		expect(defaultColumns(cols)).toEqual(["at", "name"]);
	});
});

const entry = (id: string, at: string, category: TimelineEntry["category"], actor: TimelineEntry["actor"]["type"], title = id): TimelineEntry => ({ id, at, category, actor: { type: actor, name: actor === "person" ? "Ana" : null }, title });

describe("timeline", () => {
	const entries = [entry("1", "2026-12-01T00:00:00Z", "status", "person"), entry("2", "2026-12-01T02:00:00Z", "automation", "system"), entry("3", "2026-12-01T01:00:00Z", "note", "provider", "Called the customer")];

	it("is newest first", () => {
		expect(sortTimeline(entries).map((e) => e.id)).toEqual(["2", "3", "1"]);
	});

	it("filters by category, actor and text", () => {
		expect(filterTimeline(entries, { categories: ["status", "note"] }).map((e) => e.id)).toEqual(["1", "3"]);
		expect(filterTimeline(entries, { actors: ["provider"] }).map((e) => e.id)).toEqual(["3"]);
		expect(filterTimeline(entries, { q: "customer" }).map((e) => e.id)).toEqual(["3"]);
		expect(filterTimeline(entries, { q: "ana" }).map((e) => e.id)).toEqual(["1"]);
	});

	it("counts categories and merges without repeats", () => {
		expect(countByCategory(entries).status).toBe(1);
		const merged = mergeTimelines(entries, [entry("2", "2026-12-01T02:00:00Z", "automation", "system"), entry("m1", "2026-12-01T03:00:00Z", "message", "person")]);
		expect(merged.map((e) => e.id)).toEqual(["m1", "2", "3", "1"]);
	});
});
