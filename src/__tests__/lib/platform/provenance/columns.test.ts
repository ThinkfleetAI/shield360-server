/** @jest-environment node */
jest.mock("@/lib/platform/collector/queries", () => ({ ch: jest.fn(), num: Number, readCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/spend-export", () => ({ toCsv: () => "" }));
jest.mock("@/lib/platform/collector/tenant", () => ({ tenantPredicate: jest.fn() }));

import { PROVENANCE_COLUMNS } from "@/lib/platform/provenance/queries";

// ClickHouse substitutes a SELECT alias wherever its name appears, including
// WHERE and ORDER BY. An alias that reuses a column name with a different
// type turns `occurred_at >= <DateTime>` into a String/DateTime comparison,
// which fails with NO_COMMON_TYPE and took the provenance page down.
describe("PROVENANCE_COLUMNS", () => {
	it("never aliases an expression to a column's own name", () => {
		const aliases = Array.from(PROVENANCE_COLUMNS.matchAll(/\bAS\s+(\w+)/g), (m) => m[1]);
		expect(aliases.length).toBeGreaterThan(0);
		for (const alias of aliases) {
			const reused = new RegExp(`\\(\\s*${alias}\\s*[,)]`).test(PROVENANCE_COLUMNS);
			expect({ alias, reused }).toEqual({ alias, reused: false });
		}
	});
});
