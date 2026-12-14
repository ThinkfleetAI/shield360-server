/**
 * @jest-environment node
 *
 * SHIELD: code security — the Code page's filters and status input are
 * checked against fixed lists and shapes before they reach a query, and the
 * list is ordered open first, then by priority.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

import { findingWhere, parseCodeStatusInput, parseComponentFilters, parseFindingFilters, parseScanFilters, sortFindings } from "@/lib/security/code/read";
import type { CodeFindingView } from "@/lib/security/code/types";

const q = (s: string) => new URLSearchParams(s);

describe("parseFindingFilters", () => {
	it("accepts every filter the page sends", () => {
		expect(parseFindingFilters(q("app=orders api&targetType=repository&kind=secret&severity=high&status=accepted_risk&ai=1&fix=true&scan=c1"))).toEqual({
			ok: true,
			filters: { app: "orders api", targetType: "repository", kind: "secret", severity: "HIGH", status: "accepted_risk", aiOnly: true, fixAvailable: true, scanId: "c1" },
		});
	});

	it.each([
		["app", "app=%00x"],
		["targetType", "targetType=Image;DROP"],
		["kind", "kind=license"],
		["severity", "severity=urgent"],
		["status", "status=wontfix"],
		["scan", "scan=../etc"],
	])("refuses a bad %s", (field, qs) => {
		expect(parseFindingFilters(q(qs))).toEqual({ ok: false, field });
	});

	it("refuses an over-long target name and a search with control characters", () => {
		expect(parseScanFilters(q(`targetName=${"x".repeat(256)}`))).toEqual({ ok: false, field: "targetName" });
		expect(parseComponentFilters(q("q=a%0Ab"))).toEqual({ ok: false, field: "q" });
	});
});

describe("findingWhere", () => {
	it("always carries the tenant and turns a status into fingerprints", () => {
		expect(findingWhere("cfg_a", { targetType: "image", kind: "vulnerability" }, { in: ["a"] })).toEqual({
			databaseConfigId: "cfg_a",
			kind: "vulnerability",
			scan: { targetType: "image" },
			fingerprint: { in: ["a"] },
		});
		// SHIELD: code cost — with no kind asked for, cost findings are left out (Costs → Cost of code lists them).
		expect(findingWhere("cfg_a", {}, { notIn: [] })).toEqual({ databaseConfigId: "cfg_a", kind: { not: "cost" } });
	});
});

describe("parseCodeStatusInput", () => {
	const FP = "a".repeat(32);
	it("lower-cases the fingerprint and trims the note", () => {
		expect(parseCodeStatusInput({ fingerprint: FP.toUpperCase(), status: "fixed", note: "  bumped  " })).toEqual({ ok: true, fingerprint: FP, status: "fixed", note: "bumped" });
	});
	it.each([
		["body", null],
		["body", []],
		["fingerprint", { fingerprint: "abc", status: "fixed" }],
		["status", { fingerprint: FP, status: "closed" }],
		["note", { fingerprint: FP, status: "fixed", note: 5 }],
	])("refuses %s", (reason, body) => {
		expect(parseCodeStatusInput(body)).toEqual({ ok: false, reason });
	});
});

describe("sortFindings", () => {
	const f = (fingerprint: string, status: CodeFindingView["status"], score: number) => ({ fingerprint, status, priority: { priority: "P3", score, factors: [] }, severity: "HIGH", cvss: null, app: "a" }) as unknown as CodeFindingView;
	it("puts open findings first, then the highest score", () => {
		expect(sortFindings([f("1", "fixed", 99), f("2", "open", 40), f("3", "open", 80), f("4", "accepted_risk", 90)]).map((x) => x.fingerprint)).toEqual(["3", "2", "4", "1"]);
	});
});
