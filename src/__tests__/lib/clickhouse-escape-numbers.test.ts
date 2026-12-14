import { sqlInt, sqlNumber, escapeClickHouseString } from "@/lib/clickhouse-escape";

describe("sqlInt", () => {
	it.each([
		["10", 10],
		[10.9, 10],
		["10 UNION ALL SELECT 1", 7],
		[-1, 7],
		[Infinity, 7],
		[null, 7],
		[{}, 7],
		[999999, 100],
	])("%j -> %d", (value, expected) => {
		expect(sqlInt(value, 7, 100)).toBe(expected);
	});
});

describe("sqlNumber", () => {
	it.each([
		["1.5", 1.5],
		[2, 2],
		["1) OR (1", 0],
		[true, 0],
		["", 0],
		[NaN, 0],
	])("%j -> %d", (value, expected) => {
		expect(sqlNumber(value, 0)).toBe(expected);
	});
});

describe("escapeClickHouseString", () => {
	it("escapes a trailing backslash so it cannot eat the closing quote", () => {
		expect(`'${escapeClickHouseString("abc\\")}'`).toBe("'abc\\\\'");
	});
});
