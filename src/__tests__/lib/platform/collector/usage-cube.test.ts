/**
 * SHIELD: the spend report reads the usage table once (loadUsageCube) and
 * folds the rows into each breakdown (rollUpUsage). The fold must equal what
 * each breakdown's own query (loadUsageGroups) returned: counts and sums add,
 * overage_enabled and last_seen take the largest, first_seen the smallest,
 * for every breakdown column and the long-context sums. The SQL keeps the
 * aggregate-alias rule loadUsageGroups' test holds, reads FINAL once and
 * groups by every breakdown column.
 */
const mockRead = jest.fn();

jest.mock("@/lib/platform/collector/queries", () => {
	const actual = jest.requireActual("@/lib/platform/collector/queries");
	return { ...actual, readCollector: (query: string) => mockRead(query) };
});
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { loadUsageCube, longContextColumnNames, rollUpUsage, type UsageCubeRow, type UsageRow } from "@/lib/platform/collector/cost";

const RAW_COLUMNS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cache_write_1h_tokens"];
const LC = longContextColumnNames();

describe("loadUsageCube SQL", () => {
	let sql = "";

	beforeAll(async () => {
		mockRead.mockResolvedValue([]);
		await loadUsageCube({ start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-08T00:00:00Z") } as never, "tenant-a", "toDate(timestamp)");
		sql = String(mockRead.mock.calls[0][0]);
	});

	it("reads the usage table once, with FINAL", () => {
		expect(sql.match(/FINAL/g)).toHaveLength(1);
		expect(mockRead).toHaveBeenCalledTimes(1);
	});

	it("groups by the bucket, every breakdown column and the priceable unit", () => {
		expect(sql).toMatch(/GROUP BY bucket, host_name, project, repository, tool, model, user_name, auth_type, plan/);
		expect(sql).toContain("toDate(timestamp) AS bucket");
	});

	it("never aliases an aggregate to a raw column name at the aggregating level", () => {
		const inner = sql.slice(sql.indexOf("FROM ("));
		for (const column of RAW_COLUMNS) {
			expect(inner).not.toMatch(new RegExp(`\\bAS ${column}\\b`));
			expect(inner).toContain(`sum(${column}) AS sum_${column}`);
		}
		const outer = sql.slice(0, sql.indexOf("FROM ("));
		for (const column of RAW_COLUMNS) expect(outer).toContain(`sum_${column} AS ${column}`);
		for (const name of LC) expect(outer).toContain(name);
	});
});

// A deterministic set of single responses, varied across every column the fold touches.
type Response = Record<string, string | number>;
const RESPONSES: Response[] = [];
let seed = 7;
const rand = (n: number) => {
	seed = (seed * 1103515245 + 12345) % 2147483648;
	return seed % n;
};
for (let i = 0; i < 400; i++) {
	const minute = rand(7 * 24 * 60);
	const at = new Date(Date.UTC(2026, 9, 1) + minute * 60_000);
	const response: Response = {
		at: at.toISOString().replace("T", " ").replace("Z", ""),
		bucket: at.toISOString().slice(0, 10),
		host_name: ["mac-a", "mac-b", ""][rand(3)],
		project: ["shop", "billing", ""][rand(3)],
		repository: ["org/shop", "org/api", ""][rand(3)],
		tool: ["claude-code", "codex"][rand(2)],
		model: ["claude-sonnet-4-5", "gpt-5", "mystery"][rand(3)],
		user_name: ["ana", "ben", ""][rand(3)],
		auth_type: ["oauth", "api_key"][rand(2)],
		plan: ["max", ""][rand(2)],
		overage_enabled: rand(5) === 0 ? 1 : 0,
		input_tokens: rand(300_000),
		output_tokens: rand(5_000),
		cache_read_tokens: rand(50_000),
		cache_write_tokens: rand(10_000),
		cache_write_1h_tokens: rand(3_000),
	};
	for (const name of LC) response[name] = rand(4) === 0 ? rand(200_000) : 0;
	RESPONSES.push(response);
}

const UNIT = ["tool", "model", "user_name", "auth_type", "plan"];

/** What ClickHouse returns for GROUP BY `keys`: the responses folded per key. */
function groupBy(keys: string[], labelOf: (r: Response) => string): Record<string, any>[] {
	const out = new Map<string, Record<string, any>>();
	for (const r of RESPONSES) {
		const id = JSON.stringify([labelOf(r), ...keys.map((k) => r[k])]);
		const row = out.get(id) ?? {
			label: labelOf(r),
			...Object.fromEntries(keys.map((k) => [k, r[k]])),
			overage_enabled: 0,
			responses: 0,
			...Object.fromEntries([...RAW_COLUMNS, ...LC].map((c) => [c, 0])),
			first_seen: r.at,
			last_seen: r.at,
		};
		row.overage_enabled = Math.max(row.overage_enabled, Number(r.overage_enabled));
		row.responses += 1;
		for (const c of [...RAW_COLUMNS, ...LC]) row[c] += Number(r[c]);
		if (r.at < row.first_seen) row.first_seen = r.at;
		if (r.at > row.last_seen) row.last_seen = r.at;
		out.set(id, row);
	}
	return Array.from(out.values());
}

const sortRows = (rows: UsageRow[]) =>
	rows
		.map((r) => ({ ...r, overage_enabled: Number(r.overage_enabled), responses: Number(r.responses) }))
		.sort((a, b) => JSON.stringify([a.label, ...UNIT.map((k) => (a as any)[k])]).localeCompare(JSON.stringify([b.label, ...UNIT.map((k) => (b as any)[k])])));

describe("rollUpUsage", () => {
	// The cube, as loadUsageCube returns it; numbers come back as strings from ClickHouse's JSON.
	const cube = groupBy(["bucket", "host_name", "project", "repository", ...UNIT], () => "").map((row) => {
		const { label: _label, ...rest } = row;
		return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === "number" ? String(v) : v])) as UsageCubeRow;
	});

	const breakdowns: [string, ((r: Response) => string) | null][] = [
		["overall", null],
		["over time", (r) => String(r.bucket)],
		["person", (r) => String(r.user_name)],
		["machine", (r) => String(r.host_name)],
		["project", (r) => String(r.project)],
		["model", (r) => String(r.model)],
		["tool", (r) => String(r.tool)],
		["repository", (r) => String(r.repository)],
	];
	const column: Record<string, keyof UsageCubeRow> = { "over time": "bucket", person: "user_name", machine: "host_name", project: "project", model: "model", tool: "tool", repository: "repository" };

	it.each(breakdowns)("folds into the same %s rows as their own query", (name, labelOf) => {
		const expected = groupBy(UNIT, labelOf ?? (() => ""));
		const actual = rollUpUsage(cube, labelOf ? (row) => row[column[name]] : () => "");
		expect(sortRows(actual)).toEqual(sortRows(expected as UsageRow[]));
	});

	it("is finer than any breakdown, so the fold does real work", () => {
		expect(cube.length).toBeGreaterThan(groupBy(UNIT, () => "").length);
	});

	it("keeps the earliest first_seen and latest last_seen whatever order the rows come in", () => {
		const rows = [
			{ tool: "t", model: "m", user_name: "u", auth_type: "a", plan: "", responses: "1", first_seen: "2026-10-03 10:00:00.000", last_seen: "2026-10-03 10:00:00.000" },
			{ tool: "t", model: "m", user_name: "u", auth_type: "a", plan: "", responses: "2", first_seen: "2026-10-01 09:00:00.000", last_seen: "2026-10-05 23:59:00.000" },
			{ tool: "t", model: "m", user_name: "u", auth_type: "a", plan: "", responses: "1", first_seen: "2026-10-02 08:00:00.000", last_seen: "2026-10-04 01:00:00.000" },
		] as UsageCubeRow[];
		const [only] = rollUpUsage(rows, () => "");
		expect(only).toMatchObject({ responses: 4, first_seen: "2026-10-01 09:00:00.000", last_seen: "2026-10-05 23:59:00.000" });
	});
});
